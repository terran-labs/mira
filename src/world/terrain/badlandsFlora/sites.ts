/**
 * Where the Badlands' native plants stand (#864). Pure: no three.js and no renderer.
 *
 * Life follows the water. Cottonwoods line the rivers in loose, broken lines, so a river can be
 * followed from a rim by its trees. Old junipers hold the ledges, alone or in twos. Sagebrush lies
 * over the flats in long drifts with bare red ground between them, and soapweed and prickly pear
 * grow in a few small groups. A handful of clumps stand where a player arrives.
 *
 * Every player must get the same plants, because the trunks are solid. Placement uses integer
 * hashing, + - * / and sqrt. The arrival heading is an angle, so its sine and cosine are rounded to
 * 1/4096 before use, which removes any last digit two browsers might disagree on.
 */
import { wrapCoord, wrapDelta } from '../../../../shared/wrap'
import { drain, type SliceStep } from '../../../core/sliced'
import { nearEnclosurePlan } from '../caves/enclosurePlan'
import { forestOccupancy, onCliffFace } from '../forest'
import { SEA_LEVEL, type TerrainData } from '../generate'
import { lavaSurfaceAt } from '../lava'
import { clamp01, fbm, hash2, smoothstep, subSeed } from '../noise'
import { keepPlants, laidOnceSteps, madeGround, standing } from '../madeGround'
import { distanceToPolylineCapped } from '../raster'
import { ROAD_FLAT_HALF } from '../roadConstants'
import { LOOK_BADLANDS } from '../routeSurface'
import type { HeightSampler } from '../sampler'
import { SceneryOccupancy, structuralOccupancy } from '../sceneryOccupancy'
import { materializationPointOf } from '../spawn'

export const KINDS = ['cottonwood', 'juniper', 'sage', 'soapweed', 'pear'] as const
export type Kind = typeof KINDS[number]

/**
 * Each species at scale 1, in metres. `radius` is the widest any part of the model reaches from its
 * root (tests hold the models to it). `trunk` is the solid part, for the species that have one.
 */
export const SHAPE: Readonly<Record<Kind, {
  height: number; radius: number; min: number; max: number; tall: boolean
  /** The flattest ground normal the plant accepts, as the normal's y. */
  level: number
  /** How far it turns to the slope under it: 0 stays upright, 1 lies flat to it. */
  hug: number
  /** How much of the slope its foot is cut to while it stands: 1 follows the ground all round. */
  foot: number
  sink: number
  trunk?: { radius: number; height: number }
}>> = {
  cottonwood: { height: 9, radius: 5.2, min: .8, max: 1.22, tall: true, level: .84, hug: 0, foot: 0, sink: .2, trunk: { radius: .4, height: 4.2 } },
  juniper: { height: 3, radius: 1.75, min: .7, max: 1.32, tall: true, level: .8, hug: .08, foot: .5, sink: .16, trunk: { radius: .24, height: 1.5 } },
  sage: { height: .95, radius: .8, min: .55, max: 1.36, tall: false, level: .86, hug: .3, foot: 1, sink: .18 },
  soapweed: { height: 1.45, radius: .68, min: .75, max: 1.2, tall: false, level: .86, hug: .15, foot: 1, sink: .08 },
  pear: { height: .62, radius: .86, min: .7, max: 1.25, tall: false, level: .88, hug: .3, foot: 1, sink: .05 },
}

export interface Disc { x: number; z: number; radius: number }
export interface PlantSite {
  kind: Kind
  x: number; y: number; z: number
  /** Height as a multiple of the species' height, and width as a multiple of its radius. */
  scale: number
  girth: number
  yaw: number
  /** The way its stem points: the x and z of a unit vector (0, 0 is upright). */
  leanX: number
  leanZ: number
  /** How far its foot rises for each metre along x and z, so it meets the ground on every side. */
  tiltX: number
  tiltZ: number
  /** 0..1: this plant's place between its species' two shades. */
  tone: number
  /** Metres from the root to its widest reach, lean included. No two of these discs touch. */
  radius: number
  /** The solid trunk in metres, or 0 where a vehicle drives through. */
  trunkRadius: number
  trunkHeight: number
}

/** Metres every plant keeps from the centre of a pad nobody arrives on, by its nearest leaf. */
export const PAD_CLEAR = { tall: 52, low: 34 } as const
/**
 * The same round the arrival pad, where the first view must not be empty: soft plants from the ring
 * that already keeps free of grass, junipers from 38 m, and the great cottonwoods no nearer than before.
 */
export const ARRIVAL_CLEAR: Readonly<Record<Kind, number>> = { cottonwood: 52, juniper: 38, sage: 20, soapweed: 20, pear: 20 }
/** The open lane from the pad along the arrival heading: half its width and its length. */
export const LANE = { half: 12, length: 140 } as const
/** Metres of dry bank between any leaf and the edge of a river, lake or pool. */
export const WATER_CLEAR = 1
/** Lowest dry ground a plant takes, above the sea. This also keeps to the back of every beach. */
export const DRY_HEIGHT = 3.5
export const MAX_SITES = 6500

const unit = (h: number) => (h >>> 0) / 4294967296
/** Unit vectors round a circle, as literals: eight compass points and the eight between them. */
const C = .9238795325112867, S = .3826834323650898, D = .7071067811865476
const RING = [
  [1, 0], [C, S], [D, D], [S, C], [0, 1], [-S, C], [-D, D], [-C, S],
  [-1, 0], [-C, -S], [-D, -D], [-S, -C], [0, -1], [S, -C], [D, -D], [C, -S],
] as const

/** The arrival point and the unit vector a player faces there. */
export function arrivalFrame(sampler: HeightSampler): { x: number; z: number; fx: number; fz: number } {
  const pad = materializationPointOf(sampler)
  const fx = -Math.round(Math.sin(pad.heading) * 4096) / 4096, fz = -Math.round(Math.cos(pad.heading) * 4096) / 4096
  const n = Math.sqrt(fx * fx + fz * fz) || 1
  return { x: pad.x, z: pad.z, fx: fx / n, fz: fz / n }
}

/** A stream of numbers in 0..1 that belongs to one clump, so no clump can move another. */
function stream(a: number, b: number, seed: number) {
  let i = 0
  return () => unit(hash2(a * 7919 + i++, b, seed))
}

/**
 * Every plant of a world saved or linked with the old Badlands look: Mars itself stays bare (owner, #864). `keepOut` adds discs nothing may touch: the mushroom grottos,
 * and any animal homes the world gives. Empty on every other world.
 */
export function badlandsPlantSites(data: TerrainData, sampler: HeightSampler, keepOut: readonly Disc[] = []): PlantSite[] {
  return drain(badlandsSiteSteps(data, sampler, keepOut)).sites
}

/**
 * `badlandsPlantSites`, a little at a time, on the ground as it now is: the plants were laid out on the ground the world was
 * made with (madeGround.ts), so a player's brush moves the plants it reaches and no others. `laid`: all of those, the most
 * that can ever stand.
 */
export function* badlandsSiteSteps(data: TerrainData, now: HeightSampler, keepOut: readonly Disc[] = []): Generator<SliceStep, { sites: PlantSite[]; laid: readonly PlantSite[] }> {
  if (Math.round(data.settings.look) !== LOOK_BADLANDS) return { sites: [], laid: [] }
  const made = madeGround(now), own = made === now
  const laid = yield* laidOnceSteps(now, `badlands plants ${keepOut.map(d => `${d.x},${d.z},${d.radius}`).join()}`, () => lay(own ? data : made.data, made, keepOut))
  // Here too, or a world nobody has shaped yet would hold a piece with a juniper through its floor.
  keepPlants(data, 'badlands', laid, p => p.radius + WATER_CLEAR)
  if (own) return { sites: laid, laid }
  const sites = standing(now, 'badlands', (x, z, world) => lavaSurfaceAt(world.lava, x, z, SEA_LEVEL), laid, p => ({
    radius: p.radius + WATER_CLEAR, up: SHAPE[p.kind].level, dry: DRY_HEIGHT, road: ROAD_FLAT_HALF + p.radius + data.cell + (SHAPE[p.kind].tall ? 3 : .5),
  }))
  // One that was carried stands on another slope: its foot is cut again.
  const normal = { x: 0, y: 1, z: 0 }, kept = new Set(laid)
  return { laid, sites: sites.map(p => {
    if (kept.has(p)) return p
    now.normalAt(p.x, p.z, normal)
    const { gap, tiltX, tiltZ } = foot(now, p.kind, p.girth, p.x, now.heightAt(p.x, p.z), p.z, normal)
    return { ...p, y: now.heightAt(p.x, p.z) - SHAPE[p.kind].sink * p.scale - gap, tiltX, tiltZ }
  }) }
}

/** The cut of a plant's foot to the slope, and the widest gap that is left anywhere round it. */
function foot(sampler: HeightSampler, kind: Kind, girth: number, x: number, y: number, z: number, normal: { x: number; y: number; z: number }) {
  const shape = SHAPE[kind], reach = shape.trunk ? shape.trunk.radius * girth * 1.6 : shape.radius * girth * .55
  const tiltX = -normal.x / normal.y * shape.foot, tiltZ = -normal.z / normal.y * shape.foot
  let gap = 0
  for (const [dx, dz] of RING) gap = Math.max(gap, y + (tiltX * dx + tiltZ * dz) * reach - sampler.heightAt(x + dx * reach, z + dz * reach))
  return { gap, tiltX, tiltZ }
}

function* lay(data: TerrainData, sampler: HeightSampler, keepOut: readonly Disc[]): Generator<SliceStep, PlantSite[]> {
  const sites: PlantSite[] = []
  const { size } = data, seed = subSeed(data.seed, 0x864b)
  const arrival = arrivalFrame(sampler)
  // Pads are left out of the shared table, whose 80 m is the ground's grading and not a clearance.
  const built = structuralOccupancy({ ...data, layout: { ...data.layout, spawns: [] } })
  const forest = forestOccupancy(data)
  const planted = new SceneryOccupancy(size)
  const inside = (d: { x: number; z: number }, x: number, z: number, reach: number) => {
    const dx = wrapDelta(d.x, x, size), dz = wrapDelta(d.z, z, size)
    return dx * dx + dz * dz < reach * reach
  }
  const pads = data.layout.spawns.filter(p => !inside(p, arrival.x, arrival.z, 1))
  const normal = { x: 0, y: 1, z: 0 }
  const heightAt = (x: number, z: number) => sampler.heightAt(x, z)

  function inLane(x: number, z: number, radius: number): boolean {
    const dx = wrapDelta(arrival.x, x, size), dz = wrapDelta(arrival.z, z, size)
    const along = dx * arrival.fx + dz * arrival.fz, across = dx * arrival.fz - dz * arrival.fx
    return along > -radius && along < LANE.length + radius && Math.abs(across) < LANE.half + radius
  }
  function wet(x: number, z: number, y: number, radius: number): boolean {
    const reach = radius + WATER_CLEAR
    const { lake, pools, rivers } = data.lava
    if (lake && inside(lake, x, z, lake.radius + reach)) return true
    for (const p of pools) if (inside(p, x, z, p.radius + reach)) return true
    for (const r of rivers) {
      if (r.source && inside(r.source, x, z, r.source.radius + reach)) return true
      if (inside(r.pool, x, z, r.pool.radius + reach)) return true
      const far = r.width * .5 + reach, b = r.bounds
      if (x < b.minX - far || x > b.maxX + far || z < b.minZ - far || z > b.maxZ + far) continue
      if (distanceToPolylineCapped(r.points, false, x, z, far) < far) return true
    }
    for (const lakeSite of data.inlandLakes ?? []) if (inside(lakeSite, x, z, lakeSite.radius + reach)) return true
    // The crown's rim must be over land too, never over a cove or a drop to the sea.
    for (let i = 0; i < 16; i += 2) {
      const px = x + RING[i][0] * reach, pz = z + RING[i][1] * reach
      if (heightAt(px, pz) < lavaSurfaceAt(data.lava, px, pz, SEA_LEVEL) + .5) return true
    }
    return y < SEA_LEVEL + DRY_HEIGHT
  }

  function plant(kind: Kind, px: number, pz: number, size01: number, next: () => number): boolean {
    if (sites.length >= MAX_SITES) return false
    const shape = SHAPE[kind]
    const x = wrapCoord(px, size), z = wrapCoord(pz, size), y = heightAt(x, z)
    // Draw every number first, so a refused place uses up the same ones as an accepted one.
    const scale = shape.min + (shape.max - shape.min) * clamp01(size01)
    const girth = scale * (.88 + .2 * next())
    const lx = next() - .5, lz = next() - .5, yaw = next() * 6.283185307179586, tone = next()
    if (!Number.isFinite(y) || y < SEA_LEVEL + DRY_HEIGHT) return false
    sampler.normalAt(x, z, normal)
    if (normal.y < shape.level) return false
    const free = kind === 'juniper' ? .3 : kind === 'cottonwood' ? .09 : .16
    const upX = normal.x * shape.hug + lx * free, upZ = normal.z * shape.hug + lz * free
    const n = Math.sqrt(upX * upX + upZ * upZ + 1)
    const leanX = upX / n, leanZ = upZ / n, lean = Math.sqrt(leanX * leanX + leanZ * leanZ)
    const radius = shape.radius * girth + shape.height * scale * lean
    if (inside(arrival, x, z, ARRIVAL_CLEAR[kind] + radius)) return false
    const clear = (shape.tall ? PAD_CLEAR.tall : PAD_CLEAR.low) + radius
    for (const pad of pads) if (inside(pad, x, z, clear)) return false
    if (inLane(x, z, radius)) return false
    for (const d of keepOut) if (inside(d, x, z, d.radius + radius)) return false
    // The road map is read at the nearest sample, so one cell is added for the rounding.
    if (planted.overlaps(x, z, radius, .12) || built.overlaps(x, z, radius, data.cell + (shape.tall ? 3 : .5)) || forest.overlaps(x, z, radius)) return false
    if (wet(x, z, y, radius)) return false
    if (nearEnclosurePlan(data, x, z, radius + 4, y, radius + 3)) return false
    for (const cave of data.caves ?? []) if (inside(cave, x, z, cave.clearRadius + radius + 3)) return false
    if (shape.tall && onCliffFace(heightAt, x, y, z)) return false
    // The foot is cut to the slope, and then lowered by the widest gap that is left anywhere round it.
    const { gap, tiltX, tiltZ } = foot(sampler, kind, girth, x, y, z, normal)
    // A kink in the ground would bury one side to hide the other: nothing grows there.
    if (gap > shape.height * scale * .1) return false
    planted.register({ x, z, radius, clearance: 0, category: 'Badlands flora' })
    sites.push({
      kind, x, y: y - shape.sink * scale - gap, z, scale, girth, yaw, leanX, leanZ, tone, radius,
      tiltX, tiltZ,
      trunkRadius: shape.trunk ? shape.trunk.radius * girth : 0,
      trunkHeight: shape.trunk ? shape.trunk.height * scale : 0,
    })
    return true
  }

  /**
   * A drift of sage: a long lens of shrubs, big and close along its spine and small and scattered at
   * its rim, with a tail to one side. At speed the eye reads the drift, not the shrubs.
   */
  function drift(cx: number, cz: number, long: number, wide: number, count: number, next: () => number): number {
    let n = 0
    const dir = RING[Math.floor(next() * 16)], curve = (next() - .5) * .5
    for (let i = 0; i < count * 3 && n < count; i++) {
      const a = next() * 2 - 1, b = (next() + next() + next()) * (2 / 3) - 1
      const rim = 1 - a * a, u = a * long, v = (b * Math.sqrt(rim) + curve * a * a) * wide
      const heart = clamp01(1 - Math.sqrt(a * a + b * b))
      if (plant('sage', cx + u * dir[0] - v * dir[1], cz + u * dir[1] + v * dir[0], .12 + .72 * heart + .24 * next(), next)) n++
    }
    return n
  }
  function group(kind: 'soapweed' | 'pear', cx: number, cz: number, count: number, spread: number, next: () => number): number {
    let n = 0
    for (let i = 0; i < count * 4 && n < count; i++) {
      const d = RING[Math.floor(next() * 16)], r = spread * Math.sqrt(next())
      if (plant(kind, cx + d[0] * r, cz + d[1] * r, next(), next)) n++
    }
    return n
  }

  yield
  // 1. The first view (#864). On each side of the lane a juniper stands 40 to 60 m from the pad, with
  // soapweed and pears before it, and sage drifts lead from 20 m out on down the lane. Trees choose
  // their ground first. Roads often run beside the lane, so each thing takes the nearest band that is
  // free: `tries` works outward from the lane's edge and stops at the first place that holds enough.
  const tries = (row: number, side: number, along: number, off: number, step: number, grow: (x: number, z: number, next: () => number) => boolean) => {
    for (let k = 0; k < 40; k++) {
      const next = stream(k * 2 + (side > 0 ? 1 : 0), 6000 + row, seed)
      const u = along + ((k % 8) - (k % 8 > 3 ? 8 : 0)) * step + 2 * next(), v = side * (LANE.half + off + 3 * next() + 4.5 * Math.floor(k / 8))
      if (u < 12 || !grow(arrival.x + arrival.fx * u - arrival.fz * v, arrival.z + arrival.fz * u + arrival.fx * v, next)) continue
      return
    }
  }
  for (const side of [-1, 1]) {
    // The juniper: bands outward from the lane's edge, and along each band every distance from 42 to 58 m.
    // Worlds open at a base's landing (#1119). Where the base takes all of that, the same again from 58 to 100 m.
    for (let k = 0; k < 480; k++) {
      const [from, deep] = k < 240 ? [42, 16] : [58, 42]
      const next = stream(k * 2 + (side > 0 ? 1 : 0), 6000, seed), r = from + deep * ((k * 5) % 16 + next()) / 16
      const v = LANE.half + 4 + 3 * (Math.floor(k % 240 / 16) + next()), u = Math.sqrt(Math.max(0, r * r - v * v))
      if (u < 14) continue
      if (plant('juniper', arrival.x + arrival.fx * u - arrival.fz * v * side, arrival.z + arrival.fz * u + arrival.fx * v * side, k % 240 < 120 ? .75 + .25 * next() : .3 + .3 * next(), next)) break
    }
    // One side opens with soapweed and the other with pears, and each has a little of both.
    const [first, second] = side > 0 ? ['soapweed', 'pear'] as const : ['pear', 'soapweed'] as const
    tries(1, side, 25, 3, 2, (x, z, next) => group(first, x, z, 5, 3.4, next) > 2)
    tries(2, side, 36, 6, 2, (x, z, next) => group(second, x, z, 4, 3.2, next) > 1)
    tries(3, side, 50, 4, 3, (x, z, next) => group(first, x, z, 4, 4, next) > 1)
    for (const [i, [along, off, count]] of ([[21, 8, 15], [31, 9, 20], [42, 7, 20], [54, 10, 18], [68, 6, 14]] as const).entries())
      tries(4 + i, side, along, off, 1.8, (x, z, next) => drift(x, z, 9, 4.6, count, next) > count * .5)
  }
  // Further on, a cottonwood on one side and another juniper on the other lead the eye down the lane.
  for (const side of [-1, 1]) tries(9, side, 84, 9, 3.4, (x, z, next) => {
    if (!(side < 0 && plant('cottonwood', x, z, .2 + .5 * next(), next)) && !plant('juniper', x, z, .8 + .2 * next(), next)) return false
    drift(x - arrival.fx * 7, z - arrival.fz * 7, 9, 5.5, 12, next)
    return true
  })

  yield
  // 2. Around them: up to six clumps, 12 to 45 degrees either side of the open lane,
  // taken in turn left and right, and a thinner scatter behind.
  const tans = [.34, .62, .9, .46, .76, .28] as const
  for (let i = 0; i < 6; i++) {
    const side = i % 2 ? 1 : -1, near = i < 2 ? 46 : i < 4 ? 64 : 86
    for (let k = 0; k < 10; k++) {
      const next = stream(i * 16 + k, 1, seed)
      const t = side * Math.min(.96, tans[i] + (next() - .5) * .2 + k * .03), n = Math.sqrt(1 + t * t)
      const r = Math.min(104, near + next() * 16 + k * 2)
      const x = arrival.x + (arrival.fx - arrival.fz * t) * r / n, z = arrival.z + (arrival.fz + arrival.fx * t) * r / n
      const before = sites.length
      // An old juniper stands over most clumps, tried at a few spots beyond the tall plants' clearance.
      for (let j = 0; j < 5 && i > 0; j++) {
        const push = 1 + j * .07
        if (plant('juniper', arrival.x + (x - arrival.x) * push + (next() - .5) * 9, arrival.z + (z - arrival.z) * push + (next() - .5) * 9, .35 + .6 * next(), next)) break
      }
      drift(x, z, 13 + 5 * next(), 5 + 2 * next(), 17, next)
      if (sites.length - before < 6) continue
      group(i % 3 === 1 ? 'pear' : 'soapweed', x + (next() - .5) * 14, z + (next() - .5) * 14, 3, 4, next)
      break
    }
  }
  for (let i = 0; i < 5; i++) {
    const next = stream(i, 2, seed), d = RING[(i * 3 + Math.floor(next() * 3)) % 16], r = 52 + 40 * next()
    drift(arrival.x + d[0] * r, arrival.z + d[1] * r, 12, 4.5, 12, next)
  }

  yield
  // 3. Cottonwoods along every river, in stands with gaps, some on both banks. Where the banks are
  // too steep the line breaks and picks up again at the next flat.
  data.lava.rivers.forEach((river, ri) => {
    const p = river.points
    for (let i = 1, run = 0, step = 0; i < p.length; i++) {
      const dx = p[i].x - p[i - 1].x, dz = p[i].z - p[i - 1].z, len = Math.sqrt(dx * dx + dz * dz)
      run += len
      if (len < 1e-6 || run < 6) continue
      run = 0
      const next = stream(step++, 1000 + ri, seed)
      // Stands of about 70 m, thinned by a slow hash that holds over a stretch.
      if (unit(hash2(Math.floor(step / 11), 2000 + ri, seed)) < .22 && step % 11 > 3) continue
      for (const side of [-1, 1]) {
        if (next() > .74) continue
        const grown = .15 + .85 * next()
        // The nearest dry footing on this bank, out to the canyon wall.
        for (let k = 0; k < 5; k++) {
          const off = side * (river.width * .5 + 6.2 + next() * 2.5 + k * 3.4)
          if (plant('cottonwood', p[i].x - dz / len * off, p[i].z + dx / len * off, grown, next)) break
        }
      }
      // Sage takes the drier shelf behind the trees.
      if (next() < .16) {
        const off = (next() < .5 ? -1 : 1) * (river.width * .5 + 15 + 9 * next())
        drift(p[i].x - dz / len * off, p[i].z + dx / len * off, 11, 3.6, 12, next)
      }
    }
  })

  yield
  // 4. Junipers on the ledges: flat footing with a real drop within ten metres.
  const half = size / 2
  function* cells(step: number, row: number, visit: (x: number, z: number, next: () => number) => void): Generator<SliceStep, void> {
    const n = Math.floor(size / step), pitch = size / n
    for (let j = 0; j < n; j++) {
      yield
      for (let i = 0; i < n; i++) {
        const next = stream(j * n + i, row, seed)
        visit(-half + (i + next()) * pitch, -half + (j + next()) * pitch, next)
      }
    }
  }
  yield* cells(30, 3, (x, z, next) => {
    if (next() > .62) return
    const y = heightAt(x, z)
    if (y < SEA_LEVEL + DRY_HEIGHT) return
    let drop = 0
    for (let i = 0; i < 16; i += 2) drop = Math.max(drop, y - heightAt(x + RING[i][0] * 10, z + RING[i][1] * 10))
    if (drop < 4.5) return
    if (!plant('juniper', x, z, next(), next) || next() > .3) return
    const d = RING[Math.floor(next() * 16)]
    plant('juniper', x + d[0] * 5.2, z + d[1] * 5.2, next() * .6, next)
  })

  // 5. A few groups of soapweed and prickly pear, before the sage fills the flats.
  yield* cells(74, 4, (x, z, next) => {
    if (next() > .34) return
    const pear = next() < .5
    group(pear ? 'pear' : 'soapweed', x, z, 3 + Math.floor(next() * 4), pear ? 4.2 : 6, next)
  })

  // 6. Sage drifts over the open flats, gathered by a slow noise into sage country and bare country.
  yield* cells(46, 5, (x, z, next) => {
    const country = smoothstep(-.16, .24, fbm(x * .0042 + 3.7, z * .0042 - 9.1, seed, 3))
    if (next() > country * .8 || heightAt(x, z) < SEA_LEVEL + DRY_HEIGHT) return
    sampler.normalAt(x, z, normal)
    if (normal.y < .9) return
    drift(x, z, 11 + 13 * next(), 3.6 + 3.8 * next(), 12 + Math.floor(20 * next()), next)
  })
  return sites
}
