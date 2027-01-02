#!/usr/bin/env node
/**
 * Mechanical non-regression gate and manifest writer for rolling `mira-live` previews.
 *
 * Enforces three mechanical guarantees before any `mira-live` build or swap:
 *   1. Carry-forward diff (`<next-ref>..<prev-ref>`): every non-merge commit in `<prev-ref>`
 *      must be an ancestor of `<next-ref>`, superseded by a verified ancestor commit on the
 *      same issue/PR/branch in `--manifest`, or explicitly acknowledged via
 *      `--allow-drop <issueOrSha>:<non-empty-reason>`.
 *   2. Unpushed Local Work Audit: scans local `refs/heads/feat/*` and `refs/heads/fix/*`
 *      updated within the last 48 hours (configurable via `--local-window-hours`) that have
 *      no upstream tracking branch or are ahead of origin; fails with exit 1 unless each
 *      active branch is merged into `<next-ref>` or explicitly accounted for in
 *      `manifest.held` or `manifest.ignoredLocal`.
 *   3. Manifest tree assertions: verifies optional `verifyFiles` and `verifyPatterns` on
 *      manifest entries directly against `<next-ref>`'s Git tree so key visual or logic
 *      replacements are proven present in the target tree.
 *
 * Usage:
 *   node tools/preview-nonregression.mjs --prev <prev-ref> --next <next-ref> \
 *     [--manifest <path>] [--allow-drop <issueOrSha>:<reason> ...] \
 *     [--local-window-hours <hours>] [--write-manifest <path>] \
 *     [--name <label>] [--base <base-ref>] [--repo <dir>]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const DEFAULT_LOCAL_WINDOW_HOURS = 48

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

function gitRaw(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] })
}

export function resolveCommit(cwd, ref, label = ref) {
  if (!ref || typeof ref !== 'string') throw Error(`Missing commit reference for ${label}`)
  try {
    return git(cwd, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)
  } catch {
    throw Error(`Unable to resolve Git commit for ${label}: ${ref}`)
  }
}

function tryResolveCommit(cwd, ref) {
  try {
    return git(cwd, 'rev-parse', '--verify', '--quiet', '--end-of-options', `${ref}^{commit}`)
  } catch {
    return null
  }
}

export function isAncestor(cwd, ancestor, descendant) {
  try {
    execFileSync('git', ['merge-base', '--is-ancestor', ancestor, descendant], {
      cwd,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    return true
  } catch (err) {
    if (err && typeof err === 'object' && err.status === 1) return false
    throw err
  }
}

function treeFileExists(cwd, commitSha, relPath) {
  try {
    execFileSync('git', ['cat-file', '-e', `${commitSha}:${relPath}`], {
      cwd,
      stdio: ['ignore', 'ignore', 'ignore'],
    })
    return true
  } catch {
    return false
  }
}

function readTreeFile(cwd, commitSha, relPath) {
  try {
    return gitRaw(cwd, 'show', `${commitSha}:${relPath}`)
  } catch {
    return null
  }
}

export function extractIssueNumbers(text) {
  if (typeof text !== 'string' || !text) return []
  const seen = new Set()
  for (const match of text.matchAll(/#([1-9]\d*)\b/g)) {
    const id = Number(match[1])
    if (Number.isSafeInteger(id)) seen.add(id)
  }
  return [...seen].sort((a, b) => a - b)
}

export function extractBranchIssueNumber(branch) {
  if (typeof branch !== 'string' || !branch) return null
  const match = /(?:^|\/)(?:feat|fix)\/([1-9]\d*)(?:$|[-_/])/.exec(branch)
  if (!match) return null
  const id = Number(match[1])
  return Number.isSafeInteger(id) ? id : null
}

export function parseAllowDrop(raw) {
  if (typeof raw !== 'string') throw Error('Invalid --allow-drop entry: expected string')
  const colon = raw.indexOf(':')
  if (colon === -1) {
    throw Error(`Invalid --allow-drop "${raw}": expected <issueOrSha>:<non-empty-reason>`)
  }
  const rawId = raw.slice(0, colon).trim()
  const reason = raw.slice(colon + 1).trim()
  if (!rawId) {
    throw Error(`Invalid --allow-drop "${raw}": missing issue number or commit SHA before ":"`)
  }
  if (!reason) {
    throw Error(`Invalid --allow-drop "${raw}": drop reason after ":" must be non-empty`)
  }
  const stripped = rawId.startsWith('#') ? rawId.slice(1) : rawId
  if (/^[1-9]\d*$/.test(stripped) && Number.isSafeInteger(Number(stripped))) {
    return { kind: 'issue', issue: Number(stripped), id: Number(stripped), reason, raw }
  }
  if (/^[0-9a-f]{7,40}$/i.test(rawId)) {
    const sha = rawId.toLowerCase()
    return { kind: 'sha', sha, id: sha, reason, raw }
  }
  throw Error(`Invalid --allow-drop "${raw}": "${rawId}" must be a positive issue number or 7-40 char hex SHA`)
}

export function listMissingCommits(cwd, nextSha, prevSha) {
  const out = git(cwd, 'log', '--no-merges', '--format=%H%x09%s', `${nextSha}..${prevSha}`)
  if (!out) return []
  return out.split('\n').filter(Boolean).map((line) => {
    const tab = line.indexOf('\t')
    const sha = tab === -1 ? line.trim() : line.slice(0, tab).trim()
    const subject = tab === -1 ? '' : line.slice(tab + 1)
    return {
      sha,
      shortSha: sha.slice(0, 9),
      subject,
      issues: extractIssueNumbers(subject),
    }
  })
}

function normalizePositiveInt(value, field) {
  if (value === null || value === undefined) return null
  if (typeof value === 'number' && Number.isSafeInteger(value) && value >= 1) return value
  if (typeof value === 'string' && /^[1-9]\d*$/.test(value.trim())) return Number(value.trim())
  throw Error(`Invalid ${field}: expected positive integer`)
}

function normalizeRepoPath(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw Error(`Invalid ${field}: expected non-empty repo-relative path`)
  }
  const clean = value.trim().replace(/^\.\//, '')
  if (clean.startsWith('/') || clean.split('/').includes('..')) {
    throw Error(`Invalid ${field} "${value}": must be a clean repo-relative path`)
  }
  return clean
}

function normalizeVerifyFiles(value, field) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw Error(`Invalid ${field}: expected array of file paths`)
  return value.map((p, idx) => normalizeRepoPath(p, `${field}[${idx}]`))
}

function normalizeVerifyPatterns(value, field) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw Error(`Invalid ${field}: expected array of pattern assertions`)
  return value.map((item, idx) => {
    const itemField = `${field}[${idx}]`
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw Error(`Invalid ${itemField}: expected object { file, pattern|regex|notPattern|notRegex }`)
    }
    const file = normalizeRepoPath(item.file, `${itemField}.file`)
    const pattern = item.pattern !== undefined ? String(item.pattern) : null
    const regex = item.regex !== undefined ? String(item.regex) : null
    const notPattern = item.notPattern !== undefined ? String(item.notPattern) : null
    const notRegex = item.notRegex !== undefined ? String(item.notRegex) : null
    const flags = item.flags !== undefined ? String(item.flags) : ''
    if (pattern !== null && !pattern) throw Error(`Invalid ${itemField}.pattern: must be non-empty`)
    if (regex !== null && !regex) throw Error(`Invalid ${itemField}.regex: must be non-empty`)
    if (notPattern !== null && !notPattern) throw Error(`Invalid ${itemField}.notPattern: must be non-empty`)
    if (notRegex !== null && !notRegex) throw Error(`Invalid ${itemField}.notRegex: must be non-empty`)
    if (pattern === null && regex === null && notPattern === null && notRegex === null) {
      throw Error(`Invalid ${itemField}: specify at least one of pattern, regex, notPattern, or notRegex`)
    }
    if (regex !== null) new RegExp(regex, flags)
    if (notRegex !== null) new RegExp(notRegex, flags)
    const out = { file }
    if (pattern !== null) out.pattern = pattern
    if (regex !== null) out.regex = regex
    if (notPattern !== null) out.notPattern = notPattern
    if (notRegex !== null) out.notRegex = notRegex
    if (flags) out.flags = flags
    return out
  })
}

function normalizeLocalAccountingList(value, field, requireReason) {
  if (value === undefined) return []
  if (!Array.isArray(value)) throw Error(`Invalid ${field}: expected array`)
  return value.map((item, idx) => {
    const itemField = `${field}[${idx}]`
    if (typeof item === 'number' && Number.isSafeInteger(item) && item >= 1) {
      if (requireReason) throw Error(`Invalid ${itemField}: ${field} entries require a non-empty reason`)
      return { issue: item, branch: null, sha: null, reason: field, raw: item }
    }
    if (typeof item === 'string' && item.trim()) {
      if (requireReason) throw Error(`Invalid ${itemField}: ${field} entries require a non-empty reason`)
      const text = item.trim()
      const stripped = text.startsWith('#') ? text.slice(1) : text
      if (/^[1-9]\d*$/.test(stripped)) {
        return { issue: Number(stripped), branch: null, sha: null, reason: field, raw: item }
      }
      return { issue: extractBranchIssueNumber(text), branch: text, sha: null, reason: field, raw: item }
    }
    if (!item || typeof item !== 'object' || Array.isArray(item)) {
      throw Error(`Invalid ${itemField}: expected object { branch?, issue?, sha?, reason }`)
    }
    const issue = normalizePositiveInt(item.issue, `${itemField}.issue`)
    const branch = typeof item.branch === 'string' && item.branch.trim() ? item.branch.trim() : null
    const sha = typeof item.sha === 'string' && item.sha.trim() ? item.sha.trim().toLowerCase() : null
    const reason = typeof item.reason === 'string' && item.reason.trim() ? item.reason.trim() : null
    if (issue === null && branch === null && sha === null) {
      throw Error(`Invalid ${itemField}: specify at least one of branch, issue, or sha`)
    }
    if (requireReason && !reason) {
      throw Error(`Invalid ${itemField}.reason: must be non-empty`)
    }
    return { issue, branch, sha, reason: reason ?? field, raw: item }
  })
}

function loadManifest(cwd, manifestPath, prevSha, nextSha) {
  let raw
  try {
    raw = JSON.parse(readFileSync(manifestPath, 'utf8'))
  } catch (err) {
    throw Error(`Failed to read manifest ${manifestPath}: ${err.message}`)
  }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) {
    throw Error(`Invalid manifest ${manifestPath}: expected JSON object`)
  }
  if (raw.features !== undefined && !Array.isArray(raw.features)) {
    throw Error(`Invalid manifest ${manifestPath}: features must be an array`)
  }

  let manifestCommit = null
  if (typeof raw.sha === 'string' && raw.sha.trim()) {
    manifestCommit = resolveCommit(cwd, raw.sha.trim(), `${manifestPath}#sha`)
  }
  const isPrevManifest = manifestCommit !== null && manifestCommit === prevSha && prevSha !== nextSha

  const activeFeatures = []
  const activeByIssue = new Map()
  const activeByPr = new Map()
  const activeByBranch = new Map()
  const prevMetaBySha = new Map()
  const prevOnlyFeatures = []

  for (let i = 0; i < (raw.features ?? []).length; i++) {
    const entry = raw.features[i]
    if (!entry || typeof entry !== 'object') {
      throw Error(`Invalid manifest ${manifestPath}: features[${i}] must be an object`)
    }
    const issue = normalizePositiveInt(entry.issue, `features[${i}].issue`)
    const pr = normalizePositiveInt(entry.pr, `features[${i}].pr`)
    const branch = typeof entry.branch === 'string' && entry.branch.trim() ? entry.branch.trim() : null
    const status = typeof entry.status === 'string' && entry.status.trim() ? entry.status.trim() : 'carried'
    const resolvedSha = resolveCommit(cwd, entry.sha, `features[${i}].sha`)
    const replaces = typeof entry.prevSha === 'string' && entry.prevSha.trim()
      ? entry.prevSha.trim().toLowerCase()
      : null
    const verifyFiles = normalizeVerifyFiles(entry.verifyFiles, `features[${i}].verifyFiles`)
    const verifyPatterns = normalizeVerifyPatterns(entry.verifyPatterns, `features[${i}].verifyPatterns`)

    const normalized = { issue, pr, branch, sha: resolvedSha, status, replaces, verifyFiles, verifyPatterns }

    if (isAncestor(cwd, resolvedSha, nextSha)) {
      activeFeatures.push(normalized)
      if (issue !== null) activeByIssue.set(issue, normalized)
      if (pr !== null) activeByPr.set(pr, normalized)
      if (branch !== null) activeByBranch.set(branch.toLowerCase(), normalized)
    } else if (isPrevManifest && isAncestor(cwd, resolvedSha, prevSha)) {
      prevMetaBySha.set(resolvedSha, normalized)
      prevOnlyFeatures.push(normalized)
    } else {
      const tag = issue !== null ? `#${issue}` : (branch ?? `features[${i}]`)
      throw Error(
        `Manifest feature ${tag} (${resolvedSha.slice(0, 9)}) is not an ancestor of --next (${nextSha.slice(0, 9)})`,
      )
    }
  }

  const held = normalizeLocalAccountingList(raw.held, 'manifest.held', true)
  const ignoredLocal = normalizeLocalAccountingList(raw.ignoredLocal, 'manifest.ignoredLocal', false)

  return {
    raw,
    isPrevManifest,
    activeFeatures,
    activeByIssue,
    activeByPr,
    activeByBranch,
    prevMetaBySha,
    prevOnlyFeatures,
    held,
    ignoredLocal,
  }
}

function matchLocalAccounting(entries, branch, sha, issues) {
  const lowerBranch = branch.toLowerCase()
  const lowerSha = sha.toLowerCase()
  for (const entry of entries) {
    if (entry.branch && entry.branch.toLowerCase() === lowerBranch) return entry
    if (entry.sha && lowerSha.startsWith(entry.sha)) return entry
    if (entry.issue !== null && issues.includes(entry.issue)) return entry
  }
  return null
}

export function auditUnpushedLocalBranches(cwd, nextSha, manifest, options = {}) {
  const windowHours = options.localWindowHours ?? DEFAULT_LOCAL_WINDOW_HOURS
  if (!Number.isFinite(windowHours) || windowHours < 0) {
    throw Error(`Invalid --local-window-hours: expected non-negative number`)
  }
  const nowUnix = Math.floor((options.nowMs ?? Date.now()) / 1000)
  const cutoffUnix = nowUnix - Math.round(windowHours * 3600)

  const out = git(
    cwd,
    'for-each-ref',
    '--format=%(refname:short)%x09%(objectname)%x09%(committerdate:unix)%x09%(upstream:short)%x09%(contents:subject)',
    'refs/heads/feat',
    'refs/heads/fix',
  )
  if (!out) return { windowHours, entries: [], unaccounted: [] }

  const entries = []
  const unaccounted = []

  for (const line of out.split('\n').filter(Boolean)) {
    const parts = line.split('\t')
    const branch = parts[0] ?? ''
    const sha = parts[1] ?? ''
    const committerUnix = Number(parts[2] ?? '0')
    const upstreamShort = (parts[3] ?? '').trim()
    const subject = parts.slice(4).join('\t')

    if (!branch || !sha || !Number.isFinite(committerUnix)) continue
    if (committerUnix < cutoffUnix) continue

    let pushState = null
    if (upstreamShort) {
      if (tryResolveCommit(cwd, upstreamShort)) {
        const ahead = Number(git(cwd, 'rev-list', '--count', `${upstreamShort}..${sha}`))
        if (ahead === 0) continue
        pushState = `ahead of ${upstreamShort} (+${ahead})`
      } else {
        pushState = `upstream gone (${upstreamShort})`
      }
    } else {
      const originRef = `refs/remotes/origin/${branch}`
      if (tryResolveCommit(cwd, originRef)) {
        const ahead = Number(git(cwd, 'rev-list', '--count', `${originRef}..${sha}`))
        if (ahead === 0) continue
        pushState = `ahead of origin/${branch} (+${ahead})`
      } else {
        pushState = 'no upstream'
      }
    }

    const issueSet = new Set(extractIssueNumbers(subject))
    const branchIssue = extractBranchIssueNumber(branch)
    if (branchIssue !== null) issueSet.add(branchIssue)
    const issues = [...issueSet].sort((a, b) => a - b)

    if (isAncestor(cwd, sha, nextSha)) {
      entries.push({
        branch,
        sha,
        shortSha: sha.slice(0, 9),
        issues,
        pushState,
        subject,
        status: 'merged',
        note: 'merged into --next',
      })
      continue
    }

    const heldMatch = manifest ? matchLocalAccounting(manifest.held, branch, sha, issues) : null
    if (heldMatch) {
      entries.push({
        branch,
        sha,
        shortSha: sha.slice(0, 9),
        issues,
        pushState,
        subject,
        status: 'held',
        note: `held: ${heldMatch.reason}`,
      })
      continue
    }

    const ignoredMatch = manifest ? matchLocalAccounting(manifest.ignoredLocal, branch, sha, issues) : null
    if (ignoredMatch) {
      entries.push({
        branch,
        sha,
        shortSha: sha.slice(0, 9),
        issues,
        pushState,
        subject,
        status: 'ignored',
        note: `ignoredLocal: ${ignoredMatch.reason}`,
      })
      continue
    }

    const entry = {
      branch,
      sha,
      shortSha: sha.slice(0, 9),
      issues,
      pushState,
      subject,
      status: 'unaccounted',
      note: 'not merged into --next and absent from manifest.held / manifest.ignoredLocal',
    }
    entries.push(entry)
    unaccounted.push(entry)
  }

  return { windowHours, entries, unaccounted }
}

export function verifyManifestAssertions(cwd, nextSha, manifest) {
  if (!manifest) return { checked: 0, failures: [] }
  let checked = 0
  const failures = []

  for (const feature of manifest.activeFeatures) {
    const label = feature.issue !== null ? `#${feature.issue}` : (feature.branch ?? feature.sha.slice(0, 9))

    for (const filePath of feature.verifyFiles) {
      checked += 1
      if (!treeFileExists(cwd, nextSha, filePath)) {
        failures.push({
          label,
          file: filePath,
          detail: `required file missing in --next (${nextSha.slice(0, 9)})`,
        })
      }
    }

    for (const rule of feature.verifyPatterns) {
      checked += 1
      const content = readTreeFile(cwd, nextSha, rule.file)
      if (content === null) {
        failures.push({
          label,
          file: rule.file,
          detail: `file missing in --next (${nextSha.slice(0, 9)})`,
        })
        continue
      }
      if (rule.pattern !== undefined && !content.includes(rule.pattern)) {
        failures.push({
          label,
          file: rule.file,
          detail: `missing required pattern ${JSON.stringify(rule.pattern)}`,
        })
      }
      if (rule.regex !== undefined) {
        const re = new RegExp(rule.regex, rule.flags ?? '')
        if (!re.test(content)) {
          failures.push({
            label,
            file: rule.file,
            detail: `missing required regex /${rule.regex}/${rule.flags ?? ''}`,
          })
        }
      }
      if (rule.notPattern !== undefined && content.includes(rule.notPattern)) {
        failures.push({
          label,
          file: rule.file,
          detail: `forbidden pattern still present ${JSON.stringify(rule.notPattern)}`,
        })
      }
      if (rule.notRegex !== undefined) {
        const re = new RegExp(rule.notRegex, rule.flags ?? '')
        if (re.test(content)) {
          failures.push({
            label,
            file: rule.file,
            detail: `forbidden regex still matches /${rule.notRegex}/${rule.flags ?? ''}`,
          })
        }
      }
    }
  }

  return { checked, failures }
}

function formatDroppedTable(dropped, prevShort, nextShort) {
  const rows = dropped.map((item) => ({
    sha: item.sha.slice(0, 9),
    issues: item.issues.length ? item.issues.map((n) => `#${n}`).join(', ') : '(none)',
    subject: item.subject || (item.branch ? `[branch ${item.branch}]` : '(no subject)'),
  }))
  const shaWidth = Math.max('SHA'.length, ...rows.map((r) => r.sha.length))
  const issueWidth = Math.max('ISSUES'.length, ...rows.map((r) => r.issues.length))
  const header = `${'SHA'.padEnd(shaWidth)}  ${'ISSUES'.padEnd(issueWidth)}  SUBJECT`
  const rule = `${'-'.repeat(shaWidth)}  ${'-'.repeat(issueWidth)}  ${'-'.repeat(40)}`
  const body = rows.map((r) => `${r.sha.padEnd(shaWidth)}  ${r.issues.padEnd(issueWidth)}  ${r.subject}`).join('\n')
  return [
    `PREVIEW NON-REGRESSION GATE FAILED: ${dropped.length} commit(s) from ${prevShort} are missing in ${nextShort}.`,
    '',
    header,
    rule,
    body,
    '',
    'Carry every commit forward into --next, record a verified superseding tip in --manifest, or pass --allow-drop <issueOrSha>:<reason>.',
  ].join('\n')
}

export function formatLocalAuditSection(localAudit) {
  const lines = [`=== Unpushed Local Work Audit (last ${localAudit.windowHours}h) ===`]
  if (!localAudit.entries.length) {
    lines.push('No unpushed or ahead local feat/* or fix/* branches found.')
    return lines.join('\n')
  }
  const rows = localAudit.entries.map((e) => ({
    status: e.status.toUpperCase(),
    branch: e.branch,
    sha: e.shortSha,
    issues: e.issues.length ? e.issues.map((n) => `#${n}`).join(', ') : '(none)',
    state: e.pushState,
    note: e.note,
  }))
  const statusW = Math.max('STATUS'.length, ...rows.map((r) => r.status.length))
  const branchW = Math.max('BRANCH'.length, ...rows.map((r) => r.branch.length))
  const shaW = Math.max('SHA'.length, ...rows.map((r) => r.sha.length))
  const issueW = Math.max('ISSUES'.length, ...rows.map((r) => r.issues.length))
  const stateW = Math.max('PUSH STATE'.length, ...rows.map((r) => r.state.length))
  lines.push(
    `${'STATUS'.padEnd(statusW)}  ${'BRANCH'.padEnd(branchW)}  ${'SHA'.padEnd(shaW)}  ${'ISSUES'.padEnd(issueW)}  ${'PUSH STATE'.padEnd(stateW)}  NOTE`,
  )
  lines.push(
    `${'-'.repeat(statusW)}  ${'-'.repeat(branchW)}  ${'-'.repeat(shaW)}  ${'-'.repeat(issueW)}  ${'-'.repeat(stateW)}  ${'-'.repeat(30)}`,
  )
  for (const r of rows) {
    lines.push(
      `${r.status.padEnd(statusW)}  ${r.branch.padEnd(branchW)}  ${r.sha.padEnd(shaW)}  ${r.issues.padEnd(issueW)}  ${r.state.padEnd(stateW)}  ${r.note}`,
    )
  }
  return lines.join('\n')
}

function formatAssertionFailures(failures) {
  const lines = [
    `MANIFEST TREE ASSERTION GATE FAILED: ${failures.length} assertion(s) failed in --next.`,
    '',
  ]
  for (const f of failures) {
    lines.push(`- ${f.label}  ${f.file}: ${f.detail}`)
  }
  return lines.join('\n')
}

function deriveFeaturesFromRange(cwd, baseSha, prevSha, nextSha) {
  if (!baseSha) return []
  const commits = listMissingCommits(cwd, baseSha, nextSha)
  return commits.map((c) => ({
    issue: c.issues[0] ?? null,
    pr: null,
    branch: null,
    sha: c.sha,
    status: isAncestor(cwd, c.sha, prevSha) ? 'carried' : 'added',
  }))
}

export function checkPreviewNonRegression(options) {
  const cwd = options.repo ? resolve(options.repo) : process.cwd()
  const prevSha = resolveCommit(cwd, options.prev, '--prev')
  const nextSha = resolveCommit(cwd, options.next, '--next')
  const allowDrops = (options.allowDrops ?? []).map(parseAllowDrop)
  const manifest = options.manifest ? loadManifest(cwd, resolve(cwd, options.manifest), prevSha, nextSha) : null

  const missingCommits = listMissingCommits(cwd, nextSha, prevSha)
  const superseded = []
  const allowed = []
  const dropped = []
  const seenShas = new Set()

  const matchAllowDrop = (sha, issueSet) => {
    const lower = sha.toLowerCase()
    for (const drop of allowDrops) {
      if (drop.kind === 'sha' && lower.startsWith(drop.sha)) return drop
      if (drop.kind === 'issue' && issueSet.has(drop.issue)) return drop
    }
    return null
  }

  const matchSuperseded = (sha, subject, issueSet, metaBranch) => {
    if (!manifest) return null
    const lowerSha = sha.toLowerCase()
    for (const feature of manifest.activeFeatures) {
      if (feature.replaces && lowerSha.startsWith(feature.replaces)) return feature
    }
    for (const id of issueSet) {
      if (manifest.activeByIssue.has(id)) return manifest.activeByIssue.get(id)
      if (manifest.activeByPr.has(id)) return manifest.activeByPr.get(id)
    }
    if (metaBranch && manifest.activeByBranch.has(metaBranch.toLowerCase())) {
      return manifest.activeByBranch.get(metaBranch.toLowerCase())
    }
    const lowerSubject = (subject || '').toLowerCase()
    for (const [branchKey, feature] of manifest.activeByBranch.entries()) {
      if (lowerSubject.includes(branchKey)) return feature
    }
    return null
  }

  for (const commit of missingCommits) {
    seenShas.add(commit.sha)
    const meta = manifest?.prevMetaBySha.get(commit.sha) ?? null
    const issueSet = new Set(commit.issues)
    if (meta?.issue) issueSet.add(meta.issue)
    if (meta?.pr) issueSet.add(meta.pr)
    const issues = [...issueSet].sort((a, b) => a - b)

    const drop = matchAllowDrop(commit.sha, issueSet)
    if (drop) {
      allowed.push({ ...commit, issues, drop })
      continue
    }

    const replacement = matchSuperseded(commit.sha, commit.subject, issueSet, meta?.branch ?? null)
    if (replacement) {
      superseded.push({ ...commit, issues, replacement })
      continue
    }

    dropped.push({ ...commit, issues, branch: meta?.branch ?? null })
  }

  // Guard any previous-manifest feature whose tip was a merge commit (not returned by --no-merges).
  if (manifest?.prevOnlyFeatures.length) {
    for (const feature of manifest.prevOnlyFeatures) {
      if (seenShas.has(feature.sha)) continue
      const issueSet = new Set()
      if (feature.issue) issueSet.add(feature.issue)
      if (feature.pr) issueSet.add(feature.pr)
      const issues = [...issueSet].sort((a, b) => a - b)
      const drop = matchAllowDrop(feature.sha, issueSet)
      if (drop) {
        allowed.push({ sha: feature.sha, shortSha: feature.sha.slice(0, 9), subject: '', issues, drop })
        continue
      }
      const replacement = matchSuperseded(feature.sha, '', issueSet, feature.branch)
      if (replacement) {
        superseded.push({ sha: feature.sha, shortSha: feature.sha.slice(0, 9), subject: '', issues, replacement })
        continue
      }
      dropped.push({
        sha: feature.sha,
        shortSha: feature.sha.slice(0, 9),
        subject: feature.branch ? `[manifest feature ${feature.branch}]` : '[manifest feature]',
        issues,
        branch: feature.branch,
      })
    }
  }

  const localAudit = auditUnpushedLocalBranches(cwd, nextSha, manifest, {
    localWindowHours: options.localWindowHours,
    nowMs: options.nowMs,
  })
  const assertions = verifyManifestAssertions(cwd, nextSha, manifest)

  const prevShort = prevSha.slice(0, 9)
  const nextShort = nextSha.slice(0, 9)
  const errorSections = []

  if (dropped.length > 0) {
    errorSections.push(formatDroppedTable(dropped, prevShort, nextShort))
  }
  if (localAudit.unaccounted.length > 0) {
    errorSections.push(
      `UNPUSHED LOCAL WORK GATE FAILED: ${localAudit.unaccounted.length} active local feat/* or fix/* branch(es) from the last ${localAudit.windowHours}h are neither merged into ${nextShort} nor accounted for in manifest.held / manifest.ignoredLocal.`,
    )
  }
  if (assertions.failures.length > 0) {
    errorSections.push(formatAssertionFailures(assertions.failures))
  }

  if (errorSections.length > 0) {
    return {
      ok: false,
      prevSha,
      nextSha,
      missingCommits,
      superseded,
      allowed,
      dropped,
      localAudit,
      assertions,
      errorReport: errorSections.join('\n\n'),
    }
  }

  let writtenManifest = null
  if (options.writeManifest) {
    let baseSha = null
    if (options.base) {
      baseSha = resolveCommit(cwd, options.base, '--base')
    } else if (typeof manifest?.raw?.baseSha === 'string' && manifest.raw.baseSha.trim()) {
      baseSha = resolveCommit(cwd, manifest.raw.baseSha.trim(), 'manifest.baseSha')
    } else {
      try {
        baseSha = git(cwd, 'merge-base', prevSha, nextSha)
      } catch {
        baseSha = null
      }
    }

    const features = manifest?.activeFeatures.length
      ? manifest.activeFeatures.map((f) => {
        const row = { issue: f.issue, pr: f.pr, branch: f.branch, sha: f.sha, status: f.status }
        if (f.verifyFiles.length) row.verifyFiles = f.verifyFiles
        if (f.verifyPatterns.length) row.verifyPatterns = f.verifyPatterns
        return row
      })
      : deriveFeaturesFromRange(cwd, baseSha, prevSha, nextSha)

    const dedupDropped = []
    const seenDropKeys = new Set()
    for (const drop of allowDrops) {
      const key = `${drop.kind}:${drop.id}`
      if (seenDropKeys.has(key)) continue
      seenDropKeys.add(key)
      dedupDropped.push({ issue: drop.id, reason: drop.reason })
    }

    writtenManifest = {
      name: options.name ?? (typeof manifest?.raw?.name === 'string' ? manifest.raw.name : 'mira-live'),
      sha: nextSha,
      baseSha,
      builtAt: new Date().toISOString(),
      features,
      dropped: dedupDropped,
    }
    if (manifest?.raw?.held !== undefined) writtenManifest.held = manifest.raw.held
    if (manifest?.raw?.ignoredLocal !== undefined) writtenManifest.ignoredLocal = manifest.raw.ignoredLocal

    const outPath = resolve(cwd, options.writeManifest)
    mkdirSync(dirname(outPath), { recursive: true })
    writeFileSync(outPath, JSON.stringify(writtenManifest, null, 2) + '\n', 'utf8')
  }

  return {
    ok: true,
    prevSha,
    nextSha,
    missingCommits,
    superseded,
    allowed,
    dropped: [],
    localAudit,
    assertions,
    writtenManifest,
  }
}

function main(argv = process.argv.slice(2)) {
  const { values } = parseArgs({
    args: argv,
    options: {
      prev: { type: 'string' },
      next: { type: 'string' },
      manifest: { type: 'string' },
      'allow-drop': { type: 'string', multiple: true },
      'local-window-hours': { type: 'string' },
      'write-manifest': { type: 'string' },
      name: { type: 'string' },
      base: { type: 'string' },
      repo: { type: 'string' },
    },
  })

  if (!values.prev || !values.next) {
    throw Error(
      'Required: --prev <prev-ref> --next <next-ref> [--manifest <path>] [--allow-drop <issueOrSha>:<reason> ...] [--local-window-hours <hours>] [--write-manifest <path>]',
    )
  }

  const localWindowHours = values['local-window-hours'] !== undefined
    ? Number(values['local-window-hours'])
    : DEFAULT_LOCAL_WINDOW_HOURS

  const result = checkPreviewNonRegression({
    prev: values.prev,
    next: values.next,
    manifest: values.manifest,
    allowDrops: values['allow-drop'] ?? [],
    localWindowHours,
    writeManifest: values['write-manifest'],
    name: values.name,
    base: values.base,
    repo: values.repo,
  })

  for (const item of result.superseded) {
    const tag = item.issues.length ? item.issues.map((n) => `#${n}`).join(', ') : '(branch)'
    console.log(
      `SUPERSEDED    ${item.shortSha} -> ${item.replacement.sha.slice(0, 9)}  ${tag}  ${item.subject}`,
    )
  }
  for (const item of result.allowed) {
    const tag = item.issues.length ? item.issues.map((n) => `#${n}`).join(', ') : item.drop.id
    console.log(
      `ALLOWED DROP  ${item.shortSha}  ${tag}  reason: ${item.drop.reason}  (${item.subject})`,
    )
  }

  console.log(formatLocalAuditSection(result.localAudit))

  if (result.assertions.checked > 0 && result.assertions.failures.length === 0) {
    console.log(`MANIFEST ASSERTIONS PASS: ${result.assertions.checked} check(s) verified in ${result.nextSha.slice(0, 9)}`)
  }

  if (!result.ok) {
    console.error(result.errorReport)
    process.exitCode = 1
    return
  }

  console.log(
    `PREVIEW NON-REGRESSION PASS: ${result.prevSha.slice(0, 9)} -> ${result.nextSha.slice(0, 9)} `
      + `(missing: ${result.missingCommits.length}, superseded: ${result.superseded.length}, allowed-drops: ${result.allowed.length}, `
      + `local-audit: ${result.localAudit.entries.length}, assertions: ${result.assertions.checked})`,
  )
  if (values['write-manifest']) {
    console.log(`Wrote manifest: ${values['write-manifest']}`)
  }
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    main()
  } catch (err) {
    console.error(err instanceof Error ? err.message : String(err))
    process.exitCode = 1
  }
}
