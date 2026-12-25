/**
 * Road ends (#1009): where every open road stops, and whether that is a place or a wall.
 *
 * The rule: a road links to another road, or ends at a named place worth arriving at. It never
 * ends in a closed pocket of ground. This module classifies each end of each open road on a
 * finished world. The census tool (tools/road-dead-end-census.ts) reports it and the blocking
 * test holds it.
 *
 * Definitions, in the order they are tested:
 *
 *  - joins:       the end lies within JOIN_REACH of another road's centreline, or of its own
 *                 centreline more than OWN_LOOP metres back along the road (a loop).
 *  - destination: the end lies at a named place: the arrival pad, the summit rim, a lake, pool
 *                 or sea shore, a monument, a base (architecture or space base), a cave mouth,
 *                 a viewpoint with a turnout (roadArrivals.ts) or an Alpine one with a
 *                 turnaround. A bare route anchor is a coordinate, not a place, and does not
 *                 count. An end whose pocket runs down to liquid is at a shore too: ground shut
 *                 in by water is a beach or a spit, not a canyon.
 *  - pocket:      the ground a Buggy can reach from the end without retreating is small. The
 *                 flood starts on the tread at the end and may not cross a barrier drawn across
 *                 the road BARRIER_BACK metres behind the end (BARRIER_HALF to each side), so it
 *                 measures what lies ahead of and beside the end, not the way the road came. It
 *                 uses the Buggy's tested climb (14 degrees: both the step between cells and the
 *                 cell's own slope within it), the same flood as tools/alpine-landform-stats.ts,
 *                 and does not enter liquid deeper than WADE. An end is a pocket when that
 *                 ground is under POCKET_AREA.
 *  - dead end:    an end that does not join, has no destination, and is a pocket.
 *  - walled:      a dead end that is still a pocket when the flood may climb STEEP_DEG. The 14
 *                 degree flood also closes on dune faces, rubble and gullies a few metres high,
 *                 which a Buggy crosses with a run at them. Ground over STEEP_DEG is a wall to
 *                 every wheeled vehicle, so a walled dead end is a box canyon on any reading.
 *
 * The flood stops counting at FLOOD_CAP, so an open end costs a few thousand cells.
 *
 * Under a cavern the height grid holds the cavern's floor, not the hill: the carve lowers the
 * grid under the whole chamber or tunnel and keeps the hillside as the placement's `ground`, which
 * the roof is built from (caves/cavernLayout.ts, carveCavern). A tunnel through a 108 m massif is
 * a 108 m slot in the grid and a mountain to a driver. The flood reads the kept hillside there
 * (`roofedGround`), or it calls a strip beside a tunnelled massif walled by a pit that is not
 * there (Alpine seed 894493, 24 December 2026).
 */
import { toLocal, type CavernPlacement } from './caves/cavernShape'
import { rimRadius, SPAWN_BLEND_RADIUS, type TerrainData } from './generate'
import { ROAD_FLAT_HALF } from './roadConstants'
import type { Road } from './roads'
import './roadArrivals'

export const CLIMB_DEG = 14
const CLIMB = Math.tan(CLIMB_DEG * Math.PI / 180)
/** Ground steeper than this is a wall, whatever the run-up. */
export const STEEP_DEG = 30
const STEEP = Math.tan(STEEP_DEG * Math.PI / 180)
/** An end this close to another centreline is a junction. */
export const JOIN_REACH = 16
/** Own centreline this far back along the road counts as another road (a loop closing). */
const OWN_LOOP = 80
/** The barrier crosses the road this far behind the end, and reaches this far to each side. */
export const BARRIER_BACK = 60
export const BARRIER_HALF = 200
/** Reachable ground under this (square metres) is a closed pocket. */
export const POCKET_AREA = 30000
/** The flood stops here (square metres): beyond it the end is simply open. */
export const FLOOD_CAP = 100000
/** A Buggy does not drive through liquid deeper than this. */
const WADE = 1.2
/** How near a named place an end must be, beyond the place's own radius. */
const ARRIVE = 30

/** The destination of the outer end of a road marked 'arrival': where the player starts. Not a dead end, and not counted as one. */
export const ARRIVAL_COURT = 'arrival court'

export interface RoadEnd {
  road: number
  kind: Road['kind']
  surface?: Road['surface']
  arrives?: Road['arrives']
  which: 'start' | 'end'
  x: number
  y: number
  z: number
  /** Road length in metres. */
  length: number
  joins: boolean
  destination: string | null
  /** The end itself lies under liquid deeper than a Buggy wades. */
  drowned: boolean
  /** Ground reachable from the end without retreating, square metres, capped at FLOOD_CAP. */
  area: number
  /** The same ground when the flood may climb STEEP_DEG. */
  areaSteep: number
  /** 75th percentile rise of the ground 40 to 80 m from the end over the end, metres. */
  wall: number
  pocket: boolean
  deadEnd: boolean
  /** A dead end that is a pocket at STEEP_DEG too. */
  walled: boolean
  /**
   * The ground alone, whatever stands there: a pocket at STEEP_DEG too, with no liquid to call a
   * shore. A walled end is shut in; so is an end at a named place that is itself boxed in, which
   * `walled` forgives. The summit turnout is held to this, since a turnout is a named place and
   * would otherwise pass by being one.
   */
  shut: boolean
}

interface Place { name: string; x: number; z: number; radius: number }

function segDist2(px: number, pz: number, ax: number, az: number, bx: number, bz: number): number {
  const dx = bx - ax, dz = bz - az
  const len2 = dx * dx + dz * dz
  let t = len2 > 0 ? ((px - ax) * dx + (pz - az) * dz) / len2 : 0
  t = t < 0 ? 0 : t > 1 ? 1 : t
  const qx = ax + dx * t - px, qz = az + dz * t - pz
  return qx * qx + qz * qz
}

/** Named places on a finished world: each a point with the radius of the thing standing there. */
function places(data: TerrainData): Place[] {
  const out: Place[] = []
  const L = data.layout, v = L.volcano
  for (const p of L.spawns) out.push({ name: 'pad', x: p.x, z: p.z, radius: SPAWN_BLEND_RADIUS - ARRIVE })
  out.push({ name: 'summit', x: v.x, z: v.z, radius: Math.max(rimRadius(v), v.calderaRadius * 1.35) + 30 })
  const { lake, pools, rivers } = data.lava
  if (lake) out.push({ name: 'shore', x: lake.x, z: lake.z, radius: lake.radius })
  for (const p of pools) out.push({ name: 'shore', x: p.x, z: p.z, radius: p.radius })
  for (const r of rivers) for (const p of [r.source, r.pool]) if (p) out.push({ name: 'shore', x: p.x, z: p.z, radius: p.radius })
  for (const p of data.inlandLakes ?? []) out.push({ name: 'shore', x: p.x, z: p.z, radius: p.radius })
  if (data.monument) out.push({ name: 'monument', x: data.monument.x, z: data.monument.z, radius: data.monument.radius * data.monument.scale })
  for (const a of data.architectures ?? []) out.push({ name: `base:${a.kind}`, x: a.x, z: a.z, radius: a.radius * a.scale })
  for (const b of data.spaceBases ?? []) out.push({ name: `base:${b.archetype}`, x: b.x, z: b.z, radius: Math.max(b.footprintRadius, b.plinthRadius) })
  for (const c of data.caves ?? []) out.push({ name: 'cave', x: c.x, z: c.z, radius: 10 })
  for (const c of data.caverns ?? []) out.push({ name: 'cave', x: c.x, z: c.z, radius: 10 })
  for (const t of data.roadTurnouts ?? []) out.push({ name: 'viewpoint', x: t.x, z: t.z, radius: t.radius })
  const ascent = data.alpineAscent
  if (ascent) {
    out.push({ name: 'viewpoint', x: ascent.crest.x, z: ascent.crest.z, radius: ascent.crest.turnRadius })
    out.push({ name: 'viewpoint', x: ascent.lookout.x, z: ascent.lookout.z, radius: 0 })
    for (const b of ascent.branches) out.push({ name: 'viewpoint', x: b.turnaround.x, z: b.turnaround.z, radius: b.turnaround.turnRadius })
    for (const p of [ascent.lake, ascent.frozenShore]) if (p) out.push({ name: 'shore', x: p.x, z: p.z, radius: p.radius })
  }
  return out
}

/**
 * Whether a cell of a cavern's kept ground lies under its roof: along the tunnel between its
 * portals (or behind its one portal). In front of a portal the cut is open to the sky and the
 * grid is the ground.
 */
const local = { s: 0, t: 0 }
export function underCavernRoof(c: CavernPlacement, x: number, z: number): boolean {
  toLocal(c, x, z, local)
  return local.s >= c.portal && (c.exitPortal === undefined || local.s <= c.exitPortal)
}

/**
 * The hillside over every roofed cavern cell, by grid index, where it stands above the carved
 * grid; NaN elsewhere. Null on a world with no carved cavern (and before the caverns pass).
 */
export function roofedGround(data: TerrainData): Float32Array | null {
  const n = data.resolution, c = data.cell, half = data.size / 2
  let kept: Float32Array | null = null
  for (const cavern of data.caverns ?? []) {
    const g = cavern.ground
    if (!g || g.nx === 0) continue
    for (let jz = 0; jz < g.nz; jz++) for (let jx = 0; jx < g.nx; jx++) {
      const before = g.heights[jz * g.nx + jx], k = (g.iz0 + jz) * n + g.ix0 + jx
      // Half a metre: the shallow ring round a pit is the hill's own skin, not a roof.
      if (before - data.heights[k] < 0.5) continue
      if (!underCavernRoof(cavern, (g.ix0 + jx) * c - half, (g.iz0 + jz) * c - half)) continue
      kept ??= new Float32Array(n * n).fill(NaN)
      if (!(kept[k] >= before)) kept[k] = before
    }
  }
  return kept
}

/**
 * The flood the classifier judges a road end by, set up once for a world so that it can be asked
 * about many ends (the classifier's own, and a ramp's run-in before the ramp is placed).
 * `seaLevel` is the height of the world's sea of water or lava, or null on a world without one.
 */
export function pocketFlood(data: TerrainData, seaLevel: number | null) {
  const n = data.resolution, m = n - 1, h = data.heights, c = data.cell, half = data.size / 2
  // (No cell asked about is as much as a whole world off the grid.)
  const wrap = (i: number) => (i < 0 ? i + m : i >= m ? i - m : i)
  // Read live from the grid (the ramp placer grades and restores it between floods), except
  // under a cavern's roof, where the ground is the hillside the cavern kept.
  const roofed = roofedGround(data)
  const at = roofed
    ? (i: number, j: number) => { const k = wrap(j) * n + wrap(i), y = roofed[k]; return y === y ? y : h[k] }
    : (i: number, j: number) => h[wrap(j) * n + wrap(i)]
  const wrapD = (d: number) => d - data.size * Math.round(d / data.size)
  const named = places(data)
  /** The bodies of liquid that state a surface: a shore without one has no depth to read. */
  const basins: { x: number; z: number; radius: number; surface: number }[] = []
  {
    const { lake, pools, rivers } = data.lava
    const surfaces: { x: number; z: number; surface: number }[] = [...pools, ...(data.inlandLakes ?? [])]
    if (lake) surfaces.push(lake)
    for (const r of rivers) for (const p of [r.source, r.pool]) if (p) surfaces.push(p)
    const ascent = data.alpineAscent
    if (ascent) for (const p of [ascent.lake, ascent.frozenShore]) if (p) surfaces.push(p)
    for (const p of named) {
      const s = p.name === 'shore' && surfaces.find(q => q.x === p.x && q.z === p.z)
      if (s) basins.push({ x: p.x, z: p.z, radius: p.radius, surface: s.surface })
    }
  }

  /** Depth of liquid over the ground at a cell, metres (0 when dry). */
  const depthAt = (i: number, j: number): number => {
    const y = at(i, j), x = wrap(i) * c - half, z = wrap(j) * c - half
    let depth = seaLevel !== null && y < seaLevel ? seaLevel - y : 0
    for (const b of basins) {
      const surface = b.surface
      if (y >= surface) continue
      const dx = wrapD(x - b.x), dz = wrapD(z - b.z)
      if (dx * dx + dz * dz < b.radius * b.radius && surface - y > depth) depth = surface - y
    }
    return depth
  }
  // (Square roots, not Math.hypot: every engine rounds a square root alike, and it is far cheaper.)
  const slopeAt = (i: number, j: number) => {
    const dx = at(i + 1, j) - at(i - 1, j), dz = at(i, j + 1) - at(i, j - 1)
    return Math.sqrt(dx * dx + dz * dz) / (2 * c)
  }

  const seen = new Int32Array(m * m)
  const queue = new Int32Array(m * m)
  let stamp = 0

  /**
   * Ground reachable from the tread at `e` without climbing steeper than `climb`, entering liquid
   * deeper than a Buggy wades, or crossing the barrier: a line through `b` across the direction
   * (`fx`, `fz`), which points from the barrier toward the end. Square metres, at most `cap`.
   */
  const flood = (e: { x: number; z: number }, b: { x: number; z: number }, fx: number, fz: number, climb: number, cap = FLOOD_CAP): { area: number; reachedLiquid: boolean } => {
    const ei = Math.round((e.x + half) / c), ej = Math.round((e.z + half) / c)
    const ax = b.x - fz * BARRIER_HALF, az = b.z + fx * BARRIER_HALF
    const bx = b.x + fz * BARRIER_HALF, bz = b.z - fx * BARRIER_HALF
    const barred = (i: number, j: number) => {
      const x = wrap(i) * c - half, z = wrap(j) * c - half
      return segDist2(e.x + wrapD(x - e.x), e.z + wrapD(z - e.z), ax, az, bx, bz) <= c * c
    }
    const capCells = Math.ceil(cap / (c * c))
    const startReach = Math.ceil(ROAD_FLAT_HALF / c)
    let reachedLiquid = false
    stamp++
    let qa = 0, qb = 0
    for (let dj = -startReach; dj <= startReach; dj++) for (let di = -startReach; di <= startReach; di++) {
      const i = wrap(ei + di), j = wrap(ej + dj)
      if (Math.hypot(di, dj) * c > ROAD_FLAT_HALF || slopeAt(i, j) > climb || depthAt(i, j) > WADE) continue
      if (seen[j * m + i] !== stamp) { seen[j * m + i] = stamp; queue[qb++] = j * m + i }
    }
    if (qb === 0) { const k = wrap(ej) * m + wrap(ei); seen[k] = stamp; queue[qb++] = k }
    while (qa < qb && qb < capCells) {
      const k = queue[qa++], i = k % m, j = (k - i) / m, y = at(i, j)
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
        if (seen[r] === stamp) continue
        if (Math.abs(at(ii, jj) - y) / (di && dj ? c * Math.SQRT2 : c) > climb) continue
        if (slopeAt(ii, jj) > climb || barred(ii, jj)) continue
        if (depthAt(ii, jj) > WADE) { reachedLiquid = true; continue }
        seen[r] = stamp; queue[qb++] = r
      }
    }
    return { area: Math.min(cap, qb * c * c), reachedLiquid }
  }
  /**
   * Whether an end at `e`, reached along (`fx`, `fz`) from `back` metres behind it, is a walled
   * pocket: under POCKET_AREA of ground even for a flood that climbs STEEP_DEG, and no liquid to
   * call a shore. It leaves joins and named places out, so it can only err toward "walled".
   */
  const walled = (e: { x: number; z: number }, fx: number, fz: number, back: number): boolean => {
    const b = { x: e.x - fx * back, z: e.z - fz * back }
    if (flood(e, b, fx, fz, STEEP, POCKET_AREA).area >= POCKET_AREA) return false
    return !flood(e, b, fx, fz, CLIMB, POCKET_AREA).reachedLiquid
  }
  return { named, at, depthAt, wrapD, flood, walled }
}

/**
 * Classify both ends of every open road. `seaLevel` is the height of the world's sea of water or
 * lava, or null on a world without one.
 */
export function roadEnds(data: TerrainData, seaLevel: number | null): RoadEnd[] {
  const c = data.cell, half = data.size / 2
  const { named, at, depthAt, wrapD, flood } = pocketFlood(data, seaLevel)

  const out: RoadEnd[] = []
  for (let ri = 0; ri < data.roads.length; ri++) {
    const road = data.roads[ri]
    if (road.closed || road.points.length < 2) continue
    const pts = road.points
    const arc = new Float64Array(pts.length)
    for (let i = 1; i < pts.length; i++) arc[i] = arc[i - 1] + Math.hypot(pts[i].x - pts[i - 1].x, pts[i].z - pts[i - 1].z)
    const length = arc[pts.length - 1]

    for (const which of ['start', 'end'] as const) {
      const endIndex = which === 'start' ? 0 : pts.length - 1
      const step = which === 'start' ? 1 : -1
      const e = pts[endIndex]
      const back = (i: number) => Math.abs(arc[i] - arc[endIndex])

      // Joins another road, or closes a loop on itself.
      let joins = false
      for (let rj = 0; rj < data.roads.length && !joins; rj++) {
        const other = data.roads[rj].points
        const segs = data.roads[rj].closed ? other.length : other.length - 1
        for (let s = 0; s < segs; s++) {
          const t = (s + 1) % other.length
          if (rj === ri && (back(s) < OWN_LOOP || back(t) < OWN_LOOP)) continue
          if (segDist2(e.x, e.z, other[s].x, other[s].z, other[t].x, other[t].z) < JOIN_REACH * JOIN_REACH) { joins = true; break }
        }
      }

      // Stands at a named place. A sea shore is any liquid within reach of the end.
      // The road out of the place a player starts (roads.ts, surveyApproach): its outer end is the
      // arrival court, a place of its own whatever ground stands round it.
      let destination: string | null = road.arrives === 'arrival' && which === 'start' ? ARRIVAL_COURT : null
      if (!destination) for (const p of named) {
        const d = Math.hypot(wrapD(e.x - p.x), wrapD(e.z - p.z))
        if (d <= p.radius + ARRIVE) { destination = p.name; break }
      }
      const ei = Math.round((e.x + half) / c), ej = Math.round((e.z + half) / c)
      const drowned = depthAt(ei, ej) > WADE
      if (!destination && seaLevel !== null) {
        const reach = Math.ceil(ARRIVE / c)
        for (let dj = -reach; dj <= reach && !destination; dj++) for (let di = -reach; di <= reach; di++) {
          if (di * di + dj * dj <= reach * reach && at(ei + di, ej + dj) < seaLevel) { destination = 'shore'; break }
        }
      }

      // The barrier: a line across the road behind the end.
      let bi = endIndex
      const backBy = Math.min(BARRIER_BACK, length / 2)
      while (bi + step >= 0 && bi + step < pts.length && back(bi) < backBy) bi += step
      const b0 = pts[bi], b1 = pts[bi - step]
      const fl = Math.hypot(b1.x - b0.x, b1.z - b0.z) || 1
      const fx = (b1.x - b0.x) / fl, fz = (b1.z - b0.z) / fl
      // Flood the ground ahead of the barrier from the tread at the end.
      const first = flood(e, b0, fx, fz, CLIMB)
      const area = first.area
      if (!destination && first.reachedLiquid && area < POCKET_AREA) destination = 'shore'
      // The steeper flood can only reach more, so it is needed only where the first one closed.
      const areaSteep = area < POCKET_AREA ? flood(e, b0, fx, fz, STEEP).area : area

      // How high the ground stands round the end.
      const rises: number[] = []
      const ring = Math.ceil(80 / c)
      for (let dj = -ring; dj <= ring; dj++) for (let di = -ring; di <= ring; di++) {
        const d = Math.hypot(di, dj) * c
        if (d >= 40 && d <= 80) rises.push(at(ei + di, ej + dj) - e.y)
      }
      rises.sort((p, q) => p - q)
      const wall = rises[Math.floor(rises.length * 0.75)] ?? 0

      const pocket = area < POCKET_AREA
      const deadEnd = !joins && !destination && pocket
      out.push({
        road: ri, kind: road.kind, ...(road.surface && { surface: road.surface }), ...(road.arrives && { arrives: road.arrives }), which,
        x: e.x, y: e.y, z: e.z, length, joins, destination, drowned, area, areaSteep, wall, pocket,
        deadEnd, walled: deadEnd && areaSteep < POCKET_AREA,
        shut: pocket && areaSteep < POCKET_AREA && !first.reachedLiquid,
      })
    }
  }
  return out
}
