// Bug this catches: a cloud total built from passes that were not all drawn in the same frames, or a pass
// table that silently drops the cloud line, would misreport what the clouds cost.
import { test } from 'node:test'
import assert from 'node:assert/strict'
import { isCloudPass, summarisePasses } from './pass-gpu-time.mjs'

test('names the cloud passes by the names the game gives them', () => {
  assert.ok(isCloudPass('Cloud radiance and opacity'))
  assert.ok(isCloudPass('Cloud temporal resolve'))
  assert.ok(!isCloudPass('TAAU.resolve'))
  assert.ok(!isCloudPass('frame span'))
})

test('sums the cloud passes frame by frame and orders passes slowest first', () => {
  const summary = summarisePasses({
    'frame span': [9, 10, 11],
    'Cloud radiance and opacity': [2, 3, 4],
    'Cloud temporal resolve': [0.5, 0.5], // one frame short: only the two shared frames are summed
    'TAAU.resolve': [1, 1, 1],
  })
  assert.deepEqual(summary.cloudPasses, ['Cloud radiance and opacity', 'Cloud temporal resolve'])
  assert.equal(summary.cloudP50, 2.5)
  assert.deepEqual(summary.rows.map((r) => r.name), ['frame span', 'Cloud radiance and opacity', 'TAAU.resolve', 'Cloud temporal resolve'])
})

test('reports nothing where the backend has no pass timer', () => {
  assert.equal(summarisePasses(null), null)
  assert.equal(summarisePasses({ 'frame span': [5] }).cloudP50, null)
})
