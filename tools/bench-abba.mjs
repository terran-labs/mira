#!/usr/bin/env node
/**
 * node tools/bench-abba.mjs ./probe.mjs [blocks]
 * The module's default export is an async function (variant, block, position).
 * Return { samplesMs: [...], conditions: { scene, width, height, ... } } after
 * warmup. Keep only shared settings in conditions. Indices start at zero.
 */
import { isDeepStrictEqual } from 'node:util'
import { pathToFileURL } from 'node:url'

function median(sorted) {
  const mid = Math.floor(sorted.length / 2)
  return sorted.length % 2 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2
}

function timings(samplesMs) {
  if (!Array.isArray(samplesMs) || !samplesMs.length) throw new Error('Expected a nonempty samplesMs array')
  for (const ms of samplesMs) {
    if (!Number.isFinite(ms) || ms <= 0) throw new Error('Invalid frame time in samplesMs')
  }
  const sorted = [...samplesMs].sort((a, b) => a - b)
  const rank = fraction => sorted[Math.ceil(sorted.length * fraction) - 1]
  return { median: median(sorted), p95: rank(0.95), p99: rank(0.99) }
}

function comparison(aMs, bMs) {
  const deltaMs = bMs - aMs
  return { aMs, bMs, deltaMs, deltaPercent: 100 * deltaMs / aMs }
}

/**
 * Sequential ABBA gives both variants the same mean position in each block,
 * cancelling linear drift. Average per-run quantiles within a block, then
 * take the median of paired changes across blocks. Positive means B is slower.
 */
export async function runABBA(probe, blocks = 1) {
  if (!Number.isSafeInteger(blocks) || blocks < 1) throw new RangeError('Expected a positive block count')
  const pairs = []
  let conditions, frames
  for (let block = 0; block < blocks; block++) {
    const runs = []
    for (const [position, variant] of ['A', 'B', 'B', 'A'].entries()) {
      const run = await probe(variant, block, position)
      if (run.valid === false) throw new Error(`Invalid run in block ${block}, position ${position}`)
      const stats = timings(run.samplesMs)
      if (frames === undefined) {
        frames = run.samplesMs.length
        conditions = structuredClone(run.conditions)
      }
      if (run.samplesMs.length !== frames || !isDeepStrictEqual(run.conditions, conditions)) {
        throw new Error(`Mismatched frame count or conditions in block ${block}, position ${position}`)
      }
      runs.push(stats)
    }
    const [a1, b1, b2, a2] = runs
    const pair = {}
    for (const key of Object.keys(a1)) {
      pair[key] = comparison((a1[key] + a2[key]) / 2, (b1[key] + b2[key]) / 2)
    }
    pairs.push(pair)
  }
  const summary = {}
  for (const key of Object.keys(pairs[0])) {
    summary[key] = {
      deltaMs: median(pairs.map(pair => pair[key].deltaMs).sort((a, b) => a - b)),
      deltaPercent: median(pairs.map(pair => pair[key].deltaPercent).sort((a, b) => a - b)),
    }
  }
  return { framesPerRun: frames, conditions, pairs, summary }
}

/**
 * Feed one dolly, turn or lamp toggle at a time. Each frame has equal-length
 * luminance arrays (actual and reference) at the same pose and light state.
 * Subtract expected motion before measuring frame-to-frame residual change.
 * A constant bias has error but no flicker.
 */
export function temporalError(frames) {
  const pixels = frames[0]?.actual?.length
  if (!pixels || frames.length < 2) throw new Error('Expected at least two nonempty frames')
  const previous = new Float64Array(pixels)
  let error = 0, change = 0
  for (const [index, { actual, reference }] of frames.entries()) {
    if (actual.length !== pixels || reference.length !== pixels) throw new Error('Mismatched frame sizes')
    for (let i = 0; i < pixels; i++) {
      if (!Number.isFinite(actual[i]) || !Number.isFinite(reference[i])) throw new Error('Invalid luminance')
      const residual = actual[i] - reference[i]
      error += Math.abs(residual)
      if (index) change += Math.abs(residual - previous[i])
      previous[i] = residual
    }
  }
  return { meanError: error / (pixels * frames.length), flicker: change / (pixels * (frames.length - 1)) }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const [, , file, blocks = '1'] = process.argv
  if (!file) throw new Error('Usage: node tools/bench-abba.mjs ./probe.mjs [blocks]')
  const { default: probe } = await import(pathToFileURL(file).href)
  console.log(JSON.stringify(await runABBA(probe, Number(blocks)), null, 2))
}
