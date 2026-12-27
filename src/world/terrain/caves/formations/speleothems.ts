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
import type { CavernRockMesh } from '../cavernVolume'
import { type RockHit, type RockSampler, rockSampler } from './surface'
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

/** The first two rings lie on the actual vault. Interpolate the roof normals
 * through the shoulder so grazing light continues across the join. */
function emitDrip(
  bd: WonderBuilder, s: SpeleothemSite, pal: BiomeWonderPalette, lod: WonderLod,
  sample: RockSampler, small = false,
): boolean {
  const up = s.kind === 'stalagmite'
  const dir = up ? 1 : -1
  const centre = sample(s.x, s.z, s.y, up, up ? 1.5 : 1.2)
  if (!centre) return false
  const sides = (small ? [9, 6, 5] : [18, 9, 7])[lod]
  const rings = (small ? [8, 5, 4] : [12, 8, 6])[lod]
  const base = bd.pos.length / 3
  const phase = (s.seed % 251) * (2 * Math.PI / 251)
  const r = s.radius
  const rim: RockHit[] = []
  const rx: number[] = [], rz: number[] = []
  const ribs: number[] = []
  const flutes = lod === 0 && !small ? 5 : 3
  for (let i = 0; i < sides; i++) {
    const a = i * Math.PI * 2 / sides + phase
    const rib = Math.sin(flutes * a + phase + 0.57 * Math.sin(a * 2))
    const span = r * (3.25 + 0.25 * rib + 0.37 * Math.cos(a * 3 + phase))
    let dx = span * Math.cos(a), dz = span * Math.sin(a)
    let hit = sample(s.x + dx, s.z + dz, centre.y, up, 1.6 * span)
    // Follow a narrowing ledge inwards instead of bridging empty space.
    for (let j = 0; !hit && j < 3; j++) {
      dx *= 0.75; dz *= 0.75
      hit = sample(s.x + dx, s.z + dz, centre.y, up, span)
    }
    if (!hit) return false
    rim.push(hit)
    rx.push(dx); rz.push(dz); ribs.push(rib)
  }
  const length = Math.max(0.55, s.length + dir * (s.y - centre.y))
  for (let j = 0; j < rings; j++) {
    const t = j < 2 ? 0 : (j - 2) / (rings - 2)
    const u = j < 2 ? 0 : 0.064 + t * 0.936
    const taper = up ? Math.pow(1 - t, 0.46) : Math.pow(1 - t, 1.55)
    const width = j === 0 ? 1 : j === 1 ? 0.68 : (0.35 * taper + 0.024) * (1 + 0.052 * Math.sin(phase + 14 * t))
    const f = Math.min(1, 2 * u)
    const wet = f * f * (3 - 2 * f)
    const tone = lerpRGB(pal.stone, pal.wetStone, wet)
    for (let i = 0; i < sides; i++) {
      const rib = ribs[i]
      const w = width * (1 + (j < 2 ? 0 : 0.095 * rib))
      const x = s.x + rx[i] * w, z = s.z + rz[i] * w
      const host = j === 0 ? rim[i] : j === 1 ? sample(x, z, centre.y, up, 4 * r) : centre
      if (!host) return false
      const slope = (rim[i].y - centre.y) * w * (1 - t)
      const y = j === 0 ? host.y - dir * host.embed : j === 1 ? host.y + dir * 0.042
        : centre.y + slope + dir * u * length
      if (j < 2) bd.roots.push(bd.pos.length, host.nx, host.ny, host.nz, j === 0 ? 1 : 0.88)
      const light = host.light * (1 + wet * (0.49 + 0.12 * rib))
      bd.rockData.push(j < 2 ? host.skin : -wet, light, host.glow, host.volcanic)
      bd.fill.push(host.fill)
      bd.mouth.push(host.mouth)
      bd.vertex(x, y, z, scaleRGB(tone, light), WONDER_MODE_STONE, 0, wet, phase)
      if (j === 0) continue
      const a = base + (j - 1) * sides + i
      const b = i + 1 < sides ? a + 1 : a + 1 - sides
      if (up) bd.idx.push(a, a + sides, b, b, a + sides, b + sides)
      else bd.idx.push(a, b, a + sides, b, b + sides, a + sides)
    }
  }
  const tip = bd.vertex(s.x, centre.y + dir * length, s.z, pal.wetStone, WONDER_MODE_STONE, 0, 1, phase)
  bd.rockData.push(-1, centre.light * 1.5, centre.glow, centre.volcanic)
  bd.fill.push(centre.fill)
  bd.mouth.push(centre.mouth)
  for (let i = 0; i < sides; i++) {
    const a = tip - sides + i, b = i + 1 < sides ? a + 1 : tip - sides
    if (up) bd.idx.push(a, tip, b)
    else bd.idx.push(a, b, tip)
  }
  return true
}

export function buildSpeleothems(
  bd: WonderBuilder, c: CavernPlacement, sites: readonly SpeleothemSite[],
  pal: BiomeWonderPalette, lod: WonderLod, rock?: CavernRockMesh,
): number {
  if (!rock || !sites.length) return 0
  const sample = rockSampler(rock)
  let built = 0
  function place(s: SpeleothemSite, small = false) {
    const cp = bd.checkpoint()
    if (!emitDrip(bd, s, pal, lod, sample, small) || verticesReachClearLane(c, bd.pos, cp.pos)) {
      bd.rollback(cp)
      return false
    }
    built++
    return true
  }
  for (let i = 0; i < sites.length; i += lod === 2 ? 2 : 1) {
    const s = sites[i]
    if (!place(s) || s.kind !== 'curtain') continue
    const angle = s.seed % 67
    for (const offset of [-1.55, 1.9]) {
      const distance = offset * s.radius
      place({ ...s, x: s.x + distance * Math.cos(angle), z: s.z + distance * Math.sin(angle),
        length: s.length * (offset < 0 ? 0.67 : 0.43), radius: s.radius * 0.46, seed: s.seed + 31 }, true)
    }
  }
  return built
}
