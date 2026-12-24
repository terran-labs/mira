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
//   node tools/unshipped-report.mjs --check    exit 1 when a branch ahead of the trunk is unaccounted for
//   node tools/unshipped-report.mjs --shipped  name and full sha of every shipped branch still on the remote
//
// The yardstick is the trunk (the newest release branch) and the live beta, never main: main moves
// only at a production promote, so against main every branch shipped since then looks unshipped
// (1,114 "unmerged" on 23 December 2026 were 98 unshipped). The summary prints main's distance on
// its own line. A shipped branch is one whose tip is an ancestor of the live beta; those are done
// and are listed for deletion by tools/prune-shipped-branches.mjs.
//
// A branch is accounted for when its issue is open and carries one of TRACKED_LABELS, or when it is
// already in the live beta: since v26.12.1200 every beta ships from a release branch and main moves
// only at a production promote, so "in the beta, not on main" is a real state (shown ON BETA vX).
// Work merged to a release branch whose beta has not shipped is accounted for too, but shown as
// ON release/beta-N, NOT LIVE YET: that branch carries the previous beta's record until it ships.
// Branches whose issue is closed, missing, or unlabelled are the ones a coordinator must resolve.
import { execFileSync } from 'node:child_process'
import { realpathSync } from 'node:fs'
import { pathToFileURL } from 'node:url'

const TRACKED_LABELS = ['ready-to-merge', 'built-unshipped', 'needs-owner', 'later']
// Lanes that are never meant to merge to main as they stand: filming overlays, release pins and
// ledgers, throwaway studies and experiments. Listed with --all.
// issue-media holds images that closed issues embed by raw URL: it never merges and must not be
// deleted.
const NOT_FOR_MAIN = /^origin\/(?:(?:cinema|film|release|study|exp|probe)\/|issue-media$)/
const BETA_LEDGER_REF = /^(?:origin\/)?release\/beta-(\d+)(?:-ledger)?$/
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
    const stale = tracked.length > 0 && !tracked.includes('ready-to-merge') && !tracked.includes('needs-owner')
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
 * The issue a branch names: NAME_ISSUES, else a leading 1-to-4-digit issue number directly after
 * the lane prefix (e.g. `fix/4-buggy-real-ground-stability`), else the first standalone 2-to-4-digit
 * run in its path (so trailing part numbers like `fix/foo-part-2` do not false-match `#2`).
 */
export function issueOf(branch) {
  const name = branch.replace(/^origin\//, '')
  if (name in NAME_ISSUES) return NAME_ISSUES[name]
  // perf/wave-819 and perf/gpu-wave-52 carry performance wave numbers, not issue numbers.
  if (/^perf\/(gpu-)?wave-/.test(name)) return null
  const leading = name.match(/^[^/]+\/([1-9]\d{0,3})(?=$|[/\-_])/)
  if (leading) return Number(leading[1])
  const match = name.match(/(?:^|[/\-_])(\d{2,4})(?=$|[/\-_])/)
  return match ? Number(match[1]) : null
}

/** True for lanes that never merge to main as they stand (film, release pins, studies, issue media). */
export function isLaneRef(branch) {
  return NOT_FOR_MAIN.test(branch.startsWith('origin/') ? branch : `origin/${branch}`)
}

/**
 * Issues with more than `limit` branches ahead of the trunk, largest first: `[{ issue, count }]`.
 * A pile is where work gets lost (issue 863 had 19 unshipped branches on 23 December 2026 and the
 * only place they met was a preview branch). Pure, for the test.
 */
export function piles(rows, limit = 3) {
  const counts = new Map()
  for (const r of rows) {
    if (r.beta || r.next || r.issue === null) continue
    counts.set(r.issue, (counts.get(r.issue) ?? 0) + 1)
  }
  return [...counts].filter(([, count]) => count > limit).map(([issue, count]) => ({ issue, count }))
    .sort((a, b) => b.count - a.count || a.issue - b.issue)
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
  '--format=%(refname:short)\t%(objectname:short)\t%(committerdate:short)\t%(objectname)\t%(subject)',
  'refs/remotes/origin',
]).trim().split('\n').filter(Boolean).map((line) => {
  const [branch, tip, date, sha, subject] = line.split('\t')
  return { branch, tip, date, sha, subject }
}).filter((r) => r.branch !== 'origin/HEAD' && (args.has('--all') || !NOT_FOR_MAIN.test(r.branch)))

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
const baseRef = releaseRef ?? liveTarget ?? 'origin/main'

/** A test for "target already has this branch": its tip is an ancestor, or every commit is there by patch. */
function holds(target) {
  if (!target) return () => false
  const merged = new Set()
  try {
    for (const ref of run('git', ['for-each-ref', '--merged', target, '--format=%(refname:short)', 'refs/remotes/origin']).trim().split('\n')) merged.add(ref)
  } catch { /* fall through to the patch check */ }
  // 'ancestor' is proof that deleting the branch loses nothing; 'patch' (same changes, other
  // commits) accounts for the work but is never grounds to delete.
  return ({ branch, tip }) => {
    if (merged.has(branch)) return 'ancestor'
    try { return run('git', ['cherry', target, tip]).split('\n').some((l) => l.startsWith('+')) ? null : 'patch' } catch { return null }
  }
}
const isLive = holds(liveTarget)
const isOnRelease = holds(releaseRef)

const rows = refs.map((r) => {
  const number = issueOf(r.branch)
  const issue = number === null ? null : issues.get(number) ?? null
  const labels = issue ? issue.labels.map((l) => l.name) : []
  const live = isLive(r)
  const beta = live ? liveBeta.version : null
  const next = !beta && isOnRelease(r) ? releaseRef.replace(/^origin\//, '') : null
  // Shipped and finished with: the tip itself is in the live beta, and it is a work branch.
  const shipped = live === 'ancestor' && !NOT_FOR_MAIN.test(r.branch) && r.branch !== 'origin/main'
  const ahead = beta || next ? 0 : Number(run('git', ['rev-list', '--count', `${baseRef}..${r.branch}`]).trim())
  const { state, tracked } = stateOf(number, issue ? { state: issue.state, labels } : null, beta, issues.size > 0, next)
  return { ...r, ahead, issue: number, title: issue?.title ?? '', labels, beta, next, shipped, state, tracked }
}).sort((a, b) => Number(a.tracked) - Number(b.tracked) || b.date.localeCompare(a.date))

// Default view omits branches already cleanly in the live beta (still surfacing stale
// `ISSUE SAYS BUILT-UNSHIPPED` flags) so genuinely unshipped work is immediately visible.
const isCleanOnBeta = (r) => Boolean(r.beta) && r.state === `ON BETA ${r.beta}`
const shown = args.has('--untracked')
  ? rows.filter((r) => !r.tracked)
  : args.has('--all')
    ? rows
    : rows.filter((r) => !isCleanOnBeta(r))
// Ahead of the trunk: in neither the live beta nor the release branch. This is the unshipped set.
const aheadRows = rows.filter((r) => !r.beta && !r.next)
// Branches that join other branches for a look (a preview, a scratch stack) are not a home for
// work: say what each one holds, and whether it has commits found on no other branch.
const COLLECTOR = /^origin\/(?:preview|scratch|tmp|integration)\//
const collectors = aheadRows.filter((r) => COLLECTOR.test(r.branch)).map((r) => {
  const inside = new Set(run('git', ['for-each-ref', '--merged', r.sha, '--format=%(refname:short)', 'refs/remotes/origin']).trim().split('\n'))
  const holds = aheadRows.filter((o) => o.branch !== r.branch && inside.has(o.branch) && !COLLECTOR.test(o.branch)).map((o) => o.branch.replace(/^origin\//, ''))
  const others = aheadRows.filter((o) => o.branch !== r.branch && !COLLECTOR.test(o.branch)).map((o) => o.sha)
  const own = Number(run('git', ['rev-list', '--count', '--no-merges', r.sha, '--not', baseRef, ...others]).trim())
  return { branch: r.branch.replace(/^origin\//, ''), holds, own }
})
// The sweep fails on these only: a branch ahead of the trunk with no issue or no state. Shipped
// branches still on the remote are counted, never failed on, or the sweep would be red every day.
// A collector with no commits of its own is a view of other branches, and they are checked themselves.
const views = new Set(collectors.filter((c) => !c.own).map((c) => `origin/${c.branch}`))
const unaccounted = aheadRows.filter((r) => !r.tracked && !views.has(r.branch))
const shippedRows = rows.filter((r) => r.shipped)

if (args.has('--shipped')) {
  for (const r of shippedRows) console.log(`${r.branch.replace(/^origin\//, '')}\t${r.sha}`)
} else if (args.has('--json')) {
  console.log(JSON.stringify(shown, null, 2))
} else {
  for (const r of shown) {
    const issue = r.issue === null ? '-' : `#${r.issue}`
    console.log(`${r.date}  ${r.tip}  +${String(r.ahead).padEnd(3)} ${issue.padEnd(5)} ${r.state.padEnd(46)} ${r.branch.replace(/^origin\//, '')}`)
  }
  const untracked = rows.filter((r) => !r.tracked).length
  const onBeta = rows.filter((r) => r.beta).length
  const onNext = rows.filter((r) => r.next).length
  const aheadOfBeta = rows.length - onBeta - onNext
  const hiddenBeta = !args.has('--all') && !args.has('--untracked') ? rows.filter(isCleanOnBeta).length : 0
  console.log(`\n${rows.length} unmerged from origin/main; ${onBeta} in the live beta ${liveBeta ? `${liveBeta.version} (${liveBeta.ref.replace(/^origin\//, '')})` : '(none found)'}${hiddenBeta ? ` (${hiddenBeta} cleanly on beta hidden; pass --all to list)` : ''};${onNext ? ` ${onNext} merged to ${releaseRef.replace(/^origin\//, '')}, not live yet;` : ''} ${aheadOfBeta} on neither; ${untracked} not accounted for by the beta or a state label (${TRACKED_LABELS.join(', ')}) on an open issue.`)
  if (baseRef !== 'origin/main') {
    const behind = run('git', ['rev-list', '--count', `origin/main..${baseRef}`]).trim()
    console.log(`origin/main is ${behind} commits behind ${baseRef.replace(/^origin\//, '')}: it moves only at a production promote, so nothing here is measured against it.`)
  }
  console.log(`${shippedRows.length} shipped branches are still on the remote (tips in the live beta): node tools/prune-shipped-branches.mjs lists them.`)
  const heaps = piles(rows)
  if (heaps.length) console.log(`Issues with more than 3 branches ahead of the trunk, which need one collector branch each: ${heaps.map((p) => `#${p.issue} (${p.count})`).join(', ')}`)
  for (const c of collectors) {
    if (!c.holds.length && !c.own) continue
    console.log(`${c.branch} is not a home for work: it joins ${c.holds.length} unshipped branch${c.holds.length === 1 ? '' : 'es'}${c.holds.length ? ` (${c.holds.join(', ')})` : ''}${c.own ? ` and holds ${c.own} commit${c.own === 1 ? '' : 's'} found on no other branch` : ''}.`)
  }
}
if (args.has('--check') && unaccounted.length) {
  console.error(`unshipped-report: FAILED, ${unaccounted.length} branch${unaccounted.length === 1 ? '' : 'es'} ahead of the trunk with no issue number or no state label: ${unaccounted.map((r) => r.branch.replace(/^origin\//, '')).join(', ')}`)
  process.exit(1)
}
}
