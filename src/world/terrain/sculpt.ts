/**
 * Ground a player shaped by hand (#542).
 *
 * The owner, 23 December 2026: a build mode with "terrain sculpting tools" and "paint brushes to
 * raise hills, carve valleys".
 *
 * A world's ground is generated from its seed, so a player's shaping is kept as a short list of
 * brush stamps and applied as one more generation pass, once the planet has made its ground and
 * placed its roads, lakes, landmarks and bases (generate.ts playerPasses). So a brush changes the
 * ground it touches and nothing else: no lake or base picks another site because a hollow was dug.
 * What stands at a fixed height keeps the ground under it (heldGround.ts), the planet's rivers and
 * lake shores keep theirs, and roads ride over what is raised or dug beneath them. Plants grow last,
 * on the shaped ground, and the sea floods what is carved below it.
 *
 * The stamps travel with the request to the terrain worker, so a shaped world still generates
 * off the main thread.
 *
 * A pond stamp ("have water flow around the terrain according to gravity") is not a height
 * change but a pour: the liquid stands in the hollow under the brush, its surface just under
 * the lowest point of the brush's rim, so it never stands higher than the ground that holds it.
 * On open ground it digs its own basin and grades the bank above it, so a pond can be poured on
 * any gentle slope; only ground too steep for that needs a hollow carved first.
 * It becomes one of the world's pools, exactly as an inland lake does (inlandLakes.ts), so the
 * surface, the swimming, the wakes and the maps already know it. On a lava planet it is lava.
 */
import type { TerrainData, TerrainPass } from './generate'
import { zoneTop } from './elevationZones'
import { HELD, holdAt, riverHold, structureHold } from './heldGround'
import { type InlandLake, carveLake, lakeGround } from './inlandLakes'
import { isLandlocked } from './settings'
import { STENCILS, bell, stencilOf, turned } from './stencils'
import { wrapCoord } from '../../../shared/wrap'
import { PAD_VEGETATION_CLEAR } from './roadConstants'

export const SCULPT = { raise: 0, carve: 1, level: 2, smooth: 3, pond: 4 } as const
export type SculptKind = (typeof SCULPT)[keyof typeof SCULPT]

export interface SculptStamp {
  /** SCULPT kind. */
  readonly t: SculptKind
  readonly x: number
  readonly z: number
  /** Brush radius, m. */
  readonly r: number
  /** Raise and carve: metres at the centre. Level: the height to level to. Smooth: strength 0..1. Pond: unused. */
  readonly a: number
  /** Its shape (stencils.ts STENCILS), and how far that is turned, degrees. Neither: the round one. */
  readonly f?: number
  readonly d?: number
}
/** What a stroke of that shape keeps of it: nothing for the round one, and no turn where none shows. */
export const shapeOf = (shape: number, degrees: number): Pick<SculptStamp, 'f' | 'd'> =>
  !STENCILS[shape] || !shape ? {} : { f: shape, d: STENCILS[shape].round ? 0 : ((Math.round(degrees) % 360) + 360) % 360 }

export const MAX_STAMPS = 1500
export const MIN_BRUSH = 8
export const MAX_BRUSH = 160
/** Ponds a world keeps, and the narrowest one, m. Each is a water body the world draws. */
export const MAX_PONDS = 24
export const MIN_POND = 18
/** A pond keeps this far from a road's centre line, m, so no road is drowned or undercut. */
const POND_ROAD_CLEAR = 10
/** A pond's water keeps this far beyond an arrival pad's staging surface (PAD_VEGETATION_CLEAR), m. */
export const POND_PAD_CLEAR = 4
/** Whether a pond of radius `r` at (x, z) would cover an arrival pad. */
export function pondCoversPad(data: Pick<TerrainData, 'layout' | 'size'>, x: number, z: number, r: number): boolean {
  const radius = Math.max(MIN_POND, r)
  return !!data.layout?.spawns?.some(p => Math.hypot(wrapCoord(x - p.x, data.size), wrapCoord(z - p.z, data.size)) < radius + PAD_VEGETATION_CLEAR + POND_PAD_CLEAR)
}
/** The bank above a pond, rise per metre: a vehicle drives out below about 0.45 (build.riverBankSlope). */
const POND_BANK = 0.42
/** How far from its centre a pond may cut that bank back, as a share of its radius. */
const POND_REACH = 2.5
/** The deepest a pond may dig, m, or this share of its radius when that is more: past it, the ground is a cliff. */
const POND_DIG = 10, POND_DIG_SHARE = 0.6
/**
 * What stands in a pond's reach keeps its ground, and the water laps round it: up to this share of the
 * pond, its firm ground (hold over FIRM) at least this far out of the water, m. Ground held back from
 * a deeper dig than this, m, would be left as a wall.
 */
const POND_ISLAND = 0.5, FIRM = 0.98, ISLAND_DRY = 0.3, ISLAND_DIG = 5
/** The least part of a pond's circle that must be water, or the pour would look like nothing happened. */
export const POND_WET = 0.2
/** Less than this is not digging, m. */
const TOUCHED = 0.05
/**
 * What keeps a pond out of a place: an arrival pad, a road, something that stands there, water that
 * is already there, ground too steep to hold it, or a world with all the ponds it can draw.
 */
export type PondRefusal = 'pad' | 'road' | 'standing' | 'water' | 'steep' | 'full'

/** The pond a brush of radius `r` pours at (x, z), a place in the tile: its level is just under the lowest point of its rim. */
function pondLake(data: TerrainData, x: number, z: number, r: number): InlandLake {
  const { resolution: n, cell, heights, size } = data
  const m = n - 1, half = size / 2, radius = Math.max(MIN_POND, r)
  const wrap = (i: number): number => ((i % m) + m) % m
  let rim = Infinity
  for (let k = 0; k < 48; k++) {
    const a = (k / 48) * Math.PI * 2
    rim = Math.min(rim, heights[wrap(Math.round((z + Math.sin(a) * radius + half) / cell)) * n + wrap(Math.round((x + Math.cos(a) * radius + half) / cell))])
  }
  return {
    x, z, radius, surface: rim - 0.5, depth: Math.max(3, Math.min(14, radius * 0.15)), primary: false,
    keepAbove: Infinity, bank: { grade: POND_BANK, reach: radius * POND_REACH },
  }
}
/**
 * Why the world pours no pond of radius `r` at (x, z), or null where it does. The pour asks this and
 * so does the build dock while the player aims, so a pond is never refused without a word.
 */
export function pondRefusal(data: TerrainData, x: number, z: number, r: number): PondRefusal | null {
  // Its water stays clear of a pad's staging surface by POND_PAD_CLEAR (#542): near home is fine,
  // on the pad, where a player arrives, it is not.
  if (pondCoversPad(data, x, z, r)) return 'pad'
  const { resolution: n, cell, size } = data
  const m = n - 1, half = size / 2, radius = Math.max(MIN_POND, r)
  const wrap = (i: number): number => ((i % m) + m) % m
  const held = structureHold(data)
  const reach = Math.ceil(radius / cell)
  const ci = Math.round((x + half) / cell), cj = Math.round((z + half) / cell)
  let all = 0, kept = 0
  for (let dj = -reach; dj <= reach; dj++) {
    for (let di = -reach; di <= reach; di++) {
      if (Math.hypot(di, dj) * cell > radius) continue
      const i = wrap(cj + dj) * n + wrap(ci + di)
      if (data.roadDist[i] < POND_ROAD_CLEAR) return 'road'
      all++
      if (held && held[i] > HELD) kept++
    }
  }
  if (holdAt(data, held, x, z) > HELD || kept > all * POND_ISLAND) return 'standing'
  if ((data.lava?.pools.filter(p => p.player).length ?? 0) >= MAX_PONDS) return 'full'
  const lake = pondLake(data, wrapCoord(x, size), wrapCoord(z, size), r)
  if (!Number.isFinite(lake.surface)) return 'steep'
  // At the sea's edge there is water already.
  if (!isLandlocked(data.settings) && lake.surface < 0.3) return 'water'
  // The dig itself: it may cut a bank back past the brush, so it answers for all the ground it moves.
  const reach2 = radius * POND_REACH, most = Math.max(POND_DIG, radius * POND_DIG_SHARE)
  const near = (px: number, pz: number, d: number): boolean => Math.hypot(wrapCoord(px - x, size), wrapCoord(pz - z, size)) < reach2 + d
  const waters = [...(data.lava.lake ? [data.lava.lake] : []), ...data.lava.pools.filter(p => !p.player)].filter(p => near(p.x, p.z, p.radius + SHORE_REACH))
  const river = data.lava.rivers.some(v => !v.player && v.points.some(p => near(p.x, p.z, v.width + 40))) ? riverHold(data) : null
  let no: PondRefusal | null = null, wet = 0
  lakeGround(data, lake, data.seed, (i, height, d) => {
    if (d < radius && height < lake.surface - 0.5) wet++
    const dug = data.heights[i] - height, hold = held ? held[i] : 0
    if (hold > FIRM && d < radius && height < lake.surface + ISLAND_DRY) { no = 'standing'; return false }
    // What the hold kept back of the dig: `dug` is only the share the hold let go.
    if (hold > 0 && hold < 1 && dug * hold / (1 - hold) > ISLAND_DIG) { no = 'standing'; return false }
    if (dug < TOUCHED) return true
    if (data.roadDist[i] < POND_ROAD_CLEAR) no = 'road'
    else if (river && river[i] > HELD) no = 'water'
    // A bank still being cut at the end of its reach would stop in a wall.
    else if (dug > most || (dug > 1 && d > reach2 - cell * 1.5)) no = 'steep'
    else for (const w of waters) {
      const px = (i % n) * cell - half, pz = Math.floor(i / n) * cell - half
      if (height < w.surface + SHORE_KEEP && Math.hypot(wrapCoord(px - w.x, size), wrapCoord(pz - w.z, size)) < w.radius + SHORE_REACH) { no = 'water'; break }
    }
    return !no
  }, held)
  return no ?? (kept > 0 && wet < all * POND_WET ? 'standing' : null)
}
/** Where the dock looks for ground that will hold a pond: rings about the cursor, m, nearest first. */
export const POND_NEAR = 46
const POND_SPOTS = [8, 16, 24, 34, POND_NEAR].flatMap(d => Array.from({ length: 10 }, (_, k) => {
  const a = (k + d / 16) / 10 * Math.PI * 2
  return { x: Math.cos(a) * d, z: Math.sin(a) * d }
}))

/**
 * A search for where a pond aimed at (x, z) goes: there, or the nearest ground beside it that takes
 * one, so a press near a ramp or a road still makes a pond. `no` is why the aim itself, and in the end
 * everywhere near, will not do. One trial costs milliseconds and a search may need 51.
 */
export interface PondSearch { readonly from: { x: number; z: number }; x: number; z: number; no: PondRefusal | null; tried: number; done: boolean }
export const pondSearch = (x: number, z: number): PondSearch => ({ from: { x, z }, x, z, no: null, tried: 0, done: false })

/** Take the search on by one trial, then for as long as `more` allows. */
export function searchPond(s: PondSearch, refuses: (x: number, z: number) => PondRefusal | null, more: () => boolean = () => true): PondSearch {
  while (!s.done) {
    const spot = s.tried ? POND_SPOTS[s.tried - 1] : { x: 0, z: 0 }
    const x = s.from.x + spot.x, z = s.from.z + spot.z, no = refuses(x, z)
    if (!s.tried) s.no = no
    s.tried++
    if (!no) { s.x = x; s.z = z; s.no = null; s.done = true }
    else if (s.no === 'full' || s.tried > POND_SPOTS.length) s.done = true
    if (!more()) break
  }
  return s
}

/** Hand shaping never lifts or digs the ground past this many metres from where the planet put it. */
const MAX_CHANGE = 220

let source: (() => readonly SculptStamp[]) | null = null

/** Name where the current world's stamps come from. Read at every generation. */
export function setSculptSource(read: (() => readonly SculptStamp[]) | null): void { source = read }

export function currentSculpt(): readonly SculptStamp[] {
  try { return source?.() ?? [] } catch { return [] }
}

/** A short text that changes whenever the stamps do, for cache keys. */
export function sculptKey(stamps: readonly SculptStamp[]): string {
  if (!stamps.length) return ''
  let h = 2166136261
  for (const s of stamps) {
    for (const v of s.f ? [s.t, s.x, s.z, s.r, s.a, s.f, s.d ?? 0] : [s.t, s.x, s.z, s.r, s.a]) {
      h ^= Math.round(v * 100) | 0
      h = Math.imul(h, 16777619)
    }
  }
  return `${stamps.length}.${(h >>> 0).toString(36)}`
}

/** Stamps saved further out than this are junk, not places: dropped before any arithmetic (#542 review, finding 7). */
export const MAX_STAMP_COORD = 1e6

/**
 * Read stamps from untrusted JSON, dropping anything malformed. With the world's tile `size`, each
 * stamp is brought into the tile (an old save may hold a brush hit just past the edge).
 */
export function parseSculpt(raw: unknown, size = 0): SculptStamp[] {
  if (!Array.isArray(raw)) return []
  const out: SculptStamp[] = []
  for (const item of raw) {
    if (out.length >= MAX_STAMPS) break
    if (!item || typeof item !== 'object') continue
    const { t, x, z, r, a, f, d } = item as Record<string, unknown>
    if (t !== 0 && t !== 1 && t !== 2 && t !== 3 && t !== 4) continue
    if (![x, z, r, a].every(v => typeof v === 'number' && Number.isFinite(v))) continue
    if (Math.abs(x as number) > MAX_STAMP_COORD || Math.abs(z as number) > MAX_STAMP_COORD) continue
    out.push({
      t, x: size > 0 ? wrapCoord(x as number, size) : x as number, z: size > 0 ? wrapCoord(z as number, size) : z as number,
      r: Math.max(MIN_BRUSH, Math.min(MAX_BRUSH, r as number)),
      a: Math.max(-2000, Math.min(4000, a as number)),
      ...(t !== SCULPT.pond && typeof f === 'number' ? shapeOf(f, typeof d === 'number' && Number.isFinite(d) ? d : 0) : {}),
    })
  }
  return out
}

/** The lattice samples a stamp reaches, unwrapped: a brush over the tile's edge runs past it on both sides. */
export function stampReach({ cell, size }: Pick<TerrainData, 'cell' | 'size'>, s: SculptStamp): { x0: number; x1: number; z0: number; z1: number } {
  // Into the tile first: a far coordinate in float arithmetic never steps a loop over these forward.
  const cx = (wrapCoord(s.x, size) + size / 2) / cell, cz = (wrapCoord(s.z, size) + size / 2) / cell
  const reach = Math.ceil(s.r / cell)
  return { x0: Math.floor(cx) - reach, x1: Math.ceil(cx) + reach, z0: Math.floor(cz) - reach, z1: Math.ceil(cz) + reach }
}

/**
 * One stamp on the heights, all but a pond, which is poured later. `original` is the ground no brush moves further than
 * MAX_CHANGE from; `read` is as long as the heights, and smoothing notes there what it reads.
 */
export function applyStamp(
  { resolution: n, cell, heights, size }: Pick<TerrainData, 'resolution' | 'cell' | 'heights' | 'size'>,
  s: SculptStamp, original: Float32Array, read: () => Float32Array,
): void {
  if (s.t === SCULPT.pond) return
  const m = n - 1
  const half = size / 2
  const wrap = (i: number): number => ((i % m) + m) % m
  const cx = (wrapCoord(s.x, size) + half) / cell, cz = (wrapCoord(s.z, size) + half) / cell
  const { x0, x1, z0, z1 } = stampReach({ cell, size }, s)
  const { weight } = stencilOf(s.f), yaw = (s.d ?? 0) * Math.PI / 180, cos = Math.cos(yaw), sin = Math.sin(yaw)
  let before: Float32Array | null = null
  if (s.t === SCULPT.smooth) {
    // Smoothing reads the ground as it was before this stamp: copy the cells it will read.
    before = read()
    for (let iz = z0 - 1; iz <= z1 + 1; iz++) {
      const row = wrap(iz) * n
      for (let ix = x0 - 1; ix <= x1 + 1; ix++) before[row + wrap(ix)] = heights[row + wrap(ix)]
    }
  }
  for (let iz = z0; iz <= z1; iz++) {
    const row = wrap(iz) * n
    for (let ix = x0; ix <= x1; ix++) {
      // The round brush stays as it was before there were others, to the last bit.
      const w = s.f ? weight(...turned((ix - cx) * cell / s.r, (iz - cz) * cell / s.r, cos, sin)) : bell(Math.hypot(ix - cx, iz - cz) * cell / s.r)
      if (w <= 0) continue
      const i = row + wrap(ix)
      let h = heights[i]
      if (s.t === SCULPT.raise) h += s.a * w
      else if (s.t === SCULPT.carve) h -= s.a * w
      else if (s.t === SCULPT.level) h += (s.a - h) * Math.min(1, w * 1.6)
      else if (s.t === SCULPT.smooth && before) {
        const l = before[row + wrap(ix - 1)], r = before[row + wrap(ix + 1)]
        const u = before[wrap(iz - 1) * n + wrap(ix)], d = before[wrap(iz + 1) * n + wrap(ix)]
        h += ((l + r + u + d) * 0.25 - h) * Math.min(1, w * Math.max(0, Math.min(1, s.a)))
      }
      const base = original[i]
      heights[i] = Math.max(base - MAX_CHANGE, Math.min(base + MAX_CHANGE, h))
    }
  }
}

/**
 * Apply the stamps to the heights, in order. The world wraps, so a brush over an edge shapes
 * both sides. The last row and column are the image of the first and are sealed afterwards
 * (sealSeam), so only the first n - 1 are written.
 */
export function applySculpt(data: TerrainData, stamps: readonly SculptStamp[]): void {
  if (!stamps.length) return
  const { resolution: n, heights } = data
  const m = n - 1
  const original = new Float32Array(heights)
  let before: Float32Array | null = null
  const read = (): Float32Array => before ??= new Float32Array(heights.length)
  for (const s of stamps) applyStamp(data, s, original, read)
  // Keep the tile exactly periodic.
  for (let i = 0; i < n; i++) {
    heights[i * n + m] = heights[i * n]
    heights[m * n + i] = heights[i]
  }
}

/**
 * Pour the ponds: for each pond stamp, find the level the hollow under it can hold, deepen the
 * hollow's bed a little so there is always water to see, and add it to the world's pools.
 * A dry planet has nothing to pour. A pond that would reach a road, or ground a base or a landmark
 * stands on, is left out.
 */
export function applyPonds(data: TerrainData, stamps: readonly SculptStamp[]): void {
  if (data.settings.dry > 0) return
  for (const stamp of stamps) {
    if (stamp.t !== SCULPT.pond) continue
    // The pond's centre in the tile: the water is found by distance to it, so a centre past the edge left a dry hole (#542).
    const x = wrapCoord(stamp.x, data.size), z = wrapCoord(stamp.z, data.size)
    if (pondRefusal(data, x, z, stamp.r)) continue
    const lake = pondLake(data, x, z, stamp.r)
    carveLake(data, lake, data.seed, structureHold(data))
    data.lava.pools.push({ x, z, radius: lake.radius, surface: lake.surface, player: true })
  }
}

export function hasPonds(stamps: readonly SculptStamp[]): boolean { return stamps.some(s => s.t === SCULPT.pond) }

/** The pour: runs once the world's own lakes and pools exist, before anything grows or is built. */
export function pondPass(stamps: readonly SculptStamp[]): TerrainPass {
  return { name: 'ponds', run: data => applyPonds(data, stamps) }
}

/**
 * Ground round a lake keeps at least this far over its water, m, out to this far past the lake's edge, m. Its bed may be
 * dug, down to a bank of this rise per metre from there: held straight up to the shore, a dug pool ended in a wall under
 * water that no wheel climbs, and in a waterline of straight pieces.
 */
const SHORE_KEEP = 0.5
const SHORE_REACH = 12
const SHORE_BANK = POND_BANK

/**
 * Give back what the brushes may not take: the ground under what stands on it, the beds and banks of
 * the planet's rivers, and the shores that hold its lakes in. `before` is the ground as the planet made it.
 */
function keepNatural(data: TerrainData, before: Float32Array): void {
  const { heights, resolution: n, cell, size } = data
  const standing = structureHold(data), river = riverHold(data)
  if (standing || river) {
    for (let i = 0; i < heights.length; i++) {
      if (heights[i] === before[i]) continue
      const hold = Math.max(standing ? standing[i] : 0, river ? river[i] : 0)
      if (hold > 0) heights[i] = before[i] + (heights[i] - before[i]) * (1 - hold)
    }
  }
  const m = n - 1, half = size / 2
  const wrap = (i: number): number => ((i % m) + m) % m
  for (const lake of data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools) {
    const inner = lake.radius * 0.8, outer = lake.radius + SHORE_REACH
    const cx = (lake.x + half) / cell, cz = (lake.z + half) / cell
    const span = Math.min(m >> 1, Math.ceil(outer / cell))
    for (let iz = Math.floor(cz) - span; iz <= Math.ceil(cz) + span; iz++) {
      const row = wrap(iz) * n
      for (let ix = Math.floor(cx) - span; ix <= Math.ceil(cx) + span; ix++) {
        const d = Math.hypot(ix - cx, iz - cz) * cell
        if (d > outer) continue
        const i = row + wrap(ix)
        const least = Math.min(before[i], lake.surface + SHORE_KEEP - Math.max(0, inner - d) * SHORE_BANK)
        if (heights[i] < least) heights[i] = least
      }
    }
  }
  for (let i = 0; i < n; i++) {
    heights[i * n + m] = heights[i * n]
    heights[m * n + i] = heights[i]
  }
}

/** Set what lies on the ground back on it: road lines (drivers and bots read their heights) and ground fires. */
function settleOnGround(data: TerrainData, before: Float32Array): void {
  const { heights, resolution: n, cell, size } = data
  const m = n - 1, half = size / 2
  const wrap = (i: number): number => ((i % m) + m) % m
  const lift = (x: number, z: number): number => {
    const fx = (x + half) / cell, fz = (z + half) / cell
    const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
    let sum = 0
    for (const [i, j, w] of [[ix, iz, (1 - tx) * (1 - tz)], [ix + 1, iz, tx * (1 - tz)], [ix, iz + 1, (1 - tx) * tz], [ix + 1, iz + 1, tx * tz]] as const) {
      const k = wrap(j) * n + wrap(i)
      sum += (heights[k] - before[k]) * w
    }
    return sum
  }
  const moved = new Set<object>()
  for (const road of data.roads) {
    for (const p of road.points) {
      // Two roads can share a point where they meet: it moves once.
      if (moved.has(p)) continue
      moved.add(p)
      p.y += lift(p.x, p.z)
    }
  }
  const ground = (x: number, z: number): number => before[wrap(Math.round((z + half) / cell)) * n + wrap(Math.round((x + half) / cell))]
  // A flame on a lava lake stays on the lake; one on the ground rises and falls with it.
  for (const v of data.vents) if (Math.abs(v.y - ground(v.x, v.z)) < 3) v.y += lift(v.x, v.z)
}

/** The pass: runs once the planet has placed everything of its own but its plants. */
export function sculptPass(stamps: readonly SculptStamp[]): TerrainPass {
  return {
    name: 'sculpt',
    run(data) {
      // The bands of forest, rock and snow are measured against the planet's own high ground. Read
      // from the shaped ground they would all shift a little, everywhere, at every brush stroke.
      data.layout = { ...data.layout, zoneTop: zoneTop(data) }
      const before = data.heights.slice()
      applySculpt(data, stamps)
      keepNatural(data, before)
      settleOnGround(data, before)
    },
  }
}
