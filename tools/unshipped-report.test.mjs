// The unshipped-work report's state of a branch (AGENTS.md, "Nothing built is left unshipped in silence").
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { issueOf, stateOf } from './unshipped-report.mjs'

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
