import type { Vector3 } from 'three/webgpu'

export const BUGGY_TYRE_SEGMENTS = 16
export const BUGGY_TYRE_PROFILE = [
  [-.2, .4], [-.245, .44], [-.235, .5], [-.13, .52],
  [.13, .52], [.235, .5], [.245, .44], [.2, .4],
]

/** Support extent of the visible tread in the direction of the support-plane normal. */
export function buggyTreadExtent(normal: Vector3, steer: number, spin: number, radiusScale: number, widthScale: number): number {
  const c = Math.cos(steer), s = Math.sin(steer)
  const axial = Math.abs(normal.x * c - normal.z * s) * widthScale
  const z = normal.x * s + normal.z * c
  const step = 2 * Math.PI / BUGGY_TYRE_SEGMENTS
  const angle = Math.atan2(z, normal.y) - spin
  const radial = Math.hypot(normal.y, z) * Math.cos(angle - Math.round(angle / step) * step) * radiusScale
  let extent = 0
  for (const [x, r] of BUGGY_TYRE_PROFILE) extent = Math.max(extent, x * axial + r * radial)
  return extent
}
