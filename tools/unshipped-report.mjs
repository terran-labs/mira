#!/usr/bin/env node
// Lists every remote branch with commits that are not on origin/main, beside the state of the
// GitHub issue its name points at, so built work cannot sit unshipped without anyone tracking it
// (AGENTS.md, "Nothing built is left unshipped in silence"). Read-only: it fetches nothing,
// changes nothing and posts nothing. Run `git fetch origin --prune` first for a current answer.
//
//   node tools/unshipped-report.mjs            work branches ahead of the live beta (plus stale built-unshipped flags)
//   node tools/unshipped-report.mjs --untracked only branches not accounted for by beta or an open-issue state label
//   node tools/unshipped-report.mjs --all      include branches already cleanly in the live beta and non-main lanes
//   node tools/unshipped-report.mjs --json     machine-readable
//     --patches=<file>  also save every patch identity read, for tools/lost-work-ledger.mjs
//
// A branch is accounted for when its issue is open and carries one of TRACKED_LABELS, or when it is
// already in the live beta: since v26.12.1200 every beta ships from a release branch and main moves
// only at a production promote, so "in the beta, not on main" is a real state (shown ON BETA vX).
// Work merged to a release branch whose beta has not shipped is accounted for too, but shown as
// ON release/beta-N, NOT LIVE YET: that branch carries the previous beta's record until it ships.
// Branches whose issue is closed, missing, or unlabelled are the ones a coordinator must resolve.
// Work kept on purpose after its issue closed is said so by a line of its own in a comment there:
//   Parked: `<tip>` on `<branch>` (why it is kept)
// It is listed in a group of its own and not counted, until the branch moves or the line is 14 days old.
import { execFileSync } from 'node:child_process'
import { realpathSync, writeFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const TRACKED_LABELS = ['ready-to-merge', 'built-unshipped', 'needs-owner', 'later', 'parked']
// Lanes that are never meant to merge to main as they stand: filming overlays, release pins and
// ledgers, throwaway studies and experiments. Listed with --all.
// issue-media holds images that closed issues embed by raw URL: it never merges and must not be
// deleted.
const NOT_FOR_MAIN = /^origin\/(?:(?:cinema|film|release|study|exp|probe)\/|issue-media$)/
const BETA_LEDGER_REF = /^(?:origin\/)?release\/beta-(\d+)(?:-ledger)?$/
const PARKED_DAYS = 14 // then a Parked line has to be written again in a new comment, as on the lost-work page (#1063)
const BETA_VERSION_RE = /^v(\d+)\.(\d+)\.(\d+)$/

/** Compare Mira calendar beta versions (`v26.12.2000` > `v26.12.1800`). */
export function compareBetaVersion(a, b) {
  const ma = BETA_VERSION_RE.exec(a ?? '')
  const mb = BETA_VERSION_RE.exec(b ?? '')
  if (ma && mb) {
    for (let i = 1; i <= 3; i++) {
      const diff = Number(ma[i]) - Number(mb[i])
      if (diff !== 0) return diff
    }
    return 0
  }
  return String(a ?? '').localeCompare(String(b ?? ''))
}

/** Parse the highest-version row of a `release-notes/betas.tsv` ledger. */
export function parseLatestBetaRow(tsv) {
  let best = null
  for (const raw of String(tsv ?? '').split('\n')) {
    const line = raw.trim()
    if (!line || line.startsWith('#')) continue
    const cols = line.split('\t')
    const version = cols[0]?.trim()
    const commit = cols[2]?.trim()
    if (!BETA_VERSION_RE.test(version ?? '') || !commit) continue
    if (!best || compareBetaVersion(version, best.version) > 0) {
      best = { version, tag: cols[1]?.trim() ?? '', commit, date: cols[3]?.trim() ?? '' }
    }
  }
  return best
}

/** True for remote or local beta release branches and legacy `-ledger` refs. */
export function isBetaLedgerRef(ref) {
  return BETA_LEDGER_REF.test(ref ?? '')
}

function refRank(ref) {
  const m = BETA_LEDGER_REF.exec(ref ?? '')
  if (!m) return { isRemoteBeta: 0, isBranch: 0, train: -1 }
  return {
    isRemoteBeta: ref.startsWith('origin/release/beta-') ? 1 : 0,
    isBranch: ref.endsWith('-ledger') ? 0 : 1,
    train: Number(m[1]),
  }
}

/**
 * Pick the highest accepted live beta across candidate refs (`{ ref, tsv, committerDate? }`).
 * Pure so unit tests can verify stale trunk vs newer `origin/release/beta-*` resolution directly.
 */
export function pickLatestLiveBeta(candidates) {
  let best = null
  for (const c of candidates) {
    const row = parseLatestBetaRow(c.tsv)
    if (!row) continue
    const rank = refRank(c.ref)
    const entry = {
      version: row.version,
      commit: row.commit,
      ref: c.ref,
      ledger: c.ref,
      committerDate: c.committerDate ?? '',
      rank,
    }
    if (!best) { best = entry; continue }
    const cmp = compareBetaVersion(entry.version, best.version)
    if (cmp > 0) { best = entry; continue }
    if (cmp < 0) continue
    if (entry.rank.isRemoteBeta !== best.rank.isRemoteBeta) {
      if (entry.rank.isRemoteBeta > best.rank.isRemoteBeta) best = entry
      continue
    }
    if (entry.rank.isBranch !== best.rank.isBranch) {
      if (entry.rank.isBranch > best.rank.isBranch) best = entry
      continue
    }
    if (entry.rank.train !== best.rank.train) {
      if (entry.rank.train > best.rank.train) best = entry
      continue
    }
    if (entry.committerDate > best.committerDate) best = entry
  }
  return best ? { version: best.version, commit: best.commit, ref: best.ref, ledger: best.ledger } : null
}

/**
 * Resolve the true latest live beta across `origin/release/beta-*` (both modern release branches
 * and legacy `-ledger` refs), local `release/beta-*`, and `origin/main` / `HEAD` fallbacks.
 */
export function resolveLiveBeta(run) {
  const byRef = new Map()
  for (const pattern of ['refs/remotes/origin/release', 'refs/heads/release']) {
    let lines = []
    try {
      lines = run('git', [
        'for-each-ref', '--sort=-committerdate', '--format=%(refname:short)\t%(committerdate:iso-strict)', pattern,
      ]).trim().split('\n').filter(Boolean)
    } catch { continue }
    const parsed = lines.map((line) => {
      const [ref, committerDate] = line.split('\t')
      return { ref, committerDate: committerDate ?? '' }
    }).filter((r) => isBetaLedgerRef(r.ref))
    const byTrain = [...parsed].sort((a, b) => refRank(b.ref).train - refRank(a.ref).train)
    for (const item of [...parsed.slice(0, 12), ...byTrain.slice(0, 12)]) {
      if (!byRef.has(item.ref)) byRef.set(item.ref, item)
    }
  }
  for (const fallback of ['origin/main', 'HEAD']) {
    if (!byRef.has(fallback)) byRef.set(fallback, { ref: fallback, committerDate: '' })
  }
  const candidates = []
  for (const { ref, committerDate } of byRef.values()) {
    try {
      const tsv = run('git', ['show', `${ref}:release-notes/betas.tsv`])
      candidates.push({ ref, tsv, committerDate })
    } catch { /* ref missing or has no betas.tsv */ }
  }
  return pickLatestLiveBeta(candidates)
}

/**
 * Branches named without an issue number, mapped to their issue by hand (issue 635), and one that
 * names the wrong issue. Explicit, not guessed from commit text, which mislabels branches carrying
 * another issue's commits. Rename the branch, or add it here, when a new one appears.
 */
export const NAME_ISSUES = {
  'fix/water-unified': 631, 'fix/water-unified-air': 631,
  'ufo/craft-lab': 630, 'ufo/motion-sound': 630,
  'pico/alpine-tree-study': 572, 'pico/alpine-valley-lookout-review': 572, 'prototype/alpine-outlet-approach': 572,
  'android/beta-and-production-apps': 634, 'pico/cockpit-bonnet': 213, 'factory/pr-checks': 633,
  'fix/canvas-dvh': 19, 'fix/minimap-polar-marker': 586,
  // Its guard was refiled to #151 on 11 December (issue 635); #284 is closed.
  'pico/spherical-atmo-284': 151,
}

/**
 * A branch's state from its issue and whether it is in the live beta. Pure, for the test.
 * `issue` is { state, labels: [name] } or null; `beta` is the live beta's version or null; `next`
 * is the release branch that holds it for a beta not yet shipped, or null.
 */
export function stateOf(number, issue, beta, issuesKnown = true, next = null) {
  const labels = issue ? issue.labels : []
  const tracked = issue && issue.state === 'OPEN' ? labels.filter((l) => TRACKED_LABELS.includes(l)) : []
  if (beta) {
    // In the beta, the issue should say it was accepted: only built-unshipped means it has not caught up.
    const stale = tracked.includes('built-unshipped') && !tracked.includes('ready-to-merge') && !tracked.includes('needs-owner')
    return { state: `ON BETA ${beta}${stale ? ', ISSUE SAYS BUILT-UNSHIPPED' : ''}`, tracked: true }
  }
  if (next) return { state: `ON ${next}, NOT LIVE YET`, tracked: true }
  if (number === null) return { state: 'NO ISSUE IN NAME', tracked: false }
  if (!issue) return { state: issuesKnown ? 'ISSUE NOT FOUND' : 'unknown', tracked: false }
  // A closed issue never accounts for a branch, whatever labels it kept.
  if (issue.state !== 'OPEN') return { state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false }
  if (tracked.length === 0) return { state: 'OPEN, NO STATE LABEL', tracked: false }
  return { state: tracked.join(','), tracked: true }
}

/**
 * The Parked lines in issue comments, { body, association, by, at }, by somebody of this repository. The line stands alone.
 * The same rule as the lost-work page's (#1063), kept in this file because the report is also run as a single copy.
 */
export function parkedLines(comments) {
  return comments.filter((c) => ['OWNER', 'MEMBER', 'COLLABORATOR'].includes(c.association)).flatMap((c) =>
    [...c.body.matchAll(/^\s*(?:[-*]\s+)?Parked:\s*`?([0-9a-f]{7,40})`?\s+on\s+`?([^\s`]+)`?\s+\((.+)\)\.?\s*$/gm)].map((m) => ({ tip: m[1], branch: m[2], why: m[3], by: c.by, at: c.at })))
}

/**
 * The issue a branch names: NAME_ISSUES, else a leading 1-to-4-digit issue number directly after
 * the lane prefix (e.g. `fix/4-buggy-real-ground-stability`), else the first standalone 2-to-4-digit
 * run in its path (so trailing part numbers like `fix/foo-part-2` do not false-match `#2`).
 */
export function issueOf(branch) {
  const name = branch.replace(/^origin\//, '')
  if (name in NAME_ISSUES) return NAME_ISSUES[name]
  // perf/wave-819 and perf/gpu-wave-52 carry performance wave numbers, not issue numbers.
  if (/^perf\/(gpu-)?wave-/.test(name)) return null
  // preview/1224-everything-3 is the third build of 24 December with everything in it, not issue 1224.
  if (/^preview\/\d{4}-everything/.test(name)) return null
  const leading = name.match(/^[^/]+\/([1-9]\d{0,3})(?=$|[/\-_])/)
  if (leading) return Number(leading[1])
  const match = name.match(/(?:^|[/\-_])(\d{2,4})(?=$|[/\-_])/)
  return match ? Number(match[1]) : null
}

// By real path: a copy run from /tmp, a link on macOS, once printed nothing and exited 0, a clean sweep (#832).
if (process.argv[1] && import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href) main()

function main() {
const args = new Set(process.argv.slice(2))
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 << 20 })

// Nothing to compare is a failure, never an empty list: that reads as nothing unshipped.
try {
  execFileSync('git', ['rev-parse', '--verify', '--quiet', 'refs/remotes/origin/main'], { stdio: 'ignore' })
} catch {
  console.error(`unshipped-report: FAILED, nothing was checked. ${process.cwd()} is not a Mira checkout with an origin/main; run it from the repository, after git fetch origin --prune.`)
  process.exit(2)
}

const refs = run('git', [
  'for-each-ref', '--no-merged=origin/main',
  '--format=%(refname:short)\t%(objectname:short)\t%(committerdate:short)\t%(objectname)\t%(committerdate:unix)\t%(subject)',
  'refs/remotes/origin',
]).trim().split('\n').filter(Boolean).map((line) => {
  const [branch, tip, date, sha, at, ...subject] = line.split('\t')
  return { branch, tip, date, sha, at: Number(at), subject: subject.join('\t') }
}).filter((r) => r.branch !== 'origin/HEAD' && (args.has('--all') || !NOT_FOR_MAIN.test(r.branch)))

// Said first, on stderr: once, while git was repacking this repository, the reading took nine minutes.
console.error(`unshipped-report: reading ${refs.length} branches, usually less than a minute`)

// One request for every issue, open and closed, instead of one per branch.
let issues = new Map()
try {
  const list = JSON.parse(run('gh', [
    'issue', 'list', '--state', 'all', '--limit', '2000', '--json', 'number,state,title,labels',
  ]))
  issues = new Map(list.map((i) => [i.number, i]))
} catch (error) {
  console.error(`unshipped-report: could not read issues with gh (${error.message.split('\n')[0]}); branch states will show as unknown`)
}

// The live beta: highest accepted beta version across origin/release/beta-* (modern release
// branches and legacy -ledger refs), local release/beta-*, and origin/main / HEAD fallbacks.
const liveBeta = resolveLiveBeta(run)
// The newest release branch, when it descends from the live beta (a legacy ledger ref does not).
let releaseRef = null
// What is live: the beta's commit, or the commit that recorded it when that is its direct child, so
// a branch cut from a shipped release branch with nothing added yet counts as live.
let liveTarget = liveBeta?.commit ?? null
if (liveBeta && isBetaLedgerRef(liveBeta.ref)) {
  try {
    run('git', ['merge-base', '--is-ancestor', liveBeta.commit, liveBeta.ref])
    releaseRef = liveBeta.ref
    const record = run('git', ['log', '-1', '--format=%H', `-S${liveBeta.version}\t`, releaseRef, '--', 'release-notes/betas.tsv']).trim()
    if (record && run('git', ['rev-list', '--count', `${liveBeta.commit}..${record}`]).trim() === '1') liveTarget = record
  } catch { /* keep the beta's own commit as the only target */ }
}
// By hash from here on: a tip that somebody fetches while this reads is not in what was read.
const commitOf = (rev) => run('git', ['rev-parse', `${rev}^{commit}`]).trim()
const live = liveTarget && commitOf(liveTarget), release = releaseRef && commitOf(releaseRef)
const base = release ?? live ?? commitOf('origin/main')

// Every commit these branches and the beta reach, read twice: once for its parents, once for the
// identity of its patch (what `git cherry` compares). Asking `git cherry` and `git rev-list` about each
// branch walked the same thousands of commits hundreds of times: 95 s here on 24 December 2026 (#1063).
const reach = [base, live, ...refs.map((r) => r.sha)].filter(Boolean).join('\n') + '\n'
const read = (command) => execFileSync('/bin/sh', ['-c', command], { input: reach, encoding: 'utf8', maxBuffer: 256 << 20 })
  .trim().split('\n').filter(Boolean).map((line) => line.split(' '))
const parents = new Map(read('git rev-list --parents --stdin').map(([commit, ...from]) => [commit, from]))
const patches = new Map(read('git log --no-merges --no-ext-diff --no-textconv --format="commit %H" -p --stdin | git patch-id --stable').map(([id, commit]) => [commit, id]))
const save = process.argv.find((a) => a.startsWith('--patches='))
if (save) writeFileSync(save.slice('--patches='.length), [...new Set(patches.values())].join('\n'))

/** `tip` and every ancestor of it, without entering `stop`. */
function ancestors(tip, stop = new Set()) {
  const seen = new Set(), queue = [tip]
  while (queue.length) {
    const commit = queue.pop()
    if (seen.has(commit) || stop.has(commit) || !parents.has(commit)) continue
    seen.add(commit)
    queue.push(...parents.get(commit))
  }
  return seen
}
const patchesOf = (commits) => [...commits].filter((c) => parents.get(c).length < 2).map((c) => patches.get(c))
/** Everything a target holds. One that was not read would hold nothing, and every branch would be called unshipped. */
function reachOf(target) {
  if (parents.has(target)) return ancestors(target)
  console.error(`unshipped-report: FAILED, nothing was checked. Git did not list ${target}.`)
  process.exit(2)
}

/** A test for "target already has this branch": its tip is an ancestor, or every commit is there by patch. */
function holds(target) {
  if (!target) return () => false
  const inTarget = reachOf(target), everThere = new Set(patchesOf(inTarget))
  return ({ sha }) => {
    if (inTarget.has(sha)) return true
    const own = patchesOf(ancestors(sha, inTarget))
    // Git gives a commit that changes nothing no patch identity: it answers those itself.
    if (own.includes(undefined)) {
      try { return !run('git', ['cherry', target, sha]).split('\n').some((l) => l.startsWith('+')) } catch { return false }
    }
    if (!own.every((id) => everThere.has(id))) return false
    // As in `git cherry`, only a commit the branch lacks counts: a patch put back after a revert is
    // not mistaken for the one that was reverted.
    const inBranch = ancestors(sha), theirs = new Set(patchesOf([...inTarget].filter((c) => !inBranch.has(c))))
    return own.every((id) => theirs.has(id))
  }
}
const isLive = holds(live)
const isOnRelease = holds(release)
const inBase = reachOf(base)

const rows = refs.map((r) => {
  const number = issueOf(r.branch)
  const issue = number === null ? null : issues.get(number) ?? null
  const labels = issue ? issue.labels.map((l) => l.name) : []
  const beta = isLive(r) ? liveBeta.version : null
  const next = !beta && isOnRelease(r) ? releaseRef.replace(/^origin\//, '') : null
  const ahead = beta || next ? 0 : ancestors(r.sha, inBase).size
  const { state, tracked } = stateOf(number, issue ? { state: issue.state, labels } : null, beta, issues.size > 0, next)
  return { ...r, ahead, issue: number, title: issue?.title ?? '', labels, beta, next, state, tracked }
}).sort((a, b) => Number(a.tracked) - Number(b.tracked) || b.date.localeCompare(a.date))

// A closed issue accounts for nothing by itself, but a Parked line on it does, for this branch at this tip.
const shut = rows.filter((r) => r.state === 'ISSUE CLOSED, BRANCH UNMERGED')
const lines = parkedLines(commentsOn([...new Set(shut.map((r) => r.issue))])).filter((l) => Date.now() - l.at <= PARKED_DAYS * 86_400_000).sort((x, y) => y.at - x.at)
for (const r of shut) {
  const line = lines.find((l) => `origin/${l.branch}` === r.branch && r.sha.startsWith(l.tip))
  if (line) Object.assign(r, { state: `ISSUE CLOSED, PARKED ${new Date(line.at).toLocaleDateString('sv-SE')}`, tracked: true, parkedAt: new Date(line.at).toISOString() })
}

/** The last 100 comments on each of these issues. When GitHub does not answer there are none, and nothing is excused. */
function commentsOn(numbers) {
  const found = []
  try {
    for (let i = 0; i < numbers.length; i += 40) {
      const query = `query($owner:String!,$name:String!){repository(owner:$owner,name:$name){${numbers.slice(i, i + 40).map((n) => `i${n}:issue(number:${n}){comments(last:100){nodes{body createdAt authorAssociation author{login}}}}`).join(' ')}}}`
      const { data } = JSON.parse(run('gh', ['api', 'graphql', '-F', 'owner={owner}', '-F', 'name={repo}', '-f', `query=${query}`]))
      for (const issue of Object.values(data.repository)) found.push(...issue.comments.nodes.map((c) => ({ body: c.body, association: c.authorAssociation, by: c.author?.login ?? null, at: Date.parse(c.createdAt) })))
    }
    return found
  } catch (error) {
    console.error(`unshipped-report: could not read the comments on closed issues (${error.message.split('\n')[0]}); parked work on them is counted`)
    return []
  }
}

// Default view omits branches already cleanly in the live beta (still surfacing stale
// `ISSUE SAYS BUILT-UNSHIPPED` flags) so genuinely unshipped work is immediately visible.
const isCleanOnBeta = (r) => Boolean(r.beta) && r.state === `ON BETA ${r.beta}`
const shown = args.has('--untracked')
  ? rows.filter((r) => !r.tracked)
  : args.has('--all')
    ? rows
    : rows.filter((r) => !isCleanOnBeta(r))
if (args.has('--json')) {
  console.log(JSON.stringify(shown, null, 2))
} else {
  const print = (r) => {
    const issue = r.issue === null ? '-' : `#${r.issue}`
    console.log(`${r.date}  ${r.tip}  +${String(r.ahead).padEnd(3)} ${issue.padEnd(5)} ${r.state.padEnd(46)} ${r.branch.replace(/^origin\//, '')}`)
  }
  shown.filter((r) => !r.parkedAt).forEach(print)
  const parked = rows.filter((r) => r.parkedAt)
  if (parked.length) {
    console.log(`\n${parked.length} parked by a line on a closed issue, not counted below. The line holds until the branch moves, ${PARKED_DAYS} days at most.`)
    if (!args.has('--untracked')) parked.forEach(print)
  }
  const untracked = rows.filter((r) => !r.tracked).length
  const onBeta = rows.filter((r) => r.beta).length
  const onNext = rows.filter((r) => r.next).length
  const aheadOfBeta = rows.length - onBeta - onNext
  const hiddenBeta = !args.has('--all') && !args.has('--untracked') ? rows.filter(isCleanOnBeta).length : 0
  console.log(`\n${rows.length} unmerged from origin/main; ${onBeta} in the live beta ${liveBeta ? `${liveBeta.version} (${liveBeta.ref.replace(/^origin\//, '')})` : '(none found)'}${hiddenBeta ? ` (${hiddenBeta} cleanly on beta hidden; pass --all to list)` : ''};${onNext ? ` ${onNext} merged to ${releaseRef.replace(/^origin\//, '')}, not live yet;` : ''} ${aheadOfBeta} on neither; ${untracked} not accounted for by the beta or a state label (${TRACKED_LABELS.join(', ')}) on an open issue.`)
}
}
