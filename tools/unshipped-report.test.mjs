// The unshipped-work report's state of a branch (AGENTS.md, "Nothing built is left unshipped in silence").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { compareBetaVersion, isBetaLedgerRef, issueOf, parseLatestBetaRow, pickLatestLiveBeta, stateOf } from './unshipped-report.mjs'

const open = (...labels) => ({ state: 'OPEN', labels })
const closed = (...labels) => ({ state: 'CLOSED', labels })

// Bug: a closed issue that kept a state label hid an unmerged branch (#284 with needs-owner, issue 635).
test('a closed issue never accounts for a branch, whatever labels it kept', () => {
  assert.deepEqual(stateOf(284, closed('needs-owner'), null), { state: 'ISSUE CLOSED, BRANCH UNMERGED', tracked: false })
  assert.equal(stateOf(20, open('built-unshipped'), null).tracked, true)
  assert.equal(stateOf(20, open('graphics'), null).state, 'OPEN, NO STATE LABEL')
})

// Bug: since betas ship from release branches, work in the live beta showed as untracked or unshipped.
test('a branch in the live beta is accounted for, and a stale built-unshipped issue is flagged', () => {
  assert.deepEqual(stateOf(646, open('graphics'), 'v26.12.1204'), { state: 'ON BETA v26.12.1204', tracked: true })
  assert.equal(stateOf(613, open('built-unshipped'), 'v26.12.1204').state, 'ON BETA v26.12.1204, ISSUE SAYS BUILT-UNSHIPPED')
  assert.equal(stateOf(632, open('ready-to-merge'), 'v26.12.1204').state, 'ON BETA v26.12.1204')
  assert.equal(stateOf(null, null, 'v26.12.1204').tracked, true)
})

// Bug: branches named without a number showed as untracked though their issues are labelled.
test('a branch named without a number finds its issue in the map; numbered names still parse', () => {
  assert.equal(issueOf('origin/fix/canvas-dvh'), 19)
  assert.equal(issueOf('origin/pico/spherical-atmo-284'), 151)
  assert.equal(issueOf('origin/fix/642-omega-steep-drive'), 642)
  assert.equal(issueOf('origin/pico/brake-steer-550'), 550)
  assert.equal(issueOf('origin/perf/wave-819'), null)
  assert.equal(issueOf('origin/fix/water-unified-air'), 631)
  assert.equal(issueOf('origin/some/unnamed-branch'), null)
})

// Bug: single-digit issue branches (like fix/4-buggy-real-ground-stability) showed NO ISSUE IN NAME,
// while trailing single-digit part suffixes (like fix/foo-part-2) must not false-match an issue.
test('single-digit leading issue numbers parse cleanly without false-matching trailing part numbers', () => {
  assert.equal(issueOf('origin/fix/4-buggy-real-ground-stability'), 4)
  assert.equal(issueOf('origin/fix/6-straight-line-bump'), 6)
  assert.equal(issueOf('origin/fix/foo-part-2'), null)
  assert.equal(issueOf('origin/fix/0-not-an-issue'), null)
})

// Bug: unshipped-report only read legacy `*-ledger` refs (stuck at beta-3463 / v26.12.1800) and
// ignored newer `origin/release/beta-*` branches (v26.12.2000), dumping hundreds of shipped branches.
test('live beta resolution picks the newest origin/release/beta-* ledger over stale trunk and legacy -ledger refs', () => {
  assert.equal(isBetaLedgerRef('origin/release/beta-3471'), true)
  assert.equal(isBetaLedgerRef('origin/release/beta-3463-ledger'), true)
  assert.equal(isBetaLedgerRef('release/beta-3471'), true)
  assert.equal(isBetaLedgerRef('origin/release/notes'), false)

  assert.ok(compareBetaVersion('v26.12.2000', 'v26.12.1904') > 0)
  assert.ok(compareBetaVersion('v26.12.1904', 'v26.12.1800') > 0)

  const staleTrunk = [
    'v26.12.1314\tm-beta-train-v26.12.1314\tcd8ba35dc\t2026-12-13 21:13 PST',
    'v26.12.1315\tm-beta-train-v26.12.1315\t3e7069616\t2026-12-13 22:43 PST',
  ].join('\n')
  const legacyLedger = [
    'v26.12.1601\tm-beta-train-v26.12.1601\tb9a08913a\t2026-12-16 03:53 PST',
    'v26.12.1800\tm-beta-train-v26.12.1800-r2\t08827a5a0\t2026-12-18 08:09 PST',
  ].join('\n')
  const modernBeta = [
    'v26.12.1904\tm-beta-train-v26.12.1904\t50a7fe5f7\t2026-12-19 23:24 PST',
    'v26.12.2000\tm-beta-train-v26.12.2000\t439f3ffe5\t2026-12-20 03:14 PST',
  ].join('\n')

  assert.deepEqual(parseLatestBetaRow(modernBeta), {
    version: 'v26.12.2000',
    tag: 'm-beta-train-v26.12.2000',
    commit: '439f3ffe5',
    date: '2026-12-20 03:14 PST',
  })

  const picked = pickLatestLiveBeta([
    { ref: 'origin/main', tsv: staleTrunk, committerDate: '2026-12-13T22:43:00Z' },
    { ref: 'origin/release/beta-3463-ledger', tsv: legacyLedger, committerDate: '2026-12-18T16:10:00Z' },
    { ref: 'release/beta-3471', tsv: modernBeta, committerDate: '2026-12-20T11:15:00Z' },
    { ref: 'origin/release/beta-3471', tsv: modernBeta, committerDate: '2026-12-20T11:14:00Z' },
  ])
  assert.deepEqual(picked, {
    version: 'v26.12.2000',
    commit: '439f3ffe5',
    ref: 'origin/release/beta-3471',
    ledger: 'origin/release/beta-3471',
  })
})
