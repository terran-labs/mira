#!/usr/bin/env node
// Lists every remote branch with commits that are not on origin/main, beside the state of the
// GitHub issue its name points at, so built work cannot sit unshipped without anyone tracking it
// (AGENTS.md, "Nothing built is left unshipped in silence"). Read-only: it fetches nothing,
// changes nothing and posts nothing. Run `git fetch origin --prune` first for a current answer.
//
//   node tools/unshipped-report.mjs            every unmerged work branch
//   node tools/unshipped-report.mjs --untracked only the ones no label accounts for
//   node tools/unshipped-report.mjs --json     machine-readable
//
// A branch is accounted for when its issue is open and carries one of TRACKED_LABELS, or when it is
// already in the live beta: since v26.12.1200 every beta ships from a release branch and main moves
// only at a production promote, so "in the beta, not on main" is a real state (shown ON BETA vX).
// Branches whose issue is closed, missing, or unlabelled are the ones a coordinator must resolve.
import { execFileSync } from 'node:child_process'
import { pathToFileURL } from 'node:url'

const TRACKED_LABELS = ['ready-to-merge', 'built-unshipped', 'needs-owner', 'later']
// Lanes that are never meant to merge to main as they stand: filming overlays, release pins and
// ledgers, throwaway studies and experiments. Listed with --all.
// issue-media holds images that closed issues embed by raw URL: it never merges and must not be
// deleted.
const NOT_FOR_MAIN = /^origin\/(?:(?:cinema|film|release|study|exp|probe)\/|issue-media$)/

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
 * `issue` is { state, labels: [name] } or null; `beta` is the live beta's version or null.
 */
export function stateOf(number, issue, beta, issuesKnown = true) {
  const labels = issue ? issue.labels : []
  const tracked = issue && issue.state === 'OPEN' ? labels.filter((l) => TRACKED_LABELS.includes(l)) : []
  if (beta) {
    // In the beta, the issue should say it was accepted: only built-unshipped means it has not caught up.
    const stale = tracked.length > 0 && !tracked.includes('ready-to-merge') && !tracked.includes('needs-owner')
    return { state: `ON BETA ${beta}${stale ? ', ISSUE SAYS BUILT-UNSHIPPED' : ''}`, tracked: true }
  }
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

if (import.meta.url === pathToFileURL(process.argv[1] ?? '').href) main()

function main() {
const args = new Set(process.argv.slice(2))
const run = (cmd, argv) => execFileSync(cmd, argv, { encoding: 'utf8', maxBuffer: 64 << 20 })

const refs = run('git', [
  'for-each-ref', '--no-merged=origin/main',
  '--format=%(refname:short)\t%(objectname:short)\t%(committerdate:short)\t%(subject)',
  'refs/remotes/origin',
]).trim().split('\n').filter(Boolean).map((line) => {
  const [branch, tip, date, subject] = line.split('\t')
  return { branch, tip, date, subject }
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

// The live beta: the newest row of release-notes/betas.tsv on the newest release ledger branch.
let liveBeta = null
try {
  const ledgers = run('git', ['for-each-ref', '--sort=-committerdate', '--format=%(refname:short)', 'refs/remotes/origin/release']).trim().split('\n').filter((b) => b.endsWith('-ledger'))
  if (ledgers.length) {
    const last = run('git', ['show', `${ledgers[0]}:release-notes/betas.tsv`]).trim().split('\n').pop().split('\t')
    liveBeta = { version: last[0], commit: last[2], ledger: ledgers[0] }
  }
} catch { liveBeta = null }
/** In the live beta: its tip is an ancestor of the beta's commit, or every commit is there by patch. */
function inBeta(tip) {
  if (!liveBeta) return false
  try { run('git', ['merge-base', '--is-ancestor', tip, liveBeta.commit]); return true } catch {}
  try { return !run('git', ['cherry', liveBeta.commit, tip]).split('\n').some((l) => l.startsWith('+')) } catch { return false }
}

const rows = refs.map((r) => {
  const number = issueOf(r.branch)
  const issue = number === null ? null : issues.get(number) ?? null
  const ahead = Number(run('git', ['rev-list', '--count', `origin/main..${r.branch}`]).trim())
  const labels = issue ? issue.labels.map((l) => l.name) : []
  const beta = inBeta(r.tip) ? liveBeta.version : null
  const { state, tracked } = stateOf(number, issue ? { state: issue.state, labels } : null, beta, issues.size > 0)
  return { ...r, ahead, issue: number, title: issue?.title ?? '', labels, beta, state, tracked }
}).sort((a, b) => Number(a.tracked) - Number(b.tracked) || b.date.localeCompare(a.date))

const shown = args.has('--untracked') ? rows.filter((r) => !r.tracked) : rows
if (args.has('--json')) {
  console.log(JSON.stringify(shown, null, 2))
} else {
  for (const r of shown) {
    const issue = r.issue === null ? '-' : `#${r.issue}`
    console.log(`${r.date}  ${r.tip}  +${String(r.ahead).padEnd(3)} ${issue.padEnd(5)} ${r.state.padEnd(46)} ${r.branch.replace(/^origin\//, '')}`)
  }
  const untracked = rows.filter((r) => !r.tracked).length
  const onBeta = rows.filter((r) => r.beta).length
  console.log(`\n${rows.length} unmerged work branches; ${onBeta} in the live beta ${liveBeta ? `${liveBeta.version} (${liveBeta.ledger.replace(/^origin\//, '')})` : '(none found)'}; ${untracked} not accounted for by the beta or a state label (${TRACKED_LABELS.join(', ')}) on an open issue.`)
}
}
