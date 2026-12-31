/** The court, its clearings and the glass birds must agree across engines.
 * A last-bit difference in a slope or a vein can select a different shelf. */
import { wrapDelta } from '../../../shared/wrap'
import { length2D } from '../terrain/noise'
import { glassWave } from '../terrain/obsidianBlades/direction'
import { kalraithObsidianGeology } from '../terrain/regionalGeology'

const cosine = (angle: number) => glassWave(Math.PI / 2 - angle)
const vein = { zone: 0, spine: 0, junction: 0, benchEdge: 0 }

export function glassZone(x: number, z: number, size: number) {
  return kalraithObsidianGeology(x, z, size, vein, glassWave, cosine).zone
}

export function surveyDistance(x: number, z: number, u: number, v: number, size: number) {
  return length2D(wrapDelta(x, u, size), wrapDelta(z, v, size))
}

// Freeze the original 16 directions, including the low bits of opposite
// spokes. Rebuilding them by symmetry can move a singer across a cell edge.
export const COMPASS = [
  [1, 0],
  [0.9238795325112867, 0.3826834323650898],
  [0.7071067811865476, 0.7071067811865475],
  [0.38268343236508984, 0.9238795325112867],
  [6.123233995736766e-17, 1],
  [-0.3826834323650897, 0.9238795325112867],
  [-0.7071067811865475, 0.7071067811865476],
  [-0.9238795325112867, 0.3826834323650899],
  [-1, 1.2246467991473532e-16],
  [-0.9238795325112868, -0.38268343236508967],
  [-0.7071067811865477, -0.7071067811865475],
  [-0.38268343236509034, -0.9238795325112865],
  [-1.8369701987210297e-16, -1],
  [0.38268343236509, -0.9238795325112866],
  [0.7071067811865474, -0.7071067811865477],
  [0.9238795325112865, -0.3826834323650904],
].map(([c, s], i) => ({ yaw: i * Math.PI / 8, c, s }))

// Legacy rows face a road or a seeded bearing, between compass points.
export function bearing(yaw: number) {
  const fixed = COMPASS[Math.floor(yaw * 8 / Math.PI + .5)]
  return fixed?.yaw === yaw ? fixed : { c: cosine(yaw), s: glassWave(yaw) }
}
export const RIM = Array.from({ length: 24 }, (_, i) => bearing(i * Math.PI / 12))
export const PARKING = Array.from({ length: 7 }, (_, i) => bearing((i - 3) * 35 * Math.PI / 180))

/** Angle from the positive z axis for the old road-facing rows and choir.
 * Halve the first-quadrant angle four times. The tangent is then below .099,
 * so the first omitted term of the odd series contributes less than 1e-18. */
export function surveyYaw(x: number, z: number) {
  if (x === 0) return z < 0 ? Math.PI : 0
  const ax = Math.abs(x), az = Math.abs(z)
  let t = ax / (length2D(ax, az) + az)
  for (let i = 1; i < 4; i++) t /= 1 + Math.sqrt(1 + t * t)
  let sum = 0
  for (let n = 17; n > 0; n -= 2) sum = 1 / n - t * t * sum
  const angle = 16 * t * sum
  return (x < 0 ? -1 : 1) * (z < 0 ? Math.PI - angle : angle)
}
