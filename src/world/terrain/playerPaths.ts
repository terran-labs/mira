/**
 * Roads and rivers a player lays in build mode (#542). The owner, 23 December 2026: build mode
 * should give players "paint brushes" to "have water flow around the terrain according to gravity"
 * and "set up paths for roads and rivers".
 *
 * The data is plain bounded JSON, kept per world beside the hand-shaped ground (build/pathStore.ts)
 * and cheap to send through a room later:
 *   { v: 1, r: [[x0, z0, x1, z1, ...], ...], s: [[x, z], ...] }
 * `r` are roads, each a flat list of point pairs in world metres; `s` are river sources. A river
 * stores only where it starts: its course is found from the ground at every generation, by
 * gravity, so a river cannot be drawn uphill and the payload stays small. parsePaths drops anything
 * malformed and caps counts and sizes.
 *
 * The passes here run only when a world has paths. A world without them generates exactly as before.
 * Rivers join the world's own river list (data.lava.rivers) and end in its own pools, so the river
 * and lava renderers, the liquid lookup, flow, wakes and maps draw and float them with no second
 * system. Roads join data.roads and are graded by the same flattenRoads the world's roads use.
 */
import { defaultLiquid } from './inlandLiquid'
import { defineParam } from '../../../shared/params'
import { wrapCoord as intoTile } from '../../../shared/wrap'
import { ROAD_DIST_CAP, type TerrainData, type TerrainPass } from './generate'
import { HELD, freeSource, holdAt, riverHold, structureHold } from './heldGround'
import { carveLake } from './inlandLakes'
import { findDrops, lavaSurfaceAt, type LavaPool, type LavaRiver, type LavaRiverPoint } from './lava'
import { withinPolyline } from './raster'
import { flattenRoads, type Road, type RoadFord } from './roads'
import { FORD_DEPTH, MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER, ROAD_WIDTH } from './roadConstants'
import { isLandlocked, KIND_VOLCANIC } from './settings'

export interface PlayerPaths {
  readonly v: 1
  /** Roads: flat [x0, z0, x1, z1, ...] in world metres. */
  readonly r: readonly (readonly number[])[]
  /** River sources: [x, z] in world metres. */
  readonly s: readonly (readonly [number, number])[]
}

export const NO_PATHS: PlayerPaths = { v: 1, r: [], s: [] }
export const MAX_ROADS = 16
export const MAX_ROAD_POINTS = 64
export const MAX_RIVERS = 12
/** Road points closer than this to the one before are dropped, m. */
export const MIN_ROAD_STEP = 4
const COORD_LIMIT = 8192

const P = { group: 'Terrain', scope: 'client' } as const
export const riverHalfWidth = defineParam<number>({ ...P, id: 'build.riverHalfWidth', label: 'Brushed river: half width at the waterline (m)', default: 6, min: 2, max: 10, step: 0.5 })
export const riverDepth = defineParam<number>({ ...P, id: 'build.riverDepth', label: 'Brushed river: depth of its bed under the water (m)', default: 1.1, min: 0.4, max: 3, step: 0.1 })
export const riverBankSlope = defineParam<number>({ ...P, id: 'build.riverBankSlope', label: 'Brushed river: steepest bank, rise per metre (a vehicle drives out below about 0.45)', default: 0.32, min: 0.1, max: 0.6, step: 0.02 })
export const riverPondRadius = defineParam<number>({ ...P, id: 'build.riverPondRadius', label: 'Brushed river: pond where it pools in a hollow (m)', default: 18, min: 10, max: 40, step: 1 })
export const riverMaxLength = defineParam<number>({ ...P, id: 'build.riverMaxLength', label: 'Brushed river: longest course (m)', default: 2400, min: 200, max: 6000, step: 100 })

/** The tuning a generation uses, taken on the main thread and sent to the terrain worker with the paths. */
export interface PathTuning { half: number; depth: number; bank: number; pond: number; length: number }
export function pathTuning(): PathTuning {
  return { half: riverHalfWidth.value, depth: riverDepth.value, bank: riverBankSlope.value, pond: riverPondRadius.value, length: riverMaxLength.value }
}
const DEFAULT_TUNING = (): PathTuning => ({ half: riverHalfWidth.def.default, depth: riverDepth.def.default, bank: riverBankSlope.def.default, pond: riverPondRadius.def.default, length: riverMaxLength.def.default })

const num = (v: unknown): v is number => typeof v === 'number' && Number.isFinite(v)
const round = (v: number): number => Math.round(Math.max(-COORD_LIMIT, Math.min(COORD_LIMIT, v)) * 10) / 10

/** Read paths from untrusted JSON, dropping anything malformed. */
export function parsePaths(raw: unknown): PlayerPaths {
  if (!raw || typeof raw !== 'object') return NO_PATHS
  const { v, r, s } = raw as Record<string, unknown>
  if (v !== 1) return NO_PATHS
  const roads: number[][] = []
  if (Array.isArray(r)) {
    for (const line of r) {
      if (roads.length >= MAX_ROADS) break
      if (!Array.isArray(line)) continue
      const out: number[] = []
      for (let i = 0; i + 1 < line.length && out.length < MAX_ROAD_POINTS * 2; i += 2) {
        const x = line[i], z = line[i + 1]
        if (!num(x) || !num(z)) continue
        const px = round(x), pz = round(z)
        const n = out.length
        if (n && Math.hypot(px - out[n - 2], pz - out[n - 1]) < MIN_ROAD_STEP) continue
        out.push(px, pz)
      }
      if (out.length >= 4) roads.push(out)
    }
  }
  const sources: [number, number][] = []
  if (Array.isArray(s)) {
    for (const p of s) {
      if (sources.length >= MAX_RIVERS) break
      if (!Array.isArray(p) || !num(p[0]) || !num(p[1])) continue
      sources.push([round(p[0]), round(p[1])])
    }
  }
  return roads.length || sources.length ? { v: 1, r: roads, s: sources } : NO_PATHS
}

export function hasPaths(p: PlayerPaths | undefined): p is PlayerPaths {
  return !!p && (p.r.length > 0 || p.s.length > 0)
}

/** A short text that changes whenever the paths or their tuning do, for cache keys. */
export function pathsKey(p: PlayerPaths, tuning: PathTuning = pathTuning()): string {
  if (!hasPaths(p)) return ''
  let h = 2166136261
  const mix = (v: number): void => { h ^= Math.round(v * 100) | 0; h = Math.imul(h, 16777619) }
  for (const line of p.r) { mix(line.length); for (const v of line) mix(v) }
  mix(-1)
  for (const [x, z] of p.s) { mix(x); mix(z) }
  for (const v of [tuning.half, tuning.depth, tuning.bank, tuning.pond, tuning.length]) mix(v)
  return `p${p.r.length}.${p.s.length}.${(h >>> 0).toString(36)}`
}

let source: (() => PlayerPaths) | null = null
/** Name where the current world's paths come from. Read at every generation. */
export function setPathsSource(read: (() => PlayerPaths) | null): void { source = read }
export function currentPaths(): PlayerPaths {
  try { return source?.() ?? NO_PATHS } catch { return NO_PATHS }
}

// ---------------------------------------------------------------------------------------------
// Ground helpers on the generated grid (the tile wraps; the last row and column mirror the first).

interface Grid { n: number; m: number; cell: number; half: number; h: Float32Array }
function gridOf(data: TerrainData): Grid {
  return { n: data.resolution, m: data.resolution - 1, cell: data.cell, half: data.size / 2, h: data.heights }
}
/** Wrap a world coordinate into the tile. */
function wrapCoord(g: Grid, v: number): number {
  const size = g.m * g.cell
  return ((((v + g.half) % size) + size) % size) - g.half
}
/** Bilinear ground height at (x, z), wrapping. */
function groundAt(g: Grid, x: number, z: number): number {
  const fx = (wrapCoord(g, x) + g.half) / g.cell, fz = (wrapCoord(g, z) + g.half) / g.cell
  const ix = Math.floor(fx), iz = Math.floor(fz), tx = fx - ix, tz = fz - iz
  const at = (i: number, j: number): number => g.h[(((j % g.m) + g.m) % g.m) * g.n + (((i % g.m) + g.m) % g.m)]
  return (at(ix, iz) * (1 - tx) + at(ix + 1, iz) * tx) * (1 - tz) + (at(ix, iz + 1) * (1 - tx) + at(ix + 1, iz + 1) * tx) * tz
}
/** Keep the tile exactly periodic after writing heights. */
function sealEdges(g: Grid): void {
  for (let i = 0; i < g.n; i++) {
    g.h[i * g.n + g.m] = g.h[i * g.n]
    g.h[g.m * g.n + i] = g.h[i]
  }
}
/**
 * Visit every grid sample within `radius` of a polyline, wrapping across the tile's edge: the
 * points keep running past +-size/2 and each sample is visited at its index on this tile (as the
 * world's own river carve does, lava.ts wrapGridIndex). Indices are in [0, n - 2]; sealEdges
 * mirrors the closing row and column afterwards.
 */
function visitNearWrapped(g: Grid, pts: readonly { x: number; z: number }[], radius: number, visit: (i: number, dist: number, seg: number, t: number) => void): void {
  const { n, m, cell, half } = g
  const wrap = (k: number): number => ((k % m) + m) % m
  for (let s = 0; s + 1 < pts.length; s++) {
    const a = pts[s], b = pts[s + 1]
    const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz
    const x0 = Math.floor((Math.min(a.x, b.x) - radius + half) / cell), x1 = Math.ceil((Math.max(a.x, b.x) + radius + half) / cell)
    const z0 = Math.floor((Math.min(a.z, b.z) - radius + half) / cell), z1 = Math.ceil((Math.max(a.z, b.z) + radius + half) / cell)
    for (let iz = z0; iz <= z1; iz++) {
      const z = -half + iz * cell
      const row = wrap(iz) * n
      for (let ix = x0; ix <= x1; ix++) {
        const x = -half + ix * cell
        let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const d = Math.hypot(a.x + dx * t - x, a.z + dz * t - z)
        if (d <= radius) visit(row + wrap(ix), d, s, t)
      }
    }
  }
}

const smooth = (a: number, b: number, x: number): number => { const t = Math.max(0, Math.min(1, (x - a) / (b - a))); return t * t * (3 - 2 * t) }

// ---------------------------------------------------------------------------------------------
// Rivers: gravity picks the course.

/** One step of a course, m. Two cells: fine enough to follow a gully, coarse enough to skip grid noise. */
const STEP = 8
const DIRS = 24
/** How far ahead a course looks for lower ground when it meets a lip, m, and the most it will cut through. */
const LIP_REACH = [16, 24, 32]
const LIP_CUT = 1.6

export type RiverEnd = 'sea' | 'water' | 'river' | 'pond' | 'length'
export interface CourseResult { points: { x: number; z: number; g: number }[]; end: RiverEnd; joined?: LavaPool | LavaRiver }

/** What a course walks over: the ground, and where it must stop before stepping on. */
export interface CourseProbe {
  ground(x: number, z: number): number
  /** Called at each point after the source; a result ends the course there. */
  stop(x: number, z: number, here: number): { end: RiverEnd; joined?: LavaPool | LavaRiver } | null
}

/**
 * Walk downhill from a source: at each step to the lowest ground STEP away, over a small lip
 * where the ground beyond is lower, until the probe says stop, a hollow it cannot leave (a pond),
 * or the longest course. The points run on past the tile's edge; the ground wraps.
 */
export function walkCourse(probe: CourseProbe, sx: number, sz: number, maxLength: number): CourseResult {
  const pts: { x: number; z: number; g: number }[] = []
  let x = sx, z = sz, here = probe.ground(x, z)
  const visited = new Set<number>()
  const maxSteps = Math.ceil(maxLength / STEP)
  for (let step = 0; step <= maxSteps; step++) {
    pts.push({ x, z, g: here })
    if (step > 0) {
      const stop = probe.stop(x, z, here)
      if (stop) return { points: pts, ...stop }
    }
    const key = Math.round(x / STEP) * 100003 + Math.round(z / STEP)
    if (visited.has(key)) return { points: pts, end: 'pond' }
    visited.add(key)
    let bx = x, bz = z, bh = here
    for (let k = 0; k < DIRS; k++) {
      const a = (k / DIRS) * Math.PI * 2
      const cx = x + Math.cos(a) * STEP, cz = z + Math.sin(a) * STEP
      const ch = probe.ground(cx, cz)
      if (ch < bh - 0.02) { bh = ch; bx = cx; bz = cz }
    }
    if (bh >= here - 0.02) {
      // A lip: look a little further for lower ground the bed can be cut through to.
      let found = false
      for (const reach of LIP_REACH) {
        for (let k = 0; k < DIRS && !found; k++) {
          const a = (k / DIRS) * Math.PI * 2
          const cx = x + Math.cos(a) * reach, cz = z + Math.sin(a) * reach
          const ch = probe.ground(cx, cz)
          if (ch >= here - 0.05) continue
          let crest = -Infinity
          for (let t = 1; t < reach / 4; t++) crest = Math.max(crest, probe.ground(x + Math.cos(a) * t * 4, z + Math.sin(a) * t * 4))
          if (crest - here > LIP_CUT) continue
          for (let t = 1; t * STEP < reach; t++) pts.push({ x: x + Math.cos(a) * t * STEP, z: z + Math.sin(a) * t * STEP, g: here })
          bx = cx; bz = cz; bh = ch; found = true
        }
        if (found) break
      }
      if (!found) return { points: pts, end: 'pond' }
    }
    x = bx; z = bz; here = bh
  }
  return { points: pts, end: 'length' }
}

/** How much higher held ground reads to a river, m: more than any lip it will cut. */
export const HELD_WALL = 400

/** The course a river takes in a world being generated: to the sea, standing water or another river. */
export function traceCourse(data: TerrainData, sx: number, sz: number, tuning: PathTuning = DEFAULT_TUNING()): CourseResult {
  const g = gridOf(data)
  const sea = isLandlocked(data.settings) ? -Infinity : 0
  const lava = data.lava
  // Rivers that existed before this one, to join; never itself.
  const others = lava.rivers.slice()
  const hold = structureHold(data)
  return walkCourse({
    // Ground a base, a landmark or a pad stands on is a wall to the water: it finds its way round.
    ground: (x, z) => groundAt(g, x, z) + (holdAt(data, hold, x, z) > HELD ? HELD_WALL : 0),
    stop(x, z, here) {
      if (here <= sea + 0.2) return { end: 'sea' }
      const liquid = lavaSurfaceAt(lava, x, z, -Infinity)
      if (liquid > here + 0.2) {
        const pool = lava.pools.find(p => Math.hypot(x - p.x, z - p.z) < p.radius) ?? (lava.lake && Math.hypot(x - lava.lake.x, z - lava.lake.z) < lava.lake.radius ? { x: lava.lake.x, z: lava.lake.z, radius: lava.lake.radius, surface: lava.lake.surface } : undefined)
        return { end: 'water', joined: pool }
      }
      const host = others.find(r => withinPolyline(r.points, false, x, z, r.width * 0.5 + 2))
      return host ? { end: 'river', joined: host } : null
    },
  }, sx, sz, tuning.length)
}

/**
 * Lay one river along its course: the water surface never rises along it, the bed is carved a
 * shallow channel under it with banks no steeper than a vehicle can climb, and the river joins the
 * world's own list. Where it pools it ends in a pond, poured as sculpt.ts pours a pond.
 */
/** A pond poured at (x, z), its surface no higher than `y` and half a metre under its lowest rim. */
function pourPond(data: TerrainData, g: Grid, x: number, z: number, y: number, tuning: PathTuning): LavaPool {
  const radius = tuning.pond
  const level = Math.min(y, rimLow(g, x, z, radius) - 0.5)
  carveLake(data, { x, z, radius, surface: level, depth: Math.max(3, Math.min(8, radius * 0.2)), primary: false, keepAbove: 5 }, data.seed)
  return { x, z, radius, surface: level }
}

/** The lowest ground on the circle a pond's surface is drawn to (every metre of it), skipping `skip`. */
function rimLow(g: Grid, x: number, z: number, radius: number, skip?: (x: number, z: number) => boolean): number {
  const n = Math.max(48, Math.ceil(Math.PI * 2 * radius))
  let low = Infinity
  for (let k = 0; k < n; k++) {
    const a = (k / n) * Math.PI * 2, px = x + Math.cos(a) * radius, pz = z + Math.sin(a) * radius
    if (skip?.(px, pz)) continue
    low = Math.min(low, groundAt(g, px, pz))
  }
  return low
}

/** How far a pond's drawn surface may stand over the ground at its edge, m: none, to rounding. */
const POND_EDGE_SLACK = 0.05
const MIN_POND = 8

/**
 * Keep a pond inside its basin, measured on the ground as finally carved: the still surface is
 * drawn as a flat disc out to its radius (water/surface.ts buildStillSurface), so wherever the
 * ground at that edge is lower than the surface the water stands in the air past the rim (seen on
 * a mesa-top pond on 23 December 2026). Shrink the pond until its edge is on ground at or above
 * its surface, but for the river's own mouth, which is under the surface by design; failing that,
 * lower the surface under the smallest pond's rim.
 */
function fitPond(g: Grid, pool: LavaPool, mouth?: (x: number, z: number) => boolean): void {
  const ok = (radius: number): boolean => rimLow(g, pool.x, pool.z, radius, mouth) >= pool.surface - POND_EDGE_SLACK
  if (ok(pool.radius)) return
  // A smaller pond whose edge is on high enough ground, if one is most of the size; else the same
  // pond, its surface lowered under the lowest point of its edge.
  for (let radius = pool.radius - 1; radius >= Math.max(MIN_POND, pool.radius * 0.6); radius -= 1) {
    if (ok(radius)) { pool.radius = radius; return }
  }
  pool.surface = rimLow(g, pool.x, pool.z, pool.radius, mouth) - 0.3
}

function layRiver(data: TerrainData, sx: number, sz: number, tuning: PathTuning): LavaRiver | null {
  const course = traceCourse(data, sx, sz, tuning)
  const g = gridOf(data)
  // A source in a hollow it cannot leave pools where it rises; one already in water adds nothing.
  // A course of two points (a source a step from water or another river) is still a river: a
  // click that saves a source and lays nothing reads as broken (seen on the lava planet).
  if (course.points.length < 2) {
    if (course.end === 'pond' || course.end === 'length') {
      const p = course.points[0]
      const pond = pourPond(data, g, p.x, p.z, p.g - 0.15, tuning)
      fitPond(g, pond)
      data.lava.pools.push({ ...pond, x: intoTile(pond.x, data.size), z: intoTile(pond.z, data.size), player: true, liquid: defaultLiquid(data.settings) })
    }
    return null
  }
  const half = tuning.half, depth = tuning.depth, bank = Math.max(0.05, tuning.bank)
  // The water stands a little under the ground it follows and never climbs.
  const points: LavaRiverPoint[] = []
  let surface = Infinity
  for (const p of course.points) {
    surface = Math.min(surface, p.g - 0.15)
    points.push({ x: p.x, y: surface, z: p.z })
  }
  const last = points[points.length - 1]
  let pool: LavaPool
  let pushPool = false
  if (course.end === 'pond' || course.end === 'length') {
    pool = pourPond(data, g, last.x, last.z, last.y, tuning)
    pushPool = true
    // The river reaches the pond's level where it enters.
    last.y = pool.surface
  } else if (course.end === 'sea') {
    pool = { x: last.x, z: last.z, radius: half * 2, surface: 0 }
    last.y = Math.min(last.y, 0)
  } else if (course.end === 'water' && course.joined && 'surface' in course.joined) {
    pool = course.joined as LavaPool
    last.y = pool.surface
  } else {
    const host = course.joined as LavaRiver | undefined
    let y = last.y
    if (host) {
      let best = Infinity
      for (const q of host.points) { const d = Math.hypot(q.x - last.x, q.z - last.z); if (d < best) { best = d; y = q.y } }
    }
    pool = { x: last.x, z: last.z, radius: half, surface: Math.min(last.y, y) }
    last.y = pool.surface
  }
  for (let i = points.length - 2; i >= 0; i--) points[i].y = Math.max(points[i].y, points[i + 1].y)

  // Carve: one slope at the bank grade from a flat floor `depth` under the water, through the
  // waterline at the edge of the channel, up to meet the ground. No point is steeper than `bank`,
  // so there is no wall or step to be trapped behind. Under a road the floor is a ford, no deeper
  // than FORD_DEPTH. The ground is only ever lowered.
  // Each sample is cut once, to the cross section of the segment it is closest to (as lava.ts
  // carves the world's rivers). Taking the lowest cut of every segment in reach would give a
  // sample the floor of the segment below it, a step deeper than the water standing over it:
  // a 0.35 m ford became 0.67 m on a 0.04 slope.
  // The water over a sample is the highest of the segments whose ribbon covers it, which is what
  // lavaSurfaceAt reports and a vehicle floats on. Near a vertex that is the segment upstream, up
  // to half a river width of fall above the closest one (0.16 m on that slope), so the floor is
  // measured down from it: a ford is FORD_DEPTH under the water a wheel meets, not under a line.
  const reach = half + 40
  const wet = half * 0.9
  const best = new Map<number, { d: number; s: number; top: number }>()
  visitNearWrapped(g, points, reach, (i, d, seg, t) => {
    const a = points[seg], b = points[seg + 1]
    const s = a.y + (b.y - a.y) * t
    const known = best.get(i)
    if (!known) { best.set(i, { d, s, top: d < wet ? s : -Infinity }); return }
    if (d < wet && s > known.top) known.top = s
    if (d < known.d) { known.d = d; known.s = s }
  })
  for (const [i, { d, s, top }] of best) {
    const onRoad = smooth(ROAD_FLAT_HALF + 6, ROAD_FLAT_HALF, data.roadDist[i])
    const bed = depth + (FORD_DEPTH - depth) * onRoad
    const water = Math.max(s, top)
    const want = Math.max(water - bed, water + (d - half) * bank)
    if (want < g.h[i]) g.h[i] = want
  }
  sealEdges(g)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (const p of points) { minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x); minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z) }
  const liquid = defaultLiquid(data.settings)
  pool.liquid ??= liquid
  const river: LavaRiver = {
    liquid, points,
    width: 2 * half * 0.9,
    pool,
    drops: findDrops(points),
    seaMouth: course.end === 'sea' ? true : undefined,
    tributary: course.end === 'river' ? true : undefined,
    player: true,
    bounds: { minX, maxX, minZ, maxZ },
  }
  if (pushPool) {
    fitPond(g, pool, (x, z) => withinPolyline(points, false, x, z, half + 2))
    last.y = Math.min(last.y, pool.surface)
  }
  // Into the tile (#542): water is found by distance to these, so a river or pool whose points lie
  // past the edge was a carved bed with no water. The whole line moves by one offset, so it stays
  // whole; a line that itself crosses the edge keeps water only on the side its start is on.
  const ox = river.points.length ? river.points[0].x - intoTile(river.points[0].x, data.size) : 0
  const oz = river.points.length ? river.points[0].z - intoTile(river.points[0].z, data.size) : 0
  const placed: LavaRiver = ox || oz ? {
    ...river,
    points: river.points.map(p => ({ ...p, x: p.x - ox, z: p.z - oz })),
    bounds: { minX: minX - ox, maxX: maxX - ox, minZ: minZ - oz, maxZ: maxZ - oz },
  } : river
  data.lava.rivers.push(placed)
  if (pushPool) data.lava.pools.push({ ...pool, x: intoTile(pool.x, data.size), z: intoTile(pool.z, data.size), player: true, liquid: defaultLiquid(data.settings) })
  return placed
}

export function applyPlayerRivers(data: TerrainData, paths: PlayerPaths, tuning: PathTuning = DEFAULT_TUNING()): number {
  // A dry planet pours nothing; build mode says so.
  if (data.settings.dry > 0 || !paths.s.length) return 0
  const laid: LavaRiver[] = []
  const hold = structureHold(data)
  const before = hold ? data.heights.slice() : null
  for (const [x, z] of paths.s.slice(0, MAX_RIVERS)) {
    const from = freeSource((px, pz) => holdAt(data, hold, px, pz) > HELD, x, z)
    const river = from && layRiver(data, from.x, from.z, tuning)
    if (river) laid.push(river)
  }
  // The course keeps off held ground; its banks and its pond stop short of it too.
  if (hold && before) {
    for (let i = 0; i < before.length; i++) {
      if (hold[i] > HELD && data.heights[i] !== before[i]) data.heights[i] = before[i] + (data.heights[i] - before[i]) * smooth(1, HELD, hold[i])
    }
  }
  markFords(data, laid)
  return laid.length
}

/**
 * Record where a player's river runs over a road, as lava.ts records the world's own crossings,
 * so drivers and bots (bots/nav/fords.ts) know a ford from a river. Only on worlds that have
 * fords (lava does not ford), and only the stretches under these rivers: the world's own fords
 * are kept as they are. A player's own road is marked the same way where it crosses the world's rivers.
 */
function markFords(data: TerrainData, rivers: readonly LavaRiver[], roads: readonly Road[] = data.roads): void {
  if (!rivers.length || !fordsOn(data)) return
  const g = gridOf(data)
  for (const road of roads) {
    const added: RoadFord[] = []
    let open: RoadFord | null = null
    road.points.forEach((p, i) => {
      const under = rivers.some(r => withinPolyline(r.points, false, p.x, p.z, r.width * 0.5 + data.cell))
      const depth = under ? lavaSurfaceAt(data.lava, p.x, p.z, -1e9) - groundAt(g, p.x, p.z) : 0
      if (depth > 0.05) {
        if (!open) { open = { start: i, end: i, depth }; added.push(open) }
        open.end = i
        if (depth > open.depth) open.depth = depth
      } else open = null
    })
    if (!added.length) continue
    const kept = road.fords.filter(f => !added.some(a => a.start <= f.end && f.start <= a.end))
    const merged = added.map(a => {
      for (const f of road.fords) {
        if (a.start <= f.end && f.start <= a.end) a = { start: Math.min(a.start, f.start), end: Math.max(a.end, f.end), depth: Math.max(a.depth, f.depth) }
      }
      return a
    })
    road.fords = [...kept, ...merged].sort((a, b) => a.start - b.start)
  }
}

// ---------------------------------------------------------------------------------------------
// Roads: a drawn line, graded and joined to the world's roads.

/**
 * A player's road as one of the world's roads: points every few metres along the drawn line,
 * heights following the ground but smoothed and held under the world's steepest grade, so
 * flattenRoads lays it as it lays the generated roads (bed, shoulders, paint distance, fords).
 */
/** The longest one drawn road is laid, m: a save may hold any numbers, and the work must stay bounded. */
const MAX_ROAD_LENGTH = 4000
/** How far above standing water the ground must be for a road on it, m. */
const SHORE_CLEAR = 0.4

/** Fords exist only where a world has them, and lava never fords (lava.ts fordsOn). */
function fordsOn(data: TerrainData): boolean {
  return data.settings.fords > 0 && data.settings.kind !== KIND_VOLCANIC
}

export function playerRoad(data: TerrainData, line: readonly number[]): Road | null {
  const g = gridOf(data)
  const pts: { x: number; z: number }[] = []
  // Each leg takes the short way round the world, as it was drawn: the places are saved inside the
  // tile, so one drawn across its edge has its two ends at opposite sides. The points run on past it.
  let ax = intoTile(line[0], data.size), az = intoTile(line[1], data.size), laid = 0
  for (let i = 2; i + 1 < line.length && laid < MAX_ROAD_LENGTH; i += 2) {
    const dx = intoTile(line[i] - ax, data.size), dz = intoTile(line[i + 1] - az, data.size), leg = Math.hypot(dx, dz)
    const steps = Math.max(1, Math.ceil(leg / 4))
    for (let k = 0; k < steps; k++) pts.push({ x: ax + dx * (k / steps), z: az + dz * (k / steps) })
    ax += dx; az += dz; laid += leg
  }
  pts.push({ x: ax, z: az })
  // A road does not run underwater: it starts at its first dry point and stops at the shore. Where
  // the world has fords it runs on through a river, as the world's own roads do.
  const standing = fordsOn(data) ? { ...data.lava, rivers: [] } : data.lava
  const sea = isLandlocked(data.settings) ? -Infinity : 0
  const wet = (p: { x: number; z: number }): boolean => groundAt(g, p.x, p.z) < lavaSurfaceAt(standing, p.x, p.z, sea) + SHORE_CLEAR
  const first = pts.findIndex(p => !wet(p))
  if (first < 0) return null
  let end = first
  while (end + 1 < pts.length && !wet(pts[end + 1])) end++
  pts.splice(end + 1)
  pts.splice(0, first)
  if (pts.length < 2) return null
  let ys = pts.map(p => groundAt(g, p.x, p.z))
  // Smooth the profile.
  for (let pass = 0; pass < 4; pass++) ys = ys.map((y, i) => (ys[Math.max(0, i - 2)] + ys[Math.max(0, i - 1)] + y * 2 + ys[Math.min(ys.length - 1, i + 1)] + ys[Math.min(ys.length - 1, i + 2)]) / 6)
  // An end within reach of a world road takes that road's height there, so the two meet level.
  const last = pts.length - 1
  for (const end of [0, last]) {
    let best = ROAD_FLAT_HALF * 2, y = NaN
    for (const r of data.roads) for (const q of r.points) {
      const d = Math.hypot(intoTile(q.x - pts[end].x, data.size), intoTile(q.z - pts[end].z, data.size))
      if (d < best) { best = d; y = q.y }
    }
    if (Number.isFinite(y)) ys[end] = y
  }
  // Hold every step between the two ends under the grade cap, and within reach of the far end, so
  // the road has no step anywhere. Only a line drawn between ends further apart in height than the
  // cap allows climbs steeper than the cap, and then evenly.
  const along = [0]
  for (let i = 1; i <= last; i++) along.push(along[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z))
  const length = along[last]
  const grade = Math.max(MAX_GRADE * 0.9, length > 0 ? Math.abs(ys[last] - ys[0]) / length + 1e-6 : 0)
  for (let i = 1; i < last; i++) {
    const run = along[i] - along[i - 1], rest = length - along[i]
    let y = Math.max(ys[i - 1] - grade * run, Math.min(ys[i - 1] + grade * run, ys[i]))
    y = Math.max(ys[last] - grade * rest, Math.min(ys[last] + grade * rest, y))
    ys[i] = y
  }
  return { kind: 'plain', closed: false, width: ROAD_WIDTH, points: pts.map((p, i) => ({ x: p.x, y: ys[i], z: p.z })), fords: [] }
}

/**
 * A graded road as the pieces of it that lie in the tile. The world's roads all do, and everything
 * that lays, paints or follows a road expects it, so one that crosses the edge becomes one piece on
 * each side, each running past the edge by the width of the bed so the ground meets across it.
 */
function piecesInTile(road: Road, size: number): Road[] {
  const edge = size / 2 + ROAD_FLAT_HALF + ROAD_SHOULDER
  const images = new Map<string, [number, number]>()
  for (const p of road.points) for (const sx of [-1, 1]) for (const sz of [-1, 1]) {
    const ix = Math.floor((p.x + sx * (edge - size / 2) + size / 2) / size), iz = Math.floor((p.z + sz * (edge - size / 2) + size / 2) / size)
    images.set(`${ix},${iz}`, [ix * size, iz * size])
  }
  if (images.size === 1 && images.has('0,0')) return [road]
  const pieces: Road[] = []
  for (const [ox, oz] of images.values()) {
    let run: Road['points'][number][] = []
    const end = () => { if (run.length > 1) pieces.push({ ...road, points: run, fords: [] }); run = [] }
    for (const p of road.points) {
      if (Math.abs(p.x - ox) <= edge && Math.abs(p.z - oz) <= edge) run.push({ ...p, x: p.x - ox, z: p.z - oz })
      else end()
    }
    end()
  }
  return pieces
}

export function applyPlayerRoads(data: TerrainData, paths: PlayerPaths): number {
  if (!paths.r.length) return 0
  const roads: Road[] = []
  for (const line of paths.r.slice(0, MAX_ROADS)) {
    const road = playerRoad(data, line)
    if (road) roads.push(...piecesInTile(road, data.size))
  }
  if (!roads.length) return 0
  // flattenRoads keeps its targets per call but reads data.roadDist, so the new roads are graded
  // on their own distance field and a copy of the ground, then blended in. Near a world road the
  // blend fades out (as the monument approach does), so its bed is left as it was and the new
  // road, whose end already takes that road's height, meets it level. It fades out the same way on
  // ground a base or a landmark stands on, and at a river's banks, so the road runs up to the one and
  // fords the other without moving either.
  const before = data.heights.slice()
  const oldDist = data.roadDist
  const fresh = new Float32Array(oldDist.length).fill(ROAD_DIST_CAP)
  data.roadDist = fresh
  flattenRoads(data, roads)
  data.roadDist = oldDist
  const h = data.heights
  const standing = structureHold(data), river = riverHold(data)
  const fords = fordsOn(data), onlyRivers = { ...data.lava, lake: null, pools: [] }
  // 1 where the bed was not laid in full: the ground there is still partly or wholly what it was.
  const yields = new Float32Array(h.length)
  for (let i = 0; i < h.length; i++) {
    if (fresh[i] >= ROAD_DIST_CAP) continue
    const held = Math.max(standing ? standing[i] : 0, river ? river[i] : 0)
    const join = smooth(ROAD_FLAT_HALF, ROAD_FLAT_HALF + ROAD_SHOULDER, oldDist[i]) * (1 - held)
    h[i] = before[i] + (h[i] - before[i]) * join
    if (join < 1) yields[i] = 1
    // Where it crosses one of the world's rivers the bed comes up to a ford under it (lava does not ford).
    if (fords && river && river[i] > 0 && fresh[i] < ROAD_FLAT_HALF + 6) {
      const n = data.resolution
      const floor = lavaSurfaceAt(onlyRivers, (i % n) * data.cell - data.size / 2, Math.floor(i / n) * data.cell - data.size / 2, -Infinity) - FORD_DEPTH
      if (floor > h[i]) h[i] += (floor - h[i]) * smooth(ROAD_FLAT_HALF + 6, ROAD_FLAT_HALF, fresh[i])
    }
    if (fresh[i] < oldDist[i]) oldDist[i] = fresh[i]
  }
  sealEdges(gridOf(data))
  const g = gridOf(data)
  for (let i = 0; i < g.n; i++) {
    oldDist[i * g.n + g.m] = oldDist[i * g.n]
    oldDist[g.m * g.n + i] = oldDist[i]
  }
  // Beside a world road, a river or a base the bed gives way to the ground, so the line does too:
  // drivers and bots read their height off it.
  for (const road of roads) {
    for (const p of road.points) {
      const near = data.cell * 0.5
      if ([[-near, -near], [near, -near], [-near, near], [near, near]].some(([dx, dz]) => holdAt(data, yields, p.x + dx, p.z + dz) > 0)) p.y = groundAt(g, p.x, p.z)
    }
  }
  data.roads.push(...roads)
  markFords(data, data.lava.rivers, roads)
  return roads.length
}

/** Roads: on the finished planet and the player's shaping, before the player's water, so rivers ford them. */
export function playerRoadsPass(paths: PlayerPaths): TerrainPass {
  return { name: 'player-roads', run: data => { applyPlayerRoads(data, paths) } }
}
/** Rivers: once every other river, lake and pond exists, before anything grows. */
export function playerRiversPass(paths: PlayerPaths, tuning?: PathTuning): TerrainPass {
  return { name: 'player-rivers', run: data => { applyPlayerRivers(data, paths, tuning) } }
}
