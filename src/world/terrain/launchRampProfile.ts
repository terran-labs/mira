import type { GroundFn } from './monumentShapes'

const LAUNCH_SEGMENTS = 24

/**
 * Smooth concave launch curve on u in [0, 1]:
 *   f(0) = 0, f'(0) = 0 (tangent into terrain, zero entry kink),
 *   f(1) = 1, f'(1) = 1.70 (matches the original ~27 deg launch lip),
 *   f''(u) = 2.6 - 1.8u > 0 everywhere so adjacent slice slope steps stay <= 2.3 deg.
 */
function launchCurve(u: number): number {
  return u * u * (1.3 - 0.3 * u)
}

/** The launch deck in unscaled local metres. The builder continues the same random stream. */
export function launchRampProfile(ground: GroundFn, next: () => number) {
  const halfW = 5.8 + (6.6 - 5.8) * next()
  const endZ = 15.5 + (17.5 - 15.5) * next()
  const startZ = -endZ
  const g0 = ground(-halfW, startZ), g1 = ground(0, startZ), g2 = ground(halfW, startZ)
  const entryGround = Math.min(g0, g1, g2)
  const apexGround = Math.max(ground(-halfW, endZ), ground(0, endZ), ground(halfW, endZ))
  const riseBase = 8.2 + (10.6 - 8.2) * next()
  const rawTop = Math.max(riseBase, apexGround + 6.4)
  // Shallow 4 cm toe burial keeps the 0 deg entry tangent flush with the ground instead of
  // hiding it 55 cm underground and emerging at an 8.6 deg kink (#1362).
  const baseY = entryGround - 0.04
  const totalRise = rawTop - baseY
  const spanZ = endZ - startZ
  const samples = Array.from({ length: LAUNCH_SEGMENTS + 1 }, (_, i) => {
    const u = i / LAUNCH_SEGMENTS
    return { z: startZ + spanZ * u, y: baseY + totalRise * launchCurve(u) }
  })
  return { halfW, endZ, samples }
}
