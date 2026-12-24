// Bugs this catches: a settings string that is silently dropped or mis-typed makes arm B the same as arm A
// and the run reports "no cost"; a difference taken across rounds instead of inside one reads machine drift
// as the change; a single round reported as a finding.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { comparePasses, parseArgs, parseSettings } from './pass-cost-pair.mjs'

test('reads settings as typed values and refuses a part it cannot read', () => {
  assert.deepEqual(parseSettings('sky.paintedDeck=2, post.clouds=false,weather.kind=storm,weather.cloudCoverage=0.85'),
    { 'sky.paintedDeck': 2, 'post.clouds': false, 'weather.kind': 'storm', 'weather.cloudCoverage': 0.85 })
  assert.deepEqual(parseSettings(''), {})
  assert.throws(() => parseSettings('sky.paintedDeck'))
})

test('gives each arm the shared settings and its own, and refuses settings for an arm that is not there', () => {
  const options = parseArgs(['--arm', 'A=/a', '--arm', 'B=/b', '--set', 'sun.timeOfDay=17.5', '--set-B', 'sky.paintedDeck=1', '--levels', '0,2', '--covers', '0.15,0.85'])
  assert.deepEqual(options.arms, [{ name: 'A', dir: '/a', params: { 'sun.timeOfDay': 17.5 } }, { name: 'B', dir: '/b', params: { 'sun.timeOfDay': 17.5, 'sky.paintedDeck': 1 } }])
  assert.deepEqual([options.levels, options.covers], [[0, 2], [0.15, 0.85]])
  assert.throws(() => parseArgs(['--arm', 'A=/a', '--set-C', 'x.y=1']))
  assert.throws(() => parseArgs(['--arm', 'A=/a', '--bogus', '1']))
})

test('compares inside a round, and a difference holds only with three rounds of one sign', () => {
  const run = (round, arm, march) => ({ round, arm, cover: 0.85, levels: { 3: { name: 'High', passes: { 'Cloud march': march } } } })
  // The machine slows by 1 ms a round; B is 0.2 ms dearer inside every round.
  const drifting = [run(0, 'A', 1), run(0, 'B', 1.2), run(1, 'B', 2.2), run(1, 'A', 2), run(2, 'A', 3), run(2, 'B', 3.2)]
  const b = comparePasses(drifting, ['A', 'B']).find((l) => l.arm === 'B')
  assert.ok(Math.abs(b.delta - 0.2) < 1e-9 && Math.abs(b.deltaLow - 0.2) < 1e-9 && Math.abs(b.deltaHigh - 0.2) < 1e-9)
  assert.equal(b.holds, true)
  assert.equal(comparePasses(drifting.slice(0, 4), ['A', 'B']).find((l) => l.arm === 'B').holds, false)
  const mixed = [run(0, 'A', 1), run(0, 'B', 1.2), run(1, 'A', 1), run(1, 'B', 0.9), run(2, 'A', 1), run(2, 'B', 1.1)]
  assert.equal(comparePasses(mixed, ['A', 'B']).find((l) => l.arm === 'B').holds, false)
})
