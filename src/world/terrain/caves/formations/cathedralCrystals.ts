/**
 * Pillar 2: Giant Cathedral Crystal Spires & Luminous Geode Alcoves (#805 Track B).
 *
 * Complements `caveFinds.ts` with monumental multi-prism cathedral crystal clusters anchored on
 * chamber flanks and deep branch pockets, plus split luminous wall geode alcoves along outer
 * gallery walls. Uses biome-keyed palettes (emerald/cyan Alpine, ember-amber Volcanic,
 * glacial-opal Ice, violet/teal Mire, turquoise/coral Tropic, desert-rose/gold Desert/Ares).
 */
import { rng } from '../../noise'
import {
  CLEAR_LANE_HALF,
  type CavernPlacement,
  clearLaneDistance,
  isBurrow,
} from '../cavernShape'
import {
  type AlcoveSpot,
  type BiomeWonderPalette,
  type RockSurfaceBuckets,
  WONDER_MODE_CRYSTAL,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface CathedralCrystalSite {
  kind: 'spire-cluster' | 'geode-alcove'
  x: number
  y: number
  z: number
  nx: number
  ny: number
  nz: number
  scale: number
  light: number
  paletteSlot: 0 | 1 | 2
  seed: number
}

const WHITE_TINT = { r: 0.94, g: 0.97, b: 1.0 }

/**
 * Plan giant cathedral crystal spire clusters in chamber/branch alcoves and glowing geode
 * pockets along interior cave walls.
 */
export function planCathedralCrystals(
  c: CavernPlacement,
  buckets: RockSurfaceBuckets,
  alcoves: readonly AlcoveSpot[],
  occupiedSpots?: { x: number; z: number; r: number }[],
): CathedralCrystalSite[] {
  const rand = rng((c.seed ^ 0xca7ed2a) >>> 0)
  const sites: CathedralCrystalSite[] = []

  // 1. Monumental cathedral crystal spire clusters on wide chamber and branch alcove floors.
  const totalBranches = (c.branches?.length ?? 0) + (c.subBranches?.length ?? 0)
  const spireQuota = isBurrow(c)
    ? Math.min(2, Math.max(1, alcoves.length))
    : Math.min(5, Math.max(1, Math.min(alcoves.length, 1 + Math.floor(totalBranches * 0.5) + (c.chambers?.length ?? 0) + (c.archetype === 'grand-cathedral' ? 1 : 0))))
  for (let i = 0; i < alcoves.length && sites.length < spireQuota; i++) {
    const a = alcoves[i]
    if (a.ceilingClearance < 3.6) continue
    if (occupiedSpots?.some(o => Math.hypot(o.x - a.x, o.z - a.z) < o.r + a.radius + 2.8)) continue
    if (sites.some(s => Math.hypot(s.x - a.x, s.z - a.z) < 6.5)) continue
    const maxScale = Math.min(4.6, a.ceilingClearance * 0.52)
    const scale = Math.min(maxScale, (c.archetype === 'grand-cathedral' ? 2.6 : 1.9) + rand() * 1.45)
    sites.push({
      kind: 'spire-cluster',
      x: a.x,
      y: a.y - 0.2,
      z: a.z,
      nx: 0,
      ny: 1,
      nz: 0,
      scale,
      light: 0.65,
      paletteSlot: (sites.length % 3) as 0 | 1 | 2,
      seed: (c.seed ^ (sites.length * 0x517cc1b7) ^ 0x101) >>> 0,
    })
    occupiedSpots?.push({ x: a.x, z: a.z, r: Math.max(2.0, a.radius) })
  }
  const spireCount = sites.length

  // 2. Luminous split wall geode alcoves along gallery and branch walls at headlight height.
  const geodeQuota = isBurrow(c)
    ? 1
    : Math.min(6, 2 + (c.branches?.length ?? 0) + Math.floor(c.length / 75))
  const addGeodes = (pool: readonly { x: number; y: number; z: number; nx: number; ny: number; nz: number; s: number; t: number; heightAboveFloor: number; light: number }[], q: number) => {
    let added = 0
    for (let tries = 0; tries < q * 24 && added < q && pool.length > 0; tries++) {
      const a = pool[Math.floor(rand() * pool.length)]
      if (a.heightAboveFloor < 1.1 || a.heightAboveFloor > 3.6) continue
      if (Math.abs(a.ny) > 0.34) continue
      if (clearLaneDistance(c, a.s, a.t) < CLEAR_LANE_HALF + 0.95) continue
      if (sites.some(s => Math.hypot(s.x - a.x, s.y - a.y, s.z - a.z) < 7.5)) continue
      sites.push({
        kind: 'geode-alcove',
        x: a.x,
        y: a.y,
        z: a.z,
        nx: a.nx,
        ny: a.ny,
        nz: a.nz,
        scale: 0.85 + rand() * 0.55,
        light: a.light,
        paletteSlot: ((sites.length + 1) % 3) as 0 | 1 | 2,
        seed: (c.seed ^ (sites.length * 0x85ebca6b) ^ 0x202) >>> 0,
      })
      added++
    }
  }

  for (let bi = 0; bi < buckets.branchWalls.length; bi++) {
    addGeodes(buckets.branchWalls[bi], 1)
  }
  addGeodes(buckets.walls, Math.max(0, geodeQuota - (sites.length - spireCount)))

  return sites
}

function pickCrystalColour(pal: BiomeWonderPalette, slot: 0 | 1 | 2) {
  return slot === 0 ? pal.crystalPrimary : slot === 1 ? pal.crystalSecondary : pal.crystalAccent
}

function emitSpireCluster(
  bd: WonderBuilder,
  s: CathedralCrystalSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const primary = pickCrystalColour(pal, s.paletteSlot)
  const accent = pickCrystalColour(pal, ((s.paletteSlot + 1) % 3) as 0 | 1 | 2)

  // Terraced stone bedrock plinth grounding the cathedral crystal crown cleanly into the cave floor.
  const plinthR = Math.min(1.65, s.scale * 0.42)
  const stoneBase = scaleRGB(pal.stone, s.light * 0.82)
  const stoneTop = scaleRGB(pal.wetStone, s.light * 0.96)
  bd.addTaperedAxisMesh(
    s.x, s.y, s.z, 0, 1, 0,
    [
      { r: plinthR * 1.18, h: 0, col: stoneBase, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.25 },
      { r: plinthR * 0.88, h: 0.34, col: stoneTop, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.42 },
      { r: plinthR * 0.46, h: 0.56, col: stoneTop, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.48 },
    ],
    lod === 0 ? 10 : 7, phase, lod === 0 ? 5 : 0, 0.08, rand() * Math.PI * 2, false, true,
  )

  // Multi-prism cathedral crown: 1 towering hero spire + surrounding splayed medium & small prisms.
  const prismCount = lod === 0 ? 9 : lod === 1 ? 5 : 3
  const sides = lod === 0 ? 6 : 5
  for (let k = 0; k < prismCount; k++) {
    const isHero = k === 0
    const tier = isHero ? 0 : k <= 3 ? 1 : 2
    const ang = (k / Math.max(1, prismCount - 1)) * Math.PI * 2 + (rand() - 0.5) * 0.45
    const tilt = isHero ? 0.08 + rand() * 0.1 : tier === 1 ? 0.26 + rand() * 0.22 : 0.48 + rand() * 0.3
    const radialOff = isHero ? 0 : plinthR * (tier === 1 ? 0.32 : 0.56)
    const len = s.scale * (isHero ? 1.0 : tier === 1 ? 0.58 + rand() * 0.22 : 0.32 + rand() * 0.18)
    const rad = Math.max(0.11, len * (isHero ? 0.13 : 0.155))
    const col = k % 3 === 2 ? accent : primary
    const footCol = lerpRGB(scaleRGB(col, 0.88), WHITE_TINT, 0.38)
    const tipCol = scaleRGB(col, 1.08)

    const dx = Math.sin(tilt) * Math.cos(ang)
    const dy = Math.cos(tilt)
    const dz = Math.sin(tilt) * Math.sin(ang)

    bd.addCrystalPrism(
      s.x + Math.cos(ang) * radialOff,
      s.y + 0.32,
      s.z + Math.sin(ang) * radialOff,
      dx, dy, dz,
      len, rad, sides,
      footCol, tipCol,
      WONDER_MODE_CRYSTAL, 0.28, 1.0,
      (phase + k * 0.11) % 1, rand() * Math.PI * 2,
    )
  }
}

function emitGeodeAlcove(
  bd: WonderBuilder,
  s: CathedralCrystalSite,
  pal: BiomeWonderPalette,
  lod: WonderLod,
): void {
  const rand = rng(s.seed)
  const phase = rand()
  const primary = pickCrystalColour(pal, s.paletteSlot)
  const accent = pickCrystalColour(pal, ((s.paletteSlot + 1) % 3) as 0 | 1 | 2)

  // Outer sculpted split stone rind jutting proudly from the cave wall.
  const rindOuter = scaleRGB(pal.stone, s.light * 0.85)
  const rindBand = lerpRGB(scaleRGB(pal.wetStone, s.light), primary, 0.34)
  const r = s.scale
  const depth = r * 0.48
  const seg = lod === 0 ? 12 : lod === 1 ? 8 : 6

  bd.addTaperedAxisMesh(
    s.x - s.nx * 0.18, s.y - s.ny * 0.18, s.z - s.nz * 0.18,
    s.nx, s.ny, s.nz,
    [
      { r: r * 1.08, h: 0, col: rindOuter, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.25 },
      { r: r * 0.96, h: depth * 0.65, col: rindOuter, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.38 },
      { r: r * 0.82, h: depth, col: rindBand, mode: WONDER_MODE_STONE, inner: 0, sparkle: 0.55 },
      { r: r * 0.52, h: depth * 0.28, col: scaleRGB(primary, 0.65), mode: WONDER_MODE_CRYSTAL, inner: 0.5, sparkle: 0.65 },
      { r: 0.04, h: depth * 0.12, col: scaleRGB(accent, 0.85), mode: WONDER_MODE_CRYSTAL, inner: 0.85, sparkle: 0.85 },
    ],
    seg, phase, lod === 0 ? 6 : 0, 0.07, rand() * Math.PI * 2, false, false,
  )

  // Inner rosette of crystal teeth lining the concave geode cup.
  const teeth = lod === 0 ? 9 : lod === 1 ? 5 : 3
  const sides = lod === 0 ? 5 : 4
  let ux = Math.abs(s.ny) < 0.9 ? -s.nz : 0
  let uy = Math.abs(s.ny) < 0.9 ? 0 : s.nz
  let uz = Math.abs(s.ny) < 0.9 ? s.nx : -s.ny
  const ul = Math.hypot(ux, uy, uz) || 1
  ux /= ul; uy /= ul; uz /= ul
  const vx = s.ny * uz - s.nz * uy
  const vy = s.nz * ux - s.nx * uz
  const vz = s.nx * uy - s.ny * ux

  for (let k = 0; k < teeth; k++) {
    const isCenter = k === 0
    const ang = (k / Math.max(1, teeth - 1)) * Math.PI * 2 + rand() * 0.4
    const radOff = isCenter ? 0 : r * (0.28 + rand() * 0.24)
    const bx = s.x + s.nx * (depth * 0.18) + (ux * Math.cos(ang) + vx * Math.sin(ang)) * radOff
    const by = s.y + s.ny * (depth * 0.18) + (uy * Math.cos(ang) + vy * Math.sin(ang)) * radOff
    const bz = s.z + s.nz * (depth * 0.18) + (uz * Math.cos(ang) + vz * Math.sin(ang)) * radOff
    const spread = isCenter ? 0.08 : 0.24
    const dx = s.nx + (ux * Math.cos(ang) + vx * Math.sin(ang)) * spread
    const dy = s.ny + (uy * Math.cos(ang) + vy * Math.sin(ang)) * spread
    const dz = s.nz + (uz * Math.cos(ang) + vz * Math.sin(ang)) * spread
    const col = k % 2 === 0 ? primary : accent
    const len = r * (isCenter ? 0.56 : 0.34 + rand() * 0.2)
    bd.addCrystalPrism(
      bx, by, bz, dx, dy, dz,
      len, Math.max(0.06, len * 0.22), sides,
      lerpRGB(col, WHITE_TINT, 0.35), col,
      WONDER_MODE_CRYSTAL, 0.4, 1.0,
      (phase + k * 0.09) % 1, rand() * Math.PI * 2,
    )
  }
}

export function buildCathedralCrystals(
  bd: WonderBuilder,
  c: CavernPlacement,
  sites: readonly CathedralCrystalSite[],
  pal: BiomeWonderPalette,
  lod: WonderLod,
): number {
  let built = 0
  for (let i = 0; i < sites.length; i++) {
    const s = sites[i]
    const cp = bd.checkpoint()
    if (s.kind === 'spire-cluster') {
      emitSpireCluster(bd, s, pal, lod)
    } else {
      emitGeodeAlcove(bd, s, pal, lod)
    }
    if (verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      continue
    }
    built++
  }
  return built
}
