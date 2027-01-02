/**
 * Lava and vent passes: deterministic feature data for the effects code (src/fx), plus
 * the channels and pools carved so the lava sits in the ground. Nothing here renders.
 *
 * Data shapes. All positions are world metres; y is height.
 *
 *   data.lava.lake: LavaLake | null
 *     { x, z, radius, surface, floor }
 *     A disc of `radius` at height `surface` filling the caldera. The crater walls rise
 *     above the surface, so the part of the disc under them is hidden by the terrain.
 *
 *   data.lava.rivers: LavaRiver[]   (usually 3 to 8)
 *     { points: {x, y, z}[], width, pool, bounds }
 *     Polyline about 6 m per point from its source downhill to its pool. Sources are just
 *     below the rim road and just below each place the volcano road crosses that flank,
 *     so one flow down the mountain is two or three rivers, broken where the road passes. y is the lava surface, never increasing along the river. `width` is the
 *     lava ribbon width; the carved channel is a little wider. `pool` is the pool it
 *     feeds (also listed in data.lava.pools). `bounds` is the xz bounding box, for fast
 *     queries.
 *
 *   data.lava.pools: LavaPool[]
 *     { x, z, radius, surface }   A disc of lava at `surface`, in a carved basin.
 *
 *   data.vents: Vent[]   (10 to 30)
 *     { x, y, z, kind: 'flame' | 'embers' | 'smoke', size }
 *     Emitter anchor on the lava or ground surface; `size` is a rough emitter radius in
 *     metres (about 2 to 8). Placed in the lake, at each river source, along the rivers,
 *     at pools and in the craters of the small cones.
 *
 * Rivers keep ROAD_CLEARANCE from every road centreline and from the spawn pad: a river
 * that would come closer ends there in its pool, so roads never cross lava.
 */
import {
  type TerrainData, type TerrainPass, SPAWN_BLEND_RADIUS, randomDirection, volcanoT,
} from './generate'
import { defaultLiquid, tagInland, type LiquidSample } from './inlandLiquid'
import { RIVER_WIDEN } from './riverConstants'
import { fireRegionAt, raiseFireTerraces } from './fireRegions'
import { cutFireLips, meetFireRiver } from './fireLava'
import { fitFireSpill, type SpillRow } from './fireSpill'
import { length2D, perlin, rng, smoothstep, subSeed } from './noise'
import { KIND_ALPINE, KIND_VOLCANIC, LOOK_ALPINE } from './settings'
import { LOOK_GLACIAL } from './glacialFields'
import { isHotSpringExposed, resolveBiomeContext } from '../biomeCanon'
import { ALPINE_VALLEY_SEED } from './alpineValley'
import { canyonOffset } from './massifCanyon'
import { TURN_GENTLE, distanceToPolylineCapped, normalize2, sq, steer, visitNearPolyline, withinPolyline } from './raster'
import { type Road, type RoadFord, rimRoadRadius } from './roads'
import { FORD_DEPTH, MAX_GRADE, ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import { HeightSampler } from './sampler'
import { buildWatershedContext, hasSpringHeadwaterSupport, registerWatershedRiver, routeWatershed, smoothVolcanicRiverPolyline } from './hydrology'

export interface LavaLake extends LiquidSample {
  x: number
  z: number
  radius: number
  surface: number
  floor: number
}

export interface LavaPool extends LiquidSample {
  /** A Fire tributary meets moving lava here. There is no pool to back up into it. */
  flowingMouth?: true
  /** A landing basin that a continuous Archipelago cascade passes through on its way downhill (#571). */
  cascadeShelf?: true
  hotSpring?: boolean
  /**
   * Poured by the player (a pond, or the pool a player's river ends in, #542). Water like any other,
   * but the world's own scenery is not laid out round it: the forest plants no lakeside grove there.
   */
  player?: true
  x: number
  z: number
  radius: number
  surface: number
}

export interface LavaRiverPoint {
  x: number
  y: number
  z: number
}

export interface RiverDrop {
  start: number
  end: number
  height: number
  /**
   * The steepest DROP_RUN of travel inside the drop: where a free-falling sheet belongs, with
   * the rest of the drop a cascade. Indices into `points`, and the fall between them.
   */
  steepest: { start: number; end: number; height: number }
}

/** A run counts as a drop when the bed falls more than this many metres ... */
export const DROP_FALL = 4
/** ... over this many metres of travel. */
export const DROP_RUN = 12

/** Steep runs along a river's points (see LavaRiver.drops). */
export function findDrops(points: readonly LavaRiverPoint[]): RiverDrop[] {
  const drops: RiverDrop[] = []
  for (let i = 0; i < points.length - 1; i++) {
    // Walk forward until DROP_RUN of travel is covered.
    let run = 0
    let j = i
    while (j < points.length - 1 && run < DROP_RUN - 1e-6) {
      run += Math.sqrt(sq(points[j + 1].x - points[j].x) + sq(points[j + 1].z - points[j].z))
      j++
    }
    if (run < DROP_RUN - 1e-6) break
    if (points[i].y - points[j].y <= DROP_FALL) continue
    const last = drops[drops.length - 1]
    if (last && i <= last.end) last.end = Math.max(last.end, j)
    else drops.push({ start: i, end: j, height: 0, steepest: { start: i, end: j, height: 0 } })
    // Keep the steepest window seen so far within this drop.
    const d = drops[drops.length - 1]
    const fall = points[i].y - points[j].y
    if (fall > d.steepest.height) d.steepest = { start: i, end: j, height: fall }
  }
  for (const d of drops) d.height = points[d.start].y - points[d.end].y
  return drops
}

export interface LavaRiver extends LiquidSample {
  /** True for the Archipelago river shaped into broad stepped falls and shelf pools (#571). */
  cascade?: true
  points: LavaRiverPoint[]
  width: number
  /** Headwater basin for a spring-fed river. An overflow draws from the summit lake. */
  source?: LavaPool
  /** The original channel start and downstream bearing, retained when a spring extends the line uphill. */
  headwater?: {
    kind: 'cleft' | 'tarn'
    mouth: LavaRiverPoint
    dirX: number
    dirZ: number
  }
  pool: LavaPool
  /** Steep runs of the river: places for a waterfall. `start` and `end` are indices into
   * `points` and `height` is how far the bed falls between them, in metres. A run is steep
   * where the bed falls more than DROP_FALL over DROP_RUN of travel; overlapping runs are
   * merged. Often empty: most rivers descend smoothly.
   */
  drops: RiverDrop[]
  /** True for a river that overflows directly out of the summit crater lake through a rim breach. */
  overflow?: boolean
  /** Fixed seated section of the main Fire breach, shared by contact and drawing. */
  spill?: SpillRow[]
  /** True when this river drains directly into ocean sea water (no terminal inland pool disc, #569). */
  seaMouth?: boolean
  /** True when this river joins a primary river as a tributary confluence (#569). */
  tributary?: boolean
  /** Indices in points of the last high sample over exposed glass. */
  glassLips?: number[]
  /** Laid by the player's river brush (#542): laid again at every edit, so nothing keeps its ground for it. */
  player?: true
  bounds: { minX: number; maxX: number; minZ: number; maxZ: number }
}

export interface LavaFeatures {
  lake: LavaLake | null
  rivers: LavaRiver[]
  pools: LavaPool[]
  /**
   * The world tile's size, m, set as generation ends (generate.ts). With it, lavaSurfaceAt finds
   * water across the tile's edge: a pool or river whose water reaches past the edge is wet on both
   * sides (#542). Absent: distances are taken as they are, as before.
   */
  size?: number
}

/** `d` the shortest way round a tile of `size` (half its size `half`); unchanged within half a tile. */
function aroundTile(d: number, size: number, half: number): number {
  return d > half || d < -half ? d - Math.round(d / size) * size : d
}

export type VentKind = 'flame' | 'embers' | 'smoke'

export interface Vent {
  x: number
  y: number
  z: number
  kind: VentKind
  size: number
}

/** Fords exist only where asked for and only on water worlds: lava does not ford. */
function fordsOn(data: TerrainData): boolean {
  return data.settings.fords > 0 && data.settings.kind !== KIND_VOLCANIC
}

/** Half the width of a ford along the river: the road's level strip plus 2 m each side. */
const FORD_HALF = ROAD_FLAT_HALF + 2

/** Lake surface above the flat caldera floor. */
export const LAKE_DEPTH = 1.5

export function summitLakeDepth(settings: { dry: number; kind: number }): number {
  return settings.dry || settings.kind === KIND_VOLCANIC ? LAKE_DEPTH : 9
}
const CHANNEL_HALF = 6
const CHANNEL_DEPTH = 2.4
/** Lava depth in the channel: the surface sits this far above the bed. */
export const RIVER_LAVA_DEPTH = 1.4
/**
 * The most a draped river's surface stands above the ground under it: the liquid's depth over
 * the carved bed (RIVER_LAVA_DEPTH) plus sampling slack. See falls.ts drapeRiver.
 */
export const RIVER_DRAPE_DEPTH = 1.7
const RIVER_STEP = 6
/** Shorter stretches between roads are not worth a river. */
const MIN_RIVER_LENGTH = 72
/** Minimum distance from a river centreline to a road centreline. */
export const ROAD_CLEARANCE = ROAD_FLAT_HALF + ROAD_SHOULDER + CHANNEL_HALF * 1.6 + 4
const SCORCH_RADIUS = 18

interface Planned {
  pts: { x: number; z: number }[]
  dirX: number
  dirZ: number
  overflow?: boolean
  seaMouth?: boolean
  tributary?: boolean
  endSurface?: number
  lakeRadius?: number
  /** Index where the watershed-routed tail begins after a fixed caldera spillway breach (#1319). */
  routedStart?: number
}

/** Follow the breached flank, choosing a coastal outlet beyond the foot when
 * the direct continuation meets another headland or a tile boundary. */
function calderaOutflow(data: TerrainData, sampler: HeightSampler): Planned {
  const { volcano: v, seeds } = data.layout
  const dirX = -v.gentleX, dirZ = -v.gentleZ
  const pts: Planned['pts'] = []
  for (let d = v.calderaRadius * 0.62; d < data.size * 1.5; d += RIVER_STEP) {
    const side = canyonOffset(d, v.radius, seeds.gully)
    const x = v.x + dirX * d - dirZ * side, z = v.z + dirZ * d + dirX * side
    if (Math.max(Math.abs(x), Math.abs(z)) > data.size / 2 - SCORCH_RADIUS) break
    pts.push({ x, z })
    if (d > v.radius && sampler.heightAt(x, z) <= -1)
      return { pts, dirX, dirZ, overflow: true, seaMouth: true }
  }
  // A neighbouring landmass may block the direct outlet. Pick an actual
  // submerged grid vertex beyond the foot and turn the lower reach into its bay.
  const foot = pts.findIndex(p => (p.x - v.x) * dirX + (p.z - v.z) * dirZ >= v.radius)
  if (foot >= 0) {
    const start = pts[foot]
    let best = Infinity, outlet: Planned['pts'] | undefined
    const margin = ROAD_FLAT_HALF + CHANNEL_HALF + data.cell + Math.min(26, v.radius * 0.07)
    for (let i = 0; i < data.heights.length; i++) {
      if (data.heights[i] > -1) continue
      const n = data.resolution
      if (data.heights[i - 1] <= -1 && data.heights[i + 1] <= -1 &&
          data.heights[i - n] <= -1 && data.heights[i + n] <= -1) continue
      const x = (i % data.resolution) * data.cell - data.size / 2
      const z = Math.floor(i / data.resolution) * data.cell - data.size / 2
      if (Math.max(Math.abs(x), Math.abs(z)) > data.size / 2 - SCORCH_RADIUS) continue
      const dx = x - start.x, dz = z - start.z
      const run = dx * dirX + dz * dirZ, across = dz * dirX - dx * dirZ
      const cost = sq(dx) + sq(dz) + sq(across)
      if (run <= 0 || cost >= best) continue
      const count = Math.ceil(Math.hypot(dx, dz) / RIVER_STEP)
      const turn: Planned['pts'] = []
      for (let j = 1; j <= count; j++) {
        const t = j / count
        const bend = across * smoothstep(0, 1, t)
        const x = start.x + dirX * run * t - dirZ * bend, z = start.z + dirZ * run * t + dirX * bend
        const col = Math.round((x + data.size / 2) / data.cell), row = Math.round((z + data.size / 2) / data.cell)
        if (data.roadDist[row * data.resolution + col] < margin) break
        turn.push({ x, z })
        if (sampler.heightAt(x, z) <= -1 || j === count) { outlet = turn; best = cost; break }
      }
    }
    if (outlet) return { pts: pts.slice(0, foot + 1).concat(outlet), dirX, dirZ, overflow: true, seaMouth: true }
  }
  // Custom land coverage can leave no sea at all downstream.
  return { pts, dirX, dirZ, overflow: true }
}

/** Flat plain roads and gentle level stretches of hill roads may carry shallow water fords. */
function fordableAt(road: Road, x: number, z: number, minGround?: number): boolean {
  if (road.kind === 'plain') return true
  if (road.kind !== 'hill') return false
  const pts = road.points
  if (pts.length < 2) return false
  let bestI = 0
  let bestD = Infinity
  for (let i = 0; i < pts.length; i++) {
    const d = sq(pts[i].x - x) + sq(pts[i].z - z)
    if (d < bestD) { bestD = d; bestI = i }
  }
  if (minGround !== undefined && minGround < pts[bestI].y - 0.5) return false
  const a = pts[bestI - 2 > 0 ? bestI - 2 : 0]
  const b = pts[bestI + 2 < pts.length - 1 ? bestI + 2 : pts.length - 1]
  const ds = Math.sqrt(sq(b.x - a.x) + sq(b.z - a.z))
  return ds > 1e-4 && Math.abs(b.y - a.y) <= 0.06 * ds
}

function planRivers(data: TerrainData, s: HeightSampler): Planned[] {
  const L = data.layout
  const v = L.volcano
  const next = rng(subSeed(data.seed, 50))
  const want = 2 + Math.floor(next() * 3)
  const half = data.size / 2
  const startR = rimRoadRadius(data) + ROAD_CLEARANCE + 4
  const meanderSeed = subSeed(data.seed, 51)

  const fords = fordsOn(data)
  const roadClear = (x: number, z: number, minGround?: number) => {
    // With fords a river crosses the level roads of the plain (the ring round the mountain's
    // foot and the approaches). It still stops at the road that climbs the mountain: that
    // road rises along its length, and water cannot lie level across a slope.
    for (const r of data.roads) {
      if (!withinPolyline(r.points, r.closed, x, z, ROAD_CLEARANCE)) continue
      if (fords && fordableAt(r, x, z, minGround)) continue
      return false
    }
    return L.spawns.every((p) => sq(x - p.x) + sq(z - p.z) > sq(SPAWN_BLEND_RADIUS + 30))
  }
  const caldera = L.massif === 1
  const accepted: Planned[] = caldera ? [calderaOutflow(data, s)] : []
  const riverClear = (x: number, z: number) =>
    accepted.every((r) => distanceToPolylineCapped(r.pts, false, x, z, CHANNEL_HALF * 4 + 20.001) > CHANNEL_HALF * 4 + 20)
  const featureClear = (x: number, z: number) => {
    for (const c of L.cones) if (volcanoT(c, x, z) < 1.05) return false
    for (const m of L.mesas) if (sq(x - m.x) + sq(z - m.z) < sq(m.radius * 1.6)) return false
    return true
  }

  // 24 candidate directions, 15 degrees apart from a seeded start, tried in seeded order.
  const C15 = 0.9659258262890683
  const S15 = 0.25881904510252074
  let [ux, uz] = randomDirection(next)
  const dirs: [number, number][] = []
  for (let i = 0; i < 24; i++) {
    dirs.push([ux, uz])
    const nx = ux * C15 - uz * S15
    uz = ux * S15 + uz * C15
    ux = nx
  }
  for (let i = dirs.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const t = dirs[i]; dirs[i] = dirs[j]; dirs[j] = t
  }

  // The volcano road spirals round the whole cone, so a river from the summit meets it
  // somewhere. Rivers never cross a road: each direction is walked outward from the rim
  // and every stretch clear of roads gets its own river, which ends in a pool where the
  // next road is. Seen from below, the lava runs down to the road, vanishes, and comes out
  // again beneath it, like a flow that has gone through a tube.
  // First: breach the summit crater itself along the spillway azimuth so caldera lava or tarn
  // water visibly overflows the rim and cascades down the mountainside.
  const footR = v.radius * (1 + v.gentleStretch)
  let directions = accepted.length
  const ringR = rimRoadRadius(data)
  if (L.spillway && !caldera) {
    const sx = L.spillway.dirX
    const sz = L.spillway.dirZ
    const pts: { x: number; z: number }[] = []
    let x = v.x + sx * (v.calderaRadius * 0.78)
    let z = v.z + sz * (v.calderaRadius * 0.78)
    let length = 0
    let ok = roadClear(x, z)
    if (ok) {
      pts.push({ x, z })
      const breachEnd = ringR + 28
      // The submerged inlet meets the lake level before the channel turns down the flank.
      const bendStart = v.calderaRadius + data.cell * 2
      for (let r = v.calderaRadius * 0.78 + RIVER_STEP; r <= breachEnd; r += RIVER_STEP) {
        // Bow the breach between its lake inlet and the existing road gap.
        const u = Math.max(0, (r - bendStart) / (breachEnd - bendStart))
        const bend = u * u * (1 - u) * (1 - u) * 16 * (sx < 0 ? -1 : 1) * Math.min(8, (breachEnd - bendStart) * 0.08)
        const nx = v.x + sx * r - sz * bend
        const nz = v.z + sz * r + sx * bend
        if (!roadClear(nx, nz)) { ok = false; break }
        x = nx
        z = nz
        length += RIVER_STEP
        pts.push({ x, z })
      }
      if (ok) {
        let hx = sx
        let hz = sz
        let minGround = s.heightAt(x, z)
        for (let step = 0; step < 220; step++) {
          const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
          const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
          const slope = Math.sqrt(gx * gx + gz * gz)
          let [ddx, ddz] = normalize2(-gx, -gz)
          if (fords && slope < 0.05) {
            const [ox, oz] = normalize2(x - v.x, z - v.z)
            const k = slope / 0.05
            ;[ddx, ddz] = normalize2(ddx * k + ox * (1 - k), ddz * k + oz * (1 - k))
          }
          const m = 0.25 * perlin(length * 0.012, accepted.length * 7.3, meanderSeed)
          const [wx, wz] = normalize2(hx * 0.55 + ddx * 0.45 - hz * m, hz * 0.55 + ddz * 0.45 + hx * m)
          ;[hx, hz] = steer(hx, hz, wx, wz, TURN_GENTLE)
          const nx = x + hx * RIVER_STEP
          const nz = z + hz * RIVER_STEP
          const edge = half - Math.max(Math.abs(nx), Math.abs(nz))
          if (edge < 200 || !roadClear(nx, nz, minGround) || !riverClear(nx, nz) || !featureClear(nx, nz)) break
          if (s.heightAt(nx, nz) > s.heightAt(x, z) + (fords ? 1.5 : 0.5)) break
          if (s.heightAt(nx, nz) < 2) break
          x = nx
          z = nz
          const hHere = s.heightAt(x, z)
          if (hHere < minGround) minGround = hHere
          length += RIVER_STEP
          pts.push({ x, z })
          if (!fords && volcanoT(v, x, z) > 1.0 && slope < 0.03) break
        }
        if (length >= MIN_RIVER_LENGTH) {
          accepted.push({ pts, dirX: sx, dirZ: sz, overflow: true })
          directions++
        }
      }
    }
  }

  for (const [dx0, dz0] of dirs) {
    if (directions >= want) break
    // At least ~50 degrees from the directions already used.
    if (accepted.some((r) => r.dirX * dx0 + r.dirZ * dz0 > 0.64 && r.dirX * dx0 + r.dirZ * dz0 < 0.9999)) continue
    const starts: number[] = []
    let wasClear = false
    for (let r0 = startR; r0 < footR; r0 += RIVER_STEP) {
      const clear = roadClear(v.x + dx0 * r0, v.z + dz0 * r0)
      if (clear && !wasClear) starts.push(r0 + (starts.length ? 4 : 0))
      wasClear = clear
    }
    let any = false
    for (const r0 of starts.slice(0, 3)) {
      let x = v.x + dx0 * r0
      let z = v.z + dz0 * r0
      if (!roadClear(x, z) || !riverClear(x, z)) continue
      const pts = [{ x, z }]
      let hx = dx0
      let hz = dz0
      let length = 0
      let minGround = s.heightAt(x, z)
      for (let step = 0; step < 220; step++) {
        const gx = (s.heightAt(x + 6, z) - s.heightAt(x - 6, z)) / 12
        const gz = (s.heightAt(x, z + 6) - s.heightAt(x, z - 6)) / 12
        const slope = Math.sqrt(gx * gx + gz * gz)
        let [ddx, ddz] = normalize2(-gx, -gz)
        // A forded river keeps going for the coast: where the ground is nearly level it
        // heads outward from the mountain instead of stopping.
        if (fords && slope < 0.05) {
          const [ox, oz] = normalize2(x - v.x, z - v.z)
          const k = slope / 0.05
          ;[ddx, ddz] = normalize2(ddx * k + ox * (1 - k), ddz * k + oz * (1 - k))
        }
        const m = 0.25 * perlin(length * 0.012, accepted.length * 7.3, meanderSeed)
        const [wx, wz] = normalize2(hx * 0.55 + ddx * 0.45 - hz * m, hz * 0.55 + ddz * 0.45 + hx * m)
        ;[hx, hz] = steer(hx, hz, wx, wz, TURN_GENTLE)
        const nx = x + hx * RIVER_STEP
        const nz = z + hz * RIVER_STEP
        const edge = half - Math.max(Math.abs(nx), Math.abs(nz))
        if (edge < 200 || !roadClear(nx, nz, minGround) || !riverClear(nx, nz) || !featureClear(nx, nz)) break
        if (s.heightAt(nx, nz) > s.heightAt(x, z) + (fords ? 1.5 : 0.5)) break
        // Reached the sea: the river ends at the shore.
        if (s.heightAt(nx, nz) < 2) break
        x = nx
        z = nz
        const hHere = s.heightAt(x, z)
        if (hHere < minGround) minGround = hHere
        length += RIVER_STEP
        pts.push({ x, z })
        if (!fords && volcanoT(v, x, z) > 1.0 && slope < 0.03) break
      }
      // Long enough to read as a river.
      if (length < MIN_RIVER_LENGTH) continue
      accepted.push({ pts, dirX: dx0, dirZ: dz0 })
      any = true
    }
    if (any) directions++
  }
  return accepted
}

/** Lowest ground on a ring around (x, z), for a pool surface that does not spill. */
function ringMin(s: HeightSampler, x: number, z: number, r: number): number {
  const C = 0.9238795325112867
  const S = 0.3826834323650898
  let ux = 1
  let uz = 0
  let min = Infinity
  for (let i = 0; i < 16; i++) {
    min = Math.min(min, s.heightAt(x + ux * r, z + uz * r))
    const nx = ux * C - uz * S
    uz = ux * S + uz * C
    ux = nx
  }
  return min
}

function scorch(data: TerrainData, i: number, d: number): void {
  const w = smoothstep(SCORCH_RADIUS, 3, d)
  if (w > data.volcanic[i]) data.volcanic[i] = w
}

/** A stream can arrive below a graded road. Give the player a ramp down to
 * the crossing on either bank, sized by that height difference. */
function gradeFordBanks(data: TerrainData, sampler: HeightSampler, river: LavaRiver): void {
  const approachGrade = MAX_GRADE * 0.8
  for (let j = 1; j < river.points.length; j++) {
    const a = river.points[j - 1], b = river.points[j]
    const x = (a.x + b.x) / 2, z = (a.z + b.z) / 2
    const ix = Math.round((x + data.size / 2) / data.cell), iz = Math.round((z + data.size / 2) / data.cell)
    if (data.roadDist[iz * data.resolution + ix] > FORD_HALF + data.cell) continue
    const cut = Math.max(sampler.heightAt(a.x, a.z) - a.y, sampler.heightAt(b.x, b.z) - b.y) + FORD_DEPTH
    if (cut <= 0) continue
    const reach = CHANNEL_HALF + cut / approachGrade + data.cell
    visitNearPolyline(data, [a, b], false, reach, (i, distance, _seg, t) => {
      const road = smoothstep(ROAD_FLAT_HALF + ROAD_SHOULDER, ROAD_FLAT_HALF, data.roadDist[i])
      if (!road) return
      const bed = a.y + (b.y - a.y) * t - FORD_DEPTH
      const ramp = bed + Math.max(0, distance - CHANNEL_HALF) * approachGrade
      if (ramp < data.heights[i]) data.heights[i] += road * (ramp - data.heights[i])
    })
  }
}

interface CarveScratch {
  bestD: Float64Array
  bestD2: Float64Array
  bestSeg: Int32Array
  bestT: Float64Array
  touched: Int32Array
}

function makeCarveScratch(size: number): CarveScratch {
  return {
    bestD: new Float64Array(size).fill(Infinity),
    bestD2: new Float64Array(size).fill(Infinity),
    bestSeg: new Int32Array(size),
    bestT: new Float64Array(size),
    touched: new Int32Array(size),
  }
}

/** Wrap grid index into [0, nMax - 1] so river/basin edits stay continuous across +-size/2 seams. */
function wrapGridIndex(k: number, nMax: number): number {
  const m = k % nMax
  return m < 0 ? m + nMax : m
}

/** Mirror a height delta written at row 0 / col 0 onto the matching closing seam edge nMax. */
function mirrorSeamDelta(h: Float32Array, n: number, ix: number, iz: number, delta: number): void {
  const nMax = n - 1
  if (ix === 0) h[iz * n + nMax] += delta
  if (iz === 0) {
    h[nMax * n + ix] += delta
    if (ix === 0) h[nMax * n + nMax] += delta
  }
}

/** Use the closest cross section once per vertex. Taking the lowest of
 * overlapping segments would undercut the bed before each steep drop. */
function carveCalderaOutflow(data: TerrainData, river: LavaRiver, scratch: CarveScratch): void {
  const floorHalf = river.width * 0.5 + data.cell * 0.75
  const bank = floorHalf + Math.min(26, data.layout.volcano.radius * 0.07)
  const pts = river.points
  const n = data.resolution
  const c = data.cell
  const half = data.size / 2
  const nMax = n - 1
  const r2 = bank * bank
  const { bestD, bestD2, bestSeg, bestT, touched } = scratch
  let touchedCount = 0

  for (let s = 0, segs = pts.length - 1; s < segs; s++) {
    const a = pts[s], b = pts[s + 1]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    const minXRaw = Math.floor(((ax < bx ? ax : bx) - bank + half) / c)
    const maxXRaw = Math.ceil(((ax > bx ? ax : bx) + bank + half) / c)
    const minZRaw = Math.floor(((az < bz ? az : bz) - bank + half) / c)
    const maxZRaw = Math.ceil(((az > bz ? az : bz) + bank + half) / c)
    const dx = bx - ax, dz = bz - az
    const len2 = dx * dx + dz * dz
    const hasLen = len2 > 0
    for (let iz = minZRaw; iz <= maxZRaw; iz++) {
      const z = -half + iz * c
      const zDot = (z - az) * dz
      const izW = iz >= 0 && iz < nMax ? iz : wrapGridIndex(iz, nMax)
      const izRow = izW * n
      for (let ix = minXRaw; ix <= maxXRaw; ix++) {
        const x = -half + ix * c
        let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const px = ax + dx * t - x
        const pz = az + dz * t - z
        const d2 = px * px + pz * pz
        if (d2 > r2) continue
        const ixW = ix >= 0 && ix < nMax ? ix : wrapGridIndex(ix, nMax)
        const idx = izRow + ixW
        if (d2 >= bestD2[idx]) continue
        const d = Math.sqrt(d2)
        if (d >= bestD[idx]) continue
        if (bestD2[idx] === Infinity) touched[touchedCount++] = idx
        bestD2[idx] = d2
        bestD[idx] = d
        bestSeg[idx] = s
        bestT[idx] = t
      }
    }
  }

  for (let ti = 0; ti < touchedCount; ti++) {
    const i = touched[ti]
    const distance = bestD[i]
    const seg = bestSeg[i]
    const t = bestT[i]
    bestD[i] = Infinity
    bestD2[i] = Infinity
    const a = pts[seg], b = pts[seg + 1]
    const surface = a.y + (b.y - a.y) * t
    const bed = surface - RIVER_LAVA_DEPTH
    // Keep the portion submerged in the receiving sea at its natural depth.
    const prevH = data.heights[i]
    const floor = surface <= 0 ? Math.min(bed, prevH) : bed
    const nextH = floor + smoothstep(floorHalf, bank, distance) * (prevH - floor)
    data.heights[i] = nextH
    const ix = i % n, iz = (i - ix) / n
    if ((ix === 0 || iz === 0) && nextH !== prevH) mirrorSeamDelta(data.heights, n, ix, iz, nextH - prevH)
    scorch(data, i, distance)
  }
}

/**
 * First-principles watershed river planner (#569 Pillar 3): replaces the 1-step greedy gradient
 * walker with deterministic 128x128 saddle-breaching watershed routing. Every river reaches the
 * ocean (<= -1.2 m), merges as an acute-angle tributary into a primary river, or feeds a broad
 * natural terminal lake (radius 26..48 m, zero cramped 9..14 m box canyons).
 */
function planRiversV2(data: TerrainData, s: HeightSampler, lake: LavaLake): Planned[] {
  const L = data.layout
  const v = L.volcano
  const next = rng(subSeed(data.seed, 50))
  const want = 3 + Math.floor(next() * 2) // 3 or 4 rivers for rich coastal drainage
  const half = data.size * 0.5
  const startR = rimRoadRadius(data) + ROAD_CLEARANCE + 4
  const footR = v.radius * (1 + v.gentleStretch)
  const ringR = rimRoadRadius(data)
  const fords = fordsOn(data)

  const ctx = buildWatershedContext(data, s, fords)
  const accepted: Planned[] = []
  const bookedPools: { x: number; z: number; radius: number }[] = []

  const registerPlan = (plan: Planned): void => {
    const idx = accepted.length
    accepted.push(plan)
    // Register approximate water elevations so secondary springs can join as tributaries.
    let y = plan.overflow ? lake.surface : s.heightAt(plan.pts[0].x, plan.pts[0].z) - CHANNEL_DEPTH + RIVER_LAVA_DEPTH
    const graded: { x: number; y: number; z: number }[] = []
    for (let i = 0; i < plan.pts.length; i++) {
      const p = plan.pts[i]
      const g = s.heightAt(p.x, p.z) - CHANNEL_DEPTH + RIVER_LAVA_DEPTH
      y = Math.min(y - 0.04, g)
      graded.push({ x: p.x, y, z: p.z })
    }
    registerWatershedRiver(ctx, idx, graded)
    if (!plan.seaMouth && !plan.tributary && plan.lakeRadius) {
      const end = plan.pts[plan.pts.length - 1]
      bookedPools.push({ x: end.x, z: end.z, radius: plan.lakeRadius })
    }
  }

  const caldera = L.massif === 1
  if (caldera) {
    const out = calderaOutflow(data, s)
    if (out.seaMouth) {
      registerPlan(out)
    } else if (out.pts.length > 0) {
      const tip = out.pts[Math.min(out.pts.length - 1, 14)]
      const routed = routeWatershed(ctx, tip.x, tip.z, lake.surface, {
        allowCalderaStart: true,
        initDirX: out.dirX,
        initDirZ: out.dirZ,
        existingPools: bookedPools,
      })
      if (routed) {
        const prefixLen = Math.min(out.pts.length, 14)
        registerPlan({
          pts: out.pts.slice(0, prefixLen).concat(routed.pts.slice(1)),
          dirX: out.dirX,
          dirZ: out.dirZ,
          overflow: true,
          seaMouth: routed.outcome === 'sea',
          tributary: routed.outcome === 'tributary',
          endSurface: routed.endSurface,
          lakeRadius: routed.lakeRadius,
          routedStart: Math.max(0, prefixLen - 1),
        })
      } else {
        registerPlan(out)
      }
    }
  } else if (L.spillway) {
    const sx = L.spillway.dirX
    const sz = L.spillway.dirZ
    const breachPts: { x: number; z: number }[] = []
    const breachEnd = ringR + 28
    const bendStart = v.calderaRadius + data.cell * 2
    for (let r = v.calderaRadius * 0.78; r <= breachEnd; r += RIVER_STEP) {
      const u = Math.max(0, (r - bendStart) / Math.max(1, breachEnd - bendStart))
      const bend = u * u * (1 - u) * (1 - u) * 16 * (sx < 0 ? -1 : 1) * Math.min(8, (breachEnd - bendStart) * 0.08)
      breachPts.push({ x: v.x + sx * r - sz * bend, z: v.z + sz * r + sx * bend })
    }
    const tail = breachPts[breachPts.length - 1]
    const routed = routeWatershed(ctx, tail.x, tail.z, lake.surface, {
      allowCalderaStart: true,
      initDirX: sx,
      initDirZ: sz,
      existingPools: bookedPools,
    }) ?? routeWatershed(ctx, tail.x, tail.z, lake.surface, {
      allowCalderaStart: true,
      existingPools: bookedPools,
    })
    if (routed && breachPts.length + routed.pts.length >= 12) {
      registerPlan({
        pts: breachPts.concat(routed.pts.slice(1)),
        dirX: sx,
        dirZ: sz,
        overflow: true,
        seaMouth: routed.outcome === 'sea',
        tributary: routed.outcome === 'tributary',
        endSurface: routed.endSurface,
        lakeRadius: routed.lakeRadius,
        routedStart: Math.max(0, breachPts.length - 1),
      })
    }
  }

  // Surveyed Alpine 373048 cliff spring (#572): start at the surveyed granite lip and route
  // downhill via Pillar 3 watershed so the carved cliff outlet and waterfall reach the sea.
  if (
    data.seed === ALPINE_VALLEY_SEED &&
    data.settings.kind === KIND_ALPINE &&
    data.settings.look === LOOK_ALPINE &&
    data.settings.caves > 0 &&
    data.size === 2048
  ) {
    const lipX = 228.59
    const lipZ = -191.22
    const dirX = 0.8737703665895385
    const dirZ = 0.4863387157835405
    const step1X = lipX + dirX * RIVER_STEP
    const step1Z = lipZ + dirZ * RIVER_STEP
    const dropX = lipX + dirX * RIVER_STEP * 2
    const dropZ = lipZ + dirZ * RIVER_STEP * 2
    const lipY = s.heightAt(lipX, lipZ) - CHANNEL_DEPTH + RIVER_LAVA_DEPTH
    const routed = routeWatershed(ctx, dropX, dropZ, lipY, {
      allowCalderaStart: true,
      initDirX: dirX,
      initDirZ: dirZ,
      existingPools: bookedPools,
    })
    if (routed && routed.pts.length >= 6) {
      registerPlan({
        pts: [{ x: lipX, z: lipZ }, { x: step1X, z: step1Z }, ...routed.pts],
        dirX,
        dirZ,
        seaMouth: routed.outcome === 'sea',
        tributary: routed.outcome === 'tributary',
        endSurface: routed.endSurface,
        lakeRadius: routed.lakeRadius,
      })
    }
  }

  // 24 seeded candidate azimuths around the mountain flank.
  const C15 = 0.9659258262890683
  const S15 = 0.25881904510252074
  let [ux, uz] = randomDirection(next)
  const dirs: [number, number][] = []
  for (let i = 0; i < 24; i++) {
    dirs.push([ux, uz])
    const nx = ux * C15 - uz * S15
    uz = ux * S15 + uz * C15
    ux = nx
  }
  for (let i = dirs.length - 1; i > 0; i--) {
    const j = Math.floor(next() * (i + 1))
    const t = dirs[i]; dirs[i] = dirs[j]; dirs[j] = t
  }

  const roadClear = (x: number, z: number) => {
    for (const r of data.roads) {
      if (withinPolyline(r.points, r.closed, x, z, ROAD_CLEARANCE + 10)) return false
    }
    return L.spawns.every(p => sq(x - p.x) + sq(z - p.z) > sq(SPAWN_BLEND_RADIUS + 34))
  }
  const startClearOfRivers = (x: number, z: number) =>
    accepted.every(r => distanceToPolylineCapped(r.pts, false, x, z, 55.001) > 55)

  // Pass 1: prefer solid-hillside spring sites that support enlarged vaulted caverns;
  // Pass 2: allow fallback flank sites if fewer than `want` rivers were found.
  for (let strict = 1; strict >= 0 && accepted.length < want; strict--) {
    for (const [dx0, dz0] of dirs) {
      if (accepted.length >= want) break
      if (accepted.some(r => r.dirX * dx0 + r.dirZ * dz0 > 0.68)) continue
      let routedThisDir = false
      for (let r0 = startR; r0 < footR * 0.88 && !routedThisDir; r0 += RIVER_STEP * 2) {
        const sx = v.x + dx0 * r0
        const sz = v.z + dz0 * r0
        if (half - Math.max(Math.abs(sx), Math.abs(sz)) < 75) continue
        if (!roadClear(sx, sz) || !startClearOfRivers(sx, sz)) continue
        const groundY = s.heightAt(sx, sz)
        if (groundY < 8) continue
        const surfaceY = groundY - CHANNEL_DEPTH + RIVER_LAVA_DEPTH
        const reqR = data.settings.kind === KIND_VOLCANIC ? 16.5 : 13.5
        const reqBack = data.settings.kind === KIND_VOLCANIC ? 21.0 : 16.5
        if (strict === 1 && !hasSpringHeadwaterSupport(s, sx, sz, dx0, dz0, surfaceY, reqR, 12.0, reqBack, 6.8)) continue
        const routed = routeWatershed(ctx, sx, sz, surfaceY, {
          allowTributary: accepted.length > 0,
          initDirX: dx0,
          initDirZ: dz0,
          existingPools: bookedPools,
        })
        if (!routed) continue
        if (strict === 1 && routed.pts.length >= 3) {
          const [rdx, rdz] = normalize2(routed.pts[2].x - routed.pts[0].x, routed.pts[2].z - routed.pts[0].z)
          if (!hasSpringHeadwaterSupport(s, routed.pts[0].x, routed.pts[0].z, rdx, rdz, surfaceY, reqR, 12.0, reqBack, 6.8)) {
            continue
          }
        }
        registerPlan({
          pts: routed.pts,
          dirX: dx0,
          dirZ: dz0,
          seaMouth: routed.outcome === 'sea',
          tributary: routed.outcome === 'tributary',
          endSurface: routed.endSurface,
          lakeRadius: routed.lakeRadius,
        })
        routedThisDir = true
      }
    }
  }

  // Smooth accepted volcanic centerlines only after all rivers are planned so watershed
  // registration, spring support checks, and pool/river acceptance stay bit-identical (#1319).
  if (ctx.volcanic) {
    const calderaHardClear = Math.min(ctx.hardClear, ROAD_FLAT_HALF + ROAD_SHOULDER + 4)
    for (const plan of accepted) {
      if (plan.overflow && plan.routedStart === undefined) continue
      if (!plan.seaMouth && !plan.tributary && plan.lakeRadius) {
        let bed = plan.overflow ? lake.surface - RIVER_LAVA_DEPTH + 0.05 : Infinity
        for (let pi = 0; pi < plan.pts.length; pi++) {
          const p = plan.pts[pi]
          bed = Math.min(s.heightAt(p.x, p.z) - CHANNEL_DEPTH, bed - 0.05)
        }
        plan.endSurface = bed + RIVER_LAVA_DEPTH
      }
      const start = plan.routedStart ?? 0
      const tail = start > 0 ? plan.pts.slice(start) : plan.pts
      const hardClear = plan.overflow ? calderaHardClear : ctx.hardClear
      const skipStartRoadChecks = plan.overflow ? 6 : 0
      const smoothedTail = smoothVolcanicRiverPolyline(ctx, tail, Boolean(plan.seaMouth), hardClear, skipStartRoadChecks)
      plan.pts = start > 0 ? plan.pts.slice(0, start).concat(smoothedTail) : smoothedTail
    }
  }

  return accepted
}

/**
 * First-principles dual-bank river channel carve (#569 Pillar 1).
 *
 * Uses one nearest-segment assignment per vertex so bends never undercut upstream drops:
 * 1. Carves a recessed parabolic/U-shaped channel bed below `surface` with a 2 m flat shoulder.
 * 2. Carves gentle ~30 deg V-canyon walls whenever breaching a shallow ridge/saddle.
 * 3. Raises natural terrain containment banks (`surface + 1.25..1.55 m`) on low cross-sloped
 *    flanks with a ~24 deg outer talus shoulder so water never overhangs open air as a wall.
 * 4. Masks bank-raising cleanly to 0 at roads (flat fords), waterfall plunges (`slope > 0.55`),
 *    ocean mouths (`surface <= 0.4 m`), and receiving lakes/pools/tributary mouths.
 */
function carveRiverChannelV2(
  data: TerrainData,
  r: LavaRiver,
  lake: LavaLake | null,
  pools: readonly LavaPool[],
  rivers: readonly LavaRiver[],
  fording: boolean,
  scratch: CarveScratch,
): void {
  const pts = r.points
  if (pts.length < 2) return
  const h = data.heights
  const cell = data.cell
  const n = data.resolution
  const half = data.size * 0.5
  const wetHalf = r.width * 0.5
  // Its own world setting: worlds made before it keep the banks they were made with.
  const alpineBanks = data.settings.kind === KIND_ALPINE && (data.settings.alpineRevision ?? 0) >= 2 && data.settings.alpineRiverBanks === 1
  // Volcanic lava chutes incise into steep flanks and build natural containment levees (#1319).
  const volcanicBanks = data.settings.kind === KIND_VOLCANIC
  const fire = volcanicBanks && data.settings.look === 0 && data.layout.massif === 1
  const steepBanks = alpineBanks || volcanicBanks
  const snowBanks = !volcanicBanks && data.settings.look === LOOK_GLACIAL
  const bankCrestOuter = wetHalf + Math.max(5.5, cell * 1.45)
  const maxReach = bankCrestOuter + 28
  const bankSeed = subSeed(data.seed, 91)

  const estuaryStart = r.seaMouth ? Math.max(0, pts.length - 10) : pts.length
  const segs = pts.length - 1
  const segSlope = new Float64Array(segs)
  for (let s = 0; s < segs; s++) {
    const a = pts[s], b = pts[s + 1]
    const run = Math.hypot(b.x - a.x, b.z - a.z)
    segSlope[s] = run > 1e-4 ? Math.max(0, a.y - b.y) / run : 0
  }

  const nMax = n - 1
  const r2 = maxReach * maxReach
  const { bestD, bestD2, bestSeg, bestT, touched } = scratch
  let touchedCount = 0

  for (let s = 0; s < segs; s++) {
    const a = pts[s], b = pts[s + 1]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    const minXRaw = Math.floor(((ax < bx ? ax : bx) - maxReach + half) / cell)
    const maxXRaw = Math.ceil(((ax > bx ? ax : bx) + maxReach + half) / cell)
    const minZRaw = Math.floor(((az < bz ? az : bz) - maxReach + half) / cell)
    const maxZRaw = Math.ceil(((az > bz ? az : bz) + maxReach + half) / cell)
    const dx = bx - ax, dz = bz - az
    const len2 = dx * dx + dz * dz
    const hasLen = len2 > 0
    for (let iz = minZRaw; iz <= maxZRaw; iz++) {
      const z = -half + iz * cell
      const zDot = (z - az) * dz
      const izW = iz >= 0 && iz < nMax ? iz : wrapGridIndex(iz, nMax)
      const izRow = izW * n
      for (let ix = minXRaw; ix <= maxXRaw; ix++) {
        const x = -half + ix * cell
        let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
        t = t < 0 ? 0 : t > 1 ? 1 : t
        const px = ax + dx * t - x
        const pz = az + dz * t - z
        const d2 = px * px + pz * pz
        if (d2 > r2) continue
        const ixW = ix >= 0 && ix < nMax ? ix : wrapGridIndex(ix, nMax)
        const idx = izRow + ixW
        if (d2 >= bestD2[idx]) continue
        const d = Math.sqrt(d2)
        if (d >= bestD[idx]) continue
        if (bestD2[idx] === Infinity) touched[touchedCount++] = idx
        bestD2[idx] = d2
        bestD[idx] = d
        bestSeg[idx] = s
        bestT[idx] = t
      }
    }
  }

  for (let ti = 0; ti < touchedCount; ti++) {
    const i = touched[ti]
    const d = bestD[i]
    const seg = bestSeg[i]
    const t = bestT[i]
    bestD[i] = Infinity
    bestD2[i] = Infinity
    const a = pts[seg], b = pts[seg + 1]
    const slope = segSlope[seg]
    const surface = a.y + (b.y - a.y) * t
    const segPos = seg + t
    const estuary = r.seaMouth && segPos >= estuaryStart ? smoothstep(estuaryStart, pts.length - 1, segPos) : 0
    if (d <= SCORCH_RADIUS) scorch(data, i, d)

    const ix = i % n
    const iz = (i - ix) / n
    const vx = -half + ix * cell
    const vz = -half + iz * cell
    const prevH = h[i]
    const finishSeam = () => {
      if ((ix === 0 || iz === 0) && h[i] !== prevH) mirrorSeamDelta(h, n, ix, iz, h[i] - prevH)
    }

    const onRoad = fording ? smoothstep(FORD_HALF + 6, FORD_HALF, data.roadDist[i]) : 0
    const roadProtect = smoothstep(ROAD_FLAT_HALF + 1.0, ROAD_FLAT_HALF + 5.5, data.roadDist[i])
    const localWetHalf = wetHalf * (1 + 0.35 * estuary)
    const localCrestOuter = localWetHalf + Math.max(5.5, cell * 1.45)

    // 1. Recessed channel bed & gentle V-canyon carve through ridges/saddles.
    const floor = RIVER_LAVA_DEPTH + (FORD_DEPTH - RIVER_LAVA_DEPTH) * onRoad
    const slopeShoulder = Math.min(4, cell) * smoothstep(0.25, 0.85, slope) * (1 - onRoad)
    const flatShoulder = Math.max(2.0, localWetHalf * 0.55, slopeShoulder, CHANNEL_HALF * onRoad)
    const out = d > flatShoulder ? (d - flatShoulder) / Math.max(1, localWetHalf) : 0
    const headMask = smoothstep(0.5, 3, seg)
    const steepExtra = Math.min(0.7, slopeShoulder * Math.min(1.2, slope) * 0.24) * (1 - onRoad) * headMask
    // Leave room for the crossfall between the sampled bed and the two banks.
    const incision = steepBanks ? steepExtra * (volcanicBanks ? 0.75 : 0.65) * roadProtect : 0
    // At the foot of a plunge the uphill corners of a cell can bury
    // the first low sample. Start cutting the drop half a cell earlier.
    const lip = r.glassLips?.includes(seg)
    const plunge = fire && d < localWetHalf ? Math.min(surface - b.y, slope * cell * .65) : 0
    // The lower sample can straddle the uphill triangle. Start the
    // incision half a cell upstream to leave room under the toe.
    const drop = lip ? Math.max(b.y - 1, surface - slope * cell * .5) : surface - steepExtra - incision - plunge
    const bedTarget = drop - floor + CHANNEL_DEPTH * out * out
    // A bed cut and a crest less than a metre apart leave an entire four metre
    // grid cell on one side or the other. Give the ice a continuous crossing
    // instead. Use the same grade for cutting and filling, including the flare
    // at the mouth. Leave the floor under falls and road crossings alone.
    const margin = d - localWetHalf
    const grade = RIVER_LAVA_DEPTH / wetHalf
    const snow = snowBanks ? (1 - onRoad) * (1 - smoothstep(0, 0.45, slope)) : 0
    const graded = surface + grade * margin
    if (d <= localWetHalf + 0.65) {
      let cutTarget = surface <= 0 ? Math.min(bedTarget, h[i]) : bedTarget
      if (snow) cutTarget += (Math.max(bedTarget, graded) - cutTarget) * snow
      // A ford on a road carriageway stays shallow (never trenching deeper than FORD_DEPTH).
      if (onRoad > 0.2) cutTarget = Math.max(cutTarget, h[i] - FORD_DEPTH * onRoad)
      if (cutTarget < h[i]) {
        const wBed = fording ? 1 : roadProtect
        h[i] += (cutTarget - h[i]) * wBed
      }
    } else if (h[i] > surface + 1.6 || (snow && h[i] > graded)) {
      // Natural ~30 deg V-canyon slope when breaching a hillside saddle.
      // Lava undercuts the tables. Leave a low towpath, then expose
      // the flow ends except at the longer, climbable breaks in the wall.
      const climb = fire ? smoothstep(.53, .26, Math.abs(perlin(vx * .008, vz * .008, bankSeed))) : 1
      let canyonTarget = surface + .25 + margin * .58 + (1 - climb) * Math.max(0, margin - 4) * 1.55
      if (snow) canyonTarget += (graded - canyonTarget) * snow * (1 - smoothstep(cell, cell * 2, margin))
      if (canyonTarget < h[i]) {
        const wCut = roadProtect * (1 - smoothstep(localCrestOuter, maxReach, d))
        h[i] += (canyonTarget - h[i]) * wCut
      }
    }

    // 2. Both-side natural bank containment on low cross-sloped flanks.
    const bankStart = localWetHalf - (steepBanks ? Math.min(cell * 0.28, localWetHalf * 0.28) : 0.15)
    if (d <= bankStart || roadProtect <= 0) { finishSeam(); continue }

    // A steep Alpine or Volcanic reach still needs shoulders. Keep the original mask on
    // legacy saves and cap new fill so an exposed cliff cannot grow a dam.
    const fallMask = steepBanks ? 1 : 1 - smoothstep(0.72, 0.95, slope)
    const seaMask = smoothstep(0.35, 1.45, surface)
    const tribMask = r.tributary && seg >= pts.length - 3 ? 0 : 1
    let basinMask = 1
    if (lake && sq(vx - lake.x) + sq(vz - lake.z) < sq(lake.radius + 7)) {
      basinMask = Math.min(basinMask, smoothstep(lake.radius + 1, lake.radius + 7, Math.hypot(vx - lake.x, vz - lake.z)))
    }
    for (let pi = 0; pi < pools.length && basinMask > 0; pi++) {
      const p = pools[pi]
      const distP = Math.hypot(vx - p.x, vz - p.z)
      if (distP < p.radius + 7) basinMask = Math.min(basinMask, smoothstep(p.radius + 1, p.radius + 7, distP))
    }
    // Never raise a bank levee across another river's carved channel (e.g. a tributary joining a host river).
    for (let oi = 0; oi < rivers.length && basinMask > 0; oi++) {
      const other = rivers[oi]
      if (other === r || other.points.length < 2) continue
      const ob = other.bounds
      const pad = other.width * 0.5 + 8
      if (vx + pad < ob.minX || vx - pad > ob.maxX || vz + pad < ob.minZ || vz - pad > ob.maxZ) continue
      const clear = other.width * 0.5 + 2.0
      const dr = distanceToPolylineCapped(other.points, false, vx, vz, clear + 4)
      if (dr < clear + 4) basinMask = Math.min(basinMask, smoothstep(clear, clear + 4, dr))
    }
    const containMask = roadProtect * fallMask * seaMask * tribMask * basinMask
    if (containMask <= 0) { finishSeam(); continue }

    const bankNoise = 0.5 + 0.5 * perlin(vx * 0.045, vz * 0.045, bankSeed)
    let bankCrest = (lip ? a.y : surface) + 1.2 + 0.35 * bankNoise
    if (snow) bankCrest += (Math.min(graded, bankCrest) - bankCrest) * snow
    const deficit = steepBanks ? Math.min(2 * cell, bankCrest - h[i]) : bankCrest - h[i]
    if (deficit <= 0) { finishSeam(); continue }

    const bankTailOuter = localCrestOuter + Math.min(28, Math.max(12, deficit * 2.2))
    if (d >= bankTailOuter) { finishSeam(); continue }

    let rw: number
    if (d < localWetHalf + 0.9) {
      rw = smoothstep(bankStart, localWetHalf + 0.9, d)
    } else if (d <= localCrestOuter) {
      rw = 1
    } else {
      rw = smoothstep(bankTailOuter, localCrestOuter, d)
    }
    h[i] += deficit * rw * containMask
    finishSeam()
  }
}

export const lavaPass: TerrainPass = {
  name: 'lava',
  run(data) {
    // A dry world (the Moon) has nothing that flows: an empty crater and bare ground.
    if (data.settings.dry > 0) { data.lava = { lake: null, rivers: [], pools: [] }; return }
    const s = new HeightSampler(data)
    const v = data.layout.volcano
    const lake: LavaLake = {
      x: v.x, z: v.z, radius: v.calderaRadius, floor: v.floorHeight, surface: v.floorHeight + summitLakeDepth(data.settings),
    }
    const next = rng(subSeed(data.seed, 52))
    const rivers: LavaRiver[] = []
    const pools: LavaPool[] = []
    const h = data.heights
    let outflow: LavaRiver | undefined
    const v2 = Boolean(data.settings.waterwaysV2)
    const fire = v2 && data.settings.kind === KIND_VOLCANIC && data.settings.look === 0 && data.layout.massif === 1

    const fording = fordsOn(data)
    const fordableRoadBoxes: { minX: number; maxX: number; minZ: number; maxZ: number; points: Road['points'] }[] = []
    if (fording) {
      for (const r of data.roads) {
        if (r.kind !== 'plain' && r.kind !== 'hill') continue
        let rMinX = Infinity, rMaxX = -Infinity, rMinZ = Infinity, rMaxZ = -Infinity
        for (const q of r.points) {
          if (q.x < rMinX) rMinX = q.x
          if (q.x > rMaxX) rMaxX = q.x
          if (q.z < rMinZ) rMinZ = q.z
          if (q.z > rMaxZ) rMaxZ = q.z
        }
        fordableRoadBoxes.push({ minX: rMinX, maxX: rMaxX, minZ: rMinZ, maxZ: rMaxZ, points: r.points })
      }
    }

    const plans = v2 ? planRiversV2(data, s, lake) : planRivers(data, s)
    if (fire) raiseFireTerraces(data, plans)
    for (const plan of plans) {
      // Pool at the river mouth, backing up the river if the pool would touch a road.
      let pts = plan.pts
      const end = pts[pts.length - 1]
      const noPoolDisc = Boolean(plan.seaMouth || plan.tributary)
      let pool: LavaPool | null = noPoolDisc
        ? { x: end.x, z: end.z, radius: CHANNEL_HALF, surface: plan.endSurface ?? 0 }
        : null
      if (v2 && !pool && plan.lakeRadius) {
        // Broad natural terminal lake inside a truly landlocked basin (#569 Pillar 3).
        const radius = plan.lakeRadius
        pool = { x: end.x, z: end.z, radius, surface: ringMin(s, end.x, end.z, radius) - 0.4 }
      }
      const maxBack = plan.overflow ? 10 : 5
      const basePoolRoll = next()
      for (let back = 0; back < maxBack && pts.length > 9 && !pool; back++) {
        const end = pts[pts.length - 1]
        const prev = pts[Math.max(0, pts.length - 4)]
        const [dx, dz] = normalize2(end.x - prev.x, end.z - prev.z)
        // A short stretch between two wraps of the road gets a small pool that fits there.
        const radius = pts.length < 34 || (plan.overflow && back >= 4)
          ? 9 + basePoolRoll * 5
          : 18 + basePoolRoll * 18
        const px = end.x + dx * radius * 0.7
        const pz = end.z + dz * radius * 0.7
        const roadLimit = radius + ROAD_FLAT_HALF + ROAD_SHOULDER + 4
        const clear = data.roads.every(
          (r) => distanceToPolylineCapped(r.points, r.closed, px, pz, roadLimit + 0.001) > roadLimit,
        ) && pools.every((p) => sq(p.x - px) + sq(p.z - pz) > sq(p.radius + radius + 20))
        if (clear) pool = { x: px, z: pz, radius, surface: ringMin(s, px, pz, radius) - 0.4 }
        else pts = pts.slice(0, pts.length - 3)
      }
      if (!pool) continue
      // A forded river that ran down to the shore ends in the sea: its mouth pool lies at
      // sea level, under the sea's own surface.
      const mouth = pts[pts.length - 1]
      if (v2 && plan.seaMouth) pool.surface = Math.min(pool.surface, -1.2)
      else if (plan.seaMouth) pool.surface = 0
      else if (fordsOn(data) && s.heightAt(mouth.x, mouth.z) < 4) pool.surface = Math.min(pool.surface, 0)

      // Bed follows the ground down, never rising, so the lava always flows downhill.
      const points: LavaRiverPoint[] = []
      const ringR = rimRoadRadius(data)
      let bed = plan.overflow ? lake.surface - RIVER_LAVA_DEPTH + 0.05 : Infinity
      for (let pi = 0; pi < pts.length; pi++) {
        const p = pts[pi]
        let target: number
        if (plan.seaMouth && !v2) {
          // Keep the submerged inlet at lake level. Downstream, incise any
          // intervening ridges and grade the final reach to the sea surface.
          const radial = Math.hypot(p.x - v.x, p.z - v.z)
          const ground = radial < lake.radius ? lake.surface : s.heightAt(p.x, p.z) - 1
          const minimum = Math.min(lake.surface, (pts.length - 1 - pi) * 0.012)
          target = Math.max(minimum, ground) - RIVER_LAVA_DEPTH
        } else if (plan.overflow && Math.hypot(p.x - v.x, p.z - v.z) < ringR + 24) {
          // The spillway bed descends gently from the lake through the rim.
          const fall = fire || (data.settings.macroShapes && data.settings.kind !== KIND_VOLCANIC)
            ? Math.min(0.45, pi * 0.05)
            : pi * 0.05
          target = lake.surface - RIVER_LAVA_DEPTH - fall
        } else {
          // Toward a road the channel shallows, so the water arrives level with the road and
          // crosses it as a ford instead of in a trench.
          target = s.heightAt(p.x, p.z) - CHANNEL_DEPTH
          if (fire) {
            const run = Math.min(pi, pts.length - 1 - pi)
            target -= (4 + 3.4 * fireRegionAt(data, p.x, p.z).canyon) * smoothstep(0, 6, run) * smoothstep(3, 17, target)
            if (!noPoolDisc) target = Math.max(target, .5 + .05 * (pts.length - pi) - RIVER_LAVA_DEPTH)
          }
          if (fording) {
            // The nearest point of any fordable road, and the road's height there.
            // Smoothstep saturates at FORD_HALF + 20, so roads farther than FORD_HALF + 20 cannot change target.
            let near = Infinity
            let pad = FORD_HALF + 20 + 1e-6
            let roadY = 0
            for (let ri = 0; ri < fordableRoadBoxes.length; ri++) {
              const rb = fordableRoadBoxes[ri]
              if (p.x < rb.minX - pad || p.x > rb.maxX + pad || p.z < rb.minZ - pad || p.z > rb.maxZ + pad) continue
              const rPts = rb.points
              for (let qi = 0; qi < rPts.length; qi++) {
                const q = rPts[qi]
                const d2 = sq(q.x - p.x) + sq(q.z - p.z)
                if (d2 < near) { near = d2; roadY = q.y; const d = Math.sqrt(d2); if (d + 1e-6 < pad) pad = d + 1e-6 }
              }
            }
            near = Math.sqrt(near)
            // Over the road the water lies level with the road it crosses; the carve then
            // lowers the road by FORD_DEPTH under it.
            if (near < FORD_HALF) target = roadY - RIVER_LAVA_DEPTH
            else target = s.heightAt(p.x, p.z) - (RIVER_LAVA_DEPTH + (CHANNEL_DEPTH - RIVER_LAVA_DEPTH) * smoothstep(FORD_HALF, FORD_HALF + 20, near))
          }
        }
        // The wide Fire spillway can span several samples. Keep the
        // sill level once its designed fall ends, up to the rim road.
        const sill = fire && plan.overflow && length2D(p.x - v.x, p.z - v.z) < ringR + 24
        bed = Math.min(target, bed - (sill ? 0 : plan.seaMouth ? 0.012 : 0.05))
        points.push({ x: p.x, y: bed + RIVER_LAVA_DEPTH, z: p.z })
      }
      if (!plan.seaMouth && !plan.tributary && plan.endSurface !== undefined) {
        pool.surface = Math.min(pool.surface, plan.endSurface)
      }
      pool.surface = Math.min(pool.surface, points[points.length - 1].y)
      if (fire && !noPoolDisc) pool.surface = Math.max(0, pool.surface)
      // Bring the last stretch smoothly down to the receiving basin or sub-sea estuary.
      const runout = Math.max(0, points.length - (v2 && plan.seaMouth ? 8 : 4))
      for (let i = runout + 1; i < points.length - 1; i++) {
        const t = smoothstep(runout, points.length - 1, i)
        points[i].y += (pool.surface - points[i].y) * t
      }
      points[points.length - 1].y = pool.surface
      if (fire && plan.tributary) {
        pool.flowingMouth = true
        meetFireRiver(points, pool, rivers)
      }
      if (fire && !noPoolDisc) {
        // The ribbon has a rounded end. Its last cross sections inside
        // the receiving pool must be level with the pool itself.
        const half = plan.overflow ? 11 : 7
        for (let i = points.length - 2; i > 0; i--) {
          const p = points[i]
          if (length2D(p.x - pool.x, p.z - pool.z) > Math.min(half, pool.radius)) break
          p.y = pool.surface
        }
      }
      let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
      for (const p of points) {
        minX = Math.min(minX, p.x); maxX = Math.max(maxX, p.x)
        minZ = Math.min(minZ, p.z); maxZ = Math.max(maxZ, p.z)
      }
      rivers.push({
        points,
        // The breach spills over a wider sill than the side vents.
        width: fire
          ? (plan.overflow ? 22 : 14) : 2 * CHANNEL_HALF * Math.sqrt(RIVER_LAVA_DEPTH / CHANNEL_DEPTH),
        pool,
        drops: findDrops(points),
        overflow: plan.overflow,
        seaMouth: plan.seaMouth,
        tributary: plan.tributary,
        bounds: { minX, maxX, minZ, maxZ },
      })
      if (plan.seaMouth && plan.overflow) outflow = rivers[rivers.length - 1]
      // The sea and tributary confluences already have receiving water; omit terminal pool disc.
      if (!noPoolDisc) pools.push(pool)
    }

    // Carve after planning, so every river was traced on the same ground.
    if (fire) {
      for (const r of cutFireLips(data, rivers)) r.drops = findDrops(r.points)
    }
    const rimBreachOuter = rimRoadRadius(data) + 32
    const carveScratch = rivers.length > 0 && (v2 || outflow) ? makeCarveScratch(data.heights.length) : null
    for (const r of rivers) {
      if (v2) {
        if (data.layout.massif && fording) gradeFordBanks(data, s, r)
        carveRiverChannelV2(data, r, lake, pools, rivers, fording, carveScratch!)
        continue
      }
      if (r === outflow) {
        carveCalderaOutflow(data, r, carveScratch!)
        continue
      }
      if (data.layout.massif && fording) gradeFordBanks(data, s, r)
      const pts = r.points
      const outerWall = r.overflow ? 22 : SCORCH_RADIUS
      visitNearPolyline(data, pts, false, Math.max(SCORCH_RADIUS, outerWall), (i, d, seg, t) => {
        if (d <= SCORCH_RADIUS) scorch(data, i, d)
        const a = pts[seg]
        const b = pts[seg + 1]
        const rx = a.x + (b.x - a.x) * t
        const rz = a.z + (b.z - a.z) * t
        const inSpillway = Boolean(r.overflow && Math.hypot(rx - v.x, rz - v.z) < rimBreachOuter)
        const nearOutlet = seg < 3 || seg >= pts.length - 4
        if (d > CHANNEL_HALF * 1.6 && !inSpillway && !nearOutlet) return
        const surface = a.y + (b.y - a.y) * t
        // On a road the river is a ford: a flat floor FORD_DEPTH under the water across the
        // channel, with eased banks, deepening back to the full channel beyond the road.
        const onRoad = fording ? smoothstep(FORD_HALF + 6, FORD_HALF, data.roadDist[i]) : 0
        const floor = RIVER_LAVA_DEPTH + (FORD_DEPTH - RIVER_LAVA_DEPTH) * onRoad
        // Leave one terrain cell of shoulder along a cascade. A grid triangle
        // spans both the bank and the bed on a diagonal stretch.
        const run = Math.hypot(b.x - a.x, b.z - a.z)
        const slope = (a.y - b.y) / Math.max(run, 0.01)
        const shoulder = data.settings.kind === KIND_VOLCANIC ? 0 : Math.min(4, data.cell) * smoothstep(0.3, 0.9, slope)
        const mouthShoulder = seg >= pts.length - 4 ? Math.min(CHANNEL_HALF, data.cell) : 0
        const flat = Math.max(shoulder, mouthShoulder, CHANNEL_HALF * onRoad)
        const out = d > flat ? (d - flat) / CHANNEL_HALF : 0
        // A sloping mouth can fall by a full cell between the centreline and its
        // supporting vertices. Keep the interpolated bed below the liquid there.
        // A seated river (previewParams.ts riverSeating) is laid on the bed it has, so it needs no
        // such trench, which on a steep flank dug metres under the pool and out past its rim.
        const mouthDepth = data.settings.riverSeating ? 0 : mouthShoulder * Math.max(0, slope) * (1 - onRoad)
        const target = surface - floor - mouthDepth + CHANNEL_DEPTH * out * out
        if (d <= CHANNEL_HALF * 1.6) {
          if (target < h[i]) h[i] = target
        } else if (d < outerWall) {
          const blended = h[i] + (target - h[i]) * (1 - smoothstep(CHANNEL_HALF * 1.6, outerWall, d))
          if (blended < h[i]) h[i] = blended
        }
      })
    }
    if (data.settings.kind !== KIND_VOLCANIC) {
      const roll = rng(subSeed(data.seed, 224))
      // Reserve even rejected sites for spacing so the same seed draws the same four
      // candidates. A frozen spring must never reach carving, contacts or landmarks.
      const sites = pools.slice()
      const siteLimit = sites.length + 4
      const springCtx = resolveBiomeContext({ settings: data.settings, layout: data.layout, sea: -Infinity, seaKind: 1 })
      for (let attempt = 0; attempt < 96 && sites.length < siteLimit; attempt++) {
        const [dx, dz] = randomDirection(roll)
        const distance = v.radius * (0.55 + roll() * 1.45)
        const x = v.x + dx * distance, z = v.z + dz * distance
        const radius = 11 + roll() * 8
        const rimOuter = Math.max(SCORCH_RADIUS, Math.max(5.5, data.cell * 1.5) + Math.min(26, Math.max(14, radius * 0.38))) + data.cell
        if (Math.max(Math.abs(x), Math.abs(z)) + radius + rimOuter >= data.size / 2) continue
        const surface = ringMin(s, x, z, radius) - 0.4
        if (surface < 8 || s.heightAt(x, z) - surface > radius * 0.65) continue
        if (Math.hypot(x - lake.x, z - lake.z) < lake.radius + radius) continue
        if (data.roads.some(r => withinPolyline(r.points, r.closed, x, z, radius + ROAD_CLEARANCE))) continue
        if (rivers.some(r => withinPolyline(r.points, false, x, z, radius + CHANNEL_HALF * 2))) continue
        if (sites.some(p => Math.hypot(x - p.x, z - p.z) < Math.max(p.radius + radius + 20, p.hotSpring ? 128 : 0))) continue
        if (data.layout.spawns.some(p => Math.hypot(x - p.x, z - p.z) < SPAWN_BLEND_RADIUS + radius)) continue
        const site = { x, z, radius, surface, hotSpring: true }
        sites.push(site)
        // Still-water vertices and the ice line are both float32 in Volcanics (#1296).
        if (isHotSpringExposed(springCtx, site)) pools.push(site)
        else (data.springClearings ??= []).push({ x, z, radius, surface })
      }
    }
    for (const p of pools) {
      const broadLake = v2 && !p.hotSpring && p.radius >= 24
      const floor = p.surface - (broadLake ? 3.2 : 2.5)
      const reach = p.radius + (broadLake ? 22 : SCORCH_RADIUS)
      visitNearPolyline(data, [{ x: p.x, z: p.z }, { x: p.x, z: p.z }], false, reach, (i, d) => {
        const bank = poolBank(data, p, i)
        scorch(data, i, d - bank)
        const roadProtect = smoothstep(ROAD_FLAT_HALF + 1.0, ROAD_FLAT_HALF + 5.5, data.roadDist[i])
        if (broadLake) {
          // Gentle ~1:6 organic beach slope from deep basin floor up to natural shoreline (+1.1 m),
          // blending back smoothly to surrounding terrain from bank + 6 out to reach.
          const beachInner = Math.max(4, bank - 14)
          const f = d <= beachInner ? 0 : smoothstep(beachInner, bank + 6, d)
          const target = floor + (p.surface + 1.1 - floor) * f
          const outerBlend = 1 - smoothstep(bank + 6, reach, d)
          if (target < h[i]) h[i] += (target - h[i]) * outerBlend * roadProtect
        } else {
          const target = poolProfile(p.surface, d / bank)
          if (target < h[i]) h[i] += (target - h[i]) * roadProtect
        }
      })
    }
    data.lava = { lake, rivers, pools }
    tagInland(data.lava, defaultLiquid(data.settings))
    // Ensure every inland lake and pool above sea level sits inside a containing terrain basin
    // rim outside genuine river channels, preventing open-air vertical water walls (#521).
    containBasins(data)
    if (fire && data.settings.riverSeating) for (const r of rivers) {
      if (r.overflow) r.spill = fitFireSpill(data, s, r, RIVER_DRAPE_DEPTH)
    }
    // A tributary meets a moving channel, not a still pool. Carving the other
    // channels can lower the receiving bed after we planned this outlet.
    // Seat both the final segment and its recorded level on that same bed.
    if (fire) for (const river of rivers) {
      if (!river.pool.flowingMouth) continue
      const end = river.points[river.points.length - 1]
      const level = s.heightAt(end.x, end.z) + RIVER_DRAPE_DEPTH
      if (end.y <= level) continue
      end.y = level
      river.pool.surface = level
      river.drops = findDrops(river.points)
    }
    // Record where roads now run under water, so drivers and bots know a ford from a river.
    if (fording) {
      const after = new HeightSampler(data)
      for (const road of data.roads) {
        const fords: RoadFord[] = []
        let open: RoadFord | null = null
        road.points.forEach((p, i) => {
          const depth = lavaSurfaceAt(data.lava, p.x, p.z, -1e9) - after.heightAt(p.x, p.z)
          if (depth > 0.05) {
            if (!open) { open = { start: i, end: i, depth }; fords.push(open) }
            open.end = i
            if (depth > open.depth) open.depth = depth
          } else open = null
        })
        road.fords = fords
      }
    }
  },
}

function poolBank(data: TerrainData, p: LavaPool, i: number): number {
  const dx = (i % data.resolution) * data.cell - data.size / 2 - p.x
  const dz = Math.floor(i / data.resolution) * data.cell - data.size / 2 - p.z
  const angle = Math.atan2(dz, dx)
  return p.radius * (0.91 + 0.12 * Math.sin(2 * angle + p.x) + 0.09 * Math.cos(3 * angle + p.z))
}

function poolProfile(surface: number, f: number): number {
  const floor = surface - 2.5
  return floor + (surface + 1.2 - floor) * f * f
}

/** The layout planners keep the same clearances even where there is no longer water. */
export function poolLayoutDiscs(data: TerrainData) {
  return data.springClearings ? [...data.lava.pools, ...data.springClearings] : data.lava.pools
}

/** One newly plantable slope changes every subsequent random draw. Survey the old outer
 * banks for planting eligibility only. Roots and physics use the actual, untouched ground. */
export function glacialPlantingSurvey(ground: HeightSampler): HeightSampler {
  const data = ground.data
  if (!data.springClearings) return ground
  const heights = data.heights.slice()
  for (const p of data.springClearings) {
    visitNearPolyline(data, [p, p], false, p.radius + SCORCH_RADIUS, (i, d) => {
      const target = poolProfile(p.surface, d / poolBank(data, p, i))
      if (target < heights[i]) heights[i] += (target - heights[i]) * smoothstep(ROAD_FLAT_HALF + 1, ROAD_FLAT_HALF + 5.5, data.roadDist[i])
    })
  }
  // Only this private sampler sees the former banks. No water, ice or collider
  // builder reads the planting survey.
  const survey = { ...data, heights, lava: { ...data.lava, pools: poolLayoutDiscs(data) } }
  containBasins(survey, data.springClearings)
  return new HeightSampler(survey)
}

/**
 * Enforce natural basin rim containment around every inland lake and pool above sea level (#521).
 * Anywhere a lake or pool perimeter (outside a genuine river inlet/outlet channel or road bed)
 * sits lower than its water surface, smoothly raise the natural earthen rim bank so no still water
 * cell protrudes above surrounding rim terrain into open air as a vertical wall.
 */
function containBasins(data: TerrainData, bodies: LavaPool[] = data.lava.lake ? [data.lava.lake, ...data.lava.pools] : data.lava.pools): void {
  const { rivers } = data.lava
  if (!bodies.length) return

  const h = data.heights
  const n = data.resolution
  const cell = data.cell
  const half = data.size * 0.5
  const roadDist = data.roadDist

  for (const b of bodies) {
    // Pools at or below ocean level sit under the sea; no berm needed on the seabed.
    if (b.surface <= 0.05) continue

    const crestInner = Math.max(b.radius * 0.5, b.radius - Math.max(5.5, cell * 1.4))
    const innerFade = Math.max(b.radius * 0.32, crestInner - Math.max(8, cell * 2.1))
    const crestOuter = b.radius + Math.max(5.5, cell * 1.5)
    const outerFade = crestOuter + Math.min(26, Math.max(14, b.radius * 0.38))

    const nearRivers = rivers.filter((r) => {
      if (r.points.length < 2) return false
      const rb = r.bounds
      const pad = outerFade + r.width + 8
      return !(b.x + pad < rb.minX || b.x - pad > rb.maxX || b.z + pad < rb.minZ || b.z - pad > rb.maxZ)
    })

    const nMax = n - 1
    const ix0 = Math.floor((b.x - outerFade + half) / cell)
    const ix1 = Math.ceil((b.x + outerFade + half) / cell)
    const iz0 = Math.floor((b.z - outerFade + half) / cell)
    const iz1 = Math.ceil((b.z + outerFade + half) / cell)

    for (let iz = iz0; iz <= iz1; iz++) {
      const z = -half + iz * cell
      const dz = z - b.z
      const izW = iz >= 0 && iz < nMax ? iz : wrapGridIndex(iz, nMax)
      const row = izW * n
      for (let ix = ix0; ix <= ix1; ix++) {
        const x = -half + ix * cell
        const dx = x - b.x
        const d = Math.hypot(dx, dz)
        if (d <= innerFade || d >= outerFade) continue

        let rw: number
        if (d < crestInner) rw = smoothstep(innerFade, crestInner, d)
        else if (d <= crestOuter) rw = 1
        else rw = smoothstep(outerFade, crestOuter, d)
        if (rw <= 0) continue

        const ixW = ix >= 0 && ix < nMax ? ix : wrapGridIndex(ix, nMax)
        const i = row + ixW
        // Keep roads level and untouched.
        const roadW = smoothstep(ROAD_FLAT_HALF + 1.0, ROAD_FLAT_HALF + 5.5, roadDist[i])
        if (roadW <= 0) continue

        // Skip river distance checks entirely when the rim terrain already meets or exceeds rimTop.
        const ang = Math.atan2(dz, dx)
        const rimTop = b.surface + 1.15 + 0.35 * (0.5 + 0.5 * Math.sin(3 * ang + b.x * 0.07) * Math.cos(5 * ang - b.z * 0.07))
        if (rimTop <= h[i]) continue

        // Keep genuine river inflow/outflow channels clear while banking their outer walls right
        // up to the channel edges (within riverCrossing reach `width / 2 + 3`).
        let riverW = 1
        for (let ri = 0; ri < nearRivers.length; ri++) {
          const r = nearRivers[ri]
          const channelHalf = Math.max(2.9, r.width * 0.5 - 0.1)
          const dr = distanceToPolylineCapped(r.points, false, x, z, channelHalf + 1.0)
          if (dr <= channelHalf) { riverW = 0; break }
          if (dr < channelHalf + 1.0) {
            const w = smoothstep(channelHalf, channelHalf + 1.0, dr)
            if (w < riverW) riverW = w
          }
        }
        if (riverW <= 0) continue

        const w = rw * roadW * riverW
        const delta = (rimTop - h[i]) * w
        h[i] += delta
        if ((ixW === 0 || izW === 0) && delta !== 0) mirrorSeamDelta(h, n, ixW, izW, delta)
      }
    }
  }
}

export const ventsPass: TerrainPass = {
  name: 'vents',
  run(data) {
    // Only volcanic worlds burn. Elsewhere the lake and rivers are water and nothing vents.
    if (data.settings.kind !== KIND_VOLCANIC || data.settings.dry > 0) { data.vents = []; return }
    const next = rng(subSeed(data.seed, 60))
    const s = new HeightSampler(data)
    const { lake, rivers, pools } = data.lava
    const vents: Vent[] = []
    const lakeVent = () => {
      if (!lake) return
      const [dx, dz] = randomDirection(next)
      const r = lake.radius * (0.15 + 0.5 * next())
      vents.push({
        x: lake.x + dx * r, y: lake.surface, z: lake.z + dz * r,
        kind: next() < 0.6 ? 'flame' : 'smoke', size: 3 + next() * 5,
      })
    }
    const lakeCount = 4 + Math.floor(next() * 4)
    for (let i = 0; i < lakeCount; i++) lakeVent()
    const caves = data.caves ?? []
    for (const r of rivers) {
      const src = r.points[0]
      const cave = caves.find(c => r.source
        ? Math.hypot(c.poolX - r.source.x, c.poolZ - r.source.z) < 1
        : Math.hypot(c.x - src.x, c.z - src.z) < 1)
      if (cave) {
        vents.push({
          x: cave.x + cave.dirX * (cave.depthFront * 0.55),
          y: Math.min(cave.surfaceY, cave.frontSurfaceY) + 0.3,
          z: cave.z + cave.dirZ * (cave.depthFront * 0.55),
          kind: 'embers',
          size: 2.5,
        })
      } else {
        vents.push({ x: src.x, y: src.y, z: src.z, kind: 'flame', size: 6 })
      }
    }
    for (const p of pools) vents.push({ x: p.x, y: p.surface, z: p.z, kind: 'smoke', size: 5 })
    for (const c of data.layout.cones) {
      vents.push({ x: c.x, y: s.heightAt(c.x, c.z), z: c.z, kind: 'smoke', size: 4 + next() * 3 })
    }
    // Embers along the rivers, about every 120 m, while there is room under the cap.
    for (const r of rivers) {
      for (let i = 20; i < r.points.length - 10 && vents.length < 30; i += 20) {
        const p = r.points[i]
        vents.push({ x: p.x, y: p.y, z: p.z, kind: 'embers', size: 2 + next() * 2 })
      }
    }
    while (vents.length < 10) lakeVent()
    data.vents = vents.slice(0, 30)
  },
}

/**
 * Lava surface height at (x, z): the lake inside the caldera, pools and rivers where they
 * are, otherwise `fallback` (the world lava altitude). Where both apply, the higher wins.
 */
type RiverPoint = { x: number; y: number; z: number }

/** Only draped water lines have banks. Keep the raw planning lines and molten lava independent. */
export interface WaterStrip {
  half: number
  drawn?: (x: number, z: number) => number
  widths?: readonly { left: number; right: number }[]
  ground: { heightAt(x: number, z: number): number }
  seat: (x: number, z: number) => number
  carvedHead: boolean
}
export const waterStrips = new WeakMap<readonly RiverPoint[], WaterStrip>()

/** A ripple of relief in the shoulder should not switch the entire cross section. */
export function riverBankWeight(bank: number, centre: number): number {
  return smoothstep(-0.2, 0, bank - centre)
}

/** Preserve the existing section against a high bank. On an open flank the
 * depth limit rolls down to a film, even when the receiving pool is far below. */
export function riverSectionY(level: number, bed: number, seat: number, across: number, half: number,
  support: number, clearance: number): number {
  const u = across / Math.max(0.01, half)
  // Near a pool, support ends at its actual level, not at the top of the blend band.
  let y = Math.min(level, Math.max(seat, bed + RIVER_DRAPE_DEPTH))
  if (seat < level - 0.15) {
    const roll = Math.min(1, Math.max(0, (u - 0.48) / 0.52))
    const core = Math.min(bed + RIVER_DRAPE_DEPTH, Math.max(level, bed + clearance))
    const rim = Math.max(bed + 0.08, core - half * 0.18)
    y = Math.min(level + clearance, core + (rim - core) * roll * roll)
  }
  if (support === 1 || u === 0) return y
  const thin = smoothstep(0.08, 1, u) * (1 - support)
  return y - Math.max(0, y - bed - 0.045) * thin
}

/** Invalidate cached probes when a deferred ribbon arrives or is tessellated again. */
export let riverSurfaceRevision = 0

/** A trimmed bend can span the gap between two narrow cross sections. Index
 * the actual triangles in small squares. Keep only vertex offsets and the
 * existing position array, never a mesh or one object per triangle. */
export function* indexRiverSurface(points: readonly RiverPoint[], positions: Float32Array, indices: Uint16Array | Uint32Array): Generator<void> {
  const strip = waterStrips.get(points)
  if (!strip) return
  strip.drawn = yield* riverTriangleProbe(positions, indices)
  riverSurfaceRevision++
}

/** The installed drape identifies one immutable plan. Only the feeder
 * stands clear of the bed. A falling curtain has no liquid floor. */
export const lavaFeeders = new WeakMap<readonly RiverPoint[], {
  ribbon: readonly RiverPoint[]
  surface?: (x: number, z: number) => number
  spill?: (x: number, z: number) => number | undefined
  banks?: readonly SpillRow[]
}>()

export function* riverTriangleProbe(positions: Float32Array, indices: Uint16Array | Uint32Array) {
  const cells = new Map<number, number[]>()
  const cell = 2, stride = 65536
  // A quality change may rebuild the ribbon during play. Keep the previous
  // lookup intact until every triangle of its replacement is indexed.
  for (let i = 0; i < indices.length; i += 3) {
    if (i % (3 * 512) === 0) yield
    const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
    const ax = positions[a], az = positions[a + 2], bx = positions[b], bz = positions[b + 2], cx = positions[c], cz = positions[c + 2]
    // A collapsed fan can have a vertical face, with no footprint to float on.
    if (Math.abs((bx - ax) * (cz - az) - (bz - az) * (cx - ax)) < 1e-9) continue
    const right = Math.floor(Math.max(ax, bx, cx) / cell), bottom = Math.floor(Math.max(az, bz, cz) / cell)
    for (let z = Math.floor(Math.min(az, bz, cz) / cell); z <= bottom; z++) {
      for (let x = Math.floor(Math.min(ax, bx, cx) / cell); x <= right; x++) {
        const key = z * stride + x
        const list = cells.get(key)
        if (list) list.push(i)
        else cells.set(key, [i])
      }
    }
  }
  return (x: number, z: number) => {
    const list = cells.get(Math.floor(z / cell) * stride + Math.floor(x / cell))
    if (!list) return -Infinity
    let y = -Infinity
    for (const i of list) {
      const a = indices[i] * 3, b = indices[i + 1] * 3, c = indices[i + 2] * 3
      const ax = positions[a], az = positions[a + 2], dx = x - ax, dz = z - az
      const ux = positions[b] - ax, uz = positions[b + 2] - az
      const vx = positions[c] - ax, vz = positions[c + 2] - az
      const area = ux * vz - uz * vx
      const u = (dx * vz - dz * vx) / area, v = (ux * dz - uz * dx) / area
      if (u < -1e-6 || v < -1e-6 || u + v > 1 + 1e-6) continue
      const ay = positions[a + 1]
      y = Math.max(y, ay + u * (positions[b + 1] - ay) + v * (positions[c + 1] - ay))
    }
    return y
  }
}

/** Scratch direction output for zero-alloc riverStripAt joint calculations. */
/**
 * stretchDirection's result (x, z). A typed array, not two module-level `let`s: V8 boxes a double
 * written to a module variable, so every write allocated, and lavaSurfaceAt (through
 * riverStripAt) runs over a thousand times a frame. Same values, nothing allocated.
 */
const stretch = new Float64Array(2)
/** Unit direction of the first stretch of `pts` with length from point `i` on, stepping by `step` (1 or -1). */
function stretchDirection(pts: readonly RiverPoint[], i: number, step: 1 | -1): boolean {
  for (let k = i; k >= 0 && k + 1 < pts.length; k += step) {
    const dx = pts[k + 1].x - pts[k].x, dz = pts[k + 1].z - pts[k].z
    const l2 = dx * dx + dz * dz
    if (l2 > 1e-18) {
      const inv = 1 / Math.sqrt(l2)
      stretch[0] = dx * inv
      stretch[1] = dz * inv
      return true
    }
  }
  return false
}

const RIVER_TOP_CHUNK = 64
const RIVER_SUB_CHUNK = 16

interface RiverStripIndex {
  readonly starts?: Uint32Array
  readonly ptsLen: number
  readonly segCount: number
  readonly topBounds: Float64Array
  readonly subBounds: Float64Array
  readonly segs: Float64Array
}

interface RiverPointsIndex {
  readonly ptsLen: number
  readonly segCount: number
  readonly topBounds: Float64Array
  readonly subBounds: Float64Array
  readonly segs: Float64Array
}

const riverStripCache = new WeakMap<readonly RiverPoint[], RiverStripIndex>()
const riverPointsCache = new WeakMap<readonly RiverPoint[], RiverPointsIndex>()
// 2-slot inline MRU cache ahead of WeakMap: worlds have 1-2 rivers, so hot queries skip WeakMap hashing.
let lastStripPts0: readonly RiverPoint[] | null = null, lastStripIdx0: RiverStripIndex | null = null
let lastStripPts1: readonly RiverPoint[] | null = null, lastStripIdx1: RiverStripIndex | null = null
let lastPts0: readonly RiverPoint[] | null = null, lastPtsIdx0: RiverPointsIndex | null = null
let lastPts1: readonly RiverPoint[] | null = null, lastPtsIdx1: RiverPointsIndex | null = null

function buildChunkBounds(segs: Float64Array, segCount: number): { topBounds: Float64Array; subBounds: Float64Array } {
  const subCount = Math.ceil(segCount / RIVER_SUB_CHUNK)
  const topCount = Math.ceil(segCount / RIVER_TOP_CHUNK)
  const subBounds = new Float64Array(subCount * 4)
  const topBounds = new Float64Array(topCount * 4)
  for (let sc = 0; sc < subCount; sc++) {
    const start = sc * RIVER_SUB_CHUNK
    const end = start + RIVER_SUB_CHUNK < segCount ? start + RIVER_SUB_CHUNK : segCount
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let s = start; s < end; s++) {
      const o = s << 4
      if (segs[o] < minX) minX = segs[o]
      if (segs[o + 1] > maxX) maxX = segs[o + 1]
      if (segs[o + 2] < minZ) minZ = segs[o + 2]
      if (segs[o + 3] > maxZ) maxZ = segs[o + 3]
    }
    const bo = sc << 2
    subBounds[bo] = minX
    subBounds[bo + 1] = maxX
    subBounds[bo + 2] = minZ
    subBounds[bo + 3] = maxZ
  }
  for (let tc = 0; tc < topCount; tc++) {
    const startSub = tc * (RIVER_TOP_CHUNK / RIVER_SUB_CHUNK)
    const endSub = startSub + (RIVER_TOP_CHUNK / RIVER_SUB_CHUNK) < subCount ? startSub + (RIVER_TOP_CHUNK / RIVER_SUB_CHUNK) : subCount
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (let sc = startSub; sc < endSub; sc++) {
      const bo = sc << 2
      if (subBounds[bo] < minX) minX = subBounds[bo]
      if (subBounds[bo + 1] > maxX) maxX = subBounds[bo + 1]
      if (subBounds[bo + 2] < minZ) minZ = subBounds[bo + 2]
      if (subBounds[bo + 3] > maxZ) maxZ = subBounds[bo + 3]
    }
    const to = tc << 2
    topBounds[to] = minX
    topBounds[to + 1] = maxX
    topBounds[to + 2] = minZ
    topBounds[to + 3] = maxZ
  }
  return { topBounds, subBounds }
}

function compileRiverStrip(pts: readonly RiverPoint[]): RiverStripIndex {
  if (pts === lastStripPts0 && lastStripIdx0!.ptsLen === pts.length) return lastStripIdx0!
  if (pts === lastStripPts1 && lastStripIdx1!.ptsLen === pts.length) return lastStripIdx1!
  const cached = riverStripCache.get(pts)
  if (cached && cached.ptsLen === pts.length) {
    lastStripPts1 = lastStripPts0; lastStripIdx1 = lastStripIdx0
    lastStripPts0 = pts; lastStripIdx0 = cached
    return cached
  }
  const maxSegs = Math.max(0, pts.length - 1)
  const raw = new Float64Array(maxSegs * 16)
  let starts: Uint32Array | undefined
  let segCount = 0
  for (let i = 0; i + 1 < pts.length; i++) {
    const a = pts[i], c = pts[i + 1]
    const dx = c.x - a.x, dz = c.z - a.z, len2 = dx * dx + dz * dz
    if (len2 < 1e-18) continue
    const invLen = 1 / Math.sqrt(len2)
    const ux = dx * invLen, uz = dz * invLen
    let nax = ux, naz = uz
    if (i > 0 && stretchDirection(pts, i - 1, -1)) {
      const bx = stretch[0] + ux, bz = stretch[1] + uz, bl2 = bx * bx + bz * bz
      if (bl2 > 1e-12) { const inv = 1 / Math.sqrt(bl2); nax = bx * inv; naz = bz * inv }
    }
    let ncx = ux, ncz = uz
    if (stretchDirection(pts, i + 1, 1)) {
      const bx = ux + stretch[0], bz = uz + stretch[1], bl2 = bx * bx + bz * bz
      if (bl2 > 1e-12) { const inv = 1 / Math.sqrt(bl2); ncx = bx * inv; ncz = bz * inv }
    }
    // A duplicated joint has no strip. Keep the original width indices after it.
    if (segCount !== i) (starts ??= new Uint32Array(maxSegs))[segCount] = i
    const o = segCount++ << 4
    raw[o] = a.x < c.x ? a.x : c.x
    raw[o + 1] = a.x > c.x ? a.x : c.x
    raw[o + 2] = a.z < c.z ? a.z : c.z
    raw[o + 3] = a.z > c.z ? a.z : c.z
    raw[o + 4] = a.x
    raw[o + 5] = a.z
    raw[o + 6] = a.y
    raw[o + 7] = c.y - a.y
    raw[o + 8] = c.x
    raw[o + 9] = c.z
    raw[o + 10] = ux
    raw[o + 11] = uz
    raw[o + 12] = nax
    raw[o + 13] = naz
    raw[o + 14] = ncx
    raw[o + 15] = ncz
  }
  const segs = segCount === maxSegs ? raw : raw.slice(0, segCount * 16)
  const { topBounds, subBounds } = buildChunkBounds(segs, segCount)
  const index: RiverStripIndex = { starts, ptsLen: pts.length, segCount, topBounds, subBounds, segs }
  riverStripCache.set(pts, index)
  lastStripPts1 = lastStripPts0; lastStripIdx1 = lastStripIdx0
  lastStripPts0 = pts; lastStripIdx0 = index
  return index
}

function compileRiverPoints(pts: readonly RiverPoint[]): RiverPointsIndex {
  if (pts === lastPts0 && lastPtsIdx0!.ptsLen === pts.length) return lastPtsIdx0!
  if (pts === lastPts1 && lastPtsIdx1!.ptsLen === pts.length) return lastPtsIdx1!
  const cached = riverPointsCache.get(pts)
  if (cached && cached.ptsLen === pts.length) {
    lastPts1 = lastPts0; lastPtsIdx1 = lastPtsIdx0
    lastPts0 = pts; lastPtsIdx0 = cached
    return cached
  }
  const segCount = Math.max(0, pts.length - 1)
  const segs = new Float64Array(segCount * 16)
  for (let i = 0; i < segCount; i++) {
    const a = pts[i], c = pts[i + 1]
    const dx = c.x - a.x, dz = c.z - a.z, len2 = dx * dx + dz * dz
    const len = len2 > 0 ? Math.sqrt(len2) : 0
    const o = i << 4
    segs[o] = a.x < c.x ? a.x : c.x
    segs[o + 1] = a.x > c.x ? a.x : c.x
    segs[o + 2] = a.z < c.z ? a.z : c.z
    segs[o + 3] = a.z > c.z ? a.z : c.z
    segs[o + 4] = a.x
    segs[o + 5] = a.z
    segs[o + 6] = a.y
    segs[o + 7] = c.y - a.y
    segs[o + 8] = dx
    segs[o + 9] = dz
    segs[o + 10] = len2
    segs[o + 11] = len
    segs[o + 12] = len > 0 ? dx / len : 0
    segs[o + 13] = len > 0 ? dz / len : 0
    segs[o + 14] = len > 0 ? Math.max(0, a.y - c.y) / len : 0
    segs[o + 15] = 0
  }
  const { topBounds, subBounds } = buildChunkBounds(segs, segCount)
  const index: RiverPointsIndex = { ptsLen: pts.length, segCount, topBounds, subBounds, segs }
  riverPointsCache.set(pts, index)
  lastPts1 = lastPts0; lastPtsIdx1 = lastPtsIdx0
  lastPts0 = pts; lastPtsIdx0 = index
  return index
}

/**
 * Float on the highest triangle at a bend. Before the ribbon exists, and
 * for lava and wider vegetation setbacks, use the planned sections.
 */
export function riverStripAt(pts: readonly RiverPoint[], half: number, x: number, z: number, seatGround?: number): number {
  const strip = waterStrips.get(pts)
  if (strip?.half === half && strip.drawn) return strip.drawn(x, z)
  return riverProfileAt(pts, half, x, z, seatGround)
}

/** The untrimmed profile used to build a ribbon, independent of any earlier build. */
export function riverProfileAt(pts: readonly RiverPoint[], half: number, x: number, z: number, seatGround?: number): number {
  if (!Number.isFinite(x) || !Number.isFinite(z) || !(half > 0)) return -Infinity
  const index = compileRiverStrip(pts)
  const segCount = index.segCount
  if (segCount === 0) return -Infinity
  const topBounds = index.topBounds
  const subBounds = index.subBounds
  const segs = index.segs
  const subCount = subBounds.length >> 2
  const topCount = topBounds.length >> 2
  const strip = waterStrips.get(pts)
  // A wider vegetation setback is a distance query, not the water surface.
  const water = strip?.half === half ? strip : undefined
  let best = water ? half + RIVER_WIDEN + 0.001 : half, y = -Infinity
  let side = half, segment = 0, along = 0
  for (let tc = 0; tc < topCount; tc++) {
    const to = tc << 2
    if (x < topBounds[to] - best || x > topBounds[to + 1] + best || z < topBounds[to + 2] - best || z > topBounds[to + 3] + best) continue
    const subStart = tc << 2
    const subEnd = subStart + 4 < subCount ? subStart + 4 : subCount
    for (let sc = subStart; sc < subEnd; sc++) {
      const bo = sc << 2
      if (x < subBounds[bo] - best || x > subBounds[bo + 1] + best || z < subBounds[bo + 2] - best || z > subBounds[bo + 3] + best) continue
      const sStart = sc << 4
      const sEnd = sStart + RIVER_SUB_CHUNK < segCount ? sStart + RIVER_SUB_CHUNK : segCount
      for (let s = sStart; s < sEnd; s++) {
        const o = s << 4
        if (x < segs[o] - best || x > segs[o + 1] + best || z < segs[o + 2] - best || z > segs[o + 3] + best) continue
        const ax = segs[o + 4], az = segs[o + 5]
        const offset = (x - ax) * -segs[o + 11] + (z - az) * segs[o + 10]
        const across = Math.abs(offset)
        if (across >= best) continue
        // A centimetre of slack, for drawn vertices stored as 32 bit floats.
        const s0 = (x - ax) * segs[o + 12] + (z - az) * segs[o + 13]
        if (s0 < -0.01) continue
        const s1 = (x - segs[o + 8]) * segs[o + 14] + (z - segs[o + 9]) * segs[o + 15]
        if (s1 > 0.01) continue
        const t = s0 - s1 > 1e-9 ? Math.min(1, Math.max(0, s0 / (s0 - s1))) : 0
        if (water) {
          const i = index.starts?.[s] || s
          const key = offset < 0 ? 'left' : 'right'
          const widths = water.widths
          const a = widths?.[i]?.[key] ?? half
          const b = widths?.[i + 1]?.[key] ?? half
          const width = a + (b - a) * t
          if (across > width + 0.001) continue
          side = width
          segment = o
          along = t
        }
        best = across
        y = segs[o + 6] + segs[o + 7] * t
      }
    }
  }
  if (water && y > -Infinity) {
    const o = segment
    const dx = segs[o + 8] - segs[o + 4], dz = segs[o + 9] - segs[o + 5]
    const clearance = !water.carvedHead && -segs[o + 7] > 0.3 * Math.sqrt(dx * dx + dz * dz) ? 0.45 : 0
    const bed = seatGround ?? water.ground.heightAt(x, z), seat = water.seat(x, z)
    if (best <= side * 0.08) return riverSectionY(y, bed, seat, best, side, 1, clearance)
    const cx = segs[o + 4] + dx * along, cz = segs[o + 5] + dz * along
    // Follow the fan towards its outer column, including the angle of a mitred turn.
    const reach = (side + (water.widths ? 1.25 : 0.75)) / best
    const bank = water.ground.heightAt(cx + (x - cx) * reach, cz + (z - cz) * reach)
    const centre = riverSectionY(y, water.ground.heightAt(cx, cz), water.seat(cx, cz), 0, side, 1, clearance)
    return riverSectionY(y, bed, seat, best, side, riverBankWeight(bank, centre), clearance)
  }
  return y
}

/**
 * The liquid surface at (x, z): the highest of the lake, pools and rivers covering the spot,
 * else `fallback`. Rivers are their planned centre lines, or `rivers` when given (the draped
 * lines water rivers are drawn at, falls.ts drapedRivers, in `lava.rivers` order). Within one
 * river its strip counts (riverStripAt), not the highest of every segment within reach: at a bend
 * or below a lip the upstream run would otherwise lift the water metres above the ribbon.
 */
export function lavaSurfaceAt(
  lava: LavaFeatures, x: number, z: number, fallback: number, rivers?: readonly (readonly { x: number; y: number; z: number }[])[],
  /**
   * Reuse the caller's ground sample when available. Water lines also carry
   * the sampler for the banks. The legacy cap alone applies to seated lava.
   */
  seatGround?: number,
  readStrip = riverStripAt,
  hit?: LiquidSample,
): number {
  if (hit) hit.liquid = undefined
  if (!Number.isFinite(x) || !Number.isFinite(z)) return fallback
  let y = fallback
  // Across the tile's edge by the shortest way round (#542). Within half a tile of a centre
  // nothing changes, so every query inside the tile near its water reads exactly as before.
  const size = lava.size !== undefined && lava.size > 0 ? lava.size : 0
  const half = size * 0.5
  const lake = lava.lake
  if (lake && lake.surface > y) {
    if (insidePool(lake, x, z, size, half)) { y = lake.surface; if (hit) hit.liquid = lake.liquid }
  }
  const pools = lava.pools
  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    if (!(p.surface > y)) continue
    if (insidePool(p, x, z, size, half)) { y = p.surface; if (hit) hit.liquid = p.liquid }
  }
  const lavaRivers = lava.rivers
  for (let ri = 0; ri < lavaRivers.length; ri++) {
    const r = lavaRivers[ri]
    const source = r.source
    if (source && source.surface > y) {
      if (insidePool(source, x, z, size, half)) { y = source.surface; if (hit) hit.liquid = source.liquid }
    }
    const b = r.bounds
    const w = r.width * 0.5
    // A river whose line runs past the tile's edge is also looked for one tile over, where the
    // query's image lies; a river inside the tile is looked at once, as before.
    const reach = w + (rivers && (r.spill || r.glassLips?.length || waterStrips.has(rivers[ri])) ? RIVER_WIDEN : 0)
    const reachX = size > 0 && (b.minX - reach < -half || b.maxX + reach > half) ? 1 : 0
    const reachZ = size > 0 && (b.minZ - reach < -half || b.maxZ + reach > half) ? 1 : 0
    for (let ix = -reachX; ix <= reachX; ix++) for (let iz = -reachZ; iz <= reachZ; iz++) {
      // Unseated molten ribbons follow their original points, even beside a draped watercourse.
      const line = rivers?.[ri] === r.points ? undefined : rivers
      const sy = riverSurfaceAt(r, ri, x + ix * size, z + iz * size, w, line, seatGround, readStrip)
      if (sy > y) { y = sy; if (hit) hit.liquid = r.liquid }
    }
  }
  return y
}

/** One river's surface at (x, z), or -Infinity off it (lavaSurfaceAt's inner test, unchanged). */
function riverSurfaceAt(r: LavaRiver, ri: number, x: number, z: number, w: number,
  rivers: readonly (readonly { x: number; y: number; z: number }[])[] | undefined, seatGround: number | undefined,
  readStrip: typeof riverStripAt): number {
  let y = -Infinity
  const b = r.bounds
  const water = rivers && waterStrips.has(rivers[ri])
  // A fitted feeder reaches into the bank skirt beyond the raw width.
  const reach = water || r.spill || r.glassLips?.length ? w + RIVER_WIDEN : w
  if (x < b.minX - reach || x > b.maxX + reach || z < b.minZ - reach || z > b.maxZ + reach) return y
  {
    if (rivers) {
      if (r.spill) {
        const spill = lavaFeeders.get(rivers[ri])?.spill?.(x, z)
        if (spill !== undefined) return spill
      }
      if (r.glassLips?.length) {
        const feeder = lavaFeeders.get(rivers[ri])?.surface?.(x, z)
        if (feeder !== undefined && feeder > -Infinity) return feeder
      }
      let sy = readStrip(rivers[ri], w, x, z, seatGround)
      if (water) return sy
      // (Never below the pool it feeds, which backs up into its mouth: falls.ts seatLevel.)
      if (seatGround !== undefined && sy > seatGround + RIVER_DRAPE_DEPTH) {
        sy = r.pool.flowingMouth ? seatGround + RIVER_DRAPE_DEPTH : Math.max(seatGround + RIVER_DRAPE_DEPTH, Math.min(sy, r.pool.surface))
      }
      return sy
    }
    const index = compileRiverPoints(r.points)
    const segCount = index.segCount
    if (segCount === 0) return y
    const topBounds = index.topBounds
    const subBounds = index.subBounds
    const segs = index.segs
    const subCount = subBounds.length >> 2
    const topCount = topBounds.length >> 2
    const w2 = w * w
    for (let tc = 0; tc < topCount; tc++) {
      const to = tc << 2
      if (x < topBounds[to] - w || x > topBounds[to + 1] + w || z < topBounds[to + 2] - w || z > topBounds[to + 3] + w) continue
      const subStart = tc << 2
      const subEnd = subStart + 4 < subCount ? subStart + 4 : subCount
      for (let sc = subStart; sc < subEnd; sc++) {
        const bo = sc << 2
        if (x < subBounds[bo] - w || x > subBounds[bo + 1] + w || z < subBounds[bo + 2] - w || z > subBounds[bo + 3] + w) continue
        const sStart = sc << 4
        const sEnd = sStart + RIVER_SUB_CHUNK < segCount ? sStart + RIVER_SUB_CHUNK : segCount
        for (let s = sStart; s < sEnd; s++) {
          const o = s << 4
          if (x < segs[o] - w || x > segs[o + 1] + w || z < segs[o + 2] - w || z > segs[o + 3] + w) continue
          const ax = segs[o + 4], az = segs[o + 5], dx = segs[o + 8], dz = segs[o + 9], len2 = segs[o + 10]
          let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          if (sq(ax + dx * t - x) + sq(az + dz * t - z) < w2) {
            const sy = segs[o + 6] + segs[o + 7] * t
            if (sy > y) y = sy
          }
        }
      }
    }
  }
  return y
}

/**
 * Manning's roughness for a rocky mountain stream bed, s/m^(1/3). With the river's 1.4 m
 * depth as the hydraulic radius, Manning's formula v = R^(2/3) sqrt(S) / n gives the mean
 * speed of open channel flow down a bed of slope S.
 */
export const RIVER_MANNING_N = 0.035
/** Hydraulic radius of the carved channels: the surface sits 1.4 m above the bed. */
const RIVER_HYDRAULIC_RADIUS = 1.4

/**
 * Mean speed of a river down a bed of the given slope (fall over run), m/s: Manning's
 * formula, with a trickle where the bed is level so a river never stands still, capped.
 */
export function riverSpeed(slope: number, maxSpeed: number): number {
  const cap = Number.isFinite(maxSpeed) && maxSpeed > 0 ? maxSpeed : 0
  const s = Number.isFinite(slope) && slope > 0 ? slope : 0
  return Math.min(cap, Math.max(0.3, (RIVER_HYDRAULIC_RADIUS ** (2 / 3) * Math.sqrt(s)) / RIVER_MANNING_N))
}

/**
 * Velocity of the liquid at (x, z) in metres per second, written to `out`: along the river
 * where (x, z) is on one, from Manning's formula and the local slope of the surface; zero in
 * the sea, the lake and the pools. Uses the same segment test as `lavaSurfaceAt`, taking the
 * segment whose surface is highest (the one `lavaSurfaceAt` reports). Speed is capped at
 * `maxSpeed`. Canonical tile coordinates.
 */
export function liquidFlowAt(
  lava: LavaFeatures, x: number, z: number, maxSpeed: number, out: { x: number; z: number },
  frozenDefault?: 'water' | 'lava',
): { x: number; z: number } {
  out.x = 0
  out.z = 0
  if (!Number.isFinite(x) || !Number.isFinite(z) || !Number.isFinite(maxSpeed)) return out
  let best = -Infinity
  const size = lava.size !== undefined && lava.size > 0 ? lava.size : 0
  const half = size * 0.5
  const lavaRivers = lava.rivers
  for (let ri = 0; ri < lavaRivers.length; ri++) {
    const r = lavaRivers[ri]
    const b = r.bounds
    const w = r.width * 0.5
    // Keep the river continuous in its own coordinates, as in lavaSurfaceAt.
    // A long river can meet the same query on more than one tile.
    const reachX = size > 0 && (b.minX - w < -half || b.maxX + w > half) ? 1 : 0
    const reachZ = size > 0 && (b.minZ - w < -half || b.maxZ + w > half) ? 1 : 0
    for (let ix = -reachX; ix <= reachX; ix++) for (let iz = -reachZ; iz <= reachZ; iz++) {
      const px = x + ix * size, pz = z + iz * size
      if (px < b.minX - w || px > b.maxX + w || pz < b.minZ - w || pz > b.maxZ + w) continue
      best = riverFlowAt(r, px, pz, w, best, maxSpeed, out, frozenDefault)
    }
  }
  // Lake and pools are still: a higher still surface there overrides the river.
  if (best > -Infinity) {
    const lake = lava.lake
    if (lake && lake.surface > best && insidePool(lake, x, z, size, half)) { out.x = 0; out.z = 0 }
    const pools = lava.pools
    for (let i = 0; i < pools.length; i++) {
      const p = pools[i]
      if (p.surface > best && insidePool(p, x, z, size, half)) { out.x = 0; out.z = 0 }
    }
    for (let i = 0; i < lavaRivers.length; i++) {
      const s = lavaRivers[i].source
      if (s && s.surface > best && insidePool(s, x, z, size, half)) { out.x = 0; out.z = 0 }
    }
  }
  return out
}

function insidePool(p: LavaPool, x: number, z: number, size: number, half: number): boolean {
  const dx = size ? aroundTile(x - p.x, size, half) : x - p.x
  const dz = size ? aroundTile(z - p.z, size, half) : z - p.z
  return dx * dx + dz * dz < sq(p.radius)
}

function riverFlowAt(r: LavaRiver, x: number, z: number, w: number, best: number, maxSpeed: number,
  out: { x: number; z: number }, frozenDefault?: 'water' | 'lava'): number {
  const index = compileRiverPoints(r.points)
  const segCount = index.segCount
  if (segCount === 0) return best
  const topBounds = index.topBounds
  const subBounds = index.subBounds
  const segs = index.segs
  const subCount = subBounds.length >> 2
  const topCount = topBounds.length >> 2
  const w2 = w * w
  for (let tc = 0; tc < topCount; tc++) {
    const to = tc << 2
    if (x < topBounds[to] - w || x > topBounds[to + 1] + w || z < topBounds[to + 2] - w || z > topBounds[to + 3] + w) continue
    const subStart = tc << 2
    const subEnd = subStart + 4 < subCount ? subStart + 4 : subCount
    for (let sc = subStart; sc < subEnd; sc++) {
      const bo = sc << 2
      if (x < subBounds[bo] - w || x > subBounds[bo + 1] + w || z < subBounds[bo + 2] - w || z > subBounds[bo + 3] + w) continue
      const sStart = sc << 4
      const sEnd = sStart + RIVER_SUB_CHUNK < segCount ? sStart + RIVER_SUB_CHUNK : segCount
      for (let s = sStart; s < sEnd; s++) {
        const o = s << 4
        if (x < segs[o] - w || x > segs[o + 1] + w || z < segs[o + 2] - w || z > segs[o + 3] + w) continue
        const len2 = segs[o + 10]
        if (len2 <= 0) continue
        const ax = segs[o + 4], az = segs[o + 5], dx = segs[o + 8], dz = segs[o + 9]
        let t = ((x - ax) * dx + (z - az) * dz) / len2
        t = t < 0 ? 0 : t > 1 ? 1 : t
        if (sq(ax + dx * t - x) + sq(az + dz * t - z) >= w2) continue
        const sy = segs[o + 6] + segs[o + 7] * t
        if (sy <= best) continue
        best = sy
        const speed = frozenDefault && (r.liquid ?? frozenDefault) === 'water' ? 0 : riverSpeed(segs[o + 14], maxSpeed)
        out.x = segs[o + 12] * speed
        out.z = segs[o + 13] * speed
      }
    }
  }
  return best
}
