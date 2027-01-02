#!/usr/bin/env node
/**
 * Mechanical non-regression gate and manifest writer for rolling `mira-live` previews.
 *
 * Ensures no commit or feature present in `<prev-ref>` silently disappears from `<next-ref>`.
 * Every non-merge commit in `<next-ref>..<prev-ref>` must be either:
 *   1. An ancestor of `<next-ref>` (carried forward cleanly),
 *   2. Superseded by a verified ancestor commit on the same issue/PR/branch in `--manifest`, or
 *   3. Explicitly acknowledged via `--allow-drop <issueOrSha>:<non-empty-reason>`.
 *
 * Usage:
 *   node tools/preview-nonregression.mjs --prev <prev-ref> --next <next-ref> \
 *     [--manifest <path>] [--allow-drop <issueOrSha>:<reason> ...] \
 *     [--write-manifest <path>] [--name <label>] [--base <base-ref>] [--repo <dir>]
 */
import { execFileSync } from 'node:child_process'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

function git(cwd, ...args) {
  return execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim()
}

export function resolveCommit(cwd, ref, label = ref) {
  if (!ref || typeof ref !== 'string') throw Error(`Missing commit reference for ${label}`)
  try {
    return git(cwd, 'rev-parse', '--verify', '--end-of-options', `${ref}^{commit}`)
  } catch {
    throw Error(`Unable to resolve Git commit for ${label}: ${ref}`)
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

export function extractIssueNumbers(text) {
  if (typeof text !== 'string' || !text) return []
  const seen = new Set()
  for (const match of text.matchAll(/#([1-9]\d*)\b/g)) {
    const id = Number(match[1])
    if (Number.isSafeInteger(id)) seen.add(id)
  }
  return [...seen].sort((a, b) => a - b)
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

    const normalized = { issue, pr, branch, sha: resolvedSha, status, replaces }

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

  return {
    raw,
    isPrevManifest,
    activeFeatures,
    activeByIssue,
    activeByPr,
    activeByBranch,
    prevMetaBySha,
    prevOnlyFeatures,
  }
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

  // Also guard any previous-manifest feature whose tip was a merge commit (not returned by --no-merges).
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

  const prevShort = prevSha.slice(0, 9)
  const nextShort = nextSha.slice(0, 9)

  if (dropped.length > 0) {
    return {
      ok: false,
      prevSha,
      nextSha,
      missingCommits,
      superseded,
      allowed,
      dropped,
      errorReport: formatDroppedTable(dropped, prevShort, nextShort),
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
      ? manifest.activeFeatures.map(({ issue, pr, branch, sha, status }) => ({ issue, pr, branch, sha, status }))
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
      'write-manifest': { type: 'string' },
      name: { type: 'string' },
      base: { type: 'string' },
      repo: { type: 'string' },
    },
  })

  if (!values.prev || !values.next) {
    throw Error(
      'Required: --prev <prev-ref> --next <next-ref> [--manifest <path>] [--allow-drop <issueOrSha>:<reason> ...] [--write-manifest <path>]',
    )
  }

  const result = checkPreviewNonRegression({
    prev: values.prev,
    next: values.next,
    manifest: values.manifest,
    allowDrops: values['allow-drop'] ?? [],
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

  if (!result.ok) {
    console.error(result.errorReport)
    process.exitCode = 1
    return
  }

  console.log(
    `PREVIEW NON-REGRESSION PASS: ${result.prevSha.slice(0, 9)} -> ${result.nextSha.slice(0, 9)} `
      + `(missing: ${result.missingCommits.length}, superseded: ${result.superseded.length}, allowed-drops: ${result.allowed.length})`,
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
