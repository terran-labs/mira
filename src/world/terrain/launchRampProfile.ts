import type { GroundFn } from './monumentShapes'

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
  const baseY = entryGround - 0.55
  const totalRise = rawTop - baseY
  const spanZ = endZ - startZ
  const samples = [
    { z: startZ, y: baseY },
    { z: startZ + spanZ * 0.21, y: baseY + totalRise * 0.08 },
    { z: startZ + spanZ * 0.47, y: baseY + totalRise * 0.25 },
    { z: startZ + spanZ * 0.74, y: baseY + totalRise * 0.56 },
    { z: endZ, y: baseY + totalRise },
  ]
  return { halfW, endZ, samples }
}
