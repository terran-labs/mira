import type { TerrainData } from './generate'
import { hasMountainLakeWater } from './worldTraits'
import { hash2, perlin, pperlin, smoothstep } from './noise'
import { treeElevation, zoneOf, zoneTreeDensity, ZONE_BANDS, ZONE_SHELTER, type Zone, type ZonePoint } from './elevationZones'
import { buttressHeight, type Pt, type SierraBasinFrame } from './glacialBasinFrame'
import { isLandlocked } from './settings'
import { waterBodiesOf, type WaterBodyWorld } from '../water/waterBody'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'

/** The arrival pad in basin coordinates. A world's own pad: sierraPad(frame). */
export const SIERRA_PAD = { x: 0, z: 24, radius: 26 }

// ---------------------------------------------------------------------------------------
// Basin coordinates (#762, sierraBasinFrame.ts)
//
// Every fixed coordinate below is in BASIN coordinates: today's lake shape, the frame's local space
// with the lake body unstretched (frame.shapeCoords). Each helper takes an optional frame. Without one,
// or with a revision 0 frame, world and basin coordinates are the same numbers and no frame maths
// runs at all, so saved worlds keep every plant bit for bit. With a seeded frame, world points are
// carried into basin coordinates before any test, and sites are carried back out to the world.
// ---------------------------------------------------------------------------------------

const seededFrame = (frame?: SierraBasinFrame): frame is SierraBasinFrame => !!frame && frame.revision > 0

/** Basin coordinates of a world point. */
export function sierraBasinPoint(x: number, z: number, frame?: SierraBasinFrame): Pt {
  return seededFrame(frame) ? frame.shapeCoords(frame.toLocal({ x, z })) : { x, z }
}

/** The world point for basin coordinates: the inverse of sierraBasinPoint. */
export function sierraWorldPoint(x: number, z: number, frame?: SierraBasinFrame): Pt {
  if (!seededFrame(frame)) return { x, z }
  // Undo frame.shapeCoords: the lake body beyond the inlet mouth (local z below -40) is stretched.
  const lz = z > -40 ? z : -40 + (z + 40) * frame.stretch.along
  const t = Math.min(1, Math.max(0, (-lz - 40) / 80)), beyond = t * t * (3 - 2 * t)
  const lx = x / (1 + (1 / frame.stretch.across - 1) * beyond)
  return frame.toWorld({ x: lx, z: lz })
}

/**
 * Keep trees off the buttress (#762, frame.buttress, revision 1 only): nothing stands on its face, prow crest or flank
 * tops, where it rises more than 8 m above its foot within its footprint. The prow's top is a narrow, nearly level
 * crest above a sheer face, so a slope test alone lets a stray conifer perch there. Without a buttress (revision 0,
 * or none placed) every point is clear.
 */
export function sierraButtressClear(x: number, z: number, crown: number, frame?: SierraBasinFrame): boolean {
  const b = seededFrame(frame) ? frame.buttress : null
  if (!b) return true
  const local = frame!.toLocal({ x, z })
  const l = b.local, dx = local.x - l.foot.x, dz = local.z - l.foot.z
  const along = -dx * l.facing.z + dz * l.facing.x
  const behind = -(dx * l.facing.x + dz * l.facing.z)
  const margin = 25 + crown
  if (Math.abs(along) > b.width / 2 + margin || behind > b.depth + margin) return true
  return !(buttressHeight(b, local) > 8)
}

/** The world's arrival pad and its clear radius. */
export function sierraPad(frame?: SierraBasinFrame): { x: number; z: number; radius: number } {
  if (!seededFrame(frame)) return SIERRA_PAD
  return { x: frame.pad.x, z: frame.pad.z, radius: SIERRA_PAD.radius }
}
export const SIERRA_TREE_LINE = 510
/** Crown height in metres at unit scale, shared with the lake's reflection trace. */
export const SIERRA_CROWN_HEIGHT = { fir: 19.4, hemlock: 16.8, krum: 9.3, willow: 1.55 } as const
/** The rendered lake crests 0.075 m above its zero datum. */
export const SIERRA_PLANT_HEIGHT = 0.42
export const SIERRA_ROOT_DRY_HEIGHT = 0.21
export const SIERRA_WILLOW_RADIUS = 2.2
/** Upper bound for the stand field, also used to skip impossible rolls before sampling ground. */
export const SIERRA_STAND_MAX = 0.94
export const SIERRA_BANK_WILLOW_CHANCE = 0.38

export function sierraForestActive(data: Pick<TerrainData, 'settings'>): boolean {
  return hasMountainLakeWater(data)
}

/** A distributed freshwater lake, tarn, or pond on a landlocked / multi-lake world (#762). */
export interface FreshwaterLakeRef {
  readonly id: string
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly elevation: number
  readonly primary: boolean
}

export type MultiLakeWorld = Pick<TerrainData, 'size' | 'settings'> & Partial<Pick<TerrainData, 'inlandLakes' | 'lava' | 'waterBodies'>>

const lakeListCache = new WeakMap<object, readonly FreshwaterLakeRef[]>()

/** True when this world uses distributed freshwater lakes/tarns rather than a single sea at y = 0. */
export function isMultiLakeWorld(data: Pick<TerrainData, 'settings'> & Partial<Pick<TerrainData, 'inlandLakes'>>): boolean {
  return isLandlocked(data.settings) || (data.inlandLakes?.length ?? 0) > 0
}

/**
 * Every distributed freshwater body (`WaterBody` with a center & radius) on a landlocked/multi-lake
 * world, cached per TerrainData. Returns `[]` on single-sea / rev 0-1 basin worlds.
 */
export function freshwaterLakesOf(data: MultiLakeWorld): readonly FreshwaterLakeRef[] {
  const cached = lakeListCache.get(data)
  if (cached) return cached
  if (!isMultiLakeWorld(data)) {
    const empty: FreshwaterLakeRef[] = []
    lakeListCache.set(data, empty)
    return empty
  }
  const bodies = waterBodiesOf(data as WaterBodyWorld, -80, 1)
  const primaryInland = data.inlandLakes?.find(l => l.primary)
  const out: FreshwaterLakeRef[] = []
  for (let i = 0; i < bodies.length; i++) {
    const b = bodies[i]
    if (!b.center || !(b.radius && b.radius > 0) || b.kind === 'lava' || b.kind === 'ocean' || b.salinity > 0.05) continue
    const isPrim = !!primaryInland
      && Math.abs(b.center.x - primaryInland.x) < 1
      && Math.abs(b.center.z - primaryInland.z) < 1
      && Math.abs(b.radius - primaryInland.radius) < 1
    out.push({
      id: b.id,
      x: b.center.x,
      z: b.center.z,
      radius: b.radius,
      elevation: b.elevation,
      primary: isPrim,
    })
  }
  if (!out.some(l => l.primary) && out.length > 0) {
    let bestIdx = 0
    for (let i = 1; i < out.length; i++) if (out[i].radius > out[bestIdx].radius) bestIdx = i
    out[bestIdx] = { ...out[bestIdx], primary: true }
  }
  lakeListCache.set(data, out)
  return out
}

/**
 * The nearest distributed freshwater lake/tarn/pond to world `(x, z)` (wrapped across `data.size`),
 * scored by distance to its outer basin rim (`dist - radius`), or null if none lies within `maxEdgeDist`.
 */
export function nearestFreshwaterLake(
  data: MultiLakeWorld, x: number, z: number, maxEdgeDist = Infinity,
): { lake: FreshwaterLakeRef; dist: number; edgeDist: number } | null {
  const lakes = freshwaterLakesOf(data)
  if (!lakes.length) return null
  const size = data.size
  let best: FreshwaterLakeRef | null = null
  let bestDist = Infinity
  let bestEdge = maxEdgeDist
  for (let i = 0; i < lakes.length; i++) {
    const l = lakes[i]
    const dx = wrapDelta(x, l.x, size)
    const dz = wrapDelta(z, l.z, size)
    const d = Math.hypot(dx, dz)
    const edge = d - l.radius
    if (edge < bestEdge) {
      bestEdge = edge
      bestDist = d
      best = l
    }
  }
  return best ? { lake: best, dist: bestDist, edgeDist: bestEdge } : null
}

/**
 * Surface-relative shoreline bank weight (`0..1`) around every distributed freshwater lake/tarn
 * on multi-lake worlds (rev >= 2). Uses `body.elevation` rather than `y = 0`.
 */
export function freshwaterBankCover(data: MultiLakeWorld, x: number, y: number, z: number): number {
  const hit = nearestFreshwaterLake(data, x, z, 36)
  if (!hit) return 0
  const rise = y - hit.lake.elevation
  if (!(rise >= 0.32 && rise < 20)) return 0
  const radial = 1 - smoothstep(12, 36, Math.max(0, hit.edgeDist))
  return radial * smoothstep(0.32, 2.4, rise) * (1 - smoothstep(9, 20, rise))
}

/**
 * Full-planet periodic stand density for multi-lake Alpine worlds (rev >= 2): clothes the
 * 2,048 x 2,048 m wrapping sphere in organic conifer groves with natural open meadows and strong
 * lakeside forest framing around every distributed lake and tarn.
 */
export function sierraMultiLakeStandField(data: MultiLakeWorld, seed: number) {
  const size = data.size
  const lakes = freshwaterLakesOf(data)
  const period = Math.max(1, Math.round(size / 138))
  const frequency = period / size
  const edgePeriod = period * 4
  const edgeFrequency = edgePeriod / size
  return (x: number, y: number, z: number): number => {
    const shelter = pperlin(x * frequency, z * frequency, seed + 48, period, period)
    const ragged = pperlin(x * edgeFrequency, z * edgeFrequency, seed + 52, edgePeriod, edgePeriod)
    const pocket = smoothstep(0.10, 0.40, shelter + 0.25 * ragged)
    const line = 362 + 110 * shelter + 42 * ragged
    const altitude = smoothstep(155, 295, y)
    let wood = pocket * (0.76 - 0.42 * altitude) * (1 - smoothstep(line - 65, line, y))
    // Lakeside groves thicken naturally around every distributed lake and tarn, fading smoothly
    // inland while keeping small open meadows where ragged noise dips.
    for (let i = 0; i < lakes.length; i++) {
      const l = lakes[i]
      const d = Math.hypot(wrapDelta(x, l.x, size), wrapDelta(z, l.z, size))
      const edge = d - l.radius
      if (edge > 95) continue
      const rise = y - l.elevation
      if (rise < 0.35 || rise > 110) continue
      const ring = 1 - smoothstep(12, 95, Math.max(0, edge))
      const grove = smoothstep(-0.32, 0.22, shelter + 0.35 * ragged)
      const shore = SIERRA_STAND_MAX * ring * (0.38 + 0.62 * grove) * (1 - 0.72 * smoothstep(55, 110, rise))
      if (shore > wood) wood = shore
    }
    return wood
  }
}

/**
 * Survey shoreline cove conifers and riparian bank trees (`y = body.elevation + 0.77..6.5 m`)
 * around every distributed freshwater lake and tarn on multi-lake worlds (rev >= 2).
 */
export function sierraMultiLakeShoreSites(
  data: MultiLakeWorld,
  heightAt: (x: number, z: number) => number,
  seed: number,
  cover: number,
): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  const lakes = freshwaterLakesOf(data)
  if (!lakes.length) return sites
  const size = data.size
  let nextSlot = 400
  const placed: [number, number][] = []
  const step = 9
  for (let li = 0; li < lakes.length; li++) {
    const lake = lakes[li]
    const lakeCap = lake.primary ? 56 : lake.radius >= 60 ? 36 : 20
    let lakePlaced = 0
    const span = Math.ceil((lake.radius + 22) / step)
    const cx0 = Math.round(lake.x / step)
    const cz0 = Math.round(lake.z / step)
    for (let dz = -span; dz <= span && lakePlaced < lakeCap && placed.length < 220; dz++) {
      for (let dx = -span; dx <= span && lakePlaced < lakeCap && placed.length < 220; dx++) {
        const gx = cx0 + dx, gz = cz0 + dz
        const bits = hash2(gx, gz, seed + 7629 + li * 37)
        if (((bits & 1023) / 1023) > Math.min(0.86, 0.56 + 0.36 * cover)) continue
        const sx = wrapCoord(gx * step + ((((bits >>> 10) & 255) / 255) - 0.5) * step * 0.78, size)
        const sz = wrapCoord(gz * step + ((((bits >>> 18) & 255) / 255) - 0.5) * step * 0.78, size)
        const dCenter = Math.hypot(wrapDelta(sx, lake.x, size), wrapDelta(sz, lake.z, size))
        if (dCenter > lake.radius + 20) continue
        const y = heightAt(sx, sz)
        const rise = y - lake.elevation
        if (!(rise >= 0.77 && rise <= 6.5)) continue
        // Strictly right along the shoreline: open water of this lake must lie within 16 m.
        let nearWater = false
        for (const [bx, bz] of BANK_DIRECTIONS) {
          if (heightAt(sx + bx * 8, sz + bz * 8) < lake.elevation - 0.1
            || heightAt(sx + bx * 16, sz + bz * 16) < lake.elevation - 0.1) {
            nearWater = true
            break
          }
        }
        if (!nearWater) continue
        if (placed.some(([px, pz]) => Math.hypot(wrapDelta(sx, px, size), wrapDelta(sz, pz, size)) < 7.2)) continue
        placed.push([sx, sz])
        lakePlaced++
        const scale = 0.62 + 0.56 * (((bits >>> 26) & 63) / 63)
        sites.push({ slot: nextSlot++, x: sx, z: sz, scale, tree: true })
      }
    }
  }
  return sites
}

// Separate patches on the inlet points, then dry pockets across the lake and behind launch.
// Terrain and the existing scenery clearances decide which parts of each patch can grow.
const POCKETS = [
  [-21, -22, 15, 13], [23, -20, 16, 14], [-52, -58, 24, 32], [65, -65, 25, 34],
  [-107, -130, 28, 44], [128, -151, 37, 51], [-151, -249, 42, 50], [144, -267, 40, 49],
  [-41, -305, 12, 13], [-60, -379, 51, 29], [65, -420, 50, 34], [201, -427, 45, 49],
  [-49, 54, 22, 26], [53, 56, 28, 25], [-113, 141, 48, 37], [158, 149, 44, 35],
  [-245, -364, 45, 54], [218, 83, 51, 40], [-196, 250, 51, 50], [141, 295, 51, 48],
] as const

export function sierraStandField(size: number, seed: number, glacial = false, frame?: SierraBasinFrame) {
  const pockets = POCKETS.map(([x, z, rx, rz], i) => {
    const hash = hash2(i, 31, seed)
    const drift = i < 9 ? 1.4 : 5.5
    return { x: x + ((hash & 255) / 255 - 0.5) * drift, z: z + (((hash >>> 8) & 255) / 255 - 0.5) * drift, rx, rz }
  })
  const period = Math.max(1, Math.round(size / 138))
  const frequency = period / size
  const edgePeriod = period * 4
  const edgeFrequency = edgePeriod / size
  const seeded = seededFrame(frame)
  return (x: number, y: number, z: number): number => {
    // Noise stays in world coordinates (it wraps with the world); the lake's layout is in basin coordinates.
    const wx = x, wz = z
    if (seeded) ({ x, z } = sierraBasinPoint(x, z, frame))
    // Keep the lake's open sightlines. Outside the surveyed groves, let a
    // broad shelter field collect trees on broken, seed-specific shoulders.
    // Both frequencies repeat across the edges of the world.
    let wood = 0
    if (glacial && (y > 235 || Math.abs(x) > 150 || z > 80 || z < -380)) {
      const shelter = pperlin(wx * frequency, wz * frequency, seed + 48, period, period)
      const ragged = pperlin(wx * edgeFrequency, wz * edgeFrequency, seed + 52, edgePeriod, edgePeriod)
      const pocket = smoothstep(0.23, 0.43, shelter + 0.23 * ragged)
      const outer = smoothstep(0, 94, Math.max(Math.abs(x) - 150, z - 80, -z - 380))
      const line = 362 + 110 * shelter + 42 * ragged
      const altitude = smoothstep(165, 295, y)
      // Fewer, smaller stands on ledges above the main belt. Steep faces
      // and wet ground are rejected separately by the forest pass.
      wood = pocket * Math.max(outer, altitude) * (0.66 - 0.40 * altitude) * (1 - smoothstep(line - 65, line, y))
    }
    if (y > 265) {
      if (glacial) return wood
      const shelter = 0.5 + 0.5 * pperlin(wx * frequency, wz * frequency, seed + 48, period, period)
      const line = 345 + 165 * shelter
      return 0.061 * smoothstep(0.40, 0.77, shelter) * smoothstep(265, 323, y) * (1 - smoothstep(line - 74, line, y))
    }
    let footprint = 0
    for (const pocket of pockets) {
      const dx = (x - pocket.x) / pocket.rx, dz = (z - pocket.z) / pocket.rz
      const r2 = dx * dx + dz * dz
      if (r2 < 1.34) footprint = Math.max(footprint, 1.34 - r2)
    }
    if (!footprint) return wood
    const ragged = perlin(x / 28, z / 24, seed + 16) * 0.32
    const shore = SIERRA_STAND_MAX * smoothstep(0.18, 0.58, footprint + ragged) * (1 - 0.82 * smoothstep(170, 265, y))
    return Math.max(wood, shore)
  }
}

export function sierraLaunchClear(x: number, z: number, crown: number, frame?: SierraBasinFrame): boolean {
  if (seededFrame(frame)) ({ x, z } = sierraBasinPoint(x, z, frame))
  return launchClear(x, z, crown)
}

function launchClear(x: number, z: number, crown: number): boolean {
  if (Math.hypot(x - SIERRA_PAD.x, z - SIERRA_PAD.z) < SIERRA_PAD.radius + 2 + crown) return false
  return z < -42 - crown || z > 12 || Math.abs(x) > 3.8 + crown * 0.65
}

/** The low bank is sampled on the real visible land, above the layer's existing wet mask. */
export function sierraBankCover(x: number, y: number, z: number, frame?: SierraBasinFrame): number {
  if (seededFrame(frame)) ({ x, z } = sierraBasinPoint(x, z, frame))
  if (y > 20 || Math.abs(x) > 167 || z > 13 || z < -397) return 0
  return smoothstep(0.37, 2.6, y) * (1 - smoothstep(9, 20, y))
}

const ANIMAL_PADS = [[9, 3, 4.8], [-3, 6, 2], [5, -8, 2.8], [-13, 0, 2]] as const
const D = Math.SQRT1_2
const BANK_DIRECTIONS = [[1, 0], [D, D], [0, 1], [-D, D], [-1, 0], [-D, -D], [0, -1], [D, -D]] as const
const ISLET_TREES = [[-45, -306], [-38, -301]] as const
const WILLOW_BANKS = [[-20, -22], [20, -16], [-68, -121], [79, -248], [-49, -308], [-32, -302]] as const
const HEADLAND_FIRS = [[-27, -21], [-26, -27], [27, -14], [28, -22]] as const

/**
 * Is this world point on an islet? Without a seeded frame, the single skerry's fixed footprint; with one,
 * the frame's own islets (0 to 3 by seed), each an ellipse along its axis.
 */
export function sierraIsletFootprint(x: number, z: number, frame?: SierraBasinFrame): boolean {
  if (!seededFrame(frame)) return Math.hypot((x + 41) / 19, (z + 305 + (x + 41) * 0.36) / 24) < 1
  return isletAt(x, z, frame) >= 0
}

/** The index of the frame islet a world point stands on, or -1. */
function isletAt(x: number, z: number, frame: SierraBasinFrame): number {
  const p = frame.toLocal({ x, z })
  for (let i = 0; i < frame.islets.length; i++) {
    const islet = frame.islets[i]
    const c = frame.toLocal(islet)
    // The islet's axis in local space: undo the frame's rotation.
    const a = frame.toLocal({ x: frame.origin.x + islet.axis.x, z: frame.origin.z + islet.axis.z })
    const dx = p.x - c.x, dz = p.z - c.z
    const u = (dx * a.x + dz * a.z) / islet.along, v = (dz * a.x - dx * a.z) / islet.across
    if (u * u + v * v < 1) return i
  }
  return -1
}

export function sierraShorePlantClear(x: number, z: number, crown: number, frame?: SierraBasinFrame): boolean {
  if (seededFrame(frame)) ({ x, z } = sierraBasinPoint(x, z, frame))
  if (!launchClear(x, z, crown)) return false
  const approachEnd = Math.max(-65 - z, z - SIERRA_PAD.z, 0)
  if (Math.hypot(x, approachEnd) < 3.8 + crown) return false
  return wildlifeClear(x, z, crown)
}

/** Stems and boulders must leave the same room for wildlife. */
export function sierraWildlifeClear(x: number, z: number, crown: number, frame?: SierraBasinFrame): boolean {
  if (seededFrame(frame)) ({ x, z } = sierraBasinPoint(x, z, frame))
  return wildlifeClear(x, z, crown)
}

function wildlifeClear(x: number, z: number, crown: number): boolean {
  if (Math.abs(x) > 17 + crown || z < -66 - crown || z > 9 + crown) return true
  if (ANIMAL_PADS.some(([ax, az, r]) => Math.hypot(x - ax, z - az) < r + crown + 1)) return false
  // Includes fallback swim lanes, travel during each stroke and the wake.
  const dx = Math.max(-15.6 - x, x - 14.6, 0)
  const dz = Math.max(-65 - z, z + 12, 0)
  return Math.hypot(dx, dz) >= crown + 1
}

export interface ShorePlantSite {
  slot: number
  x: number
  z: number
  scale: number
  tree: boolean
  /** The species to plant (forest.ts SPECIES); when absent, the row's own choice. */
  species?: number
}

/** The tall willow crowns sit behind the low lip, with their existing girth and rooted spring. */
export function sierraHeadlandWillowHeight(x: number, z: number, scale: number, frame?: SierraBasinFrame): number {
  if (seededFrame(frame)) ({ x, z } = sierraBasinPoint(x, z, frame))
  const bank = x < 0 ? x >= -39 && x <= -23.5 : x >= 25 && x <= 39
  return bank && z >= -22 && z <= -7 ? scale * (1 + 0.46 * smoothstep(1, 1.21, scale)) : scale
}

/** Survey two pairs behind the inlet points. Forest placement can reject every trial for a slot. */
export function sierraHeadlandFirSites(heightAt: (x: number, z: number) => number, seed: number, cover: number,
  frame?: SierraBasinFrame): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  const seeded = seededFrame(frame)
  if (seeded) {
    // Survey in basin coordinates, where the inlet points lie, and return world sites.
    const world = heightAt
    heightAt = (bx, bz) => { const w = sierraWorldPoint(bx, bz, frame); return world(w.x, w.z) }
  }
  HEADLAND_FIRS.forEach(([x, z], slot) => {
    const companion = slot % 2 === 1
    if (companion && cover < 0.55) return
    const scale = (companion ? 0.31 : 0.36) + 0.04 * ((hash2(slot, 51, seed) & 255) / 255)
    const trials: { site: ShorePlantSite; score: number }[] = []
    const phase = 2 * Math.PI * ((hash2(slot, 53, seed) & 1023) / 1024)
    for (let i = 0; i < 20; i++) {
      const radius = Math.sqrt(i / 19) * 3.5
      const azimuth = phase + 2.39996323 * i
      const sx = x + radius * Math.cos(azimuth), sz = z + radius * Math.sin(azimuth)
      // The rock and water lanes occupy the inner tips, with the trees on the landward edges.
      if (x < 0 ? sx > -24.5 : sx < 25 && sz > -27) continue
      const y = heightAt(sx, sz)
      if (!(y >= SIERRA_PLANT_HEIGHT && y <= 5.6)) continue
      const outward = Math.sign(x)
      const shelter = Math.max(heightAt(sx + outward * 4, sz), heightAt(sx + outward * 8, sz + 2)) - y
      const score = 0.34 * Math.min(3, shelter) + 0.24 * Math.min(y, 2) - 0.21 * radius
      trials.push({ site: { slot, x: sx, z: sz, scale, tree: true }, score })
    }
    trials.sort((a, b) => b.score - a.score)
    for (const { site } of trials) sites.push(site)
  })
  // On revised Alpine worlds (revision >= 1), clothe bare shoreline banks and coves right behind
  // the waterline boulders with multi-tiered conifers and riparian broadleaves (run in the headland
  // pass after ordinary groves so inland grove layouts stay completely untouched).
  if (seeded) {
    let nextSlot = 40
    const step = 9
    const placed: [number, number][] = []
    for (let gz = Math.ceil(-380 / step); gz <= Math.floor(-8 / step) && placed.length < 120; gz++) {
      for (let gx = -Math.floor(148 / step); gx <= Math.floor(148 / step) && placed.length < 120; gx++) {
        const bx = gx * step, bz = gz * step
        if (Math.abs(bx) < 20) continue
        const bits = hash2(gx, gz, seed + 7629)
        if (((bits & 1023) / 1023) > Math.min(0.82, 0.55 + 0.35 * cover)) continue
        const sx = bx + ((((bits >>> 10) & 255) / 255) - 0.5) * step * 0.78
        const sz = bz + ((((bits >>> 18) & 255) / 255) - 0.5) * step * 0.78
        const y = heightAt(sx, sz)
        if (!(y >= SIERRA_PLANT_HEIGHT + 0.35 && y <= 6.2)) continue
        // Only right along the shoreline bank: open water must lie within 16 m.
        let nearWater = false
        for (const [dx, dz] of BANK_DIRECTIONS) {
          if (heightAt(sx + dx * 10, sz + dz * 10) < -0.1 || heightAt(sx + dx * 16, sz + dz * 16) < -0.1) {
            nearWater = true
            break
          }
        }
        if (!nearWater) continue
        if (placed.some(([px, pz]) => Math.hypot(sx - px, sz - pz) < 7.5)) continue
        placed.push([sx, sz])
        const scale = 0.62 + 0.58 * (((bits >>> 26) & 63) / 63)
        sites.push({ slot: nextSlot++, x: sx, z: sz, scale, tree: true })
      }
    }
  }
  return seeded ? sites.map(site => ({ ...site, ...sierraWorldPoint(site.x, site.z, frame) })) : sites
}

/** Candidates in preference order within each slot. Forest placement still checks the rooted footprint. */
export function sierraShorePlantSites(heightAt: (x: number, z: number) => number, seed: number, cover: number,
  frame?: SierraBasinFrame): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  const seeded = seededFrame(frame)
  // Islet anchors, world: the skerry's two krummholz, or the same two on every seeded islet.
  const isletTrees = seeded ? isletAnchors(frame, ISLET_TREES) : ISLET_TREES.map(([x, z], k) => ({ x, z, islet: 0, k }))
  isletTrees.forEach(({ x, z, k }, slot) => {
    if (k > 0 && cover < 0.5) return
    const scale = (k === 0 ? 0.77 : 0.61) + 0.09 * ((hash2(slot, 41, seed) & 255) / 255)
    for (const [dx, dz] of [[0, 0], ...BANK_DIRECTIONS]) {
      const sx = x + dx * 2.5, sz = z + dz * 2.5
      if (sierraIsletFootprint(sx, sz, frame)) sites.push({ slot, x: sx, z: sz, scale, tree: true })
    }
  })
  // Willow banks, world: the mainland banks carried out of basin coordinates, then the islets' banks.
  const banks = seeded
    ? [...WILLOW_BANKS.slice(0, 4).map(([x, z]) => sierraWorldPoint(x, z, frame)), ...isletAnchors(frame, WILLOW_BANKS.slice(4))]
    : WILLOW_BANKS.map(([x, z]) => ({ x, z }))
  // Slots after the islet trees: 2 + bank * 3 + layer, exactly as before when there are two islet trees.
  const firstBankSlot = Math.max(2, isletTrees.length)
  const mainland = 4
  banks.forEach(({ x, z }, bank) => {
    const candidates: { x: number; z: number; shelter: number; y: number }[] = []
    const phase = 2 * Math.PI * ((hash2(bank, 43, seed) & 1023) / 1024)
    for (let i = 0; i < 44; i++) {
      const angle = phase + i * 2.39996323, reach = 2.2 * Math.sqrt(i)
      const sx = x + reach * Math.cos(angle), sz = z + reach * Math.sin(angle)
      if (bank >= mainland && !sierraIsletFootprint(sx, sz, frame)) continue
      const y = heightAt(sx, sz)
      if (!(y >= SIERRA_PLANT_HEIGHT && y <= 5.6)) continue
      let wet = false, open = 0, shelter = 0
      for (const [dx, dz] of BANK_DIRECTIONS) {
        const edge = heightAt(sx + 8 * dx, sz + 8 * dz)
        const horizon = heightAt(sx + 24 * dx, sz + 24 * dz)
        wet ||= edge < -0.1 || heightAt(sx + 12 * dx, sz + 12 * dz) < -0.1
        if (edge <= y + 3 && horizon <= y + 11) open++
        shelter = Math.max(shelter, edge - y)
      }
      if (wet && open >= 4) candidates.push({ x: sx, z: sz, y, shelter: smoothstep(0.3, 4, shelter) })
    }
    const layers = Math.min(3, Math.ceil(cover * 4))
    for (let layer = layers - 1; layer >= 0; layer--) {
      // Favor low exposed cushions at the lip and taller stems against a bank.
      const score = (c: typeof candidates[number]) => layer === 0 ? -c.y : c.shelter + 0.11 * c.y
      candidates.sort((a, b) => score(b) - score(a))
      for (const c of candidates) {
        const scale = 0.62 + 0.27 * layer + 0.19 * c.shelter
        sites.push({ slot: firstBankSlot + bank * 3 + layer, x: c.x, z: c.z, scale, tree: false })
      }
    }
  })
  return sites
}

/** The skerry the fixed islet coordinates were laid out on: centre, and its ellipse radii along and across. */
const SKERRY = { x: -41, z: -305, along: 24, across: 19 }

/**
 * World anchors on every seeded islet for points laid out on today's skerry: each point's offset from the
 * skerry's centre, scaled to the islet's size and turned to its axis.
 */
function isletAnchors(frame: SierraBasinFrame, points: readonly (readonly [number, number])[]): { x: number; z: number; islet: number; k: number }[] {
  const out: { x: number; z: number; islet: number; k: number }[] = []
  frame.islets.forEach((islet, i) => {
    points.forEach(([px, pz], k) => {
      // The skerry's long axis runs along basin z; the islet's along its own axis.
      const u = (pz - SKERRY.z) / SKERRY.along * islet.along, v = (px - SKERRY.x) / SKERRY.across * islet.across
      out.push({ x: islet.x + islet.axis.x * u - islet.axis.z * v, z: islet.z + islet.axis.z * u + islet.axis.x * v, islet: i, k })
    })
  })
  return out
}

/** Small trees on the islet's dry core (#762), between its two krummholz. */
const ISLET_GROVE = [[-47, -297], [-35, -311], [-44, -315], [-34, -297]] as const
/** forest.ts SPECIES.broadleaf: drawn in Sierra worlds as a small alder, a multi-stemmed thicket below scale 0.5. */
export const SIERRA_ALDER_SPECIES = 1
export const SIERRA_ISLET_GROVE_SLOT = 200

/**
 * Candidates for a small grove on the islet, in preference order within each slot: small alders,
 * as in the reference's wooded islets. Their stems carry colliders, so forest
 * placement offers them only to worlds made at Alpine revision 1 or later.
 */
export function sierraIsletGroveSites(heightAt: (x: number, z: number) => number, seed: number, cover: number,
  frame?: SierraBasinFrame): ShorePlantSite[] {
  const sites: ShorePlantSite[] = []
  if (!(cover > 0)) return sites
  const slots = Math.max(1, Math.min(ISLET_GROVE.length, Math.round(ISLET_GROVE.length * Math.min(1, cover * 1.6))))
  // On a seeded frame every islet gets the grove, laid out on it as on the skerry.
  const anchors = seededFrame(frame)
    ? isletAnchors(frame, ISLET_GROVE.slice(0, slots))
    : ISLET_GROVE.slice(0, slots).map(([x, z], k) => ({ x, z, islet: 0, k }))
  for (let slot = 0; slot < anchors.length; slot++) {
    const { x, z } = anchors[slot]
    const bits = hash2(slot, 57, seed)
    const species = SIERRA_ALDER_SPECIES
    const scale = 0.5 + 0.3 * (((bits >>> 4) & 255) / 255)
    const phase = 2 * Math.PI * (((bits >>> 12) & 1023) / 1024)
    for (let i = 0; i < 10; i++) {
      const reach = 1.4 * Math.sqrt(i), angle = phase + i * 2.39996323
      const sx = x + reach * Math.cos(angle), sz = z + reach * Math.sin(angle)
      if (!sierraIsletFootprint(sx, sz, frame)) continue
      const y = heightAt(sx, sz)
      if (!(y >= SIERRA_PLANT_HEIGHT + 0.25 && y <= 6)) continue
      sites.push({ slot: SIERRA_ISLET_GROVE_SLOT + slot, x: sx, z: sz, scale, tree: true, species })
    }
  }
  return sites
}

// ---------------------------------------------------------------------------------------
// Elevation zones (#762, elevationZones.ts), Alpine revision 1 and above
// ---------------------------------------------------------------------------------------

/** The ground round a candidate tree: its zone, how sheltered it is (0 exposed .. 1 hollow) and its slope. */
export interface SierraZoneSite { point: ZonePoint; shelter: number; slope: number }

// Four ring taps for zone shelter (#762 startup: eight cost most of the survey), on the diagonals so a valley running
// along either world axis still reads as a hollow.
const RING = [[D, D], [-D, D], [-D, -D], [D, -D]] as const

/**
 * Survey the ground round a candidate: slope and how much it faces north (shade) from heights 6 m out, shelter from
 * a ring 14 m out, and broad seeded noise, giving the effective elevation and its zone.
 */
export function sierraZoneSite(heightAt: (x: number, z: number) => number, x: number, y: number, z: number,
  summit: number, seed: number): SierraZoneSite {
  const d = 6
  const gx = (heightAt(x + d, z) - heightAt(x - d, z)) / (2 * d)
  const gz = (heightAt(x, z + d) - heightAt(x, z - d)) / (2 * d)
  const len = Math.sqrt(gx * gx + gz * gz + 1)
  // The normal is (-gx, 1, -gz) / len; north is -z, so its share toward north is gz / len.
  const north = Math.max(0, gz / len)
  let ring = 0
  for (const [dx, dz] of RING) ring += heightAt(x + dx * 14, z + dz * 14)
  const shelter = smoothstep(0.5, 6, ring / RING.length - y)
  const noise = perlin(x / 90, z / 90, seed + 61)
  return { point: zoneOf(treeElevation(y, summit, north, shelter, noise)), shelter, slope: 1 - 1 / len }
}

/**
 * Stand density by zone. The valley and montane bands keep the surveyed groves and their wide open corridors (the
 * owner's pattern), thinning upward. Higher, trees gather in clumps where the ground is sheltered, and none grow
 * above the tree limit.
 */
export function sierraZoneStand(base: number, site: SierraZoneSite, x: number, z: number, seed: number): number {
  const zone = site.point.zone
  const density = zoneTreeDensity(site.point, site.shelter)
  if (zone === 'valley' || zone === 'montane') return base * density
  if (density <= 0) return 0
  // Past the tree limit the krummholz gathers in tighter, smaller clumps with bare rock between.
  const mat = zone === 'rock' || zone === 'snow'
  const clump = mat
    ? smoothstep(0.1, 0.42, perlin(x / 26, z / 26, seed + 71))
    : smoothstep(0.12, 0.52, perlin(x / 46, z / 46, seed + 67))
  if (zone === 'subalpine') return Math.max(base, SIERRA_STAND_MAX * 0.8 * clump) * density
  // At and past the limit trees stand close inside a clump and leave bare ground between: the band's density
  // sets how full a clump is, not how sparse every tree is, so the limit reads as islands of trees.
  return Math.max(mat ? 0 : base * density, SIERRA_STAND_MAX * clump * Math.min(1, density * (mat ? 5 : 2)))
}

/** The kinds of tree a zone grows. Adding a species is one entry; the forest pass maps names to SPECIES. */
export type SierraTreeKind = 'fir' | 'hemlock' | 'krum'

type ZoneKinds = readonly (readonly [SierraTreeKind, number])[]

/**
 * Per zone: the share of each kind (in order, summing to 1), the scale range from the band's foot to its top, and
 * the least upward normal a root may stand on (steeper ground is refused). High trees cling to steeper ledges.
 * A row with `top` blends its shares smoothly toward those across the top third of its band (same kinds, same order),
 * so the mix changes with height rather than in a step at a band's edge.
 */
export const SIERRA_ZONE_TREES: Readonly<Partial<Record<Zone, { kinds: ZoneKinds; top?: ZoneKinds; scale: readonly [number, number]; minUp: number }>>> = {
  // Tall old growth on the valley floor.
  valley: { kinds: [['fir', 0.55], ['hemlock', 0.45]], scale: [1.26, 1.1], minUp: 0.8 },
  montane: { kinds: [['fir', 0.6], ['hemlock', 0.4]], scale: [1.08, 0.94], minUp: 0.8 },
  // Parkland: smaller trees, hemlock and the first krummholz, on ground a little steeper; krummholz takes over
  // through the band's top third, so upright trees thin out before the limit (owner direction via #762, 19 December).
  subalpine: { kinds: [['hemlock', 0.45], ['fir', 0.25], ['krum', 0.3]], top: [['hemlock', 0.25], ['fir', 0.1], ['krum', 0.65]], scale: [0.86, 0.7], minUp: 0.72 },
  // At the limit: stunted krummholz in shelter, on ledges between steep rock.
  treeLimit: { kinds: [['krum', 1]], scale: [0.74, 0.58], minUp: 0.62 },
  // Past the limit: low krummholz mats on gentle sheltered ground, between the rock and into the lowest snow.
  rock: { kinds: [['krum', 1]], scale: [0.6, 0.48], minUp: 0.74 },
  snow: { kinds: [['krum', 1]], scale: [0.48, 0.4], minUp: 0.8 },
}

/** Which tree and how big for a zoned site; null where nothing grows. `pick` and `growth` are the pass's own rolls. */
export function sierraZoneTree(site: SierraZoneSite, pick: number, growth: number): { kind: SierraTreeKind; scale: number; minUp: number } | null {
  const row = SIERRA_ZONE_TREES[site.point.zone]
  if (!row || (site.point.zone === 'snow' && site.point.elevation >= ZONE_BANDS.krummholz)) return null
  // Across the top third of the band, blend toward the row's top shares (smoothstep, no step at any height).
  const u = row.top ? Math.min(1, Math.max(0, (site.point.within - 2 / 3) * 3)) : 0
  const t = u * u * (3 - 2 * u)
  let acc = 0, kind = row.kinds[row.kinds.length - 1][0]
  for (let i = 0; i < row.kinds.length; i++) {
    const [k, share] = row.kinds[i]
    acc += row.top ? share + (row.top[i][1] - share) * t : share
    if (pick < acc) { kind = k; break }
  }
  const scale = growth * (row.scale[0] + (row.scale[1] - row.scale[0]) * site.point.within)
  return { kind, scale, minUp: row.minUp }
}

/** The highest ground any zoned tree can stand on, for early rejection: the last krummholz with every lowering at its least. */
export function sierraZoneTreeCeiling(summit: number): number {
  return Math.max(1, summit) * (ZONE_BANDS.krummholz + ZONE_SHELTER + 0.04)
}
