/**
 * Core biome-driven shoreline boulder & cobble placement (`DEFAULT_SHORE_BOULDER_RECIPES`, #762).
 *
 * Plants grounded boulders in clusters at a wet shoreline, wading stones in the shallows,
 * cobble aprons where the bank meets the water, and low rocky islets. Any wet-shore biome
 * (Alpine lake, Archipelago lagoons, Desert oasis, Swamp) registers a `ShoreBoulderRecipe`
 * without adding biome conditionals to the renderer.
 *
 * Stones are ranked: solid boulders always draw (rank 0), other boulders and shallows next,
 * and cobbles thin first when the quality preset's shore-boulder share lowers.
 */
import { BANK_CLEARANCE, clearsWater, POOL_CLEARANCE } from './rockWater'
import { wrapCoord, wrapDelta } from '../../../shared/wrap'
import { drain, type SliceStep } from '../../core/sliced'
import { shapedGround } from '../architecture/baseFootprint'
import { nearCavern } from './caves/cavernLayout'
import { forestOccupancy } from './forest'
import type { TerrainData } from './generate'
import type { MarsRock } from './marsRockLayout'
import { asLaid, laidOnceSteps, madeGround, settled } from './madeGround'
import { hash2, lerp, perlin, smoothstep, subSeed } from './noise'
import { distanceToPolylineCapped } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { SceneryOccupancy, structuralOccupancy } from './sceneryOccupancy'
import { sierraBasinFrame, type SierraBasinFrame } from './glacialBasinFrame'
import { recordSierraShoreStoneContacts } from './sceneryFootprints'
import { sierraBasinPoint, sierraPad, sierraWildlifeClear } from './forestLayout'
import { sierraShoreOpen } from './glacialShore'
import { alpineRevision, isLandlocked } from './settings'
import { hasGlacialShoreBoulders, isFreshwaterWorld } from './worldTraits'
import { waterBodiesOf } from '../water/waterBody'

/** 0: a boulder (jointed granite, fine and coarse meshes); 1: a cobble (small, drawn nearer). */
export type ShoreBoulderKind = 0 | 1
export type ShoreStoneKind = ShoreBoulderKind
/** A boulder's form (ShoreBoulders.ts): 0 ledge, 1 slab, 2 block, 3 split. Cobbles are 0. */
export type ShoreForm = 0 | 1 | 2 | 3

/** Save the deep split for stones big enough to read as a jointed pair. */
function shoreForm(original: ShoreForm, scale: number): ShoreForm {
  return original === 3 && scale < 1.15 ? 2 : original
}

export interface ShoreBoulder {
  x: number
  y: number
  z: number
  yaw: number
  pitch: number
  roll: number
  sx: number
  sy: number
  sz: number
  /** Horizontal footprint radius in metres. */
  radius: number
  kind: ShoreBoulderKind
  form: ShoreForm
  /** Large stones carry a collider and a bot obstacle. Always drawn (rank 0). */
  solid: boolean
  /** Draws while rank <= the share for the quality level. */
  rank: number
  /** Settled surface height (m) of the water body this stone borders (0 for sea-level lakes). */
  waterY?: number
}

export interface ShoreBoulderRecipe {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  plant(data: TerrainData, sampler: HeightSampler, existingRocks?: readonly MarsRock[]): ShoreBoulder[]
  /** The same planting in pieces, for a recipe long enough to need it. */
  steps?(data: TerrainData, sampler: HeightSampler, existingRocks?: readonly MarsRock[]): Generator<SliceStep, ShoreBoulder[]>
}

export const SHORE_BOULDER_CAP = 340
export const SHORE_COBBLE_CAP = 2600
export const SHORE_SOLID_CAP = 160
/** The rim of the boulder mesh in units of its scale (see buildShoreStoneGeometry). */
export const SHORE_STONE_REACH = 1.12
/** Solid stones are at least this wide, so a buggy meets what it sees. */
const SOLID_RADIUS = 0.95
const SCAN_STEP = 2
const X_REACH = 170, Z_MIN = -396, Z_MAX = 14
const ISLET = { x: -41, z: -305 }
const ARRIVAL_CLEARANCE = 2.5
const ARRIVAL_LAUNCH_AXIS = [{ x: 0, z: 24 }, { x: 0, z: -126 }]
const TAU = Math.PI * 2
const GOLDEN_ANGLE = 2.39996323
// Ten bits of the hash from `shift`, rotated so shifts above 22 wrap round to the low bits
// instead of running out (a plain shift of 27 left five bits, so its values never passed 0.03).
const unit = (hash: number, shift: number) => (((hash >>> shift) | (hash << (32 - shift))) & 1023) / 1023

/**
 * True when `(x, z, radius)` clears the arrival pad, fallback wildlife lanes, and the open
 * launch sightline from the pad into the lake. Shared by shore boulders and glacial erratics.
 */
export function arrivalLaneClears(x: number, z: number, radius: number, frame?: SierraBasinFrame): boolean {
  const pad = sierraPad(frame)
  if (Math.hypot(x - pad.x, z - pad.z) < pad.radius + ARRIVAL_CLEARANCE + radius) return false
  if (!sierraWildlifeClear(x, z, radius, frame)) return false
  const b = sierraBasinPoint(x, z, frame)
  return distanceToPolylineCapped(ARRIVAL_LAUNCH_AXIS, false, b.x, b.z, radius + 7) >= radius + 7
}

/** Plant shore boulders & cobbles for Alpine's glacial freshwater lake (revision >= 1). */
export function plantAlpineShoreBoulders(data: TerrainData, sampler: HeightSampler, erratics: readonly MarsRock[] = []): ShoreBoulder[] {
  // Solid shore boulders change collision: only worlds made at Alpine revision 1 or later get them.
  if (!hasGlacialShoreBoulders(data)) return []
  const seed = subSeed(data.seed, 7621)
  const size = data.size, half = size / 2
  // The basin frame (#762): on a seeded world the lake, its islets and the pad move and turn by
  // seed. An unseeded frame is the identity, and the fixed basin rectangle and islet below apply.
  const frame = sierraBasinFrame(data)
  const seeded = frame.revision >= 1
  const isletCentres = seeded ? frame.islets : [{ ...ISLET, along: 0, across: 0, axis: { x: 0, z: -1 } }]
  /** 1 on and close round an islet, 0 well away from every islet. */
  const isletNear = (x: number, z: number): number => {
    let near = 0
    for (const islet of isletCentres) {
      if (!seeded) { near = Math.max(near, 1 - smoothstep(18, 34, Math.hypot(x - islet.x, (z - islet.z) * 0.85))); continue }
      // Its own ellipse, along and across its axis, with the old reach beyond the rim.
      const dx = wrapDelta(x, islet.x, size), dz = wrapDelta(z, islet.z, size)
      const u = dx * islet.axis.x + dz * islet.axis.z, v = -dx * islet.axis.z + dz * islet.axis.x
      const rim = Math.hypot(u / islet.along, v / islet.across)
      near = Math.max(near, 1 - smoothstep(0.85, 1.6, rim))
    }
    return near
  }
  const isletDistance = (x: number, z: number) =>
    Math.min(...isletCentres.map(islet => Math.hypot(wrapDelta(x, islet.x, size), wrapDelta(z, islet.z, size))))
  // The scan rectangle: today's basin, or the seeded lake's bounds with room for its banks.
  const reach = seeded ? frame.lake.radius + 26 : 0
  const scan = seeded
    ? { x0: frame.lake.centre.x - reach, x1: frame.lake.centre.x + reach, z0: frame.lake.centre.z - reach, z1: frame.lake.centre.z + reach }
    : { x0: -X_REACH, x1: X_REACH, z0: Z_MIN, z1: Z_MAX }
  const boulders: ShoreBoulder[] = [], cobbles: ShoreBoulder[] = []
  const forest = forestOccupancy(data)
  const structures = structuralOccupancy(data)
  const occupied = new SceneryOccupancy(size)
  for (const rock of erratics) occupied.register({ x: rock.x, z: rock.z, radius: rock.radius, clearance: 0, category: 'erratic' })
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  /** Everything a stone of this reach must stay out of, whatever its size. */
  function siteClear(x: number, z: number, radius: number): boolean {
    if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return false
    if (sierraShoreOpen(x, z, frame) || !arrivalLaneClears(x, z, radius, frame)) return false
    if (structures.overlaps(x, z, radius, 1.5)) return false
    for (const road of data.roads) {
      const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 2.5
      if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return false
    }
    if (!clearsWater(data, x, z, radius)) return false
    for (const cave of data.caves ?? []) {
      if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return false
    }
    for (const base of data.spaceBases ?? []) {
      if (shapedGround(base).some(d => Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < d.r + radius + 4)) return false
    }
    return !nearCavern(data, x, z, radius + 12)
  }

  /**
   * A rounded boulder. `crown` asks for the top to stand that far above the water (a stone in
   * the shallows); otherwise it is sunk into the ground by part of its height.
   */
  interface BoulderOptions {
    /** The top stands this far above the water (a stone in the shallows). */
    crown?: number
    /** Ground at the centre at least this high: 0.05 keeps a stone on the dry side of the waterline. */
    minGround?: number
    /** Least upward normal of the ground it rests on. */
    minNormal?: number
    /** Clearance from tree and shrub footprints: small for stones set among the bank plants. */
    forestClear?: number
  }
  /** Forms by share: rounded granite domes, low whalebacks, weathered shoulders and split boulders. */
  const FORM_SHAPE = [
    { x: [1.10, 1.42], z: [0.84, 1.08], y: [0.84, 1.14], tilt: 0.26 },
    { x: [1.16, 1.46], z: [0.88, 1.14], y: [0.64, 0.88], tilt: 0.30 },
    { x: [0.94, 1.22], z: [0.80, 1.04], y: [0.88, 1.18], tilt: 0.22 },
    { x: [1.08, 1.36], z: [0.86, 1.10], y: [0.84, 1.10], tilt: 0.24 },
  ] as const
  function boulder(x: number, z: number, s: number, bits: number, rank: number, options: BoulderOptions = {}): ShoreBoulder | undefined {
    const { crown, minGround = -2.6, minNormal = 0.52, forestClear = 0.9 } = options
    if (boulders.length >= SHORE_BOULDER_CAP) return
    const pick = unit(bits, 29)
    const form: ShoreForm = pick < 0.42 ? 0 : pick < 0.62 ? 1 : pick < 0.78 ? 2 : 3
    const shape = FORM_SHAPE[form]
    const sx = s * lerp(shape.x[0], shape.x[1], unit(bits, 3))
    const sz = s * lerp(shape.z[0], shape.z[1], unit(bits, 13))
    // Tall enough to stand proud: a weathered granite block roughly two thirds as high as wide once seated.
    const sy = s * lerp(shape.y[0], shape.y[1], unit(bits, 23))
    const radius = SHORE_STONE_REACH * Math.max(sx, sz)
    if (!siteClear(x, z, radius)) return
    if (forest.overlaps(x, z, radius, forestClear)) return
    if (occupied.overlaps(x, z, radius * 0.5, 0)) return
    const ground = sampler.heightAndNormalAt(x, z, normal)
    if (!Number.isFinite(ground) || normal.y < minNormal || ground > 8 || ground < minGround) return
    // Lowest and highest ground under the rim: a stone never floats over a hollow.
    let low = ground, high = ground
    for (let i = 0; i < 6; i++) {
      const a = i * TAU / 6
      const foot = sampler.heightAt(x + Math.cos(a) * radius * 0.72, z + Math.sin(a) * radius * 0.72)
      if (!Number.isFinite(foot)) return
      low = Math.min(low, foot)
      high = Math.max(high, foot)
    }
    // Heavily grounded seat: the cut block extends ~0.78 below its origin and ~0.90 above, so
    // seating the origin into the ground embeds the full skirt on sloping waterline banks.
    let y = Math.min(ground + sy * lerp(-0.10, 0.04, unit(bits, 7)), low + sy * 0.44)
    if (crown !== undefined) {
      // Top of the fractured mesh is about 0.86 of the vertical scale above its origin.
      y = crown - sy * 0.86
      if (y - sy * 0.6 > low || y + sy * 0.86 < high + 0.06) return
    }
    const exposed = y + sy * 0.86 - ground
    if (exposed < sy * 0.34) return
    // Allow sloping waterline headlands to seat monumental boulders half in water and half on dry bank,
    // while still rejecting walls steep enough to swallow most of the stone.
    if (crown === undefined && y < ground - sy * 0.38) return
    // A stone large enough to need a collider is left out once the colliders are spent, rather
    // than drawn as one a vehicle would pass through.
    const solid = radius >= SOLID_RADIUS && exposed > 0.42
    if (solid && solids >= SHORE_SOLID_CAP) return
    const stone: ShoreBoulder = {
      x, y, z, sx, sy, sz, radius, kind: 0, form: shoreForm(form, s), solid,
      yaw: unit(bits, 0) * TAU, pitch: (unit(bits, 9) - 0.5) * shape.tilt, roll: (unit(bits, 19) - 0.5) * shape.tilt * 0.85,
      rank: solid ? 0 : rank,
    }
    // Register the core only: stones in a cluster lean on one another.
    occupied.register({ x, z, radius: radius * 0.7, clearance: 0, category: 'shore-stone' })
    boulders.push(stone)
    if (solid) solids++
    return stone
  }

  /** A small stone lying in the apron. Cobbles may touch each other but not sit inside a boulder. */
  function cobble(x: number, z: number, s: number, bits: number, rank: number): void {
    if (cobbles.length >= SHORE_COBBLE_CAP) return
    const radius = s * 1.5
    if (!siteClear(x, z, radius) || occupied.overlaps(x, z, radius * 0.3, 0)) return
    const ground = sampler.heightAt(x, z)
    if (!Number.isFinite(ground) || ground > 1.4 || ground < -1.1) return
    const sy = s * lerp(0.42, 0.72, unit(bits, 11))
    cobbles.push({
      x, y: ground - sy * lerp(0.25, 0.45, unit(bits, 21)), z,
      sx: s * lerp(0.9, 1.35, unit(bits, 1)), sy, sz: s * lerp(0.75, 1.05, unit(bits, 16)), radius,
      yaw: unit(bits, 5) * TAU, pitch: (unit(bits, 25) - 0.5) * 0.5, roll: (unit(bits, 15) - 0.5) * 0.5,
      kind: 1, form: 0, solid: false, rank,
    })
  }

  /** The lakeward direction at a place: down the ground's slope. */
  function lakeward(x: number, z: number): [number, number] {
    const gx = sampler.heightAt(x + 1.5, z) - sampler.heightAt(x - 1.5, z)
    const gz = sampler.heightAt(x, z + 1.5) - sampler.heightAt(x, z - 1.5)
    const length = Math.hypot(gx, gz)
    return length > 1e-4 ? [-gx / length, -gz / length] : [0, -1]
  }

  /**
   * A shore cluster: a primary granite boulder anchoring the waterline, stepped companions,
   * clustered half-submerged dark wet stepping stones in the shallows, and a wet cobble apron.
   * `tier`: 'hero' places iconic 5 to 8 m wide weathered granite boulders right in the waterline,
   * 'big' places 3.5 to 5.2 m groups, 'standard' places 2.4 to 3.8 m bank anchors.
   */
  function cluster(x: number, z: number, key: number, strength: number, tier: 'standard' | 'big' | 'hero' = 'standard'): boolean {
    const form = hash2(key, 31, seed)
    const [wx, wz] = lakeward(x, z)
    const tx = -wz, tz = wx
    const s = tier === 'hero'
      ? lerp(2.10, 2.88, unit(form, 4))
      : tier === 'big'
      ? lerp(1.42, 1.96, unit(form, 4))
      : lerp(1.06, 1.58, unit(form, 4))
    let primary: ShoreBoulder | undefined
    const forestClear = tier === 'hero' ? 0.10 : 0.45
    for (let i = 0; i < 14 && !primary; i++) {
      // Progressive size fallback keeps wooded banks anchored with grounded boulders even where trunks sit close.
      const tryScale = tier === 'hero'
        ? (i < 6 ? s : i < 10 ? s * 0.76 : s * 0.56)
        : (i < 8 ? s : s * 0.74)
      const along = (unit(form, 14) - 0.5) * 2.4 + Math.cos(i * GOLDEN_ANGLE) * i * 0.62
      // Hero boulders seat right across the waterline (wet lakeward collar, mossy landward skirt).
      const across = tier === 'hero'
        ? lerp(-0.15, 1.05, unit(form, 24)) + Math.abs(Math.sin(i * GOLDEN_ANGLE)) * i * 0.38
        : lerp(0.25, 1.45, unit(form, 24)) + Math.abs(Math.sin(i * GOLDEN_ANGLE)) * i * 0.40
      primary = boulder(x + tx * along - wx * across, z + tz * along - wz * across, tryScale, form, 0.02, {
        minGround: tier === 'hero' ? -0.45 : -0.15,
        minNormal: 0.46,
        forestClear,
      })
    }
    if (!primary) return false
    // Companions step down from the primary boulder along the bank and toward the water.
    const companions = tier === 'hero' ? 3 : tier === 'big' ? 2 + (unit(form, 8) < 0.55 ? 1 : 0) : 1 + (unit(form, 8) < 0.5 ? 1 : 0)
    let planted = 0
    for (let i = 0; i < (tier === 'standard' ? 16 : 28) && planted < companions; i++) {
      const bits = hash2(key, 100 + i, seed)
      const cs = tier === 'hero'
        ? (planted === 0 ? s * lerp(0.46, 0.66, unit(bits, 2)) : Math.max(0.55, s * lerp(0.26, 0.44, unit(bits, 2))))
        : tier === 'big'
        ? Math.max(0.84, s * lerp(0.62, 0.86, unit(bits, 2)))
        : Math.max(0.45, s * lerp(0.36, 0.62, unit(bits, 2)))
      const angle = Math.atan2(tz, tx) + (unit(bits, 12) < 0.5 ? 0 : Math.PI) + (unit(bits, 22) - 0.5) * 2.0
      const gap = primary.radius * 0.72 + cs * SHORE_STONE_REACH * lerp(0.55, 0.98, unit(bits, 17))
      if (boulder(primary.x + Math.cos(angle) * gap, primary.z + Math.sin(angle) * gap, cs, bits, 0.10 + 0.76 * unit(bits, 27), { minGround: -0.55, forestClear: 0.2 })) planted++
    }
    companionsPlanted = planted
    // Banked boulders slightly inland behind the waterline so clusters anchor into the ferns and shrubs.
    const banked = tier === 'hero' ? 1 : unit(form, 26) < 0.4 ? 1 : 0
    for (let i = 0, made = 0; i < 10 && made < banked; i++) {
      const bits = hash2(key, 400 + i, seed)
      const up = lerp(1.4, 3.6, unit(bits, 4)), side = (unit(bits, 14) < 0.5 ? -1 : 1) * lerp(2.5, 7.5, unit(bits, 9))
      const px = x - wx * up + tx * side, pz = z - wz * up + tz * side
      const ground = sampler.heightAt(px, pz)
      if (!(ground > 0.15 && ground < 4.5)) continue
      const bs = lerp(0.68, 1.28, unit(bits, 24))
      if (boulder(px, pz, bs, bits, bs < 0.85 ? 0.45 + 0.45 * unit(bits, 8) : 0.10 + 0.30 * unit(bits, 8),
        { minGround: 0.15, minNormal: 0.70, forestClear: 0.2 })) made++
    }
    // Clustered smaller half-submerged dark wet stepping stones stepping gently into the shallows (y = -0.35 to +0.35 m).
    const wading = tier === 'hero' ? 4 : tier === 'big' ? 3 : unit(form, 18) < 0.75 ? 2 : 1
    for (let i = 0, made = 0; i < 22 && made < wading; i++) {
      const bits = hash2(key, 200 + i, seed)
      const out = primary.radius * 0.72 + lerp(0.55, 5.4, unit(bits, 3))
      const side = (unit(bits, 13) - 0.5) * (primary.radius * 1.9 + 5.5)
      const px = primary.x + wx * out + tx * side, pz = primary.z + wz * out + tz * side
      const depth = sampler.heightAt(px, pz)
      if (!(depth < 0.16 && depth > -1.05)) continue
      // Keep wading stepping stones compact so they step cleanly into the shallows without consuming hero solid slots.
      const crown = lerp(0.05, 0.34, unit(bits, 17))
      const ws = Math.max(lerp(0.36, 0.72, unit(bits, 23)), (crown - depth + 0.10) / 0.84)
      if (ws > 0.80) continue
      if (boulder(px, pz, ws, bits, 0.14 + 0.76 * unit(bits, 7), { crown, minGround: -1.1, forestClear: 0.15 })) made++
    }
    // The apron: dark wet granite cobbles nestled tightly along the waterline and stepping into the shallows.
    const count = tier === 'hero'
      ? Math.round(lerp(14, 22, unit(form, 28)))
      : Math.round(lerp(7, 13, unit(form, 28)))
    for (let i = 0; i < count; i++) {
      const bits = hash2(key, 300 + i, seed)
      const along = (unit(bits, 1) - 0.5) * lerp(9, 16, strength)
      const across = lerp(-1.8, 3.8, unit(bits, 11) * unit(bits, 21)) - 0.25
      const px = primary.x + tx * along + wx * across, pz = primary.z + tz * along + wz * across
      cobble(px, pz, lerp(0.12, 0.46, Math.pow(unit(bits, 6), 1.35)), bits, 0.06 + 0.90 * unit(bits, 16))
    }
    return true
  }

  /** A low rocky islet out in the shallows: one large stone shouldering out, others round it. */
  function skerry(x: number, z: number, key: number): boolean {
    const form = hash2(key, 41, seed)
    const crown = lerp(0.7, 1.2, unit(form, 14))
    // The lowest bed under where the stone will rest, so it reaches it on a shelving floor.
    let bed = sampler.heightAt(x, z)
    for (let i = 0; i < 6; i++) bed = Math.min(bed, sampler.heightAt(x + Math.cos(i * TAU / 6) * 2.6, z + Math.sin(i * TAU / 6) * 2.6))
    // Tall enough to stand on the bed: underside 0.6 and crown 0.86 of a vertical scale of at least 0.56 s.
    const s = Math.max(lerp(1.6, 2.3, unit(form, 4)), (crown - bed + 0.15) / 0.8)
    if (s > 4.4) return false
    const main = boulder(x, z, s, form, 0, { crown })
    if (!main) return false
    for (let i = 0, made = 0; i < 16 && made < 5; i++) {
      const bits = hash2(key, 50 + i, seed)
      const a = unit(form, 0) * TAU + i * GOLDEN_ANGLE
      const cs = s * lerp(0.35, 0.7, unit(bits, 3))
      const gap = main.radius * 0.8 + cs * SHORE_STONE_REACH * 0.7
      const px = x + Math.cos(a) * gap, pz = z + Math.sin(a) * gap
      const top = lerp(0.08, 0.6, unit(bits, 23))
      const size = Math.max(cs, (top - sampler.heightAt(px, pz) + 0.15) / 0.8)
      if (size <= s) if (boulder(px, pz, size, bits, 0.1 + 0.7 * unit(bits, 13), { crown: top })) made++
    }
    for (let i = 0; i < 14; i++) {
      const bits = hash2(key, 80 + i, seed)
      const a = i * GOLDEN_ANGLE, r = main.radius * lerp(0.9, 2.1, unit(bits, 9))
      cobble(x + Math.cos(a) * r, z + Math.sin(a) * r, lerp(0.12, 0.36, unit(bits, 19)), bits, 0.15 + 0.85 * unit(bits, 29))
    }
    return true
  }

  // Scan the basin for the waterline: ground within a hand of the water, with water near.
  const shoreline: { x: number; z: number; strength: number; islet: number; headland: number; foreground: number; key: number }[] = []
  const offshore: { x: number; z: number; key: number }[] = []
  for (let gz = Math.ceil(scan.z0 / SCAN_STEP); gz <= Math.floor(scan.z1 / SCAN_STEP); gz++) {
    for (let gx = Math.ceil(scan.x0 / SCAN_STEP); gx <= Math.floor(scan.x1 / SCAN_STEP); gx++) {
      const h0 = hash2(gx, gz, seed)
      const x = gx * SCAN_STEP + (unit(h0, 0) - 0.5) * SCAN_STEP * 0.9
      const z = gz * SCAN_STEP + (unit(h0, 10) - 0.5) * SCAN_STEP * 0.9
      const y = sampler.heightAt(x, z)
      if (!Number.isFinite(y)) continue
      if (y > -0.35 && y < 0.32) {
        const wet = sampler.heightAt(x + 4, z) < 0 || sampler.heightAt(x - 4, z) < 0 ||
          sampler.heightAt(x, z + 4) < 0 || sampler.heightAt(x, z - 4) < 0
        const dry = sampler.heightAt(x + 4, z) > 0 || sampler.heightAt(x - 4, z) > 0 ||
          sampler.heightAt(x, z + 4) > 0 || sampler.heightAt(x, z - 4) > 0
        if (!wet || !dry) continue
        // Headland prominence: count water-facing sectors at 7 m so jutting points attract hero boulders.
        let wetSectors = 0
        for (let k = 0; k < 8; k++) {
          const a = k * TAU / 8
          if (sampler.heightAt(x + Math.cos(a) * 7, z + Math.sin(a) * 7) < -0.05) wetSectors++
        }
        const headland = smoothstep(2.5, 5.5, wetSectors)
        // Foreground banks framing the lake's arrival inlet and coves (outside open swim/launch lanes).
        const bp = sierraBasinPoint(x, z, frame)
        const foreground = Math.abs(bp.x) >= 16 && Math.abs(bp.x) <= 95 && bp.z >= -165 && bp.z <= -8 ? 1 : 0
        // Broad runs of crowded shore with quieter stretches between them.
        const run = perlin(x / 46, z / 46, seed + 3) * 0.75 + perlin(x / 17, z / 17, seed + 5) * 0.35
        const islet = isletNear(x, z)
        shoreline.push({
          x, z, key: h0, islet, headland, foreground,
          strength: Math.max(islet, foreground * 0.9, headland * 0.85, smoothstep(-0.32, 0.42, run)),
        })
      } else if (y < -0.55 && y > -2.1 && unit(h0, 20) < 0.12) {
        offshore.push({ x, z, key: h0 })
      }
    }
  }

  // The islets first: their heart stones need colliders, which are capped. Then foreground inlet
  // headlands, islet rims and other lake headlands, then the rest of the bank in seeded order.
  const islets = new SceneryOccupancy(size)
  let skerries = 0
  for (const site of offshore) {
    if (skerries >= 5) break
    if (isletDistance(site.x, site.z) < 45 || islets.overlaps(site.x, site.z, 40, 0)) continue
    // Clear of the bank: a skerry joined to the shore reads as another cluster.
    let nearBank = false
    for (let i = 0; i < 8 && !nearBank; i++) {
      const a = i * TAU / 8
      nearBank = sampler.heightAt(site.x + Math.cos(a) * 7, site.z + Math.sin(a) * 5) > -0.2
    }
    if (nearBank) continue
    if (skerry(site.x, site.z, site.key)) {
      islets.register({ x: site.x, z: site.z, radius: 40, clearance: 0, category: 'skerry' })
      skerries++
    }
  }
  const centres = new SceneryOccupancy(size)
  let companionsPlanted = 0
  const ordered = [...shoreline].sort((p, q) => p.key - q.key)
  // Pass 1a: anchor foreground inlet-flanking headlands (both left and right shoulders of the lake).
  let foregroundHero = 0
  for (const site of ordered) {
    if (foregroundHero >= 8) break
    if (!site.foreground) continue
    if (centres.overlaps(site.x, site.z, 12, 0)) continue
    if (cluster(site.x, site.z, site.key, 0.95, 'hero')) {
      centres.register({ x: site.x, z: site.z, radius: 12, clearance: 0, category: 'shore-cluster' })
      foregroundHero++
    }
  }
  // Pass 1b: anchor lake islet rims with weathered granite boulders right at the waterline.
  let isletAnchors = 0
  for (const site of ordered) {
    if (isletAnchors >= 6) break
    if (site.islet < 0.45) continue
    if (centres.overlaps(site.x, site.z, 8, 0)) continue
    if (cluster(site.x, site.z, site.key, 0.9, 'big')) {
      centres.register({ x: site.x, z: site.z, radius: 8, clearance: 0, category: 'shore-cluster' })
      isletAnchors++
    }
  }
  // Pass 1c: anchor prominent lake headlands with iconic 5 to 8 m weathered granite hero boulders.
  let heroGroups = 0
  for (const site of ordered) {
    if (heroGroups >= 14) break
    if (site.headland < 0.32) continue
    if (centres.overlaps(site.x, site.z, 13, 0)) continue
    if (cluster(site.x, site.z, site.key, Math.max(0.88, site.strength), 'hero')) {
      centres.register({ x: site.x, z: site.z, radius: 13, clearance: 0, category: 'shore-cluster' })
      heroGroups++
    }
  }
  // Pass 2: seeded clusters along the rest of the bank, preserving open stretches between groups.
  let bigGroups = 0
  for (const site of ordered) {
    if (unit(site.key, 20) > 0.52 + 0.4 * site.strength) continue
    const open = lerp(14, 34, unit(hash2(site.key, 23, seed), 3)) * (site.strength > 0.85 ? 0.72 : 1)
    if (centres.overlaps(site.x, site.z, open * 0.5, 0)) continue
    const big = bigGroups < 6 && unit(hash2(site.key, 29, seed), 5) < 0.24
    if (cluster(site.x, site.z, site.key, site.strength, big ? 'big' : 'standard')) {
      // Counted only when it really is three or more large stones.
      if (big && companionsPlanted >= 2) bigGroups++
      centres.register({ x: site.x, z: site.z, radius: open * 0.5, clearance: 0, category: 'shore-cluster' })
    }
  }
  // No loose cobbles between the groups: the stretches between them stay open.
  const result = [...boulders, ...cobbles]
  recordSierraShoreStoneContacts(data, result)
  return result
}

interface MultiLakeTarget {
  readonly x: number
  readonly z: number
  readonly radius: number
  readonly waterY: number
  readonly primary: boolean
}

function collectMultiLakeTargets(data: TerrainData): MultiLakeTarget[] {
  const out: MultiLakeTarget[] = []
  const inland = data.inlandLakes ?? []
  if (inland.length > 0) {
    const ordered = [...inland].sort((a, b) => (a.primary === b.primary ? b.radius - a.radius : a.primary ? -1 : 1))
    for (const l of ordered) out.push({ x: l.x, z: l.z, radius: l.radius, waterY: l.surface, primary: l.primary })
  }
  const bodies = waterBodiesOf(data, -80, 1)
  for (const b of bodies) {
    if (!b.center || b.radius === undefined) continue
    if (b.kind !== 'lake' && b.kind !== 'tarn') continue
    if (out.some(o => Math.hypot(wrapDelta(o.x, b.center!.x, data.size), wrapDelta(o.z, b.center!.z, data.size)) < 12)) continue
    out.push({ x: b.center.x, z: b.center.z, radius: b.radius, waterY: b.elevation, primary: false })
  }
  return out.slice(0, 5)
}

/** True when a landlocked multi-lake freshwater world (Alpine rev >= 2) should plant distributed lake shore boulders. */
export function hasMultiLakeShoreBoulders(data: Pick<TerrainData, 'settings'> & { inlandLakes?: TerrainData['inlandLakes'] }): boolean {
  if (data.settings.dry > 0) return false
  return isFreshwaterWorld(data) && alpineRevision(data.settings) >= 2 && isLandlocked(data.settings)
}

/**
 * Plant weathered shoreline granite boulders, half-submerged stepping stones, and dark wet cobble
 * aprons across EVERY distributed freshwater lake & tarn on Alpine rev >= 2, strictly relative to
 * each lake's own `waterY = body.elevation` (zero `y = 0` assumptions).
 */
export function plantMultiLakeShoreBoulders(
  data: TerrainData,
  sampler: HeightSampler,
  erratics: readonly MarsRock[] = [],
): ShoreBoulder[] {
  return drain(multiLakeShoreBoulderSteps(data, sampler, erratics))
}

/** `plantMultiLakeShoreBoulders`, a stretch of shore at a time (#866). */
function* multiLakeShoreBoulderSteps(
  data: TerrainData,
  sampler: HeightSampler,
  erratics: readonly MarsRock[] = [],
): Generator<SliceStep, ShoreBoulder[]> {
  if (!hasMultiLakeShoreBoulders(data)) return []
  const lakes = collectMultiLakeTargets(data)
  if (!lakes.length && !data.lava.rivers.length) return []

  const seed = subSeed(data.seed, 7622)
  const size = data.size, half = size / 2
  const pad = data.layout.spawns[0]
  const boulders: ShoreBoulder[] = [], cobbles: ShoreBoulder[] = []
  const forest = forestOccupancy(data)
  const structures = structuralOccupancy(data)
  const occupied = new SceneryOccupancy(size)
  for (const rock of erratics) occupied.register({ x: rock.x, z: rock.z, radius: rock.radius, clearance: 0, category: 'erratic' })
  const normal = { x: 0, y: 1, z: 0 }
  let solids = 0

  const FORM_SHAPE = [
    { x: [1.10, 1.42], z: [0.84, 1.08], y: [0.84, 1.14], tilt: 0.26 },
    { x: [1.16, 1.46], z: [0.88, 1.14], y: [0.64, 0.88], tilt: 0.30 },
    { x: [0.94, 1.22], z: [0.80, 1.04], y: [0.88, 1.18], tilt: 0.22 },
    { x: [1.08, 1.36], z: [0.86, 1.10], y: [0.84, 1.10], tilt: 0.24 },
  ] as const

  // Reserve a share of the same batches for tributaries before the large lakes fill them.
  for (let li = -1; li < lakes.length; li++) {
    const lake = lakes[li]
    let waterY = lake?.waterY ?? 0
    const lSeed = subSeed(seed, li * 53 + 7)
    // Per-lake budget split: primary pad-side lake gets generous hero coverage, every secondary lake gets full shoreline framing.
    const remainingLakes = lakes.length - li
    const lakeBoulderBudget = !lake ? 88 : lake.primary
      ? Math.min(130, Math.round(SHORE_BOULDER_CAP * 0.42))
      : Math.max(42, Math.floor((SHORE_BOULDER_CAP - boulders.length) / remainingLakes))
    const lakeSolidBudget = !lake ? 42 : lake.primary
      ? Math.min(62, Math.round(SHORE_SOLID_CAP * 0.40))
      : Math.max(20, Math.floor((SHORE_SOLID_CAP - solids) / remainingLakes))
    const lakeCobbleBudget = !lake ? 300 : lake.primary
      ? Math.min(950, Math.round(SHORE_COBBLE_CAP * 0.38))
      : Math.max(280, Math.floor((SHORE_COBBLE_CAP - cobbles.length) / remainingLakes))
    let lakeBoulders = 0, lakeSolids = 0, lakeCobbles = 0

    const siteClear = (x: number, z: number, radius: number): boolean => {
      if (Math.abs(x) + radius > half - data.cell || Math.abs(z) + radius > half - data.cell) return false
      if (pad && Math.hypot(wrapDelta(x, pad.x, size), wrapDelta(z, pad.z, size)) < 36 + radius) return false
      if (structures.overlaps(x, z, radius, 1.5)) return false
      for (const road of data.roads) {
        const clear = Math.max(ROAD_SHOULDER, ROAD_FLAT_HALF, road.width * 0.5) + radius + 2.5
        if (distanceToPolylineCapped(road.points, road.closed, x, z, clear) < clear) return false
      }
      if (!clearsWater(data, x, z, radius)) return false
      for (const cave of data.caves ?? []) {
        if (Math.hypot(wrapDelta(x, cave.x, size), wrapDelta(z, cave.z, size)) < cave.clearRadius + radius + 2) return false
      }
      for (const base of data.spaceBases ?? []) {
        if (shapedGround(base).some(d => Math.hypot(wrapDelta(x, d.x, size), wrapDelta(z, d.z, size)) < d.r + radius + 4)) return false
      }
      return !nearCavern(data, x, z, radius + 12)
    }

    const placeBoulder = (
      x: number, z: number, s: number, bits: number, rank: number,
      opts: { crownRel?: number; minRel?: number; minNormal?: number; forestClear?: number } = {},
    ): ShoreBoulder | undefined => {
      if (boulders.length >= SHORE_BOULDER_CAP || lakeBoulders >= lakeBoulderBudget) return
      const { crownRel, minRel = -2.4, minNormal = 0.50, forestClear = 0.7 } = opts
      const pick = unit(bits, 29)
      const form: ShoreForm = pick < 0.42 ? 0 : pick < 0.62 ? 1 : pick < 0.78 ? 2 : 3
      const shape = FORM_SHAPE[form]
      const sx = s * lerp(shape.x[0], shape.x[1], unit(bits, 3))
      const sz = s * lerp(shape.z[0], shape.z[1], unit(bits, 13))
      const sy = s * lerp(shape.y[0], shape.y[1], unit(bits, 23))
      const radius = SHORE_STONE_REACH * Math.max(sx, sz)
      if (!siteClear(x, z, radius)) return
      if (forest.overlaps(x, z, radius, forestClear)) return
      if (occupied.overlaps(x, z, radius * 0.5, 0)) return
      const ground = sampler.heightAndNormalAt(x, z, normal)
      const rel = ground - waterY
      if (!Number.isFinite(ground) || normal.y < minNormal || rel > 8 || rel < minRel) return
      let low = ground, high = ground
      for (let i = 0; i < 6; i++) {
        const a = i * TAU / 6
        const foot = sampler.heightAt(x + Math.cos(a) * radius * 0.72, z + Math.sin(a) * radius * 0.72)
        if (!Number.isFinite(foot)) return
        low = Math.min(low, foot)
        high = Math.max(high, foot)
      }
      let y = Math.min(ground + sy * lerp(-0.10, 0.04, unit(bits, 7)), low + sy * 0.44)
      if (crownRel !== undefined) {
        y = (waterY + crownRel) - sy * 0.86
        if (y - sy * 0.6 > low || y + sy * 0.86 < high + 0.06) return
      }
      const exposed = y + sy * 0.86 - ground
      if (exposed < sy * 0.34) return
      if (crownRel === undefined && y < ground - sy * 0.38) return
      const solid = radius >= SOLID_RADIUS && exposed > 0.42
      if (solid && (solids >= SHORE_SOLID_CAP || lakeSolids >= lakeSolidBudget)) return
      const stone: ShoreBoulder = {
        x, y, z, sx, sy, sz, radius, kind: 0, form: shoreForm(form, s), solid,
        yaw: unit(bits, 0) * TAU,
        pitch: (unit(bits, 9) - 0.5) * shape.tilt,
        roll: (unit(bits, 19) - 0.5) * shape.tilt * 0.85,
        rank: solid ? 0 : rank,
        waterY,
      }
      occupied.register({ x, z, radius: radius * 0.7, clearance: 0, category: 'shore-stone' })
      boulders.push(stone)
      lakeBoulders++
      if (solid) { solids++; lakeSolids++ }
      return stone
    }

    const placeCobble = (x: number, z: number, s: number, bits: number, rank: number): void => {
      if (cobbles.length >= SHORE_COBBLE_CAP || lakeCobbles >= lakeCobbleBudget) return
      const radius = s * 1.5
      if (!siteClear(x, z, radius) || occupied.overlaps(x, z, radius * 0.3, 0)) return
      const ground = sampler.heightAt(x, z)
      const rel = ground - waterY
      if (!Number.isFinite(ground) || rel > 1.4 || rel < -1.1) return
      const sy = s * lerp(0.42, 0.72, unit(bits, 11))
      cobbles.push({
        x, y: ground - sy * lerp(0.25, 0.45, unit(bits, 21)), z,
        sx: s * lerp(0.9, 1.35, unit(bits, 1)), sy, sz: s * lerp(0.75, 1.05, unit(bits, 16)), radius,
        yaw: unit(bits, 5) * TAU, pitch: (unit(bits, 25) - 0.5) * 0.5, roll: (unit(bits, 15) - 0.5) * 0.5,
        kind: 1, form: 0, solid: false, rank, waterY,
      })
      lakeCobbles++
    }

    if (!lake) {
      // Shoulder blocks sit back from the water. Smaller stones trail toward the bend.
      // Try both banks independently so a road on one never closes the other.
      const cluster = (x: number, z: number, nx: number, nz: number, key: number, wide = false) => {
        const large = wide || unit(key, 9) < 0.45
        for (let j = 0; j < 7; j++) {
          const bits = hash2(key, j, seed)
          const scale = j === 0 && large ? 1.85 + unit(bits, 9) * 2.4
            : j < 3 ? 0.46 + unit(bits, 9) * 0.65 : 0.12 + unit(bits, 9) * 0.22
          const along = j === 0 ? 0 : (unit(bits, 16) - 0.5) * 8
          const back = scale * 1.7 + unit(bits, 1) * 1.4
          const px = x + nx * back - nz * along, pz = z + nz * back + nx * along
          if (j < 3) placeBoulder(px, pz, scale, bits, 0.1, { minRel: 0, minNormal: 0.68 })
          else placeCobble(px, pz, scale, bits, unit(bits, 22) * 0.5)
        }
      }
      // Visit each reach once per round. No single long river gets the whole allowance.
      const rivers = data.lava.rivers
      for (let pass = 0; pass < 12 && lakeBoulders < lakeBoulderBudget; pass++) {
        for (let ri = 0; ri < rivers.length; ri++) {
          const river = rivers[ri], line = river.points
          const key = hash2(ri, pass, seed)
          if (pass < 3 && river.pool.radius > 0 && !river.seaMouth && !river.tributary) {
            const pool = river.pool
            const angle = (pass + unit(key, 6)) * TAU / 3
            const nx = Math.cos(angle), nz = Math.sin(angle)
            waterY = pool.surface
            cluster(pool.x + nx * (pool.radius + POOL_CLEARANCE), pool.z + nz * (pool.radius + POOL_CLEARANCE), nx, nz, key)
          }
          if (line.length < 3) continue
          const i = 1 + Math.floor(((pass * 0.618 + unit(hash2(ri, 0, seed), 3)) % 1) * (line.length - 2))
          const a = line[i - 1], b = line[i], c = line[i + 1]
          const dx = c.x - a.x, dz = c.z - a.z, length = Math.hypot(dx, dz)
          if (length < 0.1 || Math.abs(c.y - a.y) > length * 0.4) continue
          const outside = (b.x - a.x) * dz - (b.z - a.z) * dx > 0 ? -1 : 1
          waterY = b.y
          for (const side of [outside, -outside]) {
            const nx = -dz / length * side, nz = dx / length * side
            const offset = river.width * 0.5 + BANK_CLEARANCE
            const before = boulders.length
            cluster(b.x + nx * offset, b.z + nz * offset, nx, nz, key ^ side, river.width >= 8)
            if (boulders.length > before) break
          }
        }
        yield
      }
      continue
    }

    const lakeward = (x: number, z: number): [number, number] => {
      const gx = sampler.heightAt(x + 1.5, z) - sampler.heightAt(x - 1.5, z)
      const gz = sampler.heightAt(x, z + 1.5) - sampler.heightAt(x, z - 1.5)
      const len = Math.hypot(gx, gz)
      if (len > 1e-4) return [-gx / len, -gz / len]
      const dx = wrapDelta(lake.x, x, size), dz = wrapDelta(lake.z, z, size)
      const dl = Math.hypot(dx, dz) || 1
      return [dx / dl, dz / dl]
    }

    const placeCluster = (x: number, z: number, key: number, strength: number, tier: 'standard' | 'big' | 'hero'): boolean => {
      const form = hash2(key, 31, lSeed)
      const [wx, wz] = lakeward(x, z)
      const tx = -wz, tz = wx
      const s = tier === 'hero'
        ? lerp(1.95, 2.75, unit(form, 4))
        : tier === 'big'
          ? lerp(1.38, 1.90, unit(form, 4))
          : lerp(1.02, 1.52, unit(form, 4))
      let primary: ShoreBoulder | undefined
      const forestClear = tier === 'hero' ? 0.10 : 0.40
      for (let i = 0; i < 14 && !primary; i++) {
        const tryScale = tier === 'hero'
          ? (i < 6 ? s : i < 10 ? s * 0.76 : s * 0.56)
          : (i < 8 ? s : s * 0.74)
        const along = (unit(form, 14) - 0.5) * 2.4 + Math.cos(i * GOLDEN_ANGLE) * i * 0.60
        const across = tier === 'hero'
          ? lerp(-0.15, 1.05, unit(form, 24)) + Math.abs(Math.sin(i * GOLDEN_ANGLE)) * i * 0.36
          : lerp(0.22, 1.35, unit(form, 24)) + Math.abs(Math.sin(i * GOLDEN_ANGLE)) * i * 0.38
        primary = placeBoulder(
          wrapCoord(x + tx * along - wx * across, size),
          wrapCoord(z + tz * along - wz * across, size),
          tryScale, form, 0.02, { minRel: tier === 'hero' ? -0.45 : -0.15, minNormal: 0.45, forestClear },
        )
      }
      if (!primary) return false
      const companions = tier === 'hero' ? 3 : tier === 'big' ? 2 : 1 + (unit(form, 8) < 0.5 ? 1 : 0)
      for (let i = 0, planted = 0; i < 20 && planted < companions; i++) {
        const bits = hash2(key, 100 + i, lSeed)
        const cs = tier === 'hero'
          ? (planted === 0 ? s * lerp(0.46, 0.66, unit(bits, 2)) : Math.max(0.55, s * lerp(0.26, 0.44, unit(bits, 2))))
          : Math.max(0.45, s * lerp(0.38, 0.66, unit(bits, 2)))
        const angle = Math.atan2(tz, tx) + (unit(bits, 12) < 0.5 ? 0 : Math.PI) + (unit(bits, 22) - 0.5) * 2.0
        const gap = primary.radius * 0.72 + cs * SHORE_STONE_REACH * lerp(0.55, 0.96, unit(bits, 17))
        if (placeBoulder(
          wrapCoord(primary.x + Math.cos(angle) * gap, size),
          wrapCoord(primary.z + Math.sin(angle) * gap, size),
          cs, bits, 0.10 + 0.76 * unit(bits, 27), { minRel: -0.55, forestClear: 0.2 },
        )) planted++
      }
      // Clustered half-submerged dark wet stepping stones stepping gently into the shallows.
      const wading = tier === 'hero' ? 4 : tier === 'big' ? 3 : 2
      for (let i = 0, made = 0; i < 20 && made < wading; i++) {
        const bits = hash2(key, 200 + i, lSeed)
        const out = primary.radius * 0.72 + lerp(0.50, 4.8, unit(bits, 3))
        const side = (unit(bits, 13) - 0.5) * (primary.radius * 1.8 + 4.8)
        const px = wrapCoord(primary.x + wx * out + tx * side, size)
        const pz = wrapCoord(primary.z + wz * out + tz * side, size)
        const rel = sampler.heightAt(px, pz) - waterY
        if (!(rel < 0.16 && rel > -1.05)) continue
        const crownRel = lerp(0.05, 0.34, unit(bits, 17))
        const ws = Math.max(lerp(0.36, 0.70, unit(bits, 23)), (crownRel - rel + 0.10) / 0.84)
        if (ws > 0.80) continue
        if (placeBoulder(px, pz, ws, bits, 0.14 + 0.76 * unit(bits, 7), { crownRel, minRel: -1.1, forestClear: 0.15 })) made++
      }
      const cobbleCount = tier === 'hero' ? Math.round(lerp(12, 20, unit(form, 28))) : Math.round(lerp(6, 12, unit(form, 28)))
      for (let i = 0; i < cobbleCount; i++) {
        const bits = hash2(key, 300 + i, lSeed)
        const along = (unit(bits, 1) - 0.5) * lerp(8, 15, strength)
        const across = lerp(-1.8, 3.6, unit(bits, 11) * unit(bits, 21)) - 0.25
        placeCobble(
          wrapCoord(primary.x + tx * along + wx * across, size),
          wrapCoord(primary.z + tz * along + wz * across, size),
          lerp(0.12, 0.44, Math.pow(unit(bits, 6), 1.35)), bits, 0.06 + 0.90 * unit(bits, 16),
        )
      }
      return true
    }

    // Scan this lake's organic shoreline contour relative to `waterY = lake.waterY`.
    const shoreline: { x: number; z: number; strength: number; headland: number; key: number }[] = []
    const scanR = lake.radius + 8
    const step = 2.5
    const steps = Math.ceil(scanR / step)
    yield
    for (let dz = -steps; dz <= steps; dz++) {
      if ((dz & 31) === 31) yield
      for (let dx = -steps; dx <= steps; dx++) {
        const ox = dx * step, oz = dz * step
        if (ox * ox + oz * oz > scanR * scanR) continue
        const h0 = hash2(dx + 1024, dz + 1024, lSeed)
        const x = wrapCoord(lake.x + ox + (unit(h0, 0) - 0.5) * step * 0.85, size)
        const z = wrapCoord(lake.z + oz + (unit(h0, 10) - 0.5) * step * 0.85, size)
        const rel = sampler.heightAt(x, z) - waterY
        if (!Number.isFinite(rel) || rel <= -0.35 || rel >= 0.34) continue
        const wet = sampler.heightAt(x + 4, z) < waterY || sampler.heightAt(x - 4, z) < waterY
          || sampler.heightAt(x, z + 4) < waterY || sampler.heightAt(x, z - 4) < waterY
        const dry = sampler.heightAt(x + 4, z) > waterY || sampler.heightAt(x - 4, z) > waterY
          || sampler.heightAt(x, z + 4) > waterY || sampler.heightAt(x, z - 4) > waterY
        if (!wet || !dry) continue
        let wetSectors = 0
        for (let k = 0; k < 8; k++) {
          const a = k * TAU / 8
          if (sampler.heightAt(x + Math.cos(a) * 6.5, z + Math.sin(a) * 6.5) < waterY - 0.05) wetSectors++
        }
        const headland = smoothstep(2.5, 5.5, wetSectors)
        const run = perlin(x / 38, z / 38, lSeed + 3) * 0.75 + perlin(x / 15, z / 15, lSeed + 5) * 0.35
        shoreline.push({ x, z, key: h0, headland, strength: Math.max(headland * 0.85, smoothstep(-0.32, 0.42, run)) })
      }
    }

    const centres = new SceneryOccupancy(size)
    const ordered = shoreline.sort((p, q) => p.key - q.key)
    const heroCap = lake.primary ? 6 : 4
    let heroMade = 0
    for (const site of ordered) {
      if (heroMade >= heroCap) break
      if (site.headland < 0.25 && !lake.primary) continue
      if (centres.overlaps(site.x, site.z, 13, 0)) continue
      if (placeCluster(site.x, site.z, site.key, Math.max(0.85, site.strength), 'hero')) {
        centres.register({ x: site.x, z: site.z, radius: 13, clearance: 0, category: 'shore-cluster' })
        heroMade++
        yield
      }
    }
    let bigMade = 0
    for (const site of ordered) {
      if (lakeBoulders >= lakeBoulderBudget) break
      if (unit(site.key, 20) > 0.56 + 0.38 * site.strength) continue
      const open = lerp(12, 26, unit(hash2(site.key, 23, lSeed), 3)) * (lake.primary ? 0.85 : 1.0)
      if (centres.overlaps(site.x, site.z, open * 0.5, 0)) continue
      const isBig = bigMade < (lake.primary ? 5 : 3) && unit(hash2(site.key, 29, lSeed), 5) < 0.32
      if (placeCluster(site.x, site.z, site.key, site.strength, isBig ? 'big' : 'standard')) {
        if (isBig) bigMade++
        centres.register({ x: site.x, z: site.z, radius: open * 0.5, clearance: 0, category: 'shore-cluster' })
        yield
      }
    }
  }

  const result = [...boulders, ...cobbles]
  recordSierraShoreStoneContacts(data, result)
  return result
}

/** Alpine freshwater lake shoreline boulder & cobble recipe (rev 1 basin). */
export const ALPINE_SHORE_BOULDER_RECIPE: ShoreBoulderRecipe = {
  id: 'alpine-lake-granite',
  matches: (data) => hasGlacialShoreBoulders(data),
  plant: plantAlpineShoreBoulders,
}

/** Multi-lake Alpine freshwater shoreline boulder & cobble recipe (rev >= 2, surface-relative to each lake's waterY). */
export const MULTILAKE_SHORE_BOULDER_RECIPE: ShoreBoulderRecipe = {
  id: 'alpine-multilake-granite',
  matches: (data) => hasMultiLakeShoreBoulders(data),
  plant: plantMultiLakeShoreBoulders,
  steps: multiLakeShoreBoulderSteps,
}

/** Registered wet-shoreline boulder recipes; future wet biomes append here. */
export const DEFAULT_SHORE_BOULDER_RECIPES: readonly ShoreBoulderRecipe[] = [
  ALPINE_SHORE_BOULDER_RECIPE,
  MULTILAKE_SHORE_BOULDER_RECIPE,
]

/**
 * Plant shoreline boulders & cobbles for the active biome recipe (or `[]` when none matches), on the
 * ground as it now is (madeGround.ts): laid round the rocks the world was made with.
 */
export function plantShoreBoulders(
  data: TerrainData,
  now: HeightSampler,
  existingRocks: readonly MarsRock[] = [],
  recipes: readonly ShoreBoulderRecipe[] = DEFAULT_SHORE_BOULDER_RECIPES,
): ShoreBoulder[] {
  return drain(shoreBoulderSteps(data, now, existingRocks, recipes))
}

/** `plantShoreBoulders`, in pieces where the recipe has them (#866). */
export function* shoreBoulderSteps(
  data: TerrainData,
  now: HeightSampler,
  existingRocks: readonly MarsRock[] = [],
  recipes: readonly ShoreBoulderRecipe[] = DEFAULT_SHORE_BOULDER_RECIPES,
): Generator<SliceStep, ShoreBoulder[]> {
  const recipe = recipes.find(r => r.matches(data))
  if (!recipe) return []
  const rocks = asLaid(existingRocks), world = data.made ?? data, ground = madeGround(now)
  const laid = yield* laidOnceSteps(now, `shore ${rocks.length}`, function* () {
    return recipe.steps ? yield* recipe.steps(world, ground, rocks) : recipe.plant(world, ground, rocks)
  })
  return settled(now, 'shore', laid, ROAD_FLAT_HALF + 2)
}
