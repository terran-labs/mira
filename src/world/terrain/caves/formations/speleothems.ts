/**
 * Pillar 1: Sculpted Dripstone Speleothems (#805 Track B).
 *
 * Procedurally builds ribbed, tapered ceiling stalactites, wall-hugging stalagmites, and
 * folded flowstone curtains keyed to each cavern's biome geology (karst limestone,
 * volcanic basalt, glacial icicles, sandstone ochre, mossy slate).
 *
 * Strict #705 clearance:
 *  - Ceiling stalactites clamp their length so their lowest tip always clears `CLEAR_LANE_TOP`
 *    by at least 0.75 m over driving lanes.
 *  - Stalagmites and flowstone curtains stand strictly outside `CLEAR_LANE_HALF` and every
 *    turnaround room, verified vertex-by-vertex with rollback before committing.
 */
import { rng } from '../../noise'
import {
  CLEAR_LANE_HALF,
  CLEAR_LANE_TOP,
  type CavernPlacement,
  clearLaneDistance,
  hasChamber,
  isBurrow,
} from '../cavernShape'
import {
  type BiomeWonderPalette,
  type RockAnchor,
  type RockSurfaceBuckets,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface SpeleothemSite {
  kind: 'stalactite' | 'stalagmite' | 'curtain'
  x: number
  y: number
  z: number
  /** Length along vertical axis (m). */
  length: number
  /** Base radius (m). */
  radius: number
  light: number
  seed: number
}

/**
 * Deterministically plan speleothem clusters along main vaults, chambers, and every side branch.
 * Scales smoothly with cavern length and branch count so Track A's longer multi-branch layouts
 * populate automatically without hardcoding cave length.
 */
export function planSpeleothems(
  c: CavernPlacement,
  buckets: RockSurfaceBuckets,
): SpeleothemSite[] {
  const rand = rng((c.seed ^ 0x51e107a) >>> 0)
  const sites: SpeleothemSite[] = []
  const allBranches = [...(c.branches ?? []), ...(c.subBranches ?? [])]
  const branchBonus = Math.min(18, allBranches.length * 3)
  const lengthBudget = Math.min(28, Math.max(5, Math.round(c.length / 14)))
  const chamberBonus = (hasChamber(c) ? (c.archetype === 'grand-cathedral' ? 10 : 6) : 0) + Math.min(8, (c.chambers?.length ?? 0) * 4)
  const maxStalactites = isBurrow(c)
    ? Math.min(16, lengthBudget + Math.floor(branchBonus * 0.5))
    : Math.min(40, lengthBudget + chamberBonus + branchBonus)
  const maxStalagmites = isBurrow(c)
    ? Math.min(8, Math.max(2, Math.round(lengthBudget * 0.45) + Math.floor(allBranches.length * 0.5)))
    : Math.min(18, Math.max(4, Math.round(lengthBudget * 0.55) + Math.floor(chamberBonus * 0.5) + Math.min(8, allBranches.length * 2)))

  const minSpacing = 4.2
  const farEnough = (x: number, y: number, z: number, spacing: number) =>
    !sites.some(s => Math.hypot(s.x - x, s.y - y, s.z - z) < spacing)

  const addStalactiteFrom = (pool: readonly RockAnchor[], quota: number) => {
    if (pool.length === 0 || quota <= 0) return
    let placed = 0
    for (let tries = 0; tries < quota * 16 && placed < quota; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      const laneDist = clearLaneDistance(c, a.s, a.t)
      const overLane = laneDist < CLEAR_LANE_HALF + 0.9
      const maxLen = overLane
        ? a.heightAboveFloor - (CLEAR_LANE_TOP + 0.85)
        : a.heightAboveFloor - 1.5
      if (maxLen < 0.85) continue
      if (!farEnough(a.x, a.y, a.z, minSpacing)) continue
      const desired = 1.45 + rand() * (overLane ? 2.1 : 2.9)
      const length = Math.min(maxLen, desired)
      const radius = Math.min(0.55, Math.max(0.14, length * (0.14 + rand() * 0.08)))
      // A folded sheet follows a ceiling joint, with its entire hem above the lane.
      const curtain = length > 1.5 && (placed === 0 || rand() < 0.26)
      sites.push({
        kind: curtain ? 'curtain' : 'stalactite',
        x: a.x,
        y: a.y,
        z: a.z,
        length,
        radius,
        light: a.light,
        seed: (c.seed ^ (sites.length * 0x9e3779b1) ^ Math.floor(rand() * 0xffff)) >>> 0,
      })
      placed++
    }
  }

  // Reserve guaranteed ceiling stalactite quota per primary and secondary branch first so branches feel rich.
  let usedStal = 0
  for (let bi = 0; bi < allBranches.length; bi++) {
    const q = Math.min(3, Math.max(2, Math.round(allBranches[bi].length / 18)))
    const before = sites.length
    addStalactiteFrom(buckets.branchCeilings[bi], q)
    usedStal += sites.length - before
  }
  addStalactiteFrom(buckets.ceilings, Math.max(0, maxStalactites - usedStal))

  const addStalagmiteFrom = (pool: readonly RockAnchor[], quota: number) => {
    if (pool.length === 0 || quota <= 0) return
    let placed = 0
    for (let tries = 0; tries < quota * 18 && placed < quota; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      if (a.heightAboveFloor > 2.4) continue
      const laneDist = clearLaneDistance(c, a.s, a.t)
      if (laneDist < CLEAR_LANE_HALF + 1.25) continue
      // Tuck stalagmite slightly outward from the wall footing, rooted below floor.
      const px = a.x + a.nx * 0.35
      const pz = a.z + a.nz * 0.35
      if (!farEnough(px, a.floorY, pz, 4.6)) continue
      const length = 0.9 + rand() * 2.25
      const radius = Math.min(0.62, Math.max(0.2, length * (0.2 + rand() * 0.08)))
      sites.push({
        kind: 'stalagmite',
        x: px,
        y: a.floorY - 0.25,
        z: pz,
        length,
        radius,
        light: a.light,
        seed: (c.seed ^ (sites.length * 0x6c8e9cf5) ^ Math.floor(rand() * 0xffff)) >>> 0,
      })
      placed++
    }
  }

  let usedMites = 0
  for (let bi = 0; bi < allBranches.length; bi++) {
    const q = Math.min(2, Math.max(1, Math.round(allBranches[bi].length / 26)))
    const before = sites.length
    addStalagmiteFrom(buckets.branchWalls[bi], q)
    usedMites += sites.length - before
  }
  addStalagmiteFrom(buckets.walls, Math.max(0, maxStalagmites - usedMites))

  return sites
}

/**
 * Sweep a flared root into an asymmetric drip. The first ring closes behind
 * the sampled surface so even a sloping vault cuts into solid stone.
 * Curtains fold along a joint and drain into scallops at different heights.
 */
function emitDrip(bd: WonderBuilder, s: SpeleothemSite, pal: BiomeWonderPalette, lod: WonderLod): void {
  const up = s.kind === 'stalagmite'
  const sheet = s.kind === 'curtain'
  const sides = sheet ? [36, 14, 10][lod] : [18, 10, 7][lod]
  const rows = [11, 5, 4][lod]
  const rand = rng(s.seed)
  const spin = rand() * Math.PI * 2, phase = rand() * Math.PI * 2
  const cs = Math.cos(spin), sn = Math.sin(spin)
  const base = bd.pos.length / 3
  const lean = rand() * 0.42 - 0.21
  const embed = Math.min(0.52, s.radius * 1.3)
  const height = s.length + embed
  const root = s.y + (up ? -embed : embed)
  const flutes = lod === 0 ? 5 : 4
  const triangle = (a: number, b: number, c: number) => {
    if (up) bd.idx.push(a, c, b)
    else bd.idx.push(a, b, c)
  }

  for (let j = 0; j <= rows; j++) {
    const u = j / rows
    const flare = 1.3 * Math.exp(-u * 7)
    const taper = up ? Math.pow(1 - u, 0.37) : Math.pow(1 - u, 1.53)
    const wet = 0.1 + 0.86 * Math.min(1, u * 2.2)
    const tone = lerpRGB(pal.stone, pal.wetStone, wet)
    for (let i = 0; i < sides; i++) {
      const a = (i / sides) * Math.PI * 2
      const x = Math.cos(a), z = Math.sin(a)
      const vein = Math.sin(flutes * a + 0.45 * Math.sin(a * 2 + phase) + phase + 0.6 * u)
      const rib = 1 + 0.21 * vein + 0.15 * Math.sin(a * 3 - phase + u) + 0.07 * Math.cos(9 * a - u * 2)
      const fold = Math.sin(7 * x + phase + u * 0.36)
      const drip = sheet ? 0.69 + 0.23 * fold + 0.08 * x : 1
      const r = (taper + flare + 0.055) * rib * (1 + 0.12 * Math.sin(16 * u + phase + x * 2 + z))
      const across = x * (sheet ? 1.94 - u * 0.55 : r) + lean * u + 0.055 * Math.sin(9 * u + phase)
      const depth = sheet ? 0.41 * fold + z * (0.13 + 0.35 * r) : z * r
      const y = root + (up ? 1 : -1) * u * height * drip
      const color = scaleRGB(tone, s.light * (1.04 + 0.36 * vein + 0.12 * Math.sin(a * 7 + phase)))
      bd.vertex(s.x + (cs * across - sn * depth) * s.radius, y,
        s.z + (sn * across + cs * depth) * s.radius, color, WONDER_MODE_STONE, 0, wet, phase)
      if (j === 0) continue
      const start = base + (j - 1) * sides
      const a0 = start + i, a1 = start + (i + 1) % sides
      triangle(a0, a1, a0 + sides)
      triangle(a1, a1 + sides, a0 + sides)
    }
  }

  // Span the thin sheet across its thickness so the hem follows the folds.
  const end = base + rows * sides
  for (let i = 1; i < sides - 1; i++) {
    const k = Math.ceil(i / 2)
    const p = k, q = i % 2 ? sides - k : k + 1, r = i % 2 ? (sides - k + 1) % sides : sides - k
    triangle(base + p, base + r, base + q)
    triangle(end + p, end + q, end + r)
  }
}

export function buildSpeleothems(
  bd: WonderBuilder, c: CavernPlacement, sites: readonly SpeleothemSite[],
  pal: BiomeWonderPalette, lod: WonderLod,
): number {
  let built = 0
  for (let i = 0; i < sites.length; i += lod === 2 ? 2 : 1) {
    const cp = bd.checkpoint()
    emitDrip(bd, sites[i], pal, lod)
    if (verticesReachClearLane(c, bd.pos, cp.pos)) bd.rollback(cp)
    else built++
  }
  return built
}
