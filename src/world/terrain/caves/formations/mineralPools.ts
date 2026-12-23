/**
 * Pillar 4: Luminous Mineral Rimstone Pools (#805 Track B).
 *
 * Sculpted two-tier stepped travertine/rimstone basins cradling glowing turquoise, sapphire,
 * teal-violet, or warm amber mineral water surfaces recessed cleanly into wide chamber and
 * branch side alcoves.
 *
 * Strict #705 and #498 safety:
 *  - Placed strictly in wide chamber/branch alcoves outside `CLEAR_LANE_HALF` and turnaround rooms.
 *  - Basin lip stays flush with floor height (`<= 0.24 m` above floor, well under `UNDER_GAP = 0.45 m`)
 *    and adds zero physics colliders so vehicles glide cleanly without snagging and zero liquid-FX
 *    (`#498`) conflict occurs.
 */
import { rng } from '../../noise'
import { type CavernPlacement, isBurrow } from '../cavernShape'
import {
  type AlcoveSpot,
  type BiomeWonderPalette,
  WONDER_MODE_CRYSTAL,
  WONDER_MODE_POOL,
  WONDER_MODE_STONE,
  type WonderBuilder,
  type WonderLod,
  lerpRGB,
  scaleRGB,
  verticesReachClearLane,
} from './types'

export interface MineralPoolSite {
  x: number
  y: number
  z: number
  radius: number
  /** Elongation ratio along major axis (1.15..1.45) for organic kidney/terrace silhouettes. */
  aspect: number
  yaw: number
  /** True when the basin includes an upper stepped cascade tier behind the main pool. */
  tiered: boolean
  seed: number
}

export function planMineralPools(
  c: CavernPlacement,
  alcoves: readonly AlcoveSpot[],
  pal: BiomeWonderPalette,
  occupiedSpots?: { x: number; z: number; r: number }[],
): MineralPoolSite[] {
  if (!pal.hasPools || alcoves.length === 0) return []
  const rand = rng((c.seed ^ 0x9001b45) >>> 0)
  const sites: MineralPoolSite[] = []
  const maxPools = isBurrow(c)
    ? 1
    : Math.min(4, Math.max(1, 1 + Math.floor((c.branches?.length ?? 0) * 0.75) + (c.archetype === 'grand-cathedral' ? 1 : 0)))

  for (let i = 0; i < alcoves.length; i++) {
    if (sites.length >= maxPools) break
    const a = alcoves[i]
    if (a.radius < 1.35) continue
    const poolRadius = Math.min(2.6, Math.max(1.25, a.radius * 0.95))
    if (occupiedSpots?.some(o => Math.hypot(o.x - a.x, o.z - a.z) < o.r + poolRadius + 2.8)) continue
    if (sites.some(p => Math.hypot(p.x - a.x, p.z - a.z) < p.radius + poolRadius + 4.5)) continue
    sites.push({
      x: a.x,
      y: a.y,
      z: a.z,
      radius: poolRadius,
      aspect: 1.18 + rand() * 0.28,
      yaw: a.yaw + (rand() - 0.5) * 0.5,
      tiered: poolRadius >= 1.55,
      seed: (c.seed ^ (sites.length * 0x45d9f3b) ^ 0x401) >>> 0,
    })
    occupiedSpots?.push({ x: a.x, z: a.z, r: poolRadius + 0.5 })
  }

  return sites
}

function emitRimstoneBasin(
  bd: WonderBuilder,
  cx: number, floorY: number, cz: number,
  rx: number, rz: number,
  rimH: number,
  yaw: number,
  pal: BiomeWonderPalette,
  seg: number,
  phase: number,
  seed: number,
): void {
  const rand = rng(seed)
  const ph1 = rand() * Math.PI * 2
  const ph2 = rand() * Math.PI * 2
  const cosY = Math.cos(yaw), sinY = Math.sin(yaw)
  const outerCol = scaleRGB(pal.poolRim, 0.72)
  const lipCol = lerpRGB(scaleRGB(pal.poolRim, 1.12), pal.poolWater, 0.22)
  const innerCol = lerpRGB(scaleRGB(pal.poolRim, 0.52), pal.poolWater, 0.35)
  // Brighter mineral-foam shallow shore fading into a deeper, richer translucent pool heart.
  const waterEdge = lerpRGB(pal.poolWater, { r: 0.92, g: 0.98, b: 1.0 }, 0.34)
  const waterMid = pal.poolWater
  const waterCore = scaleRGB(pal.poolWater, 0.52)

  const worldPt = (lx: number, ly: number, lz: number): [number, number, number] => [
    cx + lx * cosY - lz * sinY,
    floorY + ly,
    cz + lx * sinY + lz * cosY,
  ]

  // Four concentric rings shaping a smooth sculpted travertine lip:
  // 0: outer skirt rooted into cave floor (-0.06 m)
  // 1: raised scalloped travertine crest (rimH)
  // 2: inner wet ledge (rimH - 0.05 m)
  // 3: water surface perimeter (rimH - 0.04 m)
  const outerRow: number[] = []
  const crestRow: number[] = []
  const innerRow: number[] = []
  const waterRow: number[] = []
  const waterMidRow: number[] = []

  for (let i = 0; i < seg; i++) {
    const a = (i / seg) * Math.PI * 2
    const scallop = 1 + 0.09 * Math.sin(a * 3 + ph1) + 0.05 * Math.sin(a * 5 + ph2)
    const ca = Math.cos(a), sa = Math.sin(a)
    const ux = ca * rx * scallop
    const uz = sa * rz * scallop

    // Outward normal approximation for skirt and crest.
    const onx = ca * cosY - sa * sinY
    const onz = ca * sinY + sa * cosY

    const p0 = worldPt(ux * 1.2, -0.06, uz * 1.2)
    const p1 = worldPt(ux * 1.0, rimH, uz * 1.0)
    const p2 = worldPt(ux * 0.85, rimH - 0.06, uz * 0.85)
    const p3 = worldPt(ux * 0.87, rimH - 0.04, uz * 0.87)
    const p4 = worldPt(ux * 0.48, rimH - 0.042, uz * 0.48)

    outerRow.push(bd.vertex(p0[0], p0[1], p0[2], onx * 0.7, 0.71, onz * 0.7, outerCol, WONDER_MODE_STONE, 0, 0.35, phase))
    crestRow.push(bd.vertex(p1[0], p1[1], p1[2], onx * 0.25, 0.96, onz * 0.25, lipCol, WONDER_MODE_STONE, 0, 0.62, phase))
    innerRow.push(bd.vertex(p2[0], p2[1], p2[2], -onx * 0.3, 0.95, -onz * 0.3, innerCol, WONDER_MODE_STONE, 0, 0.68, phase))
    waterRow.push(bd.vertex(p3[0], p3[1], p3[2], 0, 1, 0, waterEdge, WONDER_MODE_POOL, 0.86, 0.95, phase))
    waterMidRow.push(bd.vertex(p4[0], p4[1], p4[2], 0, 1, 0, waterMid, WONDER_MODE_POOL, 0.68, 0.98, phase))
  }

  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg
    // Outer slope skirt -> crest.
    bd.idx.push(outerRow[i], outerRow[j], crestRow[j], outerRow[i], crestRow[j], crestRow[i])
    // Crest -> inner wet ledge.
    bd.idx.push(crestRow[i], crestRow[j], innerRow[j], crestRow[i], innerRow[j], innerRow[i])
    // Shallow glowing edge -> mid-depth pool band.
    bd.idx.push(waterRow[i], waterRow[j], waterMidRow[j], waterRow[i], waterMidRow[j], waterMidRow[i])
  }

  // Deep translucent pool heart.
  const centerIdx = bd.vertex(
    cx, floorY + rimH - 0.045, cz,
    0, 1, 0,
    waterCore, WONDER_MODE_POOL, 0.48, 1.0, phase,
  )
  for (let i = 0; i < seg; i++) {
    const j = (i + 1) % seg
    bd.idx.push(centerIdx, waterMidRow[i], waterMidRow[j])
  }
}

export function buildMineralPools(
  bd: WonderBuilder,
  c: CavernPlacement,
  sites: readonly MineralPoolSite[],
  pal: BiomeWonderPalette,
  lod: WonderLod,
): number {
  const seg = lod === 0 ? 18 : lod === 1 ? 12 : 8
  let built = 0

  for (let i = 0; i < sites.length; i++) {
    const s = sites[i]
    const rand = rng(s.seed)
    const phase = rand()
    const cp = bd.checkpoint()

    // Main lower mineral pool basin (lip height 0.21 m, well below UNDER_GAP = 0.45 m).
    emitRimstoneBasin(
      bd, s.x, s.y, s.z,
      s.radius * s.aspect, s.radius,
      0.21, s.yaw, pal, seg, phase, s.seed,
    )

    // Optional stepped upper travertine terrace tucked behind the main basin (height 0.30 m).
    if (s.tiered && lod < 2) {
      const backOff = s.radius * 0.62
      const bx = s.x - Math.sin(s.yaw) * backOff
      const bz = s.z - Math.cos(s.yaw) * backOff
      emitRimstoneBasin(
        bd, bx, s.y, bz,
        s.radius * 0.68 * s.aspect, s.radius * 0.66,
        0.30, s.yaw + 0.35, pal, Math.max(8, seg - 4), (phase + 0.31) % 1, s.seed ^ 0x55,
      )
    }

    // Small mineral crystal cluster growing along the far rim of the basin for visual richness.
    if (lod < 2) {
      const crystalCount = lod === 0 ? 3 : 2
      const rimDist = s.radius * 0.92
      for (let k = 0; k < crystalCount; k++) {
        const a = s.yaw + Math.PI + (k - 1) * 0.45
        const px = s.x + Math.sin(a) * rimDist
        const pz = s.z + Math.cos(a) * rimDist
        const len = 0.28 + rand() * 0.26
        bd.addCrystalPrism(
          px, s.y + 0.08, pz,
          Math.sin(a) * 0.22, 1, Math.cos(a) * 0.22,
          len, 0.065 + rand() * 0.035, 5,
          lerpRGB(pal.poolWater, { r: 0.95, g: 0.98, b: 1 }, 0.4),
          pal.crystalPrimary,
          WONDER_MODE_CRYSTAL, 0.4, 0.95,
          (phase + k * 0.19) % 1, rand() * Math.PI * 2,
        )
      }
    }

    if (verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      continue
    }
    built++
  }

  return built
}
