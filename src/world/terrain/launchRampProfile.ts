import type { GroundFn } from './monumentShapes'

/** The launch deck in unscaled local metres. The builder continues the same random stream. */
export function launchRampProfile(ground: GroundFn, next: () => number) {
  const between = (lo: number, hi: number) => lo + (hi - lo) * next()
  const halfW = between(5.8, 6.6)
  const endZ = between(15.5, 17.5)
  const startZ = -endZ
  const entryGround = Math.min(ground(-halfW, startZ), ground(0, startZ), ground(halfW, startZ))
  const apexGround = Math.max(ground(-halfW, endZ), ground(0, endZ), ground(halfW, endZ))
  const riseBase = between(8.2, 10.6)
  const rawTop = Math.max(riseBase, apexGround + 6.4)
  const totalRise = rawTop - (entryGround - 0.55)
  const zs = [
    startZ,
    startZ + (endZ - startZ) * 0.21,
    startZ + (endZ - startZ) * 0.47,
    startZ + (endZ - startZ) * 0.74,
    endZ,
  ]
  const fracs = [0, 0.08, 0.25, 0.56, 1.0]
  const samples = zs.map((z, idx) => ({ z, y: (entryGround - 0.55) + totalRise * fracs[idx] }))
  return { halfW, endZ, samples }
}
