import assert from 'node:assert/strict'
import { execFileSync } from 'node:child_process'
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import test from 'node:test'
import { fileURLToPath } from 'node:url'
import { runABBA, temporalError } from './bench-abba.mjs'

test('sequential ABBA cancels linear drift and preserves paired tail changes', async () => {
  const order = []
  const result = await runABBA(async (variant, block, position) => {
    await Promise.resolve()
    order.push(variant)
    const extra = [2, 12, 1][block]
    const samplesMs = Array.from({ length: 100 }, (_, i) =>
      10 + position + (variant === 'B' ? extra * (i >= 98 ? 3 : i >= 94 ? 2 : 1) : 0))
    return { samplesMs: samplesMs.reverse(), conditions: { msaa: 4 } }
  }, 3)
  assert.equal(order.join(''), 'ABBAABBAABBA')
  assert.equal(result.pairs[0].median.aMs, 11.5)
  assert.equal(result.pairs[1].p99.deltaMs, 36)
  assert.equal(result.summary.median.deltaMs, 2)
  assert.equal(result.summary.p95.deltaMs, 4)
  assert.equal(result.summary.p99.deltaMs, 6)
  assert.equal(result.summary.p99.deltaPercent, 600 / 11.5)
})

test('rejects incomplete, invalid and incomparable samples', async () => {
  await assert.rejects(runABBA(() => {}, 0), /block count/)
  for (const samplesMs of [[], [0], [-1], [Infinity], [NaN]]) {
    await assert.rejects(runABBA(() => ({ samplesMs })), /samplesMs/)
  }
  await assert.rejects(runABBA(() => ({ valid: false })), /Invalid run/)
  await assert.rejects(runABBA(v => ({ samplesMs: v === 'A' ? [1] : [1, 2] })), /Mismatched/)
  await assert.rejects(runABBA(v => ({ samplesMs: [1], conditions: { width: v === 'A' ? 800 : 900 } })), /Mismatched/)
})

test('CLI executes the probe and prints a machine-readable report', () => {
  const root = mkdtempSync(join(tmpdir(), 'mira-abba-'))
  try {
    const file = join(root, 'probe.mjs')
    writeFileSync(file, 'export default v => ({ samplesMs: v === "A" ? [4, 6] : [2, 4] })')
    const cli = fileURLToPath(new URL('./bench-abba.mjs', import.meta.url))
    const output = execFileSync(process.execPath, [cli, file, '2'], { encoding: 'utf8' })
    const report = JSON.parse(output)
    assert.equal(report.pairs.length, 2)
    assert.deepEqual(report.summary.median, { deltaMs: -2, deltaPercent: -40 })
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('expected camera motion and lamp changes do not count as flicker', () => {
  const motion = [
    { actual: [1, 2], reference: [0, 2] },
    { actual: [7, 0], reference: [6, 0] },
  ]
  assert.deepEqual(temporalError(motion), { meanError: 0.5, flicker: 0 })
  motion[1].actual = [5, 0]
  assert.deepEqual(temporalError(motion), { meanError: 0.5, flicker: 1 })
  assert.throws(() => temporalError([]), /two/)
  motion[1].actual = [NaN, 0]
  assert.throws(() => temporalError(motion), /luminance/)
  motion[1].actual = [1]
  assert.throws(() => temporalError(motion), /sizes/)
})
