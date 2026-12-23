/**
 * Pillar 1: Sculpted Dripstone Speleothems (#805 Track B).
 *
 * Procedurally builds ribbed, tapered ceiling stalactites, wall-hugging stalagmites, and
 * joined flowstone curtain columns keyed to each cavern's biome geology (karst limestone,
 * volcanic basalt, glacial icicles, sandstone ochre, mossy slate).
 *
 * Strict #705 clearance:
 *  - Ceiling stalactites clamp their length so their lowest tip always clears `CLEAR_LANE_TOP`
 *    by at least 0.75 m over driving lanes.
 *  - Stalagmites and flowstone columns stand strictly outside `CLEAR_LANE_HALF` and every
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
  WONDER_MODE_CRYSTAL,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface SpeleothemSite {
  kind: 'stalactite' | 'stalagmite' | 'column'
  x: number
  y: number
  z: number
  /** Length along vertical axis (m). */
  length: number
  /** Base radius (m). */
  radius: number
  /** Number of companion satellite formations (0..3) in the same geological cluster. */
  satellites: number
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
      if (maxLen < 0.75) continue
      if (!farEnough(a.x, a.y, a.z, minSpacing)) continue
      const desired = 0.85 + rand() * (overLane ? 1.85 : 2.9)
      const length = Math.min(maxLen, desired)
      const radius = Math.min(0.55, Math.max(0.14, length * (0.14 + rand() * 0.08)))
      // Occasionally promote a deep flank stalactite into a joined floor-to-ceiling flowstone column.
      const canColumn = !overLane
        && laneDist >= CLEAR_LANE_HALF + 2.1
        && a.heightAboveFloor >= 3.8
        && a.heightAboveFloor <= 9.2
        && rand() < 0.22
      sites.push({
        kind: canColumn ? 'column' : 'stalactite',
        x: a.x,
        y: a.y,
        z: a.z,
        length: canColumn ? a.heightAboveFloor + 0.35 : length,
        radius: canColumn ? Math.min(0.68, 0.34 + rand() * 0.26) : radius,
        satellites: canColumn ? 1 : (rand() < 0.72 ? 1 + Math.floor(rand() * 2) : 0),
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
        satellites: rand() < 0.65 ? 1 + Math.floor(rand() * 2) : 0,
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

function emitStalactite(
  bd: WonderBuilder,
  x: number, y: number, z: number,
  len: number, radius: number,
  light: number, pal: BiomeWonderPalette,
  sides: number, lod: WonderLod,
  phase: number, spin: number,
): void {
  const mode = pal.icySpeleothems ? WONDER_MODE_CRYSTAL : WONDER_MODE_STONE
  const rootCol = scaleRGB(pal.stone, light * 0.88)
  const midCol = scaleRGB(pal.wetStone, light * 1.02)
  const tipCol = scaleRGB(lerpRGB(pal.wetStone, pal.crystalPrimary, pal.icySpeleothems ? 0.55 : 0.14), light * 1.1)
  const innerMid = pal.icySpeleothems ? 0.35 : 0
  const innerTip = pal.icySpeleothems ? 0.72 : 0
  const wetSparkle = pal.icySpeleothems ? 0.75 : 0.52

  const rings = lod === 2
    ? [
        { r: radius * 1.35, h: -0.22, col: rootCol, mode, inner: 0.1, sparkle: 0.25 },
        { r: radius * 0.62, h: len * 0.48, col: midCol, mode, inner: innerMid, sparkle: wetSparkle },
        { r: 0.012, h: len, col: tipCol, mode, inner: innerTip, sparkle: wetSparkle },
      ]
    : [
        { r: radius * 1.42, h: -0.25, col: rootCol, mode, inner: 0.08, sparkle: 0.22 },
        { r: radius * 0.96, h: len * 0.16, col: lerpRGB(rootCol, midCol, 0.45), mode, inner: innerMid * 0.5, sparkle: wetSparkle * 0.7 },
        { r: radius * 0.74, h: len * 0.42, col: midCol, mode, inner: innerMid, sparkle: wetSparkle },
        // Subtle calcitic drip-collar bulge halfway down.
        { r: radius * 0.54, h: len * 0.64, col: midCol, mode, inner: innerMid * 1.1, sparkle: wetSparkle },
        { r: radius * 0.24, h: len * 0.86, col: tipCol, mode, inner: innerTip * 0.85, sparkle: wetSparkle },
        { r: 0.012, h: len, col: tipCol, mode, inner: innerTip, sparkle: wetSparkle },
      ]

  bd.addTaperedAxisMesh(
    x, y, z, 0, -1, 0,
    rings, sides, phase,
    lod === 0 ? 5 : 0, lod === 0 ? 0.12 : 0, spin,
    false, false,
  )
}

function emitStalagmite(
  bd: WonderBuilder,
  x: number, y: number, z: number,
  len: number, radius: number,
  light: number, pal: BiomeWonderPalette,
  sides: number, lod: WonderLod,
  phase: number, spin: number,
): void {
  const mode = pal.icySpeleothems ? WONDER_MODE_CRYSTAL : WONDER_MODE_STONE
  const baseCol = scaleRGB(pal.stone, light * 0.84)
  const midCol = scaleRGB(pal.wetStone, light * 1.0)
  const crownCol = scaleRGB(lerpRGB(pal.wetStone, pal.crystalSecondary, pal.icySpeleothems ? 0.42 : 0.12), light * 1.08)
  const innerTop = pal.icySpeleothems ? 0.55 : 0
  const wet = pal.icySpeleothems ? 0.65 : 0.48

  const rings = lod === 2
    ? [
        { r: radius * 1.38, h: 0, col: baseCol, mode, inner: 0.05, sparkle: 0.2 },
        { r: radius * 0.65, h: len * 0.55, col: midCol, mode, inner: innerTop * 0.5, sparkle: wet },
        { r: radius * 0.14, h: len, col: crownCol, mode, inner: innerTop, sparkle: wet },
      ]
    : [
        { r: radius * 1.48, h: 0, col: baseCol, mode, inner: 0.05, sparkle: 0.2 },
        // Terraced dripstone flare skirt at base.
        { r: radius * 1.08, h: len * 0.2, col: lerpRGB(baseCol, midCol, 0.45), mode, inner: innerTop * 0.25, sparkle: wet * 0.7 },
        { r: radius * 0.86, h: len * 0.42, col: midCol, mode, inner: innerTop * 0.5, sparkle: wet },
        { r: radius * 0.58, h: len * 0.72, col: midCol, mode, inner: innerTop * 0.75, sparkle: wet },
        { r: radius * 0.34, h: len * 0.9, col: crownCol, mode, inner: innerTop * 0.9, sparkle: wet },
        { r: radius * 0.08, h: len, col: crownCol, mode, inner: innerTop, sparkle: wet },
      ]

  bd.addTaperedAxisMesh(
    x, y, z, 0, 1, 0,
    rings, sides, phase,
    lod === 0 ? 6 : 0, lod === 0 ? 0.1 : 0, spin,
    false, true,
  )
}

function emitFlowstoneColumn(
  bd: WonderBuilder,
  x: number, ceilingY: number, z: number,
  height: number, radius: number,
  light: number, pal: BiomeWonderPalette,
  sides: number, lod: WonderLod,
  phase: number, spin: number,
): void {
  const mode = pal.icySpeleothems ? WONDER_MODE_CRYSTAL : WONDER_MODE_STONE
  const rootCol = scaleRGB(pal.stone, light * 0.86)
  const waistCol = scaleRGB(pal.wetStone, light * 1.04)
  const inner = pal.icySpeleothems ? 0.42 : 0
  const wet = pal.icySpeleothems ? 0.7 : 0.56

  const rings = lod === 2
    ? [
        { r: radius * 1.6, h: -0.25, col: rootCol, mode, inner: inner * 0.4, sparkle: 0.28 },
        { r: radius * 0.62, h: height * 0.5, col: waistCol, mode, inner, sparkle: wet },
        { r: radius * 1.65, h: height + 0.25, col: rootCol, mode, inner: inner * 0.4, sparkle: 0.28 },
      ]
    : [
        { r: radius * 1.72, h: -0.25, col: rootCol, mode, inner: inner * 0.35, sparkle: 0.25 },
        { r: radius * 1.08, h: height * 0.18, col: lerpRGB(rootCol, waistCol, 0.5), mode, inner: inner * 0.65, sparkle: wet * 0.8 },
        { r: radius * 0.64, h: height * 0.42, col: waistCol, mode, inner, sparkle: wet },
        { r: radius * 0.76, h: height * 0.58, col: waistCol, mode, inner: inner * 0.9, sparkle: wet },
        { r: radius * 1.14, h: height * 0.82, col: lerpRGB(rootCol, waistCol, 0.5), mode, inner: inner * 0.65, sparkle: wet * 0.8 },
        { r: radius * 1.78, h: height + 0.25, col: rootCol, mode, inner: inner * 0.35, sparkle: 0.25 },
      ]

  bd.addTaperedAxisMesh(
    x, ceilingY, z, 0, -1, 0,
    rings, sides, phase,
    lod === 0 ? 7 : 0, lod === 0 ? 0.14 : 0, spin,
    false, false,
  )
}

/** Emit all speleothem sites into `bd`, rolling back any individual piece that nears a clear lane. */
export function buildSpeleothems(
  bd: WonderBuilder,
  c: CavernPlacement,
  sites: readonly SpeleothemSite[],
  pal: BiomeWonderPalette,
  lod: WonderLod,
): number {
  const sides = lod === 0 ? 9 : lod === 1 ? 6 : 5
  const step = lod === 2 ? 2 : 1
  let built = 0

  for (let i = 0; i < sites.length; i += step) {
    const s = sites[i]
    const rand = rng(s.seed)
    const phase = rand()
    const spin = rand() * Math.PI * 2
    const cp = bd.checkpoint()
    if (s.kind === 'stalactite') {
      emitStalactite(bd, s.x, s.y, s.z, s.length, s.radius, s.light, pal, sides, lod, phase, spin)
    } else if (s.kind === 'stalagmite') {
      emitStalagmite(bd, s.x, s.y, s.z, s.length, s.radius, s.light, pal, sides, lod, phase, spin)
    } else {
      emitFlowstoneColumn(bd, s.x, s.y, s.z, s.length, s.radius, s.light, pal, sides, lod, phase, spin)
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      continue
    }
    built++

    // Satellite companion dripstones around the hero formation (skipped on Minimal/Low LOD2).
    const satCount = lod === 0 ? s.satellites : lod === 1 ? Math.min(1, s.satellites) : 0
    for (let k = 0; k < satCount; k++) {
      const ang = spin + (k + 0.5) * 2.1 + (rand() - 0.5) * 0.6
      const dist = s.radius * (1.8 + rand() * 1.4)
      const sx = s.x + Math.cos(ang) * dist
      const sz = s.z + Math.sin(ang) * dist
      const subLen = s.kind === 'column'
        ? Math.min(2.2, s.length * (0.28 + rand() * 0.16))
        : s.length * (0.45 + rand() * 0.3)
      const subRad = s.radius * (0.52 + rand() * 0.24)
      const satCp = bd.checkpoint()
      if (s.kind === 'stalagmite') {
        emitStalagmite(bd, sx, s.y, sz, subLen, subRad, s.light, pal, Math.max(5, sides - 2), lod, rand(), rand() * Math.PI * 2)
      } else {
        emitStalactite(bd, sx, s.y + 0.1, sz, subLen, subRad, s.light, pal, Math.max(5, sides - 2), lod, rand(), rand() * Math.PI * 2)
      }
      if (verticesReachClearLane(c, bd.pos, satCp.pos)) {
        bd.rollback(satCp)
      }
    }
  }
  return built
}
