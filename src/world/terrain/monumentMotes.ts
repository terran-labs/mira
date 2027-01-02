import { Triangle, Vector3 } from 'three/webgpu'
import { MONUMENT_VARIANT_NAMES, type MonumentShape } from './monumentShapes'

// Include the entire luminous disc at its largest, at any camera angle.
export const MOTE_RADIUS = 0.46
export const RING_MOTE_RADIUS = 1.56
export const MOTE_START = 1
const margin = MOTE_RADIUS + 0.06

/** The stone mesh is already in metres. Fit once when it changes, before yaw
 * (a rotation around the axis changes neither of these distances).
 *
 * At each metre of the axis, find the closest point on any triangle. Every
 * point in the intervening slab is at most half a metre above or below a
 * sample, so its horizontal distance is at least sqrt(d² - 0.5²). Include
 * both end caps. This catches sloping faces and overhead ties, even when
 * all three vertices are well outside the spiral.
 */
export function moteSpace(shape: MonumentShape, design: number) {
  const solidCore = MONUMENT_VARIANT_NAMES[design] === 'Spire'
  const { position, index, aperture } = shape
  const axis = new Vector3(), closest = new Vector3(), tri = new Triangle()
  const distances = new Float64Array(17).fill(Infinity)
  let outside = 0
  if (aperture) axis.fromArray(aperture.c)
  for (let i = 0; i < index.length; i += 3) {
    const { a, b, c } = tri
    a.fromArray(position, index[i] * 3)
    b.fromArray(position, index[i + 1] * 3)
    c.fromArray(position, index[i + 2] * 3)
    outside = Math.max(outside, a.x * a.x + a.z * a.z, b.x * b.x + b.z * b.z, c.x * c.x + c.z * c.z)
    if (solidCore) continue
    const lo = aperture ? 0 : Math.max(0, Math.floor(Math.min(a.y, b.y, c.y)))
    const hi = aperture ? 0 : Math.min(distances.length - 1, Math.ceil(Math.max(a.y, b.y, c.y)))
    for (let y = lo; y <= hi; y++) {
      if (!aperture) axis.y = y
      tri.closestPointToPoint(axis, closest)
      const d2 = axis.distanceToSquared(closest)
      if (Number.isFinite(d2)) distances[y] = Math.min(distances[y], d2)
    }
  }

  if (aperture) {
    // Inner tipped rings and the hanging needle can be nearer than the rim.
    const free = Math.min(aperture.r, Math.sqrt(distances[0]))
    // Small landmarks also scale down the halo and drift normal to the ring.
    const scale = Math.min(1, free / 3)
    const radial = free - (RING_MOTE_RADIUS + .06) * scale
    return { inner: 0, outer: Math.sqrt(Math.max(0, radial ** 2 - (.55 * scale) ** 2)), rise: 0, scale }
  }
  // Prefer a tall open column, ending below the first lintel. Around a
  // solid spire, orbit outside the widest foot instead of inside the stone.
  const inner = Math.sqrt(outside) + margin
  let space = { inner, outer: inner + 1.6, rise: 14, scale: 1 }
  if (solidCore) return space
  let clear = 5, score = 0
  for (let y = 0; y < distances.length; y++) {
    clear = Math.min(clear, Math.sqrt(Math.max(0, distances[y] - 0.25)) - margin)
    const rise = y - MOTE_START - 1
    if (rise >= 3 && clear >= 0.35 && rise * Math.min(clear, 2) > score) {
      score = rise * Math.min(clear, 2)
      space = { inner: 0, outer: clear, rise, scale: 1 }
    }
  }
  return space
}
