/**
 * Pillar 1: Sculpted Dripstone Speleothems (#805 Track B).
 *
 * Procedurally builds ribbed, tapered ceiling stalactites, wall-hugging stalagmites, and
 * folded flowstone curtains keyed to each cavern's biome geology (karst limestone,
 * volcanic basalt, glacial icicles, sandstone ochre, mossy slate).
 *
 * Strict #705 clearance:
 *  - Hanging stone clears the higher of the planned floor and the driven ground.
 *  - Check every vertex, including the roof seams, before accepting a formation.
 */
import { drain } from '../../../../core/sliced'
import { rng } from '../../noise'
import type { HeightSampler } from '../../sampler'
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
  fitHangingStone,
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
  sample: RockSampler, c: CavernPlacement, ground: HeightSampler,
): boolean {
  const startFloat = bd.pos.length
  const up = s.kind === 'stalagmite'
  const dir = up ? 1 : -1
  const centre = sample(s.x, s.z, s.y, up, up ? 1.5 : 1.2)
  if (!centre) return false
  const sheet = s.kind === 'curtain'
  const sides = (sheet ? [18, 14, 8] : [18, 9, 7])[lod]
  const phase = (s.seed % 251) * (2 * Math.PI / 251)
  const r = s.radius
  const rim: RockHit[] = []
  const rx: number[] = [], rz: number[] = []
  const flutes = lod === 0 ? 5 : 3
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
    rx.push(dx); rz.push(dz)
  }
  const length = Math.max(0.55, s.length + dir * (s.y - centre.y))
  const triangle = (a: number, b: number, d: number) => {
    if (up) bd.idx.push(a, d, b)
    else bd.idx.push(a, b, d)
  }
  const join = (from: number[], to: number[]) => {
    for (let i = 0; i < from.length; i++) {
      const k = (i + 1) % from.length
      triangle(from[i], from[k], to[i])
      triangle(from[k], to[k], to[i])
    }
  }
  const point = (x: number, y: number, z: number, host: RockHit, u: number, rib: number) => {
    const f = Math.min(1, 2 * u)
    const wet = f * f * (3 - 2 * f)
    const tone = lerpRGB(pal.stone, pal.wetStone, wet)
    const light = host.light * (1 + wet * (0.39 + 0.16 * rib))
    bd.rockData.push(wet ? -wet : host.skin, light, host.glow, host.volcanic)
    bd.fill.push(host.fill)
    bd.mouth.push(host.mouth)
    return bd.vertex(x, y, z, scaleRGB(tone, light), WONDER_MODE_STONE, 0, wet, phase)
  }
  let ring: number[] = []
  for (let j = 0; j < 2; j++) {
    const row: number[] = []
    for (let i = 0; i < sides; i++) {
      const w = j === 0 ? 1 : 0.68
      const x = s.x + rx[i] * w, z = s.z + rz[i] * w
      const host = j === 0 ? rim[i] : sample(x, z, centre.y, up, 4 * r)
      if (!host) return false
      bd.roots.push(bd.pos.length, host.nx, host.ny, host.nz, j === 0 ? 1 : 0.88)
      row.push(point(x, host.y + dir * (j === 0 ? -host.embed : 0.042), z, host, 0, 0))
    }
    join(ring, row)
    ring = row
  }

  // The saddle is two round sections with one common chord. Omit the
  // chord on the way down from the roof, then walk it in opposite directions
  // on the two lobes. The same corner indices carry the normals through.
  const tau = Math.PI * 2
  const half = Math.floor(sides / 2)
  const joint = Math.atan2(c.dirZ, c.dirX) + 0.48 * Math.sin(phase)
  const start = sheet ? (sides + Math.round((joint - phase) * sides / tau) % sides) % sides : 0
  const angle = sheet ? joint : phase
  const cs = Math.cos(angle), sn = Math.sin(angle)
  const shoulder = sheet ? 0.255 : 0.085
  const radius = r * (sheet ? 0.79 : 1.14)
  const offset = radius * Math.cos(Math.PI / (half + 1))
  const around = (i: number, side: number) => side === 0 ? tau * i / sides
    : (2 * i + 1) * Math.PI / (half + 1) - side * Math.PI / 2
  ring = ring.slice(start).concat(ring.slice(0, start))
  if (sheet) {
    for (const u of lod === 2 ? [shoulder] : [0.095, shoulder]) {
      const row: number[] = []
      for (let i = 0; i < sides; i++) {
        const side = i < half ? 1 : -1
        const a = around(i % half, side)
        const x = radius * Math.cos(a), z = side * offset + radius * Math.sin(a)
        const flare = u === shoulder ? 0 : 0.34
        const k = (i + start) % sides
        const dx = (cs * x - sn * z) * (1 - flare) + rx[k] * flare * 0.68
        const dz = (sn * x + cs * z) * (1 - flare) + rz[k] * flare * 0.68
        const y = centre.y - u * length + (rim[k].y - centre.y) * flare
        row.push(point(s.x + dx, y, s.z + dz, centre, u, 0))
      }
      join(ring, row)
      ring = row
    }
  }

  // Narrow each lobe around its own bent axis, ending on a rounded cap.
  const drop = (first: number[], side: number) => {
    const n = first.length
    const rows = (sheet ? [14, 6, 3] : [9, 5, 3])[lod]
    const spin = phase + side * 1.8
    const short = side < 0
    const height = length * (short ? 0.68 + 0.06 * Math.sin(phase) : 1)
    const cap = Math.min(radius * 0.38, up ? 0.14 : 0.077)
    const baseY = length * shoulder
    let row = first
    let cx = s.x, cz = s.z
    // For a fork the saddle already supplied row zero. Carry its exact
    // section into the taper before introducing bend and fluting.
    for (let j = sheet ? 1 : 0; j < rows; j++) {
      const t = Math.min(1, j / (rows - 2))
      const round = j === rows - 1
      const h = baseY + t * (height - cap - baseY) + (round ? 0.72 * cap : 0)
      const bend = 0.14 * (Math.sin(3.5 * t + spin) - (sheet ? Math.sin(spin) : 0)) + 0.11 * t
      const spread = side * (offset / r + 0.18 * t)
      cx = s.x + r * (cs * bend - sn * spread)
      cz = s.z + r * (sn * bend + cs * spread)
      const taper = Math.pow(1 - t, up ? 0.56 : 1.12)
      const width = round ? 0.69 * cap : cap + (radius - cap) * taper
      const rings = 0.066 * Math.sin(21 * t + spin + 1.4 * Math.sin(5 * t))
      const relief = (1 - t) * (sheet ? Math.min(1, 3 * t) : 1)
      const next: number[] = []
      for (let i = 0; i < n; i++) {
        const a = angle + around(i, side)
        const rib = Math.sin((n > 12 ? 5 : 3) * a + spin + 0.64 * t + 0.25 * Math.sin(2 * a))
        const w = width * (1 + (rings + 0.14 * rib) * relief)
        const slope = sheet ? 0 : (rim[i].y - centre.y) * 0.33 * (1 - t) ** 2
        next.push(point(cx + w * Math.cos(a), centre.y + slope + dir * h, cz + w * Math.sin(a),
          centre, sheet ? shoulder + (1 - shoulder) * (h - baseY) / (height - baseY) : h / height,
          sheet ? rib * Math.min(1, 3 * t) : rib))
      }
      join(row, next)
      row = next
    }
    const tip = point(cx, centre.y + dir * height, cz, centre, 1, 0)
    for (let i = 0; i < n; i++) triangle(row[i], row[(i + 1) % n], tip)
  }
  if (sheet) {
    drop(ring.slice(0, half + 1), 1)
    drop([...ring.slice(half), ring[0]], -1)
  } else drop(ring, 0)
  if (up) return !verticesReachClearLane(c, bd.pos, startFloat, 0.45, ground)
  const free = startFloat + 2 * sides * 3
  return fitHangingStone(c, bd.pos, startFloat, ground, i => i < free ? bd.pos[i + 1] : centre.y)
}

export function buildSpeleothems(...args: Parameters<typeof speleothemSteps>): number {
  return drain(speleothemSteps(...args))
}

/** `buildSpeleothems`, one stone at a time: a hall full of them held a frame of play for 10 ms on a fast computer (#1477). */
export function* speleothemSteps(
  bd: WonderBuilder, c: CavernPlacement, sites: readonly SpeleothemSite[],
  pal: BiomeWonderPalette, lod: WonderLod, rock?: CavernRockMesh, ground?: HeightSampler,
): Generator<void, number> {
  if (!rock || !ground || !sites.length) return 0
  const sample = rockSampler(rock)
  let built = 0
  for (let i = 0; i < sites.length; i += lod === 2 ? 2 : 1) {
    yield
    const cp = bd.checkpoint()
    const start = bd.roots.length
    if (!emitDrip(bd, sites[i], pal, lod, sample, c, ground)) {
      bd.rollback(cp)
      continue
    }
    // Only reserve the roof under skirts that survived the lane and rock checks.
    const { kind, x, z } = sites[i]
    if (kind !== 'stalagmite') {
      let radiusSq = 0
      for (let k = start; k < bd.roots.length; k += 5) {
        const p = bd.roots[k]
        radiusSq = Math.max(radiusSq, (bd.pos[p] - x) ** 2 + (bd.pos[p + 2] - z) ** 2)
      }
      bd.hangingRoots.push({ x, z, radius: Math.sqrt(radiusSq) })
    }
    built++
  }
  return built
}
