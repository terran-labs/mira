import { readFileSync } from "node:fs";

export const STALE_CLOSED_LABELS = [
  "built-unshipped",
  "ready-to-merge",
  "factory:ready",
  "factory:running",
  "coordinator:accepted",
];

export function staleClosedLabels(labels) {
  const names = labels.map((label) => typeof label === "string" ? label : label.name);
  return [...new Set(names)].filter((name) => name.startsWith("stage:") || STALE_CLOSED_LABELS.includes(name));
}

// A list of numbers ends with its line. The next line can begin with the number of an issue that stays open (#1110).
const EXPLICIT_CLOSE_RE =
  /\b(?:close[sd]?|fix(?:es|ed)?|resolve[sd]?)[ \t]*:?[ \t]*(#\d+(?:(?:[ \t]*,[ \t]*|[ \t]+and[ \t]+|[ \t]+)#\d+)*)/gi;
const MERGE_PARENS_RE = /^Merge\b[^(\n]*\((#\d+(?:[ ,]+#\d+)*)\)/i;
const TRAILING_PARENS_RE = /\((#\d+(?:[ ,]+#\d+)*)\)\s*$/;
const SKIP_SUBJECT_RE = /^(?:Revert\b|WIP\b)/i;

function parseNumbers(text) {
  const nums = [];
  for (const match of text.matchAll(/#(\d+)/g)) {
    const n = Number(match[1]);
    if (Number.isInteger(n) && n > 0) nums.push(n);
  }
  return nums;
}

/**
 * Extract issue numbers referenced for closure from a commit message.
 * - `explicit`: preceded by Closes/Fixes/Resolves (supports comma/space/and lists).
 * - `shorthand`: subject-line parenthetical issue lists on Merge commits or non-WIP/non-Revert commits.
 */
export function extractClosableIssues(message) {
  const text = String(message || "");
  const subject = text.split(/\r?\n/, 1)[0] || "";
  const explicit = new Set();
  const shorthand = new Set();

  if (!SKIP_SUBJECT_RE.test(subject)) {
    for (const match of text.matchAll(EXPLICIT_CLOSE_RE)) {
      for (const n of parseNumbers(match[1])) explicit.add(n);
    }

    const mergeMatch = subject.match(MERGE_PARENS_RE);
    if (mergeMatch) {
      for (const n of parseNumbers(mergeMatch[1])) {
        if (!explicit.has(n)) shorthand.add(n);
      }
    } else {
      const trailingMatch = subject.match(TRAILING_PARENS_RE);
      if (trailingMatch) {
        for (const n of parseNumbers(trailingMatch[1])) {
          if (!explicit.has(n)) shorthand.add(n);
        }
      }
    }
  }

  return { explicit, shorthand };
}

export function shouldCloseIssue(issue, mode) {
  if (!issue || issue.state !== "open" || issue.pull_request) return false;
  if (mode === "explicit") return true;
  const names = new Set((issue.labels || []).map((l) => (typeof l === "string" ? l : l.name)));
  return !names.has("needs-owner") && !names.has("factory:blocked");
}

async function githubRequest(token, method, path, body) {
  const response = await fetch(`https://api.github.com${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${token}`,
      Accept: "application/vnd.github+json",
      "X-GitHub-Api-Version": "2022-11-28",
      ...(body !== undefined ? { "Content-Type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  if (response.status === 404) return null;
  if (!response.ok) {
    const detail = await response.text().catch(() => "");
    throw new Error(`GitHub ${method} ${path} failed (${response.status}): ${detail}`);
  }
  if (response.status === 204) return null;
  return response.json();
}

async function stripStaleLabels(token, repo, issueNumber, currentLabels) {
  for (const label of staleClosedLabels(currentLabels)) {
    await githubRequest(
      token,
      "DELETE",
      `/repos/${repo}/issues/${issueNumber}/labels/${encodeURIComponent(label)}`,
    );
  }
}

async function run() {
  const token = process.env.GITHUB_TOKEN;
  const repo = process.env.GITHUB_REPOSITORY;
  const eventName = process.env.GITHUB_EVENT_NAME;
  const eventPath = process.env.GITHUB_EVENT_PATH;
  if (!token || !repo || !eventName || !eventPath) {
    throw new Error("Missing required GitHub Actions environment variables.");
  }

  const event = JSON.parse(readFileSync(eventPath, "utf8"));

  if (eventName === "issues") {
    const issue = event.issue;
    if (event.action === "closed" && issue && !issue.pull_request) {
      await stripStaleLabels(token, repo, issue.number, issue.labels || []);
      console.log(`Stripped stale workflow labels from closed issue #${issue.number}.`);
    }
    return;
  }

  if (eventName !== "push") return;

  const commits = Array.isArray(event.commits) ? event.commits : [];
  // Track the strongest mode and commit for each referenced issue
  const candidates = new Map();
  for (const commit of commits) {
    const sha = String(commit.id || "").slice(0, 8);
    const subject = String(commit.message || "").split(/\r?\n/, 1)[0] || "";
    const { explicit, shorthand } = extractClosableIssues(commit.message);
    for (const n of explicit) {
      candidates.set(n, { mode: "explicit", sha, subject });
    }
    for (const n of shorthand) {
      if (!candidates.has(n)) candidates.set(n, { mode: "shorthand", sha, subject });
    }
  }

  for (const [issueNumber, info] of candidates.entries()) {
    const issue = await githubRequest(token, "GET", `/repos/${repo}/issues/${issueNumber}`);
    if (!issue || issue.pull_request) continue;

    if (issue.state === "closed") {
      await stripStaleLabels(token, repo, issueNumber, issue.labels || []);
      continue;
    }

    if (!shouldCloseIssue(issue, info.mode)) {
      console.log(`Skipping #${issueNumber} (${info.mode} match blocked by needs-owner/factory:blocked).`);
      continue;
    }

    await stripStaleLabels(token, repo, issueNumber, issue.labels || []);
    const comment = `(AI Generated)\n\nClosed automatically by \`${info.sha}\` on \`main\`: ${info.subject}`;
    await githubRequest(token, "POST", `/repos/${repo}/issues/${issueNumber}/comments`, {
      body: comment,
    });
    await githubRequest(token, "PATCH", `/repos/${repo}/issues/${issueNumber}`, {
      state: "closed",
      state_reason: "completed",
    });
    console.log(`Closed #${issueNumber} from ${info.sha} (${info.mode}).`);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  await run();
}
