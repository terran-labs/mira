/**
 * Pillar 3: Bioluminescent Cave Flora, Glowing Mushroom Rings & Hanging Luminous Vines (#805 Track B).
 *
 * Active in humid and living biomes (Alpine, Archipelago/Tropic, Mire/Swamp, and sea caves).
 * Uses `WONDER_MODE_BIOLUM` on the shared `cave-finds` shader for soft staggered pulsing glow
 * with zero extra textures and zero extra shader pipelines.
 *
 * Strict #705 clearance:
 *  - Mushroom rings and mossy glow pads hug wall footings outside `CLEAR_LANE_HALF` and turnaround rooms.
 *  - Hanging ceiling tendrils clamp their length so their lowest luminous bead stays strictly above
 *    `CLEAR_LANE_TOP + 0.9 m`.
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
  WONDER_MODE_BIOLUM,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface BiolumSite {
  kind: 'mushroom-ring' | 'hanging-vines' | 'moss-glow'
  x: number
  y: number
  z: number
  /** Length for hanging vines, or cluster radius for mushrooms/moss (m). */
  size: number
  /** Secondary count (mushrooms in ring or vine strands in canopy). */
  count: number
  light: number
  seed: number
}

const STEM_COL = { r: 0.72, g: 0.76, b: 0.74 }
const MOSS_BASE = { r: 0.14, g: 0.28, b: 0.22 }

export function planBiolumFlora(
  c: CavernPlacement,
  buckets: RockSurfaceBuckets,
  pal: BiomeWonderPalette,
): BiolumSite[] {
  if (!pal.hasBiolum) return []
  const rand = rng((c.seed ^ 0xb10104a) >>> 0)
  const sites: BiolumSite[] = []
  const allBranchCount = buckets.branchWalls.length
  const lengthScale = Math.min(10, Math.max(2, Math.round(c.length / 26)))
  const chamberBonus = (hasChamber(c) ? 3 : 0) + Math.min(4, (c.chambers?.length ?? 0) * 2)

  const maxMushrooms = isBurrow(c)
    ? Math.min(6, 3 + Math.floor(allBranchCount * 0.5))
    : Math.min(14, lengthScale + chamberBonus + Math.min(6, allBranchCount))
  const maxVines = isBurrow(c)
    ? Math.min(6, 2 + Math.floor(allBranchCount * 0.5))
    : Math.min(14, lengthScale + chamberBonus + Math.min(6, allBranchCount))
  const maxMoss = isBurrow(c)
    ? 3
    : Math.min(8, Math.round(lengthScale * 0.6) + Math.min(4, allBranchCount))

  const farEnough = (x: number, y: number, z: number, minD: number) =>
    !sites.some(s => Math.hypot(s.x - x, s.y - y, s.z - z) < minD)

  // 1. Glowing mushroom rings along damp lower walls and branch footings.
  const addMushrooms = (pool: readonly RockAnchor[], quota: number) => {
    let added = 0
    for (let tries = 0; tries < quota * 20 && added < quota && pool.length > 0; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      if (a.heightAboveFloor > 2.2) continue
      if (clearLaneDistance(c, a.s, a.t) < CLEAR_LANE_HALF + 1.05) continue
      const px = a.x + a.nx * 0.45
      const pz = a.z + a.nz * 0.45
      if (!farEnough(px, a.floorY, pz, 5.4)) continue
      sites.push({
        kind: 'mushroom-ring',
        x: px,
        y: a.floorY - 0.06,
        z: pz,
        size: 0.72 + rand() * 0.55,
        count: 4 + Math.floor(rand() * 4),
        light: a.light,
        seed: (c.seed ^ (sites.length * 0x27d4eb2d) ^ 0x301) >>> 0,
      })
      added++
    }
  }

  let usedMush = 0
  for (let bi = 0; bi < buckets.branchWalls.length; bi++) {
    const before = sites.length
    addMushrooms(buckets.branchWalls[bi], 1)
    usedMush += sites.length - before
  }
  addMushrooms(buckets.walls, Math.max(0, maxMushrooms - usedMush))

  // 2. Hanging luminous ceiling vines / bioluminescent tendrils in vaults and chambers.
  const addVines = (pool: readonly RockAnchor[], quota: number) => {
    let added = 0
    for (let tries = 0; tries < quota * 20 && added < quota && pool.length > 0; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      const avail = a.heightAboveFloor - (CLEAR_LANE_TOP + 0.95)
      if (avail < 1.05) continue
      if (!farEnough(a.x, a.y, a.z, 5.2)) continue
      const len = Math.min(avail, 1.3 + rand() * 2.4)
      sites.push({
        kind: 'hanging-vines',
        x: a.x,
        y: a.y + 0.08,
        z: a.z,
        size: len,
        count: 3 + Math.floor(rand() * 4),
        light: a.light,
        seed: (c.seed ^ (sites.length * 0x165667b1) ^ 0x302) >>> 0,
      })
      added++
    }
  }

  let usedVines = 0
  for (let bi = 0; bi < buckets.branchCeilings.length; bi++) {
    const before = sites.length
    addVines(buckets.branchCeilings[bi], 1)
    usedVines += sites.length - before
  }
  addVines(buckets.ceilings, Math.max(0, maxVines - usedVines))

  // 3. Soft bioluminescent floor moss cushions hugging chamber and gallery wall bases.
  const addMoss = (pool: readonly RockAnchor[], quota: number) => {
    let added = 0
    for (let tries = 0; tries < quota * 18 && added < quota && pool.length > 0; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      if (a.heightAboveFloor > 1.8) continue
      if (clearLaneDistance(c, a.s, a.t) < CLEAR_LANE_HALF + 0.85) continue
      const px = a.x + a.nx * 0.5
      const pz = a.z + a.nz * 0.5
      if (!farEnough(px, a.floorY, pz, 4.5)) continue
      sites.push({
        kind: 'moss-glow',
        x: px,
        y: a.floorY - 0.04,
        z: pz,
        size: 0.75 + rand() * 0.65,
        count: 3 + Math.floor(rand() * 3),
        light: a.light,
        seed: (c.seed ^ (sites.length * 0x9e3779b1) ^ 0x303) >>> 0,
      })
      added++
    }
  }
  addMoss(buckets.walls, maxMoss)

  return sites
}

function emitMushroomRing(
  bd: WonderBuilder,
  s: BiolumSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const count = lod === 0 ? s.count : lod === 1 ? Math.max(3, Math.ceil(s.count * 0.65)) : 2
  const seg = lod === 0 ? 8 : 6

  for (let k = 0; k < count; k++) {
    const isHero = k === 0
    const ang = (k / Math.max(1, count - 1)) * Math.PI * 2 + (rand() - 0.5) * 0.5
    const dist = isHero ? 0 : s.size * (0.45 + rand() * 0.55)
    const mx = s.x + Math.cos(ang) * dist
    const mz = s.z + Math.sin(ang) * dist
    const h = (isHero ? 0.56 : 0.24 + rand() * 0.3) * (0.85 + s.size * 0.35)
    const capR = h * (0.48 + rand() * 0.24)
    const stemR = Math.max(0.032, capR * 0.24)
    const leanX = Math.cos(ang) * (isHero ? 0.06 : 0.16)
    const leanZ = Math.sin(ang) * (isHero ? 0.06 : 0.16)

    const capCol = k % 3 === 1 ? pal.biolumSecondary : pal.biolumPrimary
    const rimCol = lerpRGB(capCol, { r: 0.96, g: 1.0, b: 0.98 }, 0.35)
    const stemCol = lerpRGB(scaleRGB(STEM_COL, Math.max(0.45, s.light)), capCol, 0.22)
    const mPhase = (phase + k * 0.17) % 1

    // Slender organically curved stem.
    bd.addTaperedAxisMesh(
      mx, s.y, mz, leanX, 1, leanZ,
      [
        { r: stemR * 1.45, h: 0, col: scaleRGB(stemCol, 0.72), mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.25 },
        { r: stemR * 0.92, h: h * 0.55, col: stemCol, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.35 },
        { r: stemR * 0.78, h: h * 0.96, col: lerpRGB(stemCol, capCol, 0.38), mode: WONDER_MODE_BIOLUM, inner: 0.35, sparkle: 0.4 },
      ],
      Math.max(5, seg - 2), mPhase, 0, 0, rand() * Math.PI * 2, false, false,
    )

    // Translucent domed bioluminescent cap with luminous under-gill collar.
    const capBaseX = mx + leanX * h * 0.9
    const capBaseY = s.y + h * 0.9
    const capBaseZ = mz + leanZ * h * 0.9
    const capH = capR * 0.62
    bd.addTaperedAxisMesh(
      capBaseX, capBaseY, capBaseZ, leanX * 0.5, 1, leanZ * 0.5,
      [
        { r: stemR * 0.85, h: -0.02, col: rimCol, mode: WONDER_MODE_BIOLUM, inner: 0.92, sparkle: 0.75 },
        { r: capR * 1.04, h: capH * 0.08, col: rimCol, mode: WONDER_MODE_BIOLUM, inner: 0.88, sparkle: 0.7 },
        { r: capR * 0.78, h: capH * 0.56, col: capCol, mode: WONDER_MODE_BIOLUM, inner: 0.62, sparkle: 0.55 },
        { r: capR * 0.24, h: capH * 0.94, col: scaleRGB(capCol, 0.85), mode: WONDER_MODE_BIOLUM, inner: 0.45, sparkle: 0.4 },
        { r: 0.01, h: capH, col: scaleRGB(capCol, 0.8), mode: WONDER_MODE_BIOLUM, inner: 0.4, sparkle: 0.4 },
      ],
      seg, mPhase, lod === 0 ? 6 : 0, 0.06, rand() * Math.PI * 2, false, false,
    )
  }
}

function emitHangingVines(
  bd: WonderBuilder,
  s: BiolumSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const strands = lod === 0 ? s.count : lod === 1 ? Math.max(2, Math.ceil(s.count * 0.6)) : 2

  for (let k = 0; k < strands; k++) {
    const ang = (k / Math.max(1, strands)) * Math.PI * 2 + rand() * 0.7
    const spread = k === 0 ? 0 : 0.28 + rand() * 0.68
    const vx = s.x + Math.cos(ang) * spread
    const vz = s.z + Math.sin(ang) * spread
    const len = s.size * (0.55 + rand() * 0.45)
    const vPhase = (phase + k * 0.23) % 1
    const col = k % 2 === 0 ? pal.biolumPrimary : pal.biolumSecondary
    const vineStem = lerpRGB(MOSS_BASE, col, 0.35)

    // Delicate organically curved hanging vine tendril.
    const driftX = (rand() - 0.5) * 0.22
    const driftZ = (rand() - 0.5) * 0.22
    bd.addTaperedAxisMesh(
      vx, s.y, vz, driftX, -1, driftZ,
      [
        { r: 0.034, h: -0.1, col: vineStem, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.3 },
        { r: 0.02, h: len * 0.5, col: lerpRGB(vineStem, col, 0.48), mode: WONDER_MODE_BIOLUM, inner: 0.38, sparkle: 0.45 },
        { r: 0.012, h: len, col, mode: WONDER_MODE_BIOLUM, inner: 0.76, sparkle: 0.65 },
      ],
      4, vPhase, 0, 0, rand() * Math.PI * 2, false, false,
    )

    // Glowing bioluminescent spore teardrops strung along the gently swaying tendril.
    const beads = lod === 0 ? 4 : lod === 1 ? 3 : 2
    const beadCol = lerpRGB(col, { r: 0.96, g: 1.0, b: 1.0 }, 0.36)
    const dirLen = Math.hypot(driftX, -1, driftZ) || 1
    for (let b = 1; b <= beads; b++) {
      const frac = Math.min(1, (b - 0.15 + rand() * 0.22) / beads)
      const dist = len * frac
      const bx = vx + (driftX / dirLen) * dist
      const by = s.y + (-1 / dirLen) * dist
      const bz = vz + (driftZ / dirLen) * dist
      // Teardrops swell gently toward the lowest glowing pendant tip.
      const br = 0.032 + frac * 0.044
      bd.addOctaCrystal(
        bx, by, bz,
        br, br * (1.45 + frac * 0.4), br,
        4, col, beadCol,
        WONDER_MODE_BIOLUM, 0.78, 1.0,
        (vPhase + frac * 0.35) % 1, ang,
      )
    }
  }
}

function emitMossGlow(
  bd: WonderBuilder,
  s: BiolumSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const pads = lod === 0 ? s.count : lod === 1 ? Math.max(2, s.count - 1) : 1
  const seg = lod === 0 ? 8 : 6

  for (let k = 0; k < pads; k++) {
    const ang = (k / Math.max(1, pads)) * Math.PI * 2 + rand() * 0.6
    const dist = k === 0 ? 0 : s.size * (0.4 + rand() * 0.45)
    const mx = s.x + Math.cos(ang) * dist
    const mz = s.z + Math.sin(ang) * dist
    const r = (0.34 + rand() * 0.34) * (k === 0 ? 1.15 : 0.85)
    const h = 0.12 + rand() * 0.1
    const col = k % 2 === 0 ? pal.biolumPrimary : pal.biolumSecondary
    const rim = lerpRGB(MOSS_BASE, col, 0.45)

    // Low velvety cushion strictly under 0.25 m tall.
    bd.addTaperedAxisMesh(
      mx, s.y, mz, 0, 1, 0,
      [
        { r: r * 1.05, h: 0, col: rim, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.2 },
        { r: r * 0.72, h: h * 0.78, col: lerpRGB(rim, col, 0.65), mode: WONDER_MODE_BIOLUM, inner: 0.58, sparkle: 0.55 },
        { r: 0.02, h: h, col, mode: WONDER_MODE_BIOLUM, inner: 0.82, sparkle: 0.65 },
      ],
      seg, (phase + k * 0.21) % 1, lod === 0 ? 5 : 0, 0.1, rand() * Math.PI * 2, false, false,
    )
  }
}

export function buildBiolumFlora(
  bd: WonderBuilder,
  c: CavernPlacement,
  sites: readonly BiolumSite[],
  pal: BiomeWonderPalette,
  lod: WonderLod,
): number {
  let built = 0
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i]
    const cp = bd.checkpoint()
    if (s.kind === 'mushroom-ring') {
      emitMushroomRing(bd, s, pal, lod)
    } else if (s.kind === 'hanging-vines') {
      emitHangingVines(bd, s, pal, lod)
    } else {
      emitMossGlow(bd, s, pal, lod)
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      continue
    }
    built++
  }
  return built
}
