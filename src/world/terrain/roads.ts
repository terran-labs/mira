/**
 * Roads pass: plans graded roads from the seed and flattens the heightfield under them.
 *
 *  - volcano: from spawn pad 0 to the foot of the volcano, then a contour climb around the
 *    cone to the rim road, steered so the ground under it climbs at TRACE_GRADE.
 *  - rim:     a closed ring just outside the caldera lip
 *  - plain:   a closed ring round the volcano's foot, and one approach road from every
 *    other spawn pad inward to that ring, so every player has a road toward the centre
 *  - hill:    graded scenic roads winding through outer massifs, canyon passes, and flanks
 *    to connect adjacent corridors without touching the spillway or steep cliffs
 *
 * Data shape (`data.roads`):
 *
 *   interface Road {
 *     kind: 'volcano' | 'rim' | 'plain' | 'hill' | 'ramp'
 *     closed: boolean        // ring roads: the last point connects back to the first
 *     width: number          // paved width in metres (ROAD_WIDTH)
 *     points: RoadPoint[]    // centreline about 4 m apart; y is the road surface height
 *   }
 *
 * The surface across the road is level (it takes the centreline height of the nearest
 * point), the longitudinal grade is capped at MAX_GRADE, and shoulders blend back into
 * the terrain. `data.roadDist` holds each sample's distance to the nearest centreline for
 * the material's road paint.
 */
import {
  FOOT_RING, ROAD_DIST_CAP, SPAWN_BLEND_RADIUS, SPAWN_FLAT_RADIUS, SPAWN_LEVEL, type TerrainData, type TerrainPass, approachMeander, rimRadius,
} from './generate'
import { wrapDelta } from '../../../shared/wrap'
import { ALPINE_VALLEY_START, alpineAscentActive, alpineValleyActive, isLegacyAlpineSave } from './alpineValley'
import { spaceBaseRoadClear } from '../architecture/baseFootprint'
import { nearCavern } from './caves/cavernLayout'
import { CAVERN_REACH } from './caves/cavernShape'
import { hash2, perlin, rng, smoothstep, subSeed } from './noise'
import { TURN_GENTLE, TURN_HAIRPIN, normalize2, sq, steer, withinPolyline } from './raster'
import { HeightSampler } from './sampler'
import { ROAD_WIDTH, ROAD_FLAT_HALF, ROAD_SHOULDER, MAX_GRADE } from './roadConstants'
import { KIND_VOLCANIC, hasMarsOceans } from './settings'
import { supportFireAscent } from './fireLand'
// Preserve existing callers while keeping eager dimension reads outside the pass cycle.
export { FORD_DEPTH, ROAD_WIDTH, ROAD_FLAT_HALF, ROAD_SHOULDER, MAX_GRADE } from './roadConstants'

export interface RoadPoint {
  x: number
  y: number
  z: number
}

export type RoadKind = 'volcano' | 'rim' | 'plain' | 'hill' | 'ramp'

/** A stretch of road under shallow water where a river crosses it. */
export interface RoadFord {
  /** Indices into the road's points: the first and last point under water. */
  start: number
  end: number
  /** Deepest water over the road along the stretch, in metres. */
  depth: number
}

export interface Road {
  /** Round the drawn wheel tracks only. Grading and travel use points unchanged. */
  roundedRuts?: boolean
  surface?: 'granite' | 'causeway'
  kind: RoadKind
  closed: boolean
  width: number
  points: RoadPoint[]
  /** Fords along this road, filled by the lava pass when `terrain.fords` is on. Usually empty. */
  fords: RoadFord[]
  /** Original pre-finalization road index so downstream avenue hashing stays stable (#1325). */
  origIndex?: number
}

/** Grade the volcano road is planned at, leaving room under the cap to smooth bumps. */
const TRACE_GRADE = 0.14
/** Target grade for winding highland and canyon roads so climbs stay fast and flow smoothly. */
const TRACE_HILL_GRADE = 0.13
const STEP = 4
// Exact literal cosines/sines of 24 deg, 48 deg, 72 deg, 96 deg, and 120 deg for deterministic contour probes.
const C24 = 0.9135454576426009
const S24 = 0.40673664307580015
const C48 = 0.6691306063588582
const S48 = 0.7431448254773941
const C72 = 0.30901699437494745
const S72 = 0.9510565162951535
const C96 = -0.10452846326765333
const S96 = 0.9945218953682733
const C120 = -0.5
const S120 = 0.8660254037844386

/** Radius of the rim road around the volcano centre. */
export function rimRoadRadius(data: TerrainData): number {
  return rimRadius(data.layout.volcano)
}

/** Gently smooth horizontal bends while keeping endpoints fixed, then resample terrain height. */
function smoothPlan(pts: RoadPoint[], s: HeightSampler, closed: boolean, passes = 2): void {
  const n = pts.length
  if (n < 3) return
  const nx = new Float64Array(n)
  const nz = new Float64Array(n)
  for (let pass = 0; pass < passes; pass++) {
    for (let i = 0; i < n; i++) {
      if (!closed && (i === 0 || i === n - 1)) {
        nx[i] = pts[i].x
        nz[i] = pts[i].z
        continue
      }
      const p = (i - 1 + n) % n
      const q = (i + 1) % n
      nx[i] = 0.2 * pts[p].x + 0.6 * pts[i].x + 0.2 * pts[q].x
      nz[i] = 0.2 * pts[p].z + 0.6 * pts[i].z + 0.2 * pts[q].z
    }
    for (let i = 0; i < n; i++) {
      pts[i].x = nx[i]
      pts[i].z = nz[i]
    }
  }
  for (let i = 0; i < n; i++) pts[i].y = s.heightAt(pts[i].x, pts[i].z)
}

/** Smooth the sampled heights along a road with multi-pass tent filtering and curvature rounding under MAX_GRADE. */
function profile(pts: RoadPoint[], closed: boolean, startY?: number, endY?: number): void {
  const n = pts.length
  if (n < 2) return
  const y = new Float64Array(n)
  const buf = new Float64Array(n)
  for (let i = 0; i < n; i++) y[i] = pts[i].y
  const W = 6
  const wSumFull = (W + 1) * (W + 1)
  for (let pass = 0; pass < 3; pass++) {
    if (!closed && startY !== undefined) y[0] = startY
    if (!closed && endY !== undefined) y[n - 1] = endY
    for (let i = 0; i < n; i++) {
      if (!closed && ((i === 0 && startY !== undefined) || (i === n - 1 && endY !== undefined))) {
        buf[i] = y[i]
        continue
      }
      if (i >= W && i < n - W) {
        let sum = 0
        for (let k = -W; k <= W; k++) {
          sum += y[i + k] * (W + 1 - (k < 0 ? -k : k))
        }
        buf[i] = sum / wSumFull
      } else {
        let sum = 0
        let wSum = 0
        for (let k = -W; k <= W; k++) {
          let j = i + k
          if (closed) j = (j + n) % n
          else j = j < 0 ? 0 : j >= n ? n - 1 : j
          const w = W + 1 - (k < 0 ? -k : k)
          sum += y[j] * w
          wSum += w
        }
        buf[i] = sum / wSum
      }
    }
    for (let i = 0; i < n; i++) y[i] = buf[i]
  }
  // Precompute MAX_GRADE * segment length for each edge once (reused across all enforceGrade passes).
  const edgeLim = new Float64Array(n)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n
    edgeLim[i] = MAX_GRADE * Math.sqrt(sq(pts[i].x - pts[j].x) + sq(pts[i].z - pts[j].z))
  }
  const clampTo = (i: number, j: number, lim: number) => {
    if (y[i] > y[j] + lim) y[i] = y[j] + lim
    else if (y[i] < y[j] - lim) y[i] = y[j] - lim
  }
  const enforceGrade = () => {
    if (closed) {
      for (let round = 0; round < 4; round++) {
        for (let i = 0; i < n; i++) { const p = i === 0 ? n - 1 : i - 1; clampTo(i, p, edgeLim[p]) }
        for (let i = n - 1; i >= 0; i--) clampTo(i, i === n - 1 ? 0 : i + 1, edgeLim[i])
      }
    } else {
      if (startY !== undefined) y[0] = startY
      for (let i = 1; i < n; i++) clampTo(i, i - 1, edgeLim[i - 1])
      if (endY !== undefined) y[n - 1] = endY
      for (let i = n - 2; i >= 0; i--) clampTo(i, i + 1, edgeLim[i])
      // The backward pass may pull the start off its pin only if the pins are incompatible.
      for (let i = 1; i < n; i++) clampTo(i, i - 1, edgeLim[i - 1])
    }
  }
  for (let outer = 0; outer < 3; outer++) {
    enforceGrade()
    for (let pass = 0; pass < 4; pass++) {
      if (closed) {
        for (let i = 0; i < n; i++) buf[i] = 0.25 * y[(i - 1 + n) % n] + 0.5 * y[i] + 0.25 * y[(i + 1) % n]
        for (let i = 0; i < n; i++) y[i] = buf[i]
      } else {
        buf[0] = y[0]
        buf[n - 1] = y[n - 1]
        for (let i = 1; i < n - 1; i++) buf[i] = 0.25 * y[i - 1] + 0.5 * y[i] + 0.25 * y[i + 1]
        for (let i = 0; i < n; i++) y[i] = buf[i]
      }
    }
  }
  enforceGrade()
  for (let i = 0; i < n; i++) pts[i].y = y[i]
}

function rimRoad(data: TerrainData, s: HeightSampler): Road {
  const v = data.layout.volcano
  const baseRadius = rimRoadRadius(data)
  // 192 points by rotating a vector with exact literal cos and sin, so no Math.cos.
  const C = 0.9994645874763657
  const S = 0.03271908282177614
  let ux = 1
  let uz = 0
  const points: RoadPoint[] = []
  for (let i = 0; i < 192; i++) {
    const R = baseRadius + 8 * perlin(ux * 2, uz * 2, data.seed)
    const x = v.x + ux * R
    const z = v.z + uz * R
    points.push({ x, y: s.heightAt(x, z), z })
    const nx = ux * C - uz * S
    uz = ux * S + uz * C
    ux = nx
  }
  profile(points, true)
  return { kind: 'rim', closed: true, width: ROAD_WIDTH, points, fords: [] }
}

/**
 * Follow a rising contour from pad zero to the rim. Reverse the traverse on the
 * middle flank where the graded road and its shoulders fit between adjacent legs.
 */
function volcanoRoad(data: TerrainData, s: HeightSampler, rim: Road, switchbacks = true): Road {
  const v = data.layout.volcano
  const reach = v.radius * (1 + v.gentleStretch)
  const baseRadius = rimRoadRadius(data)
  const summit = data.layout.summitHeight
  const ex = v.x + v.gentleX * reach * 0.9
  const ez = v.z + v.gentleZ * reach * 0.9
  const rot = (hash2(data.seed, 31, 7) & 1) === 0 ? 1 : -1

  // Start on the inward edge of spawn pad 0, which sits on the gentle axis.
  const pad = data.layout.spawns[0]
  let [hx, hz] = normalize2(ex - pad.x, ez - pad.z)
  let px = pad.x + hx * (SPAWN_FLAT_RADIUS - 15)
  let pz = pad.z + hz * (SPAWN_FLAT_RADIUS - 15)
  const points: RoadPoint[] = [{ x: px, y: SPAWN_LEVEL, z: pz }]
  let climbing = false
  let planned = SPAWN_LEVEL
  for (let step = 0; step < 3000; step++) {
    let dx: number
    let dz: number
    if (!climbing) {
      // Across the plain to the foot of the cone.
      const tx = ex - px
      const tz = ez - pz
      if (tx * tx + tz * tz < 30 * 30) {
        climbing = true
        planned = s.heightAt(px, pz)
      }
      ;[dx, dz] = normalize2(tx, tz)
    }
    if (climbing) {
      const cx = v.x - px
      const cz = v.z - pz
      const r = Math.sqrt(cx * cx + cz * cz)
      const ux = cx / r
      const uz = cz / r
      const ringR = baseRadius + 8 * perlin(-ux * 2, -uz * 2, data.seed)
      if (r <= ringR + STEP) {
        // Finish exactly on the rim road.
        points.push({ x: v.x - ux * ringR, y: 0, z: v.z - uz * ringR })
        break
      }
      const ground = s.heightAt(px, pz)
      if ((ground > summit - 1.5 && r < ringR + 40) || planned >= summit - 0.01) {
        // On the flat summit, or with the whole climb already paid for: straight in to the
        // ring road. Without the second test a wide flat top just below summit height could
        // keep the road circling.
        dx = ux
        dz = uz
      } else {
        planned = Math.min(summit, planned + TRACE_GRADE * STEP * (1 + 0.42 * perlin(step * STEP / 90, rot, data.seed)))
        // Below the plan: turn uphill, toward the centre. Above it: ease outward.
        let inward = (planned - ground) / 14
        inward = inward < -0.35 ? -0.35 : inward > 0.9 ? 0.9 : inward
        // Reverse traverse on the middle flank. Carry the road uphill through each bend.
        const climb = (planned - SPAWN_LEVEL) / Math.max(1, summit - SPAWN_LEVEL)
        const traverse = switchbacks ? 1 - 2 * (smoothstep(0.28, 0.35, climb) - smoothstep(0.56, 0.63, climb)) : 1
        inward += (1 - Math.abs(traverse)) * (0.85 - inward)
        const along = Math.sqrt(1 - inward * inward) * traverse
        dx = -uz * rot * along + ux * inward
        dz = ux * rot * along + uz * inward
      }
    }
    ;[hx, hz] = steer(hx, hz, dx!, dz!, TURN_GENTLE)
    px += hx * STEP
    pz += hz * STEP
    points.push({ x: px, y: s.heightAt(px, pz), z: pz })
  }
  smoothPlan(points, s, false, 2)
  // Pin the top to the rim road's height where they meet.
  const end = points[points.length - 1]
  let best = Infinity
  let endY = end.y
  for (const p of rim.points) {
    const d = sq(p.x - end.x) + sq(p.z - end.z)
    if (d < best) { best = d; endY = p.y }
  }
  profile(points, false, SPAWN_LEVEL, endY)
  // A folded route needs room for both shoulders. Use the contour route on narrow flanks.
  if (switchbacks) {
    if (Math.abs(points[0].y - SPAWN_LEVEL) > 0.05) return volcanoRoad(data, s, rim, false)
    const clearance = 2 * (ROAD_FLAT_HALF + ROAD_SHOULDER) + data.cell
    for (let i = 0; i < points.length; i++) {
      if (i > 12 && data.layout.spawns.some(pad => sq(points[i].x - pad.x) + sq(points[i].z - pad.z) < sq(SPAWN_FLAT_RADIUS + clearance))) return volcanoRoad(data, s, rim, false)
      for (let j = i + Math.ceil(clearance * 2 / STEP); j < points.length; j++) {
        if (sq(points[i].x - points[j].x) + sq(points[i].z - points[j].z) < sq(clearance)) {
          return volcanoRoad(data, s, rim, false)
        }
      }
    }
  }
  return { kind: 'volcano', closed: false, width: ROAD_WIDTH, points, fords: [] }
}

/** Radius of the foot ring road in the direction of unit vector (ux, uz). */
function footRadius(data: TerrainData, ux: number, uz: number): number {
  const v = data.layout.volcano
  let g = ux * v.gentleX + uz * v.gentleZ
  g = g > 0 ? g * g : 0
  return v.radius * (1 + v.gentleStretch * g) * (FOOT_RING + 0.12 * perlin(ux * 2.3, uz * 2.3, data.seed)) + 14
}

/** A closed road round the foot of the volcano, joining every approach. */
function footRoad(data: TerrainData, s: HeightSampler): Road {
  const v = data.layout.volcano
  // 256 points by rotating a vector with exact literal cos and sin, so no Math.cos.
  const C = 0.9996988186962042
  const S = 0.02454122852291229
  let ux = 1
  let uz = 0
  const points: RoadPoint[] = []
  for (let i = 0; i < 256; i++) {
    const R = footRadius(data, ux, uz)
    const x = v.x + ux * R
    const z = v.z + uz * R
    points.push({ x, y: s.heightAt(x, z), z })
    const nx = ux * C - uz * S
    uz = ux * S + uz * C
    ux = nx
  }
  profile(points, true)
  return { kind: 'plain', closed: true, width: ROAD_WIDTH, points, fords: [] }
}

/** A road from each outer overlook to the foot ring. */
function approachRoads(data: TerrainData, s: HeightSampler, foot: Road): Road[] {
  const L = data.layout
  const roads: Road[] = []
  for (let i = 1; i < L.routeAnchors.length; i++) {
    const p = L.routeAnchors[i]
    const pz = p.z - L.volcano.z
    const padR = Math.sqrt(p.x * p.x + pz * pz)
    const points: RoadPoint[] = []
    // `a` is the distance inward from the pad centre. The centreline follows the same
    // meander the shape pass keeps clear of mountains.
    for (let a = SPAWN_FLAT_RADIUS - 15; a < padR; a += STEP) {
      const off = approachMeander(a, L.seeds.approach + 31 * i)
      const x = p.dirX * (padR - a) - p.dirZ * off
      const localZ = p.dirZ * (padR - a) + p.dirX * off
      const z = L.volcano.z + localZ
      const r = Math.sqrt(x * x + localZ * localZ)
      if (r <= footRadius(data, x / r, localZ / r)) break
      points.push({ x, y: s.heightAt(x, z), z })
    }
    if (points.length < 8) continue
    smoothPlan(points, s, false, 2)
    const end = points[points.length - 1]
    let best = Infinity
    let endY = end.y
    for (const q of foot.points) {
      const d = sq(q.x - end.x) + sq(q.z - end.z)
      if (d < best) { best = d; endY = q.y }
    }
    profile(points, false, SPAWN_LEVEL, endY)
    roads.push({ kind: 'plain', closed: false, width: ROAD_WIDTH, points, fords: [] })
  }
  return roads
}

const ROAD_BOX_CHUNK = 16

interface RoadBox {
  road: Road
  minX: number
  maxX: number
  minZ: number
  maxZ: number
  segCount: number
  chunks: Float64Array
  segs: Float64Array
  segLen2: Float64Array
}

function makeRoadBox(road: Road): RoadBox {
  const pts = road.points
  const ptsLen = pts.length
  const segCount = Math.max(0, road.closed ? ptsLen : ptsLen - 1)
  const segs = new Float64Array(segCount * 8)
  const segLen2 = new Float64Array(segCount)
  const chunkCount = Math.ceil(segCount / ROAD_BOX_CHUNK)
  const chunks = new Float64Array(chunkCount * 4)
  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let s = 0; s < segCount; s++) {
    const a = pts[s]
    const b = pts[s + 1 < ptsLen ? s + 1 : 0]
    const ax = a.x, az = a.z, bx = b.x, bz = b.z
    const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx
    const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz
    if (sMinX < minX) minX = sMinX
    if (sMaxX > maxX) maxX = sMaxX
    if (sMinZ < minZ) minZ = sMinZ
    if (sMaxZ > maxZ) maxZ = sMaxZ
    const dx = bx - ax, dz = bz - az
    const o = s << 3
    segs[o] = sMinX
    segs[o + 1] = sMaxX
    segs[o + 2] = sMinZ
    segs[o + 3] = sMaxZ
    segs[o + 4] = ax
    segs[o + 5] = az
    segs[o + 6] = dx
    segs[o + 7] = dz
    segLen2[s] = dx * dx + dz * dz
  }
  for (let c = 0; c < chunkCount; c++) {
    const start = c * ROAD_BOX_CHUNK
    const end = start + ROAD_BOX_CHUNK < segCount ? start + ROAD_BOX_CHUNK : segCount
    let cMinX = Infinity, cMaxX = -Infinity, cMinZ = Infinity, cMaxZ = -Infinity
    for (let s = start; s < end; s++) {
      const o = s << 3
      if (segs[o] < cMinX) cMinX = segs[o]
      if (segs[o + 1] > cMaxX) cMaxX = segs[o + 1]
      if (segs[o + 2] < cMinZ) cMinZ = segs[o + 2]
      if (segs[o + 3] > cMaxZ) cMaxZ = segs[o + 3]
    }
    const co = c << 2
    chunks[co] = cMinX
    chunks[co + 1] = cMaxX
    chunks[co + 2] = cMinZ
    chunks[co + 3] = cMaxZ
  }
  return { road, minX, maxX, minZ, maxZ, segCount, chunks, segs, segLen2 }
}

function pointNearBox(b: RoadBox, x: number, z: number, dist: number, pad: number, r2: number): boolean {
  if (x < b.minX - dist || x > b.maxX + dist || z < b.minZ - dist || z > b.maxZ + dist) return false
  const chunks = b.chunks, segs = b.segs, segLen2 = b.segLen2, segCount = b.segCount
  const chunkCount = chunks.length >> 2
  for (let c = 0; c < chunkCount; c++) {
    const co = c << 2
    if (x < chunks[co] - pad || x > chunks[co + 1] + pad || z < chunks[co + 2] - pad || z > chunks[co + 3] + pad) continue
    const start = c << 4
    const end = start + ROAD_BOX_CHUNK < segCount ? start + ROAD_BOX_CHUNK : segCount
    for (let s = start; s < end; s++) {
      const o = s << 3
      if (x < segs[o] - pad || x > segs[o + 1] + pad || z < segs[o + 2] - pad || z > segs[o + 3] + pad) continue
      const ax = segs[o + 4], az = segs[o + 5], dx = segs[o + 6], dz = segs[o + 7]
      const len2 = segLen2[s]
      let t = len2 > 0 ? ((x - ax) * dx + (z - az) * dz) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const px = ax + dx * t - x
      const pz = az + dz * t - z
      const d2 = px * px + pz * pz
      if (d2 <= r2 && Math.sqrt(d2) < dist) return true
    }
  }
  return false
}

function pointNearBoxes(boxes: readonly RoadBox[], x: number, z: number, dist: number, ignoreA?: Road, ignoreB?: Road): boolean {
  if (!(dist > 0) || boxes.length === 0) return false
  const pad = dist + 1e-6
  const r2 = dist * dist * (1 + 1e-12)
  for (let bi = 0; bi < boxes.length; bi++) {
    const b = boxes[bi]
    if (b.road === ignoreA || b.road === ignoreB) continue
    if (pointNearBox(b, x, z, dist, pad, r2)) return true
  }
  return false
}

function writeTurn(outX: Float64Array, outZ: Float64Array, idx: number, ux: number, uz: number, c: number, s: number): void {
  const nx = ux * c - uz * s
  const nz = ux * s + uz * c
  const inv = 1 / Math.sqrt(sq(nx) + sq(nz))
  outX[idx] = nx * inv
  outZ[idx] = nz * inv
}

function rayDist2D(px: number, pz: number, dx: number, dz: number): number {
  const t = px * dx + pz * dz
  const proj = t > 0 ? t : 0
  return Math.sqrt(sq(px - dx * proj) + sq(pz - dz * proj))
}

function rayWithin2D(px: number, pz: number, dx: number, dz: number, dist: number): boolean {
  const t = px * dx + pz * dz
  const proj = t > 0 ? t : 0
  const d2 = sq(px - dx * proj) + sq(pz - dz * proj)
  return d2 <= dist * dist * (1 + 1e-12) && Math.sqrt(d2) < dist
}

/**
 * Deterministic procedural highland and canyon connector roads (`kind: 'hill'`).
 * Threads scenic outer mountain passes, mesa benches, canyon corridors, and Peak flanks
 * between adjacent spawn corridors while keeping the central foot/caldera, spawn pads,
 * tile seams, and river spillway clear. Uses integer/IEEE arithmetic only.
 */
function hillRoads(data: TerrainData, s: HeightSampler, foot: Road, approaches: readonly Road[], main: Road, extraAvoid: readonly Road[] = []): Road[] {
  const sset = data.settings
  if (sset.hillRoads <= 0) return []
  const L = data.layout
  const v = L.volcano
  const half = data.size / 2
  const dry = sset.dry > 0

  // Build radial trunk slices ordered by spawn pad index 0..7 (pad 0 is main's outer plain stretch).
  const trunks: (readonly RoadPoint[] | null)[] = new Array(L.routeAnchors.length).fill(null)
  const mainTrunk: RoadPoint[] = []
  for (const p of main.points) {
    const rx = p.x - v.x
    const rz = p.z - v.z
    const r = Math.sqrt(sq(rx) + sq(rz))
    if (r <= footRadius(data, rx / (r || 1), rz / (r || 1)) + 6) break
    mainTrunk.push(p)
  }
  if (mainTrunk.length >= 14) trunks[0] = mainTrunk
  for (let i = 1; i < L.routeAnchors.length; i++) {
    const pad = L.routeAnchors[i]
    let bestD = Infinity
    let match: Road | null = null
    for (const r of approaches) {
      const p0 = r.points[0]
      const d = sq(p0.x - pad.x) + sq(p0.z - pad.z)
      if (d < bestD) { bestD = d; match = r }
    }
    if (match && bestD < sq(SPAWN_FLAT_RADIUS + 20) && match.points.length >= 14) trunks[i] = match.points
  }

  const footBox = makeRoadBox(foot)
  const allBoxes: RoadBox[] = [makeRoadBox(main), footBox, ...approaches.map(makeRoadBox), ...extraAvoid.map(makeRoadBox)]

  const clearOfSpawns = (x: number, z: number, padClear: number): boolean => {
    const lim2 = sq(SPAWN_BLEND_RADIUS + padClear)
    for (const sp of L.routeAnchors) {
      if (sq(x - sp.x) + sq(z - sp.z) < lim2) return false
    }
    return true
  }

  const pickAnchors = (pts: readonly RoadPoint[] | null, sectorAngleBias: { ux: number; uz: number }): { pt: RoadPoint; roadRef: Road }[] => {
    const picks: { pt: RoadPoint; roadRef: Road }[] = []
    if (pts) {
      const owner = pts === mainTrunk ? main : approaches.find((r) => r.points === pts) ?? main
      for (const frac of [0.68, 0.50, 0.36, 0.80]) {
        const idx = Math.max(4, Math.min(pts.length - 5, Math.floor(pts.length * frac)))
        const pt = pts[idx]
        if (Math.abs(pt.x) > half - 54 || Math.abs(pt.z) > half - 54) continue
        const rx = pt.x - v.x
        const rz = pt.z - v.z
        const r = Math.sqrt(sq(rx) + sq(rz))
        if (r < footRadius(data, rx / (r || 1), rz / (r || 1)) + 26) continue
        if (!clearOfSpawns(pt.x, pt.z, 10)) continue
        if (!dry && pt.y < 4.0) continue
        if (picks.every((o) => sq(o.pt.x - pt.x) + sq(o.pt.z - pt.z) > sq(28))) {
          picks.push({ pt, roadRef: owner })
        }
      }
    }
    // Fallback anchor on the foot ring just inside the sector when radial trunks are short (e.g. gentle flanks).
    if (picks.length < 2) {
      let bestDot = -Infinity
      let bestPt: RoadPoint | null = null
      for (const p of foot.points) {
        if (Math.abs(p.x) > half - 58 || Math.abs(p.z) > half - 58) continue
        if (!clearOfSpawns(p.x, p.z, 14)) continue
        if (!dry && p.y < 4.0) continue
        const [ux, uz] = normalize2(p.x - v.x, p.z - v.z)
        const d = ux * sectorAngleBias.ux + uz * sectorAngleBias.uz
        if (d > bestDot) { bestDot = d; bestPt = p }
      }
      if (bestPt && picks.every((o) => sq(o.pt.x - bestPt!.x) + sq(o.pt.z - bestPt!.z) > sq(28))) {
        picks.push({ pt: bestPt, roadRef: foot })
      }
    }
    return picks
  }

  const dirX = new Float64Array(11)
  const dirZ = new Float64Array(11)
  const [gentleC, gentleS] = TURN_GENTLE
  const [hairpinC, hairpinS] = TURN_HAIRPIN
  // Upper bound on footRadius() since |perlin()| <= 1 and gentleStretch >= 0: lets outer-hill probes skip perlin().
  const maxFootR = v.radius * (1 + v.gentleStretch) * (FOOT_RING + 0.12) + 14
  const stepBoxes: RoadBox[] = []
  const stepBoxDist = 40 + STEP + 0.01
  const stepBoxPad = stepBoxDist + 1e-6
  const stepBoxR2 = stepBoxDist * stepBoxDist * (1 + 1e-12)
  const spawnBroadR2 = sq(SPAWN_BLEND_RADIUS + 42)
  const footBroadR2 = sq(maxFootR + 41 + STEP)
  const footHairpinBroadR2 = sq(maxFootR + 21 + STEP)

  const traceRoute = (
    anchorA: { pt: RoadPoint; roadRef: Road },
    anchorB: { pt: RoadPoint; roadRef: Road },
    waypoint: { x: number; z: number },
  ): Road | null => {
    const start = anchorA.pt
    const goal = anchorB.pt
    const points: RoadPoint[] = [{ x: start.x, y: start.y, z: start.z }]
    let selfMinX = Infinity, selfMaxX = -Infinity, selfMinZ = Infinity, selfMaxZ = -Infinity
    let [hx, hz] = normalize2(waypoint.x - start.x, waypoint.z - start.z)
    let px = start.x
    let pz = start.z
    let curY = start.y
    let gCur = s.heightAt(px, pz)
    let phase: 0 | 1 = 0
    let divSteps = 0

    for (let step = 0; step < 260; step++) {
      if (points.length > 16) {
        const ep = points[points.length - 17]
        if (ep.x < selfMinX) selfMinX = ep.x
        if (ep.x > selfMaxX) selfMaxX = ep.x
        if (ep.z < selfMinZ) selfMinZ = ep.z
        if (ep.z > selfMaxZ) selfMaxZ = ep.z
      }
      const tx = phase === 0 ? waypoint.x : goal.x
      const tz = phase === 0 ? waypoint.z : goal.z
      const toX = tx - px
      const toZ = tz - pz
      const distTarget = Math.sqrt(sq(toX) + sq(toZ))

      if (phase === 0 && distTarget < 34) {
        phase = 1
        continue
      }
      if (phase === 1 && distTarget < 24) {
        points.push({ x: goal.x, y: goal.y, z: goal.z })
        break
      }

      const gx = distTarget > 1e-9 ? toX / distTarget : 1
      const gz = distTarget > 1e-9 ? toZ / distTarget : 0
      dirX[0] = gx; dirZ[0] = gz
      writeTurn(dirX, dirZ, 1, gx, gz, C24, S24)
      writeTurn(dirX, dirZ, 2, gx, gz, C24, -S24)
      writeTurn(dirX, dirZ, 3, gx, gz, C48, S48)
      writeTurn(dirX, dirZ, 4, gx, gz, C48, -S48)
      writeTurn(dirX, dirZ, 5, gx, gz, C72, S72)
      writeTurn(dirX, dirZ, 6, gx, gz, C72, -S72)
      writeTurn(dirX, dirZ, 7, gx, gz, C96, S96)
      writeTurn(dirX, dirZ, 8, gx, gz, C96, -S96)
      writeTurn(dirX, dirZ, 9, gx, gz, C120, S120)
      writeTurn(dirX, dirZ, 10, gx, gz, C120, -S120)
      const valley = perlin(px / 170, pz / 170, data.seed)
      const useHairpin = distTarget < 72 && phase === 1
      const tc = useHairpin ? hairpinC : gentleC
      const ts = useHairpin ? hairpinS : gentleS

      // Pre-filter step-local road boxes, spawn proximity, foot-ring proximity, and self-crossing
      // once per step instead of repeating across up to 22 direction probes (#151).
      stepBoxes.length = 0
      for (let bi = 0; bi < allBoxes.length; bi++) {
        const b = allBoxes[bi]
        if (pointNearBox(b, px, pz, stepBoxDist, stepBoxPad, stepBoxR2)) stepBoxes.push(b)
      }
      let stepNearSpawn = false
      for (let si = 0; si < L.routeAnchors.length; si++) {
        const sp = L.routeAnchors[si]
        if (sq(px - sp.x) + sq(pz - sp.z) < spawnBroadR2) { stepNearSpawn = true; break }
      }
      const pDistVolcSq = sq(px - v.x) + sq(pz - v.z)
      const stepCheckFoot = pDistVolcSq < footBroadR2
      const stepCheckFootHairpin = pDistVolcSq < footHairpinBroadR2
      const stepCheckSelf = points.length > 16 && px >= selfMinX - 48 && px <= selfMaxX + 48 && pz >= selfMinZ - 48 && pz <= selfMaxZ + 48

      let bestScore = -Infinity
      let bestHx = 0
      let bestHz = 0
      let bestNx = 0
      let bestNz = 0

      // Directions with dot < tc clamp onto the exact same left or right turn heading (nhx, nhz).
      // Because dirX/dirZ are ordered by decreasing goalAlign, the first clamped candidate on each
      // side dominates all later clamped candidates on that side (exact feasibility & score tie check).
      let leftState = 0 // 0 untried, -1 infeasible, 1 feasible
      let rightState = 0
      let leftBestAlign = -Infinity
      let rightBestAlign = -Infinity

      for (let di = 0; di < 11; di++) {
        const cdx = dirX[di]
        const cdz = dirZ[di]
        let nhx = cdx
        let nhz = cdz
        let clampedSide = 0
        const dot = hx * cdx + hz * cdz
        if (dot < tc) {
          const cross = hx * cdz - hz * cdx
          if (cross >= 0) {
            if (leftState === -1) continue
            if (leftState === 1 && cdx * gx + cdz * gz <= leftBestAlign) continue
            clampedSide = 1
          } else {
            if (rightState === -1) continue
            if (rightState === 1 && cdx * gx + cdz * gz <= rightBestAlign) continue
            clampedSide = -1
          }
          const rotS = cross >= 0 ? ts : -ts
          const rx = hx * tc - hz * rotS
          const rz = hx * rotS + hz * tc
          const inv = 1 / Math.sqrt(rx * rx + rz * rz)
          nhx = rx * inv
          nhz = rz * inv
        }
        const nx = px + nhx * STEP
        const nz = pz + nhz * STEP
        const lx = px + nhx * 20
        const lz = pz + nhz * 20
        const fx = px + nhx * 44
        const fz = pz + nhz * 44

        if (Math.abs(nx) > half - 46 || Math.abs(nz) > half - 46 || Math.abs(lx) > half - 42 || Math.abs(lz) > half - 42) {
          if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
          continue
        }

        const dASq = sq(nx - start.x) + sq(nz - start.z)
        const dBSq = sq(nx - goal.x) + sq(nz - goal.z)
        const nearEnd = dASq <= 52 * 52 || dBSq <= 56 * 56
        if ((stepNearSpawn && !clearOfSpawns(nx, nz, nearEnd ? 8 : 18)) || (!dry && L.spillway && rayWithin2D(nx - v.x, nz - v.z, L.spillway.dirX, L.spillway.dirZ, 48))) {
          if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
          continue
        }

        // Avoid crossing earlier segments of this same route before costlier noise/polyline checks.
        let selfClose = false
        if (stepCheckSelf) {
          for (let j = 0; j < points.length - 16; j++) {
            if (sq(nx - points[j].x) + sq(nz - points[j].z) < 1936) { selfClose = true; break }
          }
        }
        if (selfClose) {
          if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
          continue
        }

        let fR = 0
        let needFootPen = false
        if (stepCheckFoot) {
          const nrSq = sq(nx - v.x) + sq(nz - v.z)
          if (nrSq < sq(maxFootR + 41)) {
            const nr = Math.sqrt(nrSq)
            fR = footRadius(data, (nx - v.x) / (nr || 1), (nz - v.z) / (nr || 1))
            if (nr < fR + (nearEnd ? -2 : 20)) {
              if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
              continue
            }
            needFootPen = true
          }
        }

        const nh = s.heightAt(nx, nz)
        const lh = s.heightAt(lx, lz)
        if (!dry && (nh < 2.6 || lh < 2.6)) {
          if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
          continue
        }

        if (stepBoxes.length > 0) {
          const skipA = dASq <= 52 * 52 ? anchorA.roadRef : dBSq <= 58 * 58 ? anchorB.roadRef : undefined
          const skipB = nearEnd ? foot : undefined
          if (pointNearBoxes(stepBoxes, nx, nz, 40, skipA, skipB)) {
            if (clampedSide === 1) leftState = -1; else if (clampedSide === -1) rightState = -1
            continue
          }
        }

        const fh = Math.abs(fx) <= half - 20 && Math.abs(fz) <= half - 20 ? s.heightAt(fx, fz) : lh

        const dh1 = Math.abs(lh - curY)
        const dh2 = Math.abs(fh - curY)
        const excess1 = dh1 > 20 * TRACE_HILL_GRADE ? dh1 - 20 * TRACE_HILL_GRADE : 0
        const excess2 = dh2 > 44 * TRACE_HILL_GRADE ? dh2 - 44 * TRACE_HILL_GRADE : 0
        const wallPen = (dh1 > 24 ? 140 + (dh1 - 24) * 5 : 0) + (dh2 > 34 ? 80 + (dh2 - 34) * 3 : 0)
        const stepSteep = Math.abs(gCur - nh) > 4 ? 30 : 0
        const spawnPen = stepNearSpawn && !clearOfSpawns(lx, lz, 22) ? 14 : 0
        const footPen = needFootPen && sq(lx - v.x) + sq(lz - v.z) < sq(fR + 24) ? 14 : 0
        const goalAlign = cdx * gx + cdz * gz
        const smoothAlign = nhx * hx + nhz * hz
        const elevBonus = Math.min(70, Math.max(0, lh - SPAWN_LEVEL)) * valley * 0.2
        const score = goalAlign * 10 + smoothAlign * 3.5 + elevBonus - excess1 * 2.2 - excess2 * 1.4 - wallPen - stepSteep - spawnPen - footPen
        if (clampedSide === 1) { leftState = 1; leftBestAlign = goalAlign }
        else if (clampedSide === -1) { rightState = 1; rightBestAlign = goalAlign }
        if (score > bestScore) {
          bestScore = score
          bestHx = nhx
          bestHz = nhz
          bestNx = nx
          bestNz = nz
        }
      }

      // If straight TURN_GENTLE got wedged against a sheer cliff/road, try TURN_HAIRPIN around the bend.
      if (bestScore === -Infinity || bestScore < -40) {
        let hLeftState = 0
        let hRightState = 0
        let hLeftBestAlign = -Infinity
        let hRightBestAlign = -Infinity
        for (let di = 0; di < 11; di++) {
          const cdx = dirX[di]
          const cdz = dirZ[di]
          let nhx = cdx
          let nhz = cdz
          let clampedSide = 0
          const dot = hx * cdx + hz * cdz
          if (dot < hairpinC) {
            const cross = hx * cdz - hz * cdx
            if (cross >= 0) {
              if (hLeftState === -1) continue
              if (hLeftState === 1 && cdx * gx + cdz * gz <= hLeftBestAlign) continue
              clampedSide = 1
            } else {
              if (hRightState === -1) continue
              if (hRightState === 1 && cdx * gx + cdz * gz <= hRightBestAlign) continue
              clampedSide = -1
            }
            const rotS = cross >= 0 ? hairpinS : -hairpinS
            const rx = hx * hairpinC - hz * rotS
            const rz = hx * rotS + hz * hairpinC
            const inv = 1 / Math.sqrt(rx * rx + rz * rz)
            nhx = rx * inv
            nhz = rz * inv
          }
          const nx = px + nhx * STEP
          const nz = pz + nhz * STEP
          const lx = px + nhx * 20
          const lz = pz + nhz * 20
          if (Math.abs(nx) > half - 46 || Math.abs(nz) > half - 46 || Math.abs(lx) > half - 42 || Math.abs(lz) > half - 42) {
            if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
            continue
          }
          const dASq = sq(nx - start.x) + sq(nz - start.z)
          const dBSq = sq(nx - goal.x) + sq(nz - goal.z)
          const nearEnd = dASq <= 52 * 52 || dBSq <= 56 * 56
          if ((stepNearSpawn && !clearOfSpawns(nx, nz, nearEnd ? 8 : 18)) || (!dry && L.spillway && rayWithin2D(nx - v.x, nz - v.z, L.spillway.dirX, L.spillway.dirZ, 48))) {
            if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
            continue
          }
          let selfClose = false
          if (stepCheckSelf) {
            for (let j = 0; j < points.length - 16; j++) {
              if (sq(nx - points[j].x) + sq(nz - points[j].z) < 1936) { selfClose = true; break }
            }
          }
          if (selfClose) {
            if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
            continue
          }
          if (stepCheckFootHairpin) {
            const nrSq = sq(nx - v.x) + sq(nz - v.z)
            if (nrSq < sq(maxFootR + 21)) {
              const nr = Math.sqrt(nrSq)
              const fR = footRadius(data, (nx - v.x) / (nr || 1), (nz - v.z) / (nr || 1))
              if (nr < fR + (nearEnd ? -2 : 20)) {
                if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
                continue
              }
            }
          }
          const nh = s.heightAt(nx, nz)
          const lh = s.heightAt(lx, lz)
          if (!dry && (nh < 2.6 || lh < 2.6)) {
            if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
            continue
          }
          if (stepBoxes.length > 0) {
            const skipA = dASq <= 52 * 52 ? anchorA.roadRef : dBSq <= 58 * 58 ? anchorB.roadRef : undefined
            const skipB = nearEnd ? foot : undefined
            if (pointNearBoxes(stepBoxes, nx, nz, 40, skipA, skipB)) {
              if (clampedSide === 1) hLeftState = -1; else if (clampedSide === -1) hRightState = -1
              continue
            }
          }
          const dh1 = Math.abs(lh - curY)
          const wallPen = dh1 > 24 ? 140 + (dh1 - 24) * 5 : 0
          const goalAlign = cdx * gx + cdz * gz
          const score = goalAlign * 8 + (nhx * hx + nhz * hz) * 2 - wallPen - 8
          if (clampedSide === 1) { hLeftState = 1; hLeftBestAlign = goalAlign }
          else if (clampedSide === -1) { hRightState = 1; hRightBestAlign = goalAlign }
          if (score > bestScore) {
            bestScore = score
            bestHx = nhx
            bestHz = nhz
            bestNx = nx
            bestNz = nz
          }
        }
      }

      if (bestScore === -Infinity) return null
      hx = bestHx
      hz = bestHz
      px = bestNx
      pz = bestNz
      const gHere = s.heightAt(px, pz)
      gCur = gHere
      const stepLim = 0.17 * STEP
      const diff = gHere - curY
      curY += diff > stepLim ? stepLim : diff < -stepLim ? -stepLim : diff
      if (Math.abs(curY - gHere) > 32) {
        divSteps++
        if (divSteps > 6) return null
      } else {
        divSteps = 0
      }
      points.push({ x: px, y: gHere, z: pz })
    }

    if (phase === 0) return null
    const end = points[points.length - 1]
    if (sq(end.x - goal.x) + sq(end.z - goal.z) > sq(8)) return null
    if (points.length < 28 || points.length > 320) return null

    smoothPlan(points, s, false, 2)
    profile(points, false, start.y, goal.y)

    // Strict geometric & collider-safety validation before accepting.
    for (let i = 0; i < points.length; i++) {
      const p = points[i]
      if (Math.abs(p.x) > half - 44 || Math.abs(p.z) > half - 44) return null
      if (!clearOfSpawns(p.x, p.z, 10)) return null
      if (!dry && p.y < 2.2) return null
      if (!dry && L.spillway && rayDist2D(p.x - v.x, p.z - v.z, L.spillway.dirX, L.spillway.dirZ) < 44) return null
      if (i > 0) {
        const q = points[i - 1]
        const ds = Math.sqrt(sq(p.x - q.x) + sq(p.z - q.z))
        if (ds < 1e-4) return null
        if (Math.abs(p.y - q.y) > (MAX_GRADE + 1e-4) * ds) return null
      }
      if (i >= 8 && i <= points.length - 9) {
        if (Math.abs(p.y - s.heightAt(p.x, p.z)) > 30) return null
        if (!clearOfSpawns(p.x, p.z, 20)) return null
        const dA = Math.sqrt(sq(p.x - start.x) + sq(p.z - start.z))
        const dB = Math.sqrt(sq(p.x - goal.x) + sq(p.z - goal.z))
        if (dA > 48 && dB > 56 && pointNearBoxes(allBoxes, p.x, p.z, 36)) return null
        for (let j = 0; j < i - 16; j++) {
          if (sq(p.x - points[j].x) + sq(p.z - points[j].z) < sq(42)) return null
        }
      }
    }
    return { kind: 'hill', closed: false, width: ROAD_WIDTH, points, fords: [] }
  }

  // Evaluate candidate routes per sector (k, k+1) and pick highest-scoring drivable scenic routes.
  interface SectorCandidate {
    sector: number
    road: Road
    score: number
  }
  const candidates: SectorCandidate[] = []
  const seed = subSeed(data.seed, 67)
  const radFracs = [0.06, 0.20, 0.36, 0.54, 0.72, 0.90] as const
  const angFracs = [0.20, 0.35, 0.50, 0.65, 0.80] as const
  const nSpawns = L.routeAnchors.length

  for (let sector = 0; sector < nSpawns; sector++) {
    const nextSector = (sector + 1) % nSpawns
    const trunkA = trunks[sector]
    const trunkB = trunks[nextSector]

    const padA = L.routeAnchors[sector]
    const padB = L.routeAnchors[nextSector]
    const [bx, bz] = normalize2(padA.dirX + padB.dirX, padA.dirZ + padB.dirZ)
    if (!dry && L.spillway && bx * L.spillway.dirX + bz * L.spillway.dirZ > 0.88) continue

    const localFootR = footRadius(data, bx, bz)
    const rMin = localFootR + 36
    const rMax = Math.min(half - 64, Math.max(L.spawnRadius * 1.08, L.islandRadius * 0.94))
    if (rMax <= rMin + 40) continue

    const waypoints: { x: number; z: number; score: number }[] = []
    const scoreWaypoint = (wx: number, wz: number, bias: number) => {
      if (Math.abs(wx) > half - 54 || Math.abs(wz) > half - 54) return
      const r = Math.sqrt(sq(wx - v.x) + sq(wz - v.z))
      if (r < footRadius(data, (wx - v.x) / (r || 1), (wz - v.z) / (r || 1)) + 30) return
      if (!clearOfSpawns(wx, wz, 20)) return
      if (!dry && L.spillway && rayDist2D(wx - v.x, wz - v.z, L.spillway.dirX, L.spillway.dirZ) < 52) return
      if (pointNearBoxes(allBoxes, wx, wz, 42)) return
      const h = s.heightAt(wx, wz)
      if (!dry && h < 4.0) return
      const lift = h - SPAWN_LEVEL
      if (lift > 115) return
      const nHeights = [
        s.heightAt(wx + 28, wz), s.heightAt(wx - 28, wz),
        s.heightAt(wx, wz + 28), s.heightAt(wx, wz - 28),
      ]
      let gentleNeighbors = 0
      let maxWall = 0
      for (const nh of nHeights) {
        if (Math.abs(nh - h) <= 20) gentleNeighbors++
        if (nh - h > maxWall) maxWall = nh - h
      }
      if (gentleNeighbors < 2) return
      // Favor climbable hills and canyon benches framed by taller flanking cliffs.
      const liftBand = lift > 0 ? (lift < 55 ? lift * 1.3 : 71.5 + (lift - 55) * 0.35) : 0
      const hillScore = liftBand + (maxWall < 48 ? maxWall : 48) * 0.85 + bias
      waypoints.push({ x: wx, z: wz, score: hillScore })
    }

    for (let ai = 0; ai < angFracs.length; ai++) {
      const af = angFracs[ai]
      const [ux, uz] = normalize2(padA.dirX * (1 - af) + padB.dirX * af, padA.dirZ * (1 - af) + padB.dirZ * af)
      for (let ri = 0; ri < radFracs.length; ri++) {
        const rad = rMin + (rMax - rMin) * radFracs[ri]
        const j = ((hash2(sector * 31 + ai, ri, seed) >>> 0) / 4294967296 - 0.5) * 2
        scoreWaypoint(v.x + ux * rad, v.z + uz * rad, 2 + j)
      }
    }

    // Also probe scenic flanks around any extra Peak standing inside this sector.
    for (const pk of L.peaks) {
      const [pux, puz] = normalize2(pk.x - v.x, pk.z - v.z)
      if (pux * bx + puz * bz < 0.82) continue
      const flank = pk.radius * 0.82
      for (const [ox, oz] of [[flank, 0], [-flank, 0], [0, flank], [0, -flank]] as const) {
        scoreWaypoint(pk.x + ox, pk.z + oz, 14)
      }
    }

    waypoints.sort((a, b) => b.score - a.score)
    const pickedWps: typeof waypoints = []
    for (const wp of waypoints) {
      if (pickedWps.every((o) => sq(o.x - wp.x) + sq(o.z - wp.z) > sq(72))) {
        pickedWps.push(wp)
        if (pickedWps.length >= 4) break
      }
    }
    // Include one gentler low-cliff canyon pass in case higher ridges sit behind sheer mesa walls.
    if (waypoints.length > 0 && pickedWps.length < 6) {
      const sortedLow = [...waypoints].sort((a, b) => Math.abs(s.heightAt(a.x, a.z) - 28) - Math.abs(s.heightAt(b.x, b.z) - 28))
      for (const lowWp of sortedLow) {
        if (pickedWps.every((o) => sq(o.x - lowWp.x) + sq(o.z - lowWp.z) > sq(68))) {
          pickedWps.push(lowWp)
          if (pickedWps.length >= 6) break
        }
      }
    }
    if (pickedWps.length === 0) continue

    const [aUx, aUz] = normalize2(padA.dirX * 0.72 + bx * 0.28, padA.dirZ * 0.72 + bz * 0.28)
    const [bUx, bUz] = normalize2(padB.dirX * 0.72 + bx * 0.28, padB.dirZ * 0.72 + bz * 0.28)
    const anchorsA = pickAnchors(trunkA, { ux: aUx, uz: aUz })
    const anchorsB = pickAnchors(trunkB, { ux: bUx, uz: bUz })
    // Also prepare foot-ring anchors closer to mid-sector in case radial approach links are cliff-blocked.
    const [midAUx, midAUz] = normalize2(padA.dirX * 0.72 + padB.dirX * 0.28, padA.dirZ * 0.72 + padB.dirZ * 0.28)
    const [midBUx, midBUz] = normalize2(padA.dirX * 0.28 + padB.dirX * 0.72, padA.dirZ * 0.28 + padB.dirZ * 0.72)
    const footA = pickAnchors(null, { ux: midAUx, uz: midAUz })
    const footB = pickAnchors(null, { ux: midBUx, uz: midBUz })
    const pairs: [{ pt: RoadPoint; roadRef: Road }, { pt: RoadPoint; roadRef: Road }][] = []
    for (let ai = 0; ai < anchorsA.length && ai < 2; ai++) {
      for (let bi = 0; bi < anchorsB.length && bi < 2; bi++) pairs.push([anchorsA[ai], anchorsB[bi]])
    }
    if (footA[0] && footB[0]) pairs.push([footA[0], footB[0]])

    let bestSector: SectorCandidate | null = null
    for (const wp of pickedWps) {
      for (const [a0, b0] of pairs) {
        if (sq(a0.pt.x - b0.pt.x) + sq(a0.pt.z - b0.pt.z) < sq(90)) continue
        const road = traceRoute(a0, b0, wp)
        if (!road) continue
        let minY = Infinity
        let maxY = -Infinity
        let sumLift = 0
        for (const p of road.points) {
          if (p.y < minY) minY = p.y
          if (p.y > maxY) maxY = p.y
          if (p.y > SPAWN_LEVEL) sumLift += Math.min(80, p.y - SPAWN_LEVEL)
        }
        const reliefSpan = maxY - minY
        const routeScore = reliefSpan * 1.4 + sumLift / road.points.length + wp.score * 0.4 + road.points.length * 0.08
        if (!bestSector || routeScore > bestSector.score) {
          bestSector = { sector, road, score: routeScore }
        }
      }
      if (bestSector) break
    }
    if (bestSector) candidates.push(bestSector)
  }

  candidates.sort((a, b) => b.score - a.score)
  const rugged = Math.min(1, sset.mesaHeight / 200) * 0.55 + Math.min(1, sset.cragDensity / 0.55) * 0.45
  const richLand = dry || sset.landShare >= 0.72
  const rawTarget = Math.round((richLand ? 2.5 + 2.5 * rugged : 2.0 + 2.2 * rugged) * sset.hillRoads)
  const maxByWetness = richLand ? 5 : 4
  const cap = sset.hillRoads > 1 ? Math.min(6, Math.round(maxByWetness * sset.hillRoads)) : maxByWetness
  const targetCount = Math.max(sset.hillRoads >= 0.5 ? 2 : 1, Math.min(cap, rawTarget))

  const accepted: Road[] = []
  const acceptedBoxes: RoadBox[] = []
  for (const cand of candidates) {
    if (accepted.length >= targetCount) break
    // Re-check against already accepted hill roads so neighboring routes never cross too closely.
    let overlaps = false
    const pts = cand.road.points
    for (let i = 8; i < pts.length - 8; i++) {
      if (pointNearBoxes(acceptedBoxes, pts[i].x, pts[i].z, 40)) { overlaps = true; break }
    }
    if (overlaps) continue
    accepted.push(cand.road)
    acceptedBoxes.push(makeRoadBox(cand.road))
  }
  return accepted
}

/** Level the ground under every road and record the distance field for road paint. */
export function flattenRoads(data: TerrainData, roads: readonly Road[]): void {
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const r2 = reach * reach
  const best = data.roadDist
  const target = new Float32Array(best.length)
  const n = data.resolution
  const c = data.cell
  const half = data.size / 2
  const nMax = n - 1
  for (let ri = 0; ri < roads.length; ri++) {
    const road = roads[ri]
    const pts = road.points
    const ptsLen = pts.length
    const segs = road.closed ? ptsLen : ptsLen - 1
    for (let s = 0; s < segs; s++) {
      const a = pts[s]
      const bPt = pts[s + 1 < ptsLen ? s + 1 : 0]
      const ax = a.x, az = a.z, bx = bPt.x, bz = bPt.z
      const ay = a.y, dy = bPt.y - ay
      const minXRaw = Math.floor(((ax < bx ? ax : bx) - reach + half) / c)
      const maxXRaw = Math.ceil(((ax > bx ? ax : bx) + reach + half) / c)
      const minZRaw = Math.floor(((az < bz ? az : bz) - reach + half) / c)
      const maxZRaw = Math.ceil(((az > bz ? az : bz) + reach + half) / c)
      const minX = minXRaw > 0 ? minXRaw : 0
      const maxX = maxXRaw < nMax ? maxXRaw : nMax
      const minZ = minZRaw > 0 ? minZRaw : 0
      const maxZ = maxZRaw < nMax ? maxZRaw : nMax
      const dx = bx - ax, dz = bz - az
      const len2 = dx * dx + dz * dz
      const hasLen = len2 > 0
      for (let iz = minZ; iz <= maxZ; iz++) {
        const z = -half + iz * c
        const zDot = (z - az) * dz
        const izRow = iz * n
        for (let ix = minX; ix <= maxX; ix++) {
          const x = -half + ix * c
          let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const px = ax + dx * t - x
          const pz = az + dz * t - z
          const d2 = px * px + pz * pz
          if (d2 > r2) continue
          const idx = izRow + ix
          const cur = best[idx]
          if (cur < reach && d2 > cur * cur * 1.000001) continue
          const d = Math.sqrt(d2)
          if (d >= cur) continue
          best[idx] = d
          target[idx] = ay + dy * t
        }
      }
    }
  }
  const h = data.heights
  for (let i = 0; i < h.length; i++) {
    const d = best[i]
    if (d >= reach) continue
    const w = d <= ROAD_FLAT_HALF ? 1 : smoothstep(reach, ROAD_FLAT_HALF, d)
    h[i] += (target[i] - h[i]) * w
  }
}

/**
 * Pick one seeded direction round the summit for an overflowing crater river breach, keeping
 * clear of the volcano road's summit junction and the gentle-flank summit sample tested intact.
 */
function chooseSpillway(
  data: TerrainData, main: Road, gapClearance: number,
): { dirX: number; dirZ: number } | null {
  const v = data.layout.volcano
  const ringR = rimRoadRadius(data)
  const footR = v.radius * (1 + v.gentleStretch)
  const mainEnd = main.points[main.points.length - 1]
  const mx = mainEnd.x - v.x
  const mz = mainEnd.z - v.z
  const sxTest = -v.gentleX * ringR
  const szTest = -v.gentleZ * ringR
  const next = rng(subSeed(data.seed, 49))
  const C15 = 0.9659258262890683
  const S15 = 0.25881904510252074
  let [ux, uz] = normalize2(v.gentleZ, -v.gentleX)
  let bestScore = -Infinity
  let bestDir: { dirX: number; dirZ: number } | null = null

  const rayDistSq = (px: number, pz: number, dx: number, dz: number): number => {
    const t = Math.max(0, px * dx + pz * dz)
    return sq(px - dx * t) + sq(pz - dz * t)
  }
  const gap25Sq = sq(gapClearance + 25), gap8Sq = sq(gapClearance + 8)

  for (let i = 0; i < 24; i++) {
    const jitter = next()
    // Keep the summit junction of the volcano road well inside the surviving C-arc.
    if (rayDistSq(mx, mz, ux, uz) >= gap25Sq && rayDistSq(sxTest, szTest, ux, uz) >= gap8Sq) {
      let clearLen = 0
      for (let r = ringR; r <= footR; r += 6) {
        if (withinPolyline(main.points, false, v.x + ux * r, v.z + uz * r, 36)) break
        clearLen = r - ringR
      }
      if (clearLen >= 40) {
        const score = clearLen + jitter * 18
        if (score > bestScore) {
          bestScore = score
          bestDir = { dirX: ux, dirZ: uz }
        }
      }
    }
    const nx = ux * C15 - uz * S15
    uz = ux * S15 + uz * C15
    ux = nx
  }
  return bestDir
}

/**
 * Keep only approach segments that form continuous loops with hill roads (or carry the
 * active Alpine valley arrival pad), trimming any dead-end outer tail past the outermost
 * junction so no road ever terminates at an unused route anchor or box canyon (#1325).
 */
function trimApproachesToNetwork(
  data: TerrainData,
  rawApproaches: readonly Road[],
  hills: readonly Road[],
  foot: Road,
  extraJunctions: readonly RoadPoint[] = [],
): { kept: Map<Road, RoadPoint[]>; removedSegments: RoadPoint[][] } {
  const junctions: RoadPoint[] = [...extraJunctions]
  for (const h of hills) {
    if (h.points.length < 2) continue
    junctions.push(h.points[0], h.points[h.points.length - 1])
  }
  const valleyActive = alpineValleyActive(data)
  const kept = new Map<Road, RoadPoint[]>()
  const removedSegments: RoadPoint[][] = []
  for (const app of rawApproaches) {
    const pts = app.points
    if (pts.length < 2) {
      removedSegments.push(pts)
      continue
    }
    const tolSq = sq(app.width)
    let minIdx = Infinity
    if (valleyActive) {
      let bestPadD = Infinity
      let bestPadIdx = -1
      for (let i = 0; i < pts.length; i++) {
        const d = sq(pts[i].x - ALPINE_VALLEY_START.x) + sq(pts[i].z - ALPINE_VALLEY_START.z)
        if (d < bestPadD) { bestPadD = d; bestPadIdx = i }
      }
      if (bestPadD <= tolSq && bestPadIdx >= 0 && bestPadIdx < minIdx) minIdx = bestPadIdx
    }
    for (const hp of junctions) {
      let bestD = Infinity
      let bestIdx = -1
      for (let i = 0; i < pts.length; i++) {
        const d = sq(pts[i].x - hp.x) + sq(pts[i].z - hp.z)
        if (d < bestD) { bestD = d; bestIdx = i }
      }
      if (bestD <= tolSq && bestIdx >= 0 && bestIdx < minIdx) minIdx = bestIdx
    }
    if (!Number.isFinite(minIdx)) {
      removedSegments.push(pts)
      continue
    }
    const startIdx = Math.min(minIdx, pts.length - 2)
    const trimmed = pts.slice(startIdx)
    // Skip a tiny sliver if the hill junction already sits directly on the foot ring.
    if (trimmed.length <= 2) {
      const p0 = trimmed[0]
      if (withinPolyline(foot.points, foot.closed, p0.x, p0.z, app.width)) {
        removedSegments.push(pts)
        continue
      }
    }
    if (startIdx > 0) removedSegments.push(pts.slice(0, startIdx + 1))
    kept.set(app, trimmed)
  }
  return { kept, removedSegments }
}

/**
 * Close both ends of a spillway-opened C-arc (rim or lava-world foot ring) with smooth
 * scenic turnaround loops strictly on the safe side of the spillway clearance zone (#1325).
 */
function closeArcEndsWithLoops(
  data: TerrainData,
  s: HeightSampler,
  arc: Road,
  vx: number,
  vz: number,
  sx: number,
  sz: number,
  clearance: number,
  loopRadius: number,
  avoidRoads: readonly Road[] = [],
): Road[] {
  const pts = arc.points
  const n = pts.length
  if (arc.closed || n < 12) return []
  const half = data.size / 2
  const dryOrMars = data.settings.dry > 0 || hasMarsOceans(data.settings)
  const loops: Road[] = []
  const avoidBoxes = avoidRoads.map(makeRoadBox)
  const avoidDist = ROAD_FLAT_HALF + ROAD_SHOULDER + 2
  const spaceBases = data.spaceBases ?? []
  const caverns = data.caverns ?? []
  const isVolcanic = data.settings.kind === KIND_VOLCANIC
  const lavaRivers = data.lava.rivers
  const lavaPools = data.lava.pools
  const lavaLake = data.lava.lake
  const strictRiverClear = ROAD_FLAT_HALF + ROAD_SHOULDER + 14.5 // > lava.ts ROAD_CLEARANCE (35.1 m)
  const cell = data.cell
  // 0 = full ROAD_CLEARANCE (strict, always used on volcanic), 1 = shoulder-clear, 2 = carriageway-clear
  // (used only when an existing fording/spillway arc end itself sits near a stream, verified not to bury it).
  type Disc = { x: number; z: number; r: number }
  const clearOfPostLandmarks = (x: number, z: number, riverMode: 0 | 1 | 2, bases: readonly Disc[]): boolean => {
    for (const d of bases) if (sq(wrapDelta(x, d.x, data.size)) + sq(wrapDelta(z, d.z, data.size)) < d.r * d.r) return false
    if (nearCavern(data, x, z, ROAD_FLAT_HALF + 8)) return false
    if (lavaLake && arc.kind !== 'rim') {
      const lakeLim = lavaLake.radius + ROAD_FLAT_HALF + ROAD_SHOULDER + 2
      if (sq(x - lavaLake.x) + sq(z - lavaLake.z) < lakeLim * lakeLim) return false
    }
    for (let i = 0; i < lavaRivers.length; i++) {
      const r = lavaRivers[i]
      const b = r.bounds
      const rClear = isVolcanic || riverMode === 0
        ? strictRiverClear
        : riverMode === 1
          ? ROAD_FLAT_HALF + ROAD_SHOULDER + r.width * 0.5 + 2
          : ROAD_FLAT_HALF + r.width * 0.5 + 3
      if (x >= b.minX - rClear && x <= b.maxX + rClear && z >= b.minZ - rClear && z <= b.maxZ + rClear) {
        if (withinPolyline(r.points, false, x, z, rClear)) return false
      }
      if (r.source) {
        const srcLim = (riverMode === 2 ? ROAD_FLAT_HALF + 3 : ROAD_FLAT_HALF + ROAD_SHOULDER + 1.5) + r.source.radius
        if (sq(x - r.source.x) + sq(z - r.source.z) < srcLim * srcLim) return false
      }
    }
    for (let i = 0; i < lavaPools.length; i++) {
      const p = lavaPools[i]
      const lim = p.radius + (riverMode === 2 ? ROAD_FLAT_HALF + 3 : ROAD_FLAT_HALF + ROAD_SHOULDER + 2)
      if (sq(x - p.x) + sq(z - p.z) < lim * lim) return false
    }
    return true
  }

  const loopBuriesStream = (loopPts: readonly RoadPoint[]): boolean => {
    const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
    for (let i = 0; i < lavaRivers.length; i++) {
      const r = lavaRivers[i]
      const wet = r.width * 0.5
      const checkLim = reach + wet + cell + 1
      for (let j = 0; j < r.points.length; j++) {
        const q = r.points[j]
        let bestD2 = checkLim * checkLim
        let bestY = 0
        for (let k = 0; k < loopPts.length - 1; k++) {
          const a = loopPts[k], b = loopPts[k + 1]
          const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz
          let t = len2 > 0 ? ((q.x - a.x) * dx + (q.z - a.z) * dz) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const d2 = sq(a.x + dx * t - q.x) + sq(a.z + dz * t - q.z)
          if (d2 < bestD2) { bestD2 = d2; bestY = a.y + (b.y - a.y) * t }
        }
        if (bestD2 >= checkLim * checkLim) continue
        const h0 = s.heightAt(q.x, q.z)
        if (h0 >= q.y) continue
        const d = Math.max(0, Math.sqrt(bestD2) - 1)
        const w = smoothstep(reach, ROAD_FLAT_HALF, d)
        if (h0 + (bestY - h0) * w >= q.y - 0.15) return true
      }
    }
    return false
  }

  const buildEndLoop = (isStart: boolean, bases: readonly Disc[]): Road | null => {
    const endIdx = isStart ? 0 : n - 1
    const stepDir = isStart ? 1 : -1
    const p0 = pts[endIdx]
    const signs = arc.kind === 'rim' ? [1] : [1, -1]
    const riverModes: readonly (0 | 1 | 2)[] = isVolcanic ? [0] : [0, 1, 2]
    for (const riverMode of riverModes) {
      const scales = arc.kind === 'rim'
        ? (riverMode === 0 ? [1.0, 0.82] : [1.0, 0.82, 0.65])
        : [1.25, 1.0, 0.85, 0.68, 0.55]
      const spans = arc.kind === 'rim'
        ? (riverMode === 0 ? [loopRadius * 2.5] : [loopRadius * 2.5, loopRadius * 1.8])
        : [loopRadius * 2.5, loopRadius * 1.8, loopRadius * 1.4]
      for (const checkAvoid of [true, false]) {
        const maxCurv = checkAvoid ? 0.12 : 0.145
        for (const targetSpan of spans) {
          let rejoinIdx = endIdx
          let acc = 0
          while (rejoinIdx + stepDir >= 1 && rejoinIdx + stepDir <= n - 2 && acc < targetSpan) {
            const cur = pts[rejoinIdx]
            const nxt = pts[rejoinIdx + stepDir]
            acc += Math.sqrt(sq(nxt.x - cur.x) + sq(nxt.z - cur.z))
            rejoinIdx += stepDir
          }
          if (rejoinIdx === endIdx) continue
          const q = pts[rejoinIdx]
          const [ix, iz] = normalize2(q.x - p0.x, q.z - p0.z)
          // Radial outward vector from volcano centre, orthogonalised to chord I.
          let nx = p0.x - vx
          let nz = p0.z - vz
          const proj = nx * ix + nz * iz
          nx -= proj * ix
          nz -= proj * iz
          ;[nx, nz] = normalize2(nx, nz)
          for (const sign of signs) {
            for (const sc of scales) {
              const bulge = loopRadius * sc
              const c1x = p0.x + sign * nx * bulge + ix * (loopRadius * 0.28)
              const c1z = p0.z + sign * nz * bulge + iz * (loopRadius * 0.28)
              const c2x = q.x + sign * nx * bulge - ix * (loopRadius * 0.28)
              const c2z = q.z + sign * nz * bulge - iz * (loopRadius * 0.28)
              const approxLen =
                Math.sqrt(sq(c1x - p0.x) + sq(c1z - p0.z)) +
                Math.sqrt(sq(c2x - c1x) + sq(c2z - c1z)) +
                Math.sqrt(sq(q.x - c2x) + sq(q.z - c2z))
              const count = Math.max(10, Math.ceil(approxLen / STEP))
              const loopPts: RoadPoint[] = []
              let ok = true
              for (let j = 0; j <= count; j++) {
                const t = j / count
                const u = 1 - t
                const a = u * u * u
                const b = 3 * u * u * t
                const c = 3 * u * t * t
                const d = t * t * t
                const x = j === 0 ? p0.x : j === count ? q.x : a * p0.x + b * c1x + c * c2x + d * q.x
                const z = j === 0 ? p0.z : j === count ? q.z : a * p0.z + b * c1z + c * c2z + d * q.z
                if (j > 0 && j < count) {
                  if (Math.abs(x) > half - 22 || Math.abs(z) > half - 22) { ok = false; break }
                  if (rayDist2D(x - vx, z - vz, sx, sz) < clearance) { ok = false; break }
                  if (!clearOfPostLandmarks(x, z, riverMode, bases)) { ok = false; break }
                  if (checkAvoid && avoidBoxes.length > 0 && pointNearBoxes(avoidBoxes, x, z, avoidDist)) { ok = false; break }
                }
                // On the flat summit rim, interpolate smoothly between the two rim heights so the
                // turnaround loop stays level on the summit shelf without dipping over the outer slope.
                const y = j === 0 ? p0.y
                  : j === count ? q.y
                  : arc.kind === 'rim' ? p0.y + (q.y - p0.y) * t
                  : s.heightAt(x, z)
                if (!dryOrMars && arc.kind !== 'rim' && j > 0 && j < count && y < 2.0) { ok = false; break }
                if (dryOrMars && arc.kind !== 'rim' && j > 0 && j < count && y < -62.0) { ok = false; break }
                loopPts.push({ x, y, z })
              }
              if (!ok) continue
              profile(loopPts, false, p0.y, q.y)
              // Verify pinned junctions held within 0.5 m and vertical curvature stays smooth.
              if (Math.abs(loopPts[0].y - p0.y) > 0.5 || Math.abs(loopPts[loopPts.length - 1].y - q.y) > 0.5) continue
              if (riverMode === 2 && loopBuriesStream(loopPts)) continue
              let smooth = true
              for (let j = 0; j < loopPts.length - 4; j++) {
                const d0 = Math.sqrt(sq(loopPts[j + 2].x - loopPts[j].x) + sq(loopPts[j + 2].z - loopPts[j].z))
                const d1 = Math.sqrt(sq(loopPts[j + 4].x - loopPts[j + 2].x) + sq(loopPts[j + 4].z - loopPts[j + 2].z))
                if (d0 < 1 || d1 < 1) continue
                const g0 = (loopPts[j + 2].y - loopPts[j].y) / d0
                const g1 = (loopPts[j + 4].y - loopPts[j + 2].y) / d1
                if (Math.abs(g1 - g0) > maxCurv) { smooth = false; break }
              }
              if (!smooth) continue
              return { ...(arc.surface && { surface: arc.surface }), kind: arc.kind, closed: false, width: ROAD_WIDTH, points: loopPts, fords: [] }
            }
          }
        }
      }
    }
    return null
  }

  // Clear of the whole circle round a base first. A district's reaches some 400 m, takes in roads that were there before it,
  // and left both ends of one running out into the snow (Glacial 42, 27 December 2026): then clear of the parts themselves.
  const circles = spaceBases.map(sb => ({ x: sb.x, z: sb.z, r: Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + ROAD_FLAT_HALF + ROAD_SHOULDER + 8 }))
  const parts = spaceBases.flatMap(sb => spaceBaseRoadClear(sb, ROAD_FLAT_HALF + ROAD_SHOULDER))
  const endLoopOf = (isStart: boolean) => buildEndLoop(isStart, circles) ?? (parts.length ? buildEndLoop(isStart, parts) : null)
  const startLoop = endLoopOf(true)
  const endLoop = endLoopOf(false)
  if (startLoop) loops.push(startLoop)
  if (endLoop) loops.push(endLoop)
  return loops
}

/** Open the closed rim ring into a single continuous C-arc around the breached spillway ray. */
function openRimSpillway(rimFull: Road, vx: number, vz: number, sx: number, sz: number, gapClearance: number): Road | null {
  const pts = rimFull.points
  const n = pts.length
  const gapSq = gapClearance * gapClearance
  const keep = new Uint8Array(n)
  for (let i = 0; i < n; i++) {
    const p = pts[i]
    const rx = p.x - vx
    const rz = p.z - vz
    const t = Math.max(0, rx * sx + rz * sz)
    keep[i] = sq(rx - sx * t) + sq(rz - sz * t) >= gapSq ? 1 : 0
  }
  let start = -1
  for (let i = 0; i < n; i++) {
    if (keep[i] && !keep[(i - 1 + n) % n]) { start = i; break }
  }
  if (start < 0) return null
  const arc: RoadPoint[] = []
  for (let step = 0; step < n; step++) {
    const idx = (start + step) % n
    if (!keep[idx]) break
    arc.push({ ...pts[idx] })
  }
  if (arc.length < 24) return null
  return { kind: 'rim', closed: false, width: ROAD_WIDTH, points: arc, fords: [] }
}

/** Align the secondary road vertically to the primary road so their crossing sits flush without disturbing the climb. */
function alignCrossing(primary: Road, secondary: Road): void {
  const a = primary.points, b = secondary.points
  let bestD = Infinity, ia = -1, ib = -1
  for (let i = 0; i < a.length; i++) {
    const pa = a[i]
    for (let j = 0; j < b.length; j++) {
      const d = sq(pa.x - b[j].x) + sq(pa.z - b[j].z)
      if (d < bestD) { bestD = d; ia = i; ib = j }
    }
  }
  if (bestD > sq(18) || ia < 0 || ib < 0) return
  const targetY = a[ia].y
  const W = 10
  const pts = secondary.points, n = pts.length
  for (let k = -W; k <= W; k++) {
    let idx = ib + k
    if (secondary.closed) idx = (idx + n) % n
    else if (idx <= 0 || idx >= n - 1) continue
    const t = (W + 1 - (k < 0 ? -k : k)) / (W + 1)
    const w = t * t * t * (t * (t * 6 - 15) + 10)
    pts[idx].y += (targetY - pts[idx].y) * w
  }
  const clampTo = (i: number, j: number) => {
    const lim = MAX_GRADE * Math.sqrt(sq(pts[i].x - pts[j].x) + sq(pts[i].z - pts[j].z))
    if (pts[i].y > pts[j].y + lim) pts[i].y = pts[j].y + lim
    else if (pts[i].y < pts[j].y - lim) pts[i].y = pts[j].y - lim
  }
  if (secondary.closed) {
    const half = Math.ceil(n / 2)
    for (let step = 1; step <= half; step++) {
      clampTo((ib + step) % n, (ib + step - 1) % n)
      clampTo((ib - step + n) % n, (ib - step + 1 + n) % n)
    }
    for (let round = 0; round < 2; round++) {
      for (let i = 0; i < n; i++) clampTo(i, (i - 1 + n) % n)
      for (let i = n - 1; i >= 0; i--) clampTo(i, (i + 1) % n)
    }
  } else {
    for (let i = ib - 1; i >= 1; i--) clampTo(i, i + 1)
    for (let i = ib + 1; i <= n - 2; i++) clampTo(i, i - 1)
    // Preserve pinned endpoints if targetY pulled too far from either end.
    for (let i = 1; i < n - 1; i++) clampTo(i, i - 1)
    for (let i = n - 2; i >= 1; i--) clampTo(i, i + 1)
  }
}

/** A folded climb on the arrival flank. Each reversal is a pair of quarter-circle
 * Beziers. The tread stays wide at the inside of the turn even on small planets. */
function massifRoads(data: TerrainData, s: HeightSampler, style: number): { roads: Road[]; meta: Omit<PendingRoadFinalize, 'preHeights' | 'postHeights'> } {
  const { volcano: v, summitHeight, spawnRadius } = data.layout
  const R = v.radius
  const random = rng(subSeed(data.seed, 318))
  const hand = random() < 0.5 ? 1 : -1
  const shelfSkew = 0.15 + 0.12 * random()
  const footStation = 1.06 * R
  const landing = Math.max(0.25 * R, v.calderaRadius + ROAD_FLAT_HALF + data.cell)
  const rise = summitHeight - SPAWN_LEVEL
  const turns = Math.min(6, Math.max(2, Math.ceil(rise / (MAX_GRADE * R))))
  const stationStep = (footStation - landing) / turns
  const bend = Math.min(0.5 * stationStep, Math.max(17, 0.31 * stationStep))
  // A tall narrow mountain needs a longer traverse to buy the same rise.
  const span = Math.max(style === 3 ? 0.40 : 0.49, rise / (MAX_GRADE * R * 1.75 * turns)) * R
  let points: RoadPoint[] = []
  let u = spawnRadius - (SPAWN_FLAT_RADIUS - 15), w = 0
  const append = (along: number, across: number) => {
    // Wrap the outer ends of each traverse a little around the convex mountainside.
    let station = along - 0.28 * across * across / R
    if (style === 2) {
      // The nearer spur pushes the pass out on one side of the saddle.
      station += shelfSkew * across * smoothstep(1.05 * R, 0.32 * R, along)
    } else if (style === 3) {
      // Follow the edge of the tilted shelf, then duck back in beside the gorge.
      station += 0.13 * R * smoothstep(0, 0.4 * R, across) * smoothstep(footStation, landing, along)
    }
    const x = v.x + v.gentleX * station - hand * v.gentleZ * across
    const z = v.z + v.gentleZ * station + hand * v.gentleX * across
    points.push({ x, z, y: s.heightAt(x, z) })
  }
  append(u, w)
  // Sample cubic spans on the generator's normal road grid. Coordinates are in
  // metres along and across the gentle axis, before the shared projection above.
  function curve(u1: number, w1: number, u2: number, w2: number, endU: number, endW: number) {
    const du1 = u1 - u, dw1 = w1 - w, du2 = u2 - u1, dw2 = w2 - w1, du3 = endU - u2, dw3 = endW - w2
    const length = Math.sqrt(du1 * du1 + dw1 * dw1) + Math.sqrt(du2 * du2 + dw2 * dw2) + Math.sqrt(du3 * du3 + dw3 * dw3)
    const count = Math.max(1, Math.ceil(length / STEP))
    for (let j = 1; j <= count; j++) {
      const t = j / count, q = 1 - t
      const a = q * q * q, b = 3 * q * q * t, c = 3 * q * t * t, d = t * t * t
      append(a * u + b * u1 + c * u2 + d * endU, a * w + b * w1 + c * w2 + d * endW)
    }
    u = endU
    w = endW
  }
  const first = span * (0.85 + random() * 0.12)
  curve(u - (u - footStation) * 0.65, 0, footStation, first * 0.43, footStation, first)
  const k = 0.5522847498307936
  for (let i = 0; i < turns; i++) {
    const dir = i % 2 === 0 ? 1 : -1
    const start = u, edge = w
    const tip = edge + dir * bend
    curve(start, edge + dir * k * bend, start - (1 - k) * bend, tip, start - bend, tip)
    curve(u - k * bend, w, start - 2 * bend, edge + dir * k * bend, start - 2 * bend, edge)
    const next = i === turns - 1 ? 0 : -dir * span * (0.78 + random() * 0.22)
    // Buy elevation on the long traverse as well as the turn. Smooth horizontal
    // tangents at both ends keep the inside tyre on the bench round a hairpin.
    const nextStation = start - stationStep
    curve(u, w + (next - w) * 0.28, nextStation, w + (next - w) * 0.72, nextStation, next)
  }
  profile(points, false, SPAWN_LEVEL, summitHeight)
  const main: Road = { kind: 'volcano', points, width: ROAD_WIDTH, closed: false, fords: [] }
  const last = points[points.length - 1]
  const side = turns % 2 === 0 ? 1 : -1
  const uSummit = u
  points = [{ ...last }]
  curve(u, side * 0.11 * R, u + 0.035 * R, side * 0.2 * R, u + 0.06 * R, side * 0.29 * R)
  const deferSummitRim = style === 3 || data.settings.look === 9
  if (!deferSummitRim && !isLegacyAlpineSave(data) && !alpineAscentActive(data)) {
    // High mountain massifs (style 1/2) close the summit rim inside massifRoads so
    // gradeMassifBanks, flattenRoads, and sub-summit mountain cavern roofs cover it (#1325).
    const apex = points[points.length - 1]
    // Fire's concave flank falls away beneath the overlook. Test a return
    // against the actual summit pin, or the grade clamp can drag the start
    // of the rim down to a lower switchback. Infeasible returns use the loop.
    const fire = style === 1 && data.settings.kind === KIND_VOLCANIC && data.settings.look === 0
    const returnHeight = fire ? last.y : apex.y
    const sideX = -hand * v.gentleZ * side
    const sideZ = hand * v.gentleX * side
    let rejoinPt: RoadPoint | null = null
    let rejoinScore = Infinity
    const minRejoinIdx = Math.max(8, Math.floor(main.points.length * 0.25))
    const maxRejoinIdx = Math.max(minRejoinIdx, main.points.length - 14)
    for (let i = maxRejoinIdx; i >= minRejoinIdx; i--) {
      const mp = main.points[i]
      const dLast = Math.sqrt(sq(mp.x - last.x) + sq(mp.z - last.z))
      if (dLast < 36) continue
      const dApex = Math.sqrt(sq(mp.x - apex.x) + sq(mp.z - apex.z))
      if (dApex < 24 || dApex > R * 0.95) continue
      const sideProj = (mp.x - v.x) * sideX + (mp.z - v.z) * sideZ
      if (sideProj < 0) continue
      const dy = Math.abs(mp.y - returnHeight)
      if (dy > dApex * 1.15 * (MAX_GRADE * 0.82)) continue
      const sc = dApex + dy * 1.5
      if (sc < rejoinScore) { rejoinScore = sc; rejoinPt = mp }
    }
    if (rejoinPt) {
      const prevA = points[Math.max(0, points.length - 2)]
      const [tx, tz] = normalize2(apex.x - prevA.x, apex.z - prevA.z)
      const spanR = Math.sqrt(sq(rejoinPt.x - apex.x) + sq(rejoinPt.z - apex.z))
      const c1x = apex.x + tx * (spanR * 0.34)
      const c1z = apex.z + tz * (spanR * 0.34)
      const c2x = rejoinPt.x + (apex.x - rejoinPt.x) * 0.32 + v.gentleX * (spanR * 0.14)
      const c2z = rejoinPt.z + (apex.z - rejoinPt.z) * 0.32 + v.gentleZ * (spanR * 0.14)
      const approx =
        Math.sqrt(sq(c1x - apex.x) + sq(c1z - apex.z)) +
        Math.sqrt(sq(c2x - c1x) + sq(c2z - c1z)) +
        Math.sqrt(sq(rejoinPt.x - c2x) + sq(rejoinPt.z - c2z))
      const cnt = Math.max(8, Math.ceil(approx / STEP))
      for (let j = 1; j <= cnt; j++) {
        const t = j / cnt, q = 1 - t
        const a = q * q * q, b = 3 * q * q * t, cc = 3 * q * t * t, d = t * t * t
        const rx = j === cnt ? rejoinPt.x : a * apex.x + b * c1x + cc * c2x + d * rejoinPt.x
        const rz = j === cnt ? rejoinPt.z : a * apex.z + b * c1z + cc * c2z + d * rejoinPt.z
        points.push({ x: rx, z: rz, y: j === cnt ? rejoinPt.y : s.heightAt(rx, rz) })
      }
      profile(points, false, last.y, rejoinPt.y)
    } else {
      // Smooth G1-continuous summit teardrop staying within the 0.29*R overlook extent and
      // u <= uSummit + 0.185*R so upper-flank springs (e.g. Alpine 7) stay clear (#1325).
      points = [{ ...last }]
      u = uSummit; w = 0
      curve(uSummit - 0.01 * R, side * 0.143 * R, uSummit, side * 0.266 * R, uSummit + 0.055 * R, side * 0.289 * R)
      const outLen = points.length
      const apexY = points[outLen - 1].y
      curve(uSummit + 0.13 * R, side * 0.32 * R, uSummit + 0.185 * R, side * 0.174 * R, uSummit + 0.105 * R, side * 0.077 * R)
      const back = points[points.length - 1]
      const dBack = Math.sqrt(sq(last.x - back.x) + sq(last.z - back.z))
      const steps = Math.max(4, Math.ceil(dBack / STEP))
      for (let j = 1; j <= steps; j++) {
        const t = j / steps
        const rx = back.x + (last.x - back.x) * t
        const rz = back.z + (last.z - back.z) * t
        points.push({ x: rx, z: rz, y: j === steps ? last.y : s.heightAt(rx, rz) })
      }
      const retLen = Math.max(1, points.length - outLen)
      for (let j = outLen; j < points.length; j++) {
        const frac = (j - outLen + 1) / retLen
        const targetY = apexY + (last.y - apexY) * frac
        points[j].y = targetY + Math.max(-2, Math.min(2, points[j].y - targetY)) * 0.25
      }
      profile(points, false, last.y, last.y)
    }
  } else {
    profile(points, false, last.y)
  }
  const rim: Road = { kind: 'rim', points, width: ROAD_WIDTH, closed: false, fords: [] }

  // Open the foot road and remove any approach that would cross the outflow.
  // The upstream road keeps the established road kinds for map and bot routing; dead-end
  // outer approach tails, low-plateau summit loops, and spillway turnarounds are finalized after
  // spaceBasesPass / cavernPass / seaCavesPass so landings and caves never shift (#1325).
  const sx = -v.gentleX, sz = -v.gentleZ
  data.layout.spillway = { dirX: sx, dirZ: sz }
  const clearance = Math.max(48, R * 0.34)
  const ring = footRoad(data, s)
  const arc = openRimSpillway(ring, v.x, v.z, sx, sz, clearance)
  const foot = arc ? { ...arc, kind: 'plain' as const } : ring
  alignCrossing(main, foot)
  const outsideOutlet = (road: Road) => road.points.every(p => rayDist2D(p.x - v.x, p.z - v.z, sx, sz) >= clearance)
  const rawApproaches = approachRoads(data, s, foot).filter(outsideOutlet)
  const hills = hillRoads(data, s, foot, rawApproaches, main).filter(outsideOutlet)
  return {
    roads: [main, rim, foot, ...rawApproaches, ...hills],
    meta: {
      style, main, rim, foot, rawApproaches, hills,
      footClearance: arc ? clearance : 0,
      rimClearance: 0,
      ...(deferSummitRim ? { massifRim: { uSummit, side, hand, R, last, style, shelfSkew, footStation, landing } } : {}),
    },
  }
}

interface MassifRimMeta {
  uSummit: number
  side: number
  hand: number
  R: number
  last: RoadPoint
  style: number
  shelfSkew: number
  footStation: number
  landing: number
}

interface PendingRoadFinalize {
  style: number
  main: Road
  rim: Road
  foot: Road
  rawApproaches: Road[]
  hills: Road[]
  footClearance: number
  rimClearance: number
  massifRim?: MassifRimMeta
  preHeights: Float32Array
  postHeights: Float32Array
}

const pendingRoadFinalizer = new WeakMap<TerrainData, PendingRoadFinalize>()
export interface BaselineTerrainSnapshot {
  roads: readonly Road[]
  heights?: Float32Array
  roadDist?: Float32Array
}

const baselineTerrainMap = new WeakMap<TerrainData, BaselineTerrainSnapshot>()

/** Record the pre-finalization road/terrain snapshot in baselineTerrainMap, and on
 * data.baselineFlora when persist=true (Glacial/Mars, where downstream planners run after
 * generateTerrain and cross Web Worker postMessage / v8.serialize) (#1325). */
export function recordBaselineTerrain(
  data: TerrainData,
  roads: readonly Road[],
  heights?: Float32Array,
  roadDist?: Float32Array,
  persist = true,
): void {
  const snap: BaselineTerrainSnapshot = { roads, heights, roadDist }
  baselineTerrainMap.set(data, snap)
  if (persist && heights && roadDist) {
    data.baselineFlora = snap
  }
}

export function baselineTerrainOf(data: TerrainData): BaselineTerrainSnapshot | undefined {
  return data.baselineFlora ?? baselineTerrainMap.get(data)
}

/** A saved cavern patch extends well beyond the cut. Keep its uncarved cells
 * in step with the road so restoring the hillside cannot undo the grade. */
function setRoadHeight(data: TerrainData, ix: number, iz: number, nextH: number): void {
  const idx = iz * data.resolution + ix
  const prevH = data.heights[idx]
  data.heights[idx] = nextH
  for (const { ground: g } of data.caverns ?? []) {
    if (ix < g.ix0 || ix >= g.ix0 + g.nx || iz < g.iz0 || iz >= g.iz0 + g.nz) continue
    const gi = (iz - g.iz0) * g.nx + (ix - g.ix0)
    if (Math.abs(g.heights[gi] - prevH) < 1e-4) g.heights[gi] = nextH
  }
}

/** Grade newly added closure loops onto data.heights/roadDist without disturbing existing
 * roads, space bases, caverns, or lakes/oceans. */
function gradeClosureRoads(data: TerrainData, roads: readonly Road[], bankReach = 0): void {
  if (roads.length === 0) return
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const r2 = reach * reach
  const n = data.resolution
  const c = data.cell
  const half = data.size / 2
  const nMax = n - 1
  const heights = data.heights
  const roadDist = data.roadDist
  const spaceBases = data.spaceBases ?? []
  const caverns = data.caverns ?? []
  const dryOrMars = data.settings.dry > 0 || hasMarsOceans(data.settings)

  // Only low plateaus need the grade through the old cap and patch margins.
  // Mars also defers its summit loop, but its rock placements depend on the old grade.
  const plateauApex = bankReach > 0 && data.layout.massif === 3 ? roads[0].points[0] : null
  const cellBlocked = (ix: number, iz: number, roadY: number): boolean => {
    const x = -half + ix * c, z = -half + iz * c
    for (let i = 0; i < spaceBases.length; i++) {
      const sb = spaceBases[i]
      const lim = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + 6
      if (sq(x - sb.x) + sq(z - sb.z) < lim * lim) return true
    }
    for (let i = 0; i < caverns.length; i++) {
      const cv = caverns[i]
      const g = cv.ground
      if (ix >= g.ix0 - 1 && ix <= g.ix0 + g.nx && iz >= g.iz0 - 1 && iz <= g.iz0 + g.nz) {
        // A summit return can start inside this rectangle. Protect the actual
        // excavation and its weld, and never write through a modified cell.
        if (!plateauApex || nearCavern(data, x, z, CAVERN_REACH + c)) return true
        if (ix >= g.ix0 && ix < g.ix0 + g.nx && iz >= g.iz0 && iz < g.iz0 + g.nz &&
            g.heights[(iz - g.iz0) * g.nx + ix - g.ix0] !== heights[iz * n + ix]) return true
      }
      if (Math.abs(roadY - cv.y) > 35) continue
      const lim = cv.clearRadius + 6
      if (sq(x - cv.centreX) + sq(z - cv.centreZ) < lim * lim) return true
    }
    return false
  }

  if (bankReach > reach) {
    const br2 = bankReach * bankReach
    const bankBest = new Float32Array(heights.length)
    bankBest.fill(bankReach)
    const bankGrade = new Float32Array(heights.length)
    const touched: number[] = []
    for (const road of roads) {
      const pts = road.points
      for (let s = 0; s < pts.length - 1; s++) {
        const a = pts[s], bPt = pts[s + 1]
        const minX = Math.max(0, Math.floor((Math.min(a.x, bPt.x) - bankReach + half) / c))
        const maxX = Math.min(nMax, Math.ceil((Math.max(a.x, bPt.x) + bankReach + half) / c))
        const minZ = Math.max(0, Math.floor((Math.min(a.z, bPt.z) - bankReach + half) / c))
        const maxZ = Math.min(nMax, Math.ceil((Math.max(a.z, bPt.z) + bankReach + half) / c))
        const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
        for (let iz = minZ; iz <= maxZ; iz++) {
          const z = -half + iz * c
          for (let ix = minX; ix <= maxX; ix++) {
            const x = -half + ix * c
            let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
            t = t < 0 ? 0 : t > 1 ? 1 : t
            const d2 = sq(a.x + dx * t - x) + sq(a.z + dz * t - z)
            if (d2 >= br2) continue
            const idx = iz * n + ix
            const d = Math.sqrt(d2)
            if (d >= bankBest[idx]) continue
            if (bankBest[idx] >= bankReach) touched.push(idx)
            bankBest[idx] = d
            bankGrade[idx] = a.y + (bPt.y - a.y) * t
          }
        }
      }
    }
    for (const idx of touched) {
      if (roadDist[idx] <= ROAD_FLAT_HALF + 1) continue
      const ix = idx % n, iz = (idx - ix) / n
      if (cellBlocked(ix, iz, bankGrade[idx])) continue
      const b = bankBest[idx]
      const bankH = Math.max(0, b - ROAD_FLAT_HALF) * 0.78
      const h = heights[idx]
      const target = Math.max(bankGrade[idx] - bankH, Math.min(bankGrade[idx] + bankH, h))
      setRoadHeight(data, ix, iz, h + (target - h) * smoothstep(bankReach, bankReach * 0.6, b))
    }
  }

  const best = new Map<number, { d: number; y: number }>()
  for (const road of roads) {
    const pts = road.points
    for (let s = 0; s < pts.length - 1; s++) {
      const a = pts[s], bPt = pts[s + 1]
      const minX = Math.max(0, Math.floor((Math.min(a.x, bPt.x) - reach + half) / c))
      const maxX = Math.min(nMax, Math.ceil((Math.max(a.x, bPt.x) + reach + half) / c))
      const minZ = Math.max(0, Math.floor((Math.min(a.z, bPt.z) - reach + half) / c))
      const maxZ = Math.min(nMax, Math.ceil((Math.max(a.z, bPt.z) + reach + half) / c))
      const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
      for (let iz = minZ; iz <= maxZ; iz++) {
        const z = -half + iz * c
        for (let ix = minX; ix <= maxX; ix++) {
          const x = -half + ix * c
          let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const d2 = sq(a.x + dx * t - x) + sq(a.z + dz * t - z)
          if (d2 >= r2) continue
          const idx = iz * n + ix
          const d = Math.sqrt(d2)
          const cur = best.get(idx)
          if (!cur || d < cur.d) best.set(idx, { d, y: a.y + (bPt.y - a.y) * t })
        }
      }
    }
  }
  for (const [idx, { d, y }] of best) {
    const ix = idx % n, iz = (idx - ix) / n
    if (cellBlocked(ix, iz, y)) continue
    if (heights[idx] < (dryOrMars ? -63.5 : 1)) continue
    const oldD = roadDist[idx]
    // The old rim ended in a flat disc. Where the extension is nearer,
    // continue its slope through that cap without regrading the approach.
    if (oldD <= ROAD_FLAT_HALF && (!plateauApex || d >= oldD ||
        Math.abs(Math.hypot(ix * c - half - plateauApex.x, iz * c - half - plateauApex.z) - oldD) > 1e-4)) continue
    const stripWeight = smoothstep(reach, ROAD_FLAT_HALF, d)
    // Grade the new loop's own flat carriageway to full height whenever outside an existing
    // road's driving surface, and blend shoulders cleanly where the two shoulders overlap.
    const oldWeight = d <= ROAD_FLAT_HALF ? 1 : d < oldD ? 1 : smoothstep(ROAD_FLAT_HALF, reach, oldD)
    setRoadHeight(data, ix, iz, heights[idx] + (y - heights[idx]) * stripWeight * oldWeight)
    roadDist[idx] = Math.min(oldD, d)
  }
}

/** Slope of the hillside a stream cuts for itself, metres up a metre out (lava.ts, the canyon rule). */
const STREAM_CANYON_SLOPE = 0.58
/** How far from the water that is looked at, metres: a canyon 35 m deep. */
const STREAM_CANYON_REACH = 60
/** Width of the crest beside the water where the ground falls away behind it, metres. */
const STREAM_BANK = 5

/**
 * Ground about to be put back where a road is taken out, with the streams that were laid while the road
 * was there left as they are (#1383). A stream can begin in a road's cutting or run along its fill. The
 * cutting filled to the old hill buried a spring under 23 m of ground, and a fill taken away would leave
 * the water without its bank. `was` is the ground as it stands, `back` the ground from before the road.
 */
function besideStreams(data: TerrainData, x: number, z: number, was: number, back: number): number {
  if (was === back) return back
  let next = back
  const hold = (d: number, surface: number) => {
    // Under the water nothing moves. Beside it a hill rises no steeper than the stream's own canyon,
    const open = d <= 0 ? was : surface + 0.25 + d * STREAM_CANYON_SLOPE
    if (next > was) next = Math.min(next, Math.max(was, open))
    // and where a road's fill was the bank, that bank stays: a crest STREAM_BANK wide, then down at the same slope.
    else next = Math.max(next, Math.min(was, surface + 1.2 - Math.max(0, d - STREAM_BANK) * STREAM_CANYON_SLOPE))
  }
  for (const r of data.lava.rivers) {
    const wet = r.width * 0.5, b = r.bounds, pad = wet + STREAM_CANYON_REACH
    if (x < b.minX - pad || x > b.maxX + pad || z < b.minZ - pad || z > b.maxZ + pad) continue
    for (let i = 0; i + 1 < r.points.length; i++) {
      const p = r.points[i], q = r.points[i + 1], dx = q.x - p.x, dz = q.z - p.z, len2 = dx * dx + dz * dz
      const t = len2 > 0 ? Math.max(0, Math.min(1, ((x - p.x) * dx + (z - p.z) * dz) / len2)) : 0
      hold(Math.hypot(p.x + dx * t - x, p.z + dz * t - z) - wet, p.y + (q.y - p.y) * t)
    }
    if (r.source) hold(Math.hypot(r.source.x - x, r.source.z - z) - r.source.radius, r.source.surface)
  }
  return next
}

/**
 * True when a candidate late-added road leg (including its shoulder and optional bankReach
 * embankment) would raise ground over a stream/source/pool or cut away its bank (#1325).
 * The road gives way to the stream; routes that encroach are refused rather than clipped.
 */
function legEncroachesWater(data: TerrainData, leg: readonly RoadPoint[], bankReach: number): boolean {
  if (leg.length < 2) return false
  const rivers = data.lava.rivers
  const pools = data.lava.pools
  const lake = data.lava.lake
  if (rivers.length === 0 && pools.length === 0 && !lake) return false

  let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
  for (let i = 0; i < leg.length; i++) {
    const p = leg[i]
    if (p.x < minX) minX = p.x
    if (p.x > maxX) maxX = p.x
    if (p.z < minZ) minZ = p.z
    if (p.z > maxZ) maxZ = p.z
  }

  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const cell = data.cell
  const maxCheck = Math.max(reach + cell + 2, bankReach + cell + STREAM_BANK + 1)

  const nearestOnLeg = (wx: number, wz: number): { d: number; y: number } => {
    let bestD2 = Infinity
    let bestY = 0
    for (let s = 0; s < leg.length - 1; s++) {
      const a = leg[s], b = leg[s + 1]
      const dx = b.x - a.x, dz = b.z - a.z, len2 = dx * dx + dz * dz
      let t = len2 > 0 ? ((wx - a.x) * dx + (wz - a.z) * dz) / len2 : 0
      t = t < 0 ? 0 : t > 1 ? 1 : t
      const d2 = sq(a.x + dx * t - wx) + sq(a.z + dz * t - wz)
      if (d2 < bestD2) {
        bestD2 = d2
        bestY = a.y + (b.y - a.y) * t
      }
    }
    return { d: Math.sqrt(bestD2), y: bestY }
  }

  // Summit caldera lake sits inside crater walls; only keep the road deck outside the rim.
  if (lake) {
    const lPad = lake.radius + ROAD_FLAT_HALF + 2
    if (lake.x >= minX - lPad && lake.x <= maxX + lPad && lake.z >= minZ - lPad && lake.z <= maxZ + lPad) {
      if (nearestOnLeg(lake.x, lake.z).d < lPad) return true
    }
  }

  const hits = (wx: number, wz: number, wy: number, wet: number): boolean => {
    const pad = wet + maxCheck
    if (wx < minX - pad || wx > maxX + pad || wz < minZ - pad || wz > maxZ + pad) return false
    const { d, y: roadY } = nearestOnLeg(wx, wz)
    const edgeD = d - wet - cell
    if (edgeD < reach + 2) return true
    if (bankReach > reach) {
      if (edgeD < bankReach + 1) {
        const b = Math.max(0, edgeD)
        const fillH = roadY - Math.max(0, b - ROAD_FLAT_HALF) * 0.78
        if (fillH > wy - 2.0) return true
      }
      const bankEdgeD = d - wet - STREAM_BANK - cell
      if (bankEdgeD < bankReach + 1) {
        const b = Math.max(0, bankEdgeD)
        const cutH = roadY + Math.max(0, b - ROAD_FLAT_HALF) * 0.78
        if (cutH < wy + 1.5) return true
      }
    }
    return false
  }

  for (let i = 0; i < pools.length; i++) {
    const p = pools[i]
    if (hits(p.x, p.z, p.surface, p.radius)) return true
  }
  for (let i = 0; i < rivers.length; i++) {
    const r = rivers[i]
    const wet = r.width * 0.5
    if (r.source && hits(r.source.x, r.source.z, r.source.surface, r.source.radius)) return true
    const rPad = wet + maxCheck
    const rb = r.bounds
    if (rb.maxX + rPad < minX || rb.minX - rPad > maxX || rb.maxZ + rPad < minZ || rb.minZ - rPad > maxZ) continue
    const rPts = r.points
    for (let j = 0; j < rPts.length; j++) {
      const p = rPts[j]
      if (hits(p.x, p.z, p.y, wet)) return true
      if (j + 1 < rPts.length) {
        const q = rPts[j + 1]
        if (hits((p.x + q.x) * 0.5, (p.z + q.z) * 0.5, (p.y + q.y) * 0.5, wet)) return true
      }
    }
  }
  return false
}

/**
 * Finalize the road network AFTER space bases, caverns (including Yeti halls and mountain
 * tunnels), and sea caves have chosen their sites (#1325):
 *  1. Trim unused dead-end outer tails of `approachRoads` and restore untouched terrain cells.
 *  2. Close spillway-cut `foot` / `rim` arcs with smooth loops strictly clear of space bases,
 *     caverns, and spillways.
 */
export function finalizeRoads(data: TerrainData): void {
  const pending = pendingRoadFinalizer.get(data)
  if (!pending) return
  pendingRoadFinalizer.delete(data)

  const { style, main, rim, foot, rawApproaches, hills, footClearance, rimClearance, massifRim, preHeights, postHeights } = pending
  const s = new HeightSampler(data)
  const reach = ROAD_FLAT_HALF + ROAD_SHOULDER
  const r2 = reach * reach
  const n = data.resolution
  const c = data.cell
  const half = data.size / 2
  const nMax = n - 1
  const rawSet = new Set<Road>(rawApproaches)

  // Preserve junctions where post-roadsPass landmarks (monument causeways) meet an approach spoke.
  const extraJunctions: RoadPoint[] = []
  for (const r of data.roads) {
    if (r === main || r === rim || r === foot || r.kind === 'ramp' || rawSet.has(r) || hills.includes(r)) continue
    if (r.points.length < 2) continue
    extraJunctions.push(r.points[0], r.points[r.points.length - 1])
  }

  // 1. Trim dead-end outer tails of rawApproaches and remove completely unused spokes.
  const { kept, removedSegments } = trimApproachesToNetwork(data, rawApproaches, hills, foot, extraJunctions)
  const keptApproaches: Road[] = []
  for (const app of rawApproaches) {
    const trimmed = kept.get(app)
    if (trimmed) {
      app.points = trimmed
      keptApproaches.push(app)
    } else {
      const idx = data.roads.indexOf(app)
      if (idx >= 0) data.roads.splice(idx, 1)
    }
  }

  // Restore untouched terrain cells belonging only to removed dead-end tails.
  if (removedSegments.length > 0) {
    const dirtyCells = new Set<number>()
    for (const segPts of removedSegments) {
      for (let si = 0; si < segPts.length - 1; si++) {
        const a = segPts[si], bPt = segPts[si + 1]
        const minX = Math.max(0, Math.floor((Math.min(a.x, bPt.x) - reach + half) / c))
        const maxX = Math.min(nMax, Math.ceil((Math.max(a.x, bPt.x) + reach + half) / c))
        const minZ = Math.max(0, Math.floor((Math.min(a.z, bPt.z) - reach + half) / c))
        const maxZ = Math.min(nMax, Math.ceil((Math.max(a.z, bPt.z) + reach + half) / c))
        const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
        for (let iz = minZ; iz <= maxZ; iz++) {
          const z = -half + iz * c
          for (let ix = minX; ix <= maxX; ix++) {
            const x = -half + ix * c
            let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
            t = t < 0 ? 0 : t > 1 ? 1 : t
            if (sq(a.x + dx * t - x) + sq(a.z + dz * t - z) <= r2) {
              dirtyCells.add(iz * n + ix)
            }
          }
        }
      }
    }
    const surviving = data.roads.filter(r => r.kind !== 'ramp')
    const survivingBoxes = surviving.map(makeRoadBox)
    const heights = data.heights
    const roadDist = data.roadDist
    for (const idx of dirtyCells) {
      // Never undo cells modified by later passes (lava, monument, spaceBases, caverns, seaCaves).
      if (Math.abs(heights[idx] - postHeights[idx]) >= 1e-4) continue
      const ix = idx % n, iz = (idx - ix) / n
      const x = -half + ix * c, z = -half + iz * c
      let bestD2 = r2
      let bestY = 0
      for (let bi = 0; bi < survivingBoxes.length; bi++) {
        const rb = survivingBoxes[bi]
        if (x < rb.minX - reach || x > rb.maxX + reach || z < rb.minZ - reach || z > rb.maxZ + reach) continue
        const pts = rb.road.points
        const segs = rb.road.closed ? pts.length : pts.length - 1
        for (let si = 0; si < segs; si++) {
          const a = pts[si], bPt = pts[si + 1 < pts.length ? si + 1 : 0]
          const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
          let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const d2 = sq(a.x + dx * t - x) + sq(a.z + dz * t - z)
          if (d2 < bestD2) {
            bestD2 = d2
            bestY = a.y + (bPt.y - a.y) * t
          }
        }
      }
      let nextH: number
      if (bestD2 < r2) {
        const d = Math.sqrt(bestD2)
        const w = d <= ROAD_FLAT_HALF ? 1 : smoothstep(reach, ROAD_FLAT_HALF, d)
        roadDist[idx] = d
        nextH = preHeights[idx] + (bestY - preHeights[idx]) * w
      } else {
        roadDist[idx] = ROAD_DIST_CAP
        nextH = preHeights[idx]
      }
      setRoadHeight(data, ix, iz, besideStreams(data, x, z, heights[idx], nextH))
    }
  }

  // 2. Close massif summit rim into a continuous loop (when alpineAscentPass does not own it).
  // Order: route 1 (rejoin main) -> route 2 (summit teardrop back to last) -> small flat turning
  // loop on the summit's own ground without the wide bank -> trim rim back to its last junction.
  // Every route must keep streams and pools clear; worlds without stream conflicts stay identical (#1325).
  const v = data.layout.volcano
  if (massifRim && !alpineAscentActive(data)) {
    const { uSummit, side, hand, R, last, shelfSkew, footStation, landing } = massifRim
    const pts = rim.points
    const apex = pts[pts.length - 1]
    const sideX = -hand * v.gentleZ * side
    const sideZ = hand * v.gentleX * side
    const bankReach = Math.min(48, R * 0.16)
    const caverns = data.caverns ?? []
    const spaceBases = data.spaceBases ?? []
    const dryOrMars = data.settings.dry > 0 || hasMarsOceans(data.settings)
    const overCavernGround = (x: number, z: number): boolean => {
      if (caverns.length === 0) return false
      const ix = (x + half) / c, iz = (z + half) / c
      for (let i = 0; i < caverns.length; i++) {
        const g = caverns[i].ground
        if (ix >= g.ix0 - 3 && ix <= g.ix0 + g.nx + 3 && iz >= g.iz0 - 3 && iz <= g.iz0 + g.nz + 3) return true
      }
      return false
    }
    const overSpaceBase = (x: number, z: number): boolean => {
      for (let i = 0; i < spaceBases.length; i++) {
        const sb = spaceBases[i]
        const lim = Math.max(sb.footprintRadius, sb.gradeRadius ?? 0) + ROAD_FLAT_HALF + ROAD_SHOULDER + 8
        if (sq(x - sb.x) + sq(z - sb.z) < lim * lim) return true
      }
      return false
    }

    // Route 1: exact original single best rejoin onto `main`, now also checked against streams.
    let rejoinPt: RoadPoint | null = null
    let rejoinScore = Infinity
    const minRejoinIdx = Math.max(8, Math.floor(main.points.length * 0.25))
    const maxRejoinIdx = Math.max(minRejoinIdx, main.points.length - 14)
    for (let i = maxRejoinIdx; i >= minRejoinIdx; i--) {
      const mp = main.points[i]
      const dLast = Math.sqrt(sq(mp.x - last.x) + sq(mp.z - last.z))
      if (dLast < 36) continue
      const dApex = Math.sqrt(sq(mp.x - apex.x) + sq(mp.z - apex.z))
      if (dApex < 24 || dApex > R * 0.95) continue
      const sideProj = (mp.x - v.x) * sideX + (mp.z - v.z) * sideZ
      if (sideProj < 0) continue
      const dy = Math.abs(mp.y - apex.y)
      if (dy > dApex * 1.15 * (MAX_GRADE * 0.82)) continue
      const sc = dApex + dy * 1.5
      if (sc < rejoinScore) { rejoinScore = sc; rejoinPt = mp }
    }

    let newLeg: RoadPoint[] | null = null
    if (rejoinPt) {
      const cand: RoadPoint[] = [{ ...apex }]
      const prevA = pts[Math.max(0, pts.length - 2)]
      const [tx, tz] = normalize2(apex.x - prevA.x, apex.z - prevA.z)
      const spanR = Math.sqrt(sq(rejoinPt.x - apex.x) + sq(rejoinPt.z - apex.z))
      const c1x = apex.x + tx * (spanR * 0.34)
      const c1z = apex.z + tz * (spanR * 0.34)
      const c2x = rejoinPt.x + (apex.x - rejoinPt.x) * 0.32 + v.gentleX * (spanR * 0.14)
      const c2z = rejoinPt.z + (apex.z - rejoinPt.z) * 0.32 + v.gentleZ * (spanR * 0.14)
      const approx =
        Math.sqrt(sq(c1x - apex.x) + sq(c1z - apex.z)) +
        Math.sqrt(sq(c2x - c1x) + sq(c2z - c1z)) +
        Math.sqrt(sq(rejoinPt.x - c2x) + sq(rejoinPt.z - c2z))
      const cnt = Math.max(8, Math.ceil(approx / STEP))
      let blocked = false
      for (let j = 1; j <= cnt; j++) {
        const t = j / cnt, q = 1 - t
        const a = q * q * q, b = 3 * q * q * t, cc = 3 * q * t * t, d = t * t * t
        const rx = j === cnt ? rejoinPt.x : a * apex.x + b * c1x + cc * c2x + d * rejoinPt.x
        const rz = j === cnt ? rejoinPt.z : a * apex.z + b * c1z + cc * c2z + d * rejoinPt.z
        if (j < cnt && overCavernGround(rx, rz)) { blocked = true; break }
        cand.push({ x: rx, z: rz, y: j === cnt ? rejoinPt.y : s.heightAt(rx, rz) })
      }
      if (!blocked) {
        profile(cand, false, apex.y, rejoinPt.y)
        if (!legEncroachesWater(data, cand, bankReach)) newLeg = cand
      }
    }

    // Route 2: exact original summit teardrop back to `last`, now also checked against streams.
    if (!newLeg) {
      const cand: RoadPoint[] = [{ ...apex }]
      let u = uSummit + 0.06 * R, w = side * 0.29 * R
      const append = (along: number, across: number) => {
        let station = along - 0.28 * across * across / R
        if (style === 2) station += shelfSkew * across * smoothstep(1.05 * R, 0.32 * R, along)
        else if (style === 3) station += 0.13 * R * smoothstep(0, 0.4 * R, across) * smoothstep(footStation, landing, along)
        const x = v.x + v.gentleX * station - hand * v.gentleZ * across
        const z = v.z + v.gentleZ * station + hand * v.gentleX * across
        cand.push({ x, z, y: s.heightAt(x, z) })
      }
      const curve = (u1: number, w1: number, u2: number, w2: number, endU: number, endW: number) => {
        const du1 = u1 - u, dw1 = w1 - w, du2 = u2 - u1, dw2 = w2 - w1, du3 = endU - u2, dw3 = endW - w2
        const length = Math.sqrt(du1 * du1 + dw1 * dw1) + Math.sqrt(du2 * du2 + dw2 * dw2) + Math.sqrt(du3 * du3 + dw3 * dw3)
        const count = Math.max(1, Math.ceil(length / STEP))
        for (let j = 1; j <= count; j++) {
          const t = j / count, q = 1 - t
          const a = q * q * q, b = 3 * q * q * t, cc = 3 * q * t * t, d = t * t * t
          append(a * u + b * u1 + cc * u2 + d * endU, a * w + b * w1 + cc * w2 + d * endW)
        }
        u = endU; w = endW
      }
      curve(uSummit + 0.13 * R, side * 0.32 * R, uSummit + 0.185 * R, side * 0.174 * R, uSummit + 0.105 * R, side * 0.077 * R)
      const back = cand[cand.length - 1]
      const dBack = Math.sqrt(sq(last.x - back.x) + sq(last.z - back.z))
      const steps = Math.max(4, Math.ceil(dBack / STEP))
      for (let j = 1; j <= steps; j++) {
        const t = j / steps
        const rx = back.x + (last.x - back.x) * t
        const rz = back.z + (last.z - back.z) * t
        cand.push({ x: rx, z: rz, y: j === steps ? last.y : s.heightAt(rx, rz) })
      }
      const retLen = Math.max(1, cand.length - 1)
      for (let j = 1; j < cand.length; j++) {
        const frac = j / retLen
        const targetY = apex.y + (last.y - apex.y) * frac
        cand[j].y = targetY + Math.max(-2, Math.min(2, cand[j].y - targetY)) * 0.25
      }
      profile(cand, false, apex.y, last.y)
      if (!legEncroachesWater(data, cand, bankReach)) newLeg = cand
    }

    if (newLeg) {
      pts.push(...newLeg.slice(1))
      gradeClosureRoads(data, [{ kind: 'rim', closed: false, width: ROAD_WIDTH, points: newLeg, fords: [] }], bankReach)
    } else {
      // Option 3: small turning loop on the summit's own flat ground WITHOUT the wide bank (bankReach = 0),
      // checked against streams, caves and space bases; pushed as its own Road joining `rim` cleanly.
      const buildSummitTurningLoop = (host: readonly RoadPoint[], hostKind: Road['kind'], surface?: Road['surface']): Road | null => {
        if (host.length < 10) return null
        const endPt = host[host.length - 1]
        const prevPt = host[host.length - 2]
        const [tx, tz] = normalize2(endPt.x - prevPt.x, endPt.z - prevPt.z)
        for (const maxRelief of [7.5, 11.0]) {
          for (const targetSpan of [56, 44, 34]) {
            let rejoinIdx = host.length - 1
            let acc = 0
            while (rejoinIdx > 2 && acc < targetSpan) {
              acc += Math.sqrt(sq(host[rejoinIdx].x - host[rejoinIdx - 1].x) + sq(host[rejoinIdx].z - host[rejoinIdx - 1].z))
              rejoinIdx--
            }
            const q = host[rejoinIdx]
            const [ix, iz] = normalize2(q.x - endPt.x, q.z - endPt.z)
            // Try bulging inward onto the flat summit shelf (toward volcano centre) first, then outward.
            let nx = v.x - endPt.x, nz = v.z - endPt.z
            const proj = nx * ix + nz * iz
            nx -= proj * ix; nz -= proj * iz
            ;[nx, nz] = normalize2(nx, nz)
            for (const sign of [1, -1]) {
              for (const bulge of [22, 18, 14]) {
                const c1x = endPt.x + tx * (bulge * 0.45) + sign * nx * (bulge * 0.75)
                const c1z = endPt.z + tz * (bulge * 0.45) + sign * nz * (bulge * 0.75)
                const c2x = q.x - ix * (bulge * 0.25) + sign * nx * (bulge * 1.05)
                const c2z = q.z - iz * (bulge * 0.25) + sign * nz * (bulge * 1.05)
                const approx =
                  Math.sqrt(sq(c1x - endPt.x) + sq(c1z - endPt.z)) +
                  Math.sqrt(sq(c2x - c1x) + sq(c2z - c1z)) +
                  Math.sqrt(sq(q.x - c2x) + sq(q.z - c2z))
                const cnt = Math.max(10, Math.ceil(approx / STEP))
                const cand: RoadPoint[] = [{ ...endPt }]
                let ok = true
                for (let j = 1; j <= cnt; j++) {
                  const t = j / cnt, u = 1 - t
                  const a = u * u * u, b = 3 * u * u * t, cc = 3 * u * t * t, d = t * t * t
                  const rx = j === cnt ? q.x : a * endPt.x + b * c1x + cc * c2x + d * q.x
                  const rz = j === cnt ? q.z : a * endPt.z + b * c1z + cc * c2z + d * q.z
                  const ry = j === cnt ? q.y : endPt.y + (q.y - endPt.y) * t
                  if (j < cnt) {
                    if (Math.abs(rx) > half - 22 || Math.abs(rz) > half - 22) { ok = false; break }
                    if (overCavernGround(rx, rz) || overSpaceBase(rx, rz)) { ok = false; break }
                    if (!dryOrMars && ry < 2.0) { ok = false; break }
                    if (dryOrMars && ry < -62.0) { ok = false; break }
                    if (Math.abs(ry - s.heightAt(rx, rz)) > maxRelief) { ok = false; break }
                  }
                  cand.push({ x: rx, z: rz, y: ry })
                }
                if (!ok) continue
                profile(cand, false, endPt.y, q.y)
                if (Math.abs(cand[0].y - endPt.y) > 0.5 || Math.abs(cand[cand.length - 1].y - q.y) > 0.5) continue
                if (legEncroachesWater(data, cand, 0)) continue
                let smooth = true
                for (let j = 0; j < cand.length - 4; j++) {
                  const d0 = Math.sqrt(sq(cand[j + 2].x - cand[j].x) + sq(cand[j + 2].z - cand[j].z))
                  const d1 = Math.sqrt(sq(cand[j + 4].x - cand[j + 2].x) + sq(cand[j + 4].z - cand[j + 2].z))
                  if (d0 < 1 || d1 < 1) continue
                  const g0 = (cand[j + 2].y - cand[j].y) / d0
                  const g1 = (cand[j + 4].y - cand[j + 2].y) / d1
                  if (Math.abs(g1 - g0) > 0.14) { smooth = false; break }
                }
                if (!smooth) continue
                return { ...(surface && { surface }), kind: hostKind, closed: false, width: ROAD_WIDTH, points: cand, fords: [] }
              }
            }
          }
        }
        return null
      }

      const turnLoop = buildSummitTurningLoop(pts, 'rim', rim.surface)
      if (turnLoop) {
        gradeClosureRoads(data, [turnLoop], 0)
        data.roads.push(turnLoop)
      } else {
        // Option 4: if no turning loop fits at `apex`, trim `rim` back to its junction `last`
        // (restoring untouched ground guarded by besideStreams) and turn `main` at `last`.
        const rimIdx = data.roads.indexOf(rim)
        if (rimIdx >= 0) data.roads.splice(rimIdx, 1)
        const rimDirty = new Set<number>()
        for (let si = 0; si < pts.length - 1; si++) {
          const a = pts[si], bPt = pts[si + 1]
          const minX = Math.max(0, Math.floor((Math.min(a.x, bPt.x) - reach + half) / c))
          const maxX = Math.min(nMax, Math.ceil((Math.max(a.x, bPt.x) + reach + half) / c))
          const minZ = Math.max(0, Math.floor((Math.min(a.z, bPt.z) - reach + half) / c))
          const maxZ = Math.min(nMax, Math.ceil((Math.max(a.z, bPt.z) + reach + half) / c))
          const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
          for (let iz = minZ; iz <= maxZ; iz++) {
            const z = -half + iz * c
            for (let ix = minX; ix <= maxX; ix++) {
              const x = -half + ix * c
              let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
              t = t < 0 ? 0 : t > 1 ? 1 : t
              if (sq(a.x + dx * t - x) + sq(a.z + dz * t - z) <= r2) rimDirty.add(iz * n + ix)
            }
          }
        }
        const surviving = data.roads.filter(r => r.kind !== 'ramp')
        const survivingBoxes = surviving.map(makeRoadBox)
        const heights = data.heights, roadDist = data.roadDist
        for (const idx of rimDirty) {
          if (Math.abs(heights[idx] - postHeights[idx]) >= 1e-4) continue
          const ix = idx % n, iz = (idx - ix) / n
          const x = -half + ix * c, z = -half + iz * c
          let bestD2 = r2, bestY = 0
          for (let bi = 0; bi < survivingBoxes.length; bi++) {
            const rb = survivingBoxes[bi]
            if (x < rb.minX - reach || x > rb.maxX + reach || z < rb.minZ - reach || z > rb.maxZ + reach) continue
            const rPts = rb.road.points
            const segs = rb.road.closed ? rPts.length : rPts.length - 1
            for (let si = 0; si < segs; si++) {
              const a = rPts[si], bPt = rPts[si + 1 < rPts.length ? si + 1 : 0]
              const dx = bPt.x - a.x, dz = bPt.z - a.z, len2 = dx * dx + dz * dz
              let t = len2 > 0 ? ((x - a.x) * dx + (z - a.z) * dz) / len2 : 0
              t = t < 0 ? 0 : t > 1 ? 1 : t
              const d2 = sq(a.x + dx * t - x) + sq(a.z + dz * t - z)
              if (d2 < bestD2) { bestD2 = d2; bestY = a.y + (bPt.y - a.y) * t }
            }
          }
          let nextH: number
          if (bestD2 < r2) {
            const d = Math.sqrt(bestD2)
            const w = d <= ROAD_FLAT_HALF ? 1 : smoothstep(reach, ROAD_FLAT_HALF, d)
            roadDist[idx] = d
            nextH = preHeights[idx] + (bestY - preHeights[idx]) * w
          } else {
            roadDist[idx] = ROAD_DIST_CAP
            nextH = preHeights[idx]
          }
          setRoadHeight(data, ix, iz, besideStreams(data, x, z, heights[idx], nextH))
        }
        const mainLoop = buildSummitTurningLoop(main.points, 'rim', rim.surface)
        if (mainLoop) {
          gradeClosureRoads(data, [mainLoop], 0)
          data.roads.push(mainLoop)
        }
      }
    }
  }

  // 3. Close spillway-opened foot and rim arcs with turnaround loops on still-free ground.
  const spillway = data.layout.spillway
  const newLoops: Road[] = []
  if (spillway && footClearance > 0 && !foot.closed) {
    const footLoops = closeArcEndsWithLoops(
      data, s, foot, v.x, v.z, spillway.dirX, spillway.dirZ, footClearance, 22,
      [main, ...keptApproaches, ...hills],
    )
    newLoops.push(...footLoops)
  }
  if (!style && spillway && rimClearance > 0 && !rim.closed) {
    const rimLoops = closeArcEndsWithLoops(
      data, s, rim, v.x, v.z, spillway.dirX, spillway.dirZ, rimClearance, 11,
    )
    newLoops.push(...rimLoops)
  }
  if (newLoops.length > 0) {
    gradeClosureRoads(data, newLoops)
    data.roads.push(...newLoops)
  }
}

/** Cut daylight above the switchback and spread fill below it. The road paint
 * retains its normal width. The rounded earthworks only reach into the hillside
 * where the natural slope would otherwise leave a near-vertical wall. */
function gradeMassifBanks(data: TerrainData): void {
  const reach = Math.min(60, data.layout.volcano.radius * 0.2)
  const r2 = reach * reach
  const best = data.roadDist
  const grade = new Float32Array(best.length)
  const touched = new Int32Array(best.length)
  let touchedCount = 0
  const n = data.resolution
  const c = data.cell
  const invC = 1 / c
  const half = data.size / 2
  const nMax = n - 1
  for (let ri = 0; ri < data.roads.length; ri++) {
    const road = data.roads[ri]
    if (road.kind !== 'volcano' && road.kind !== 'rim') continue
    const pts = road.points
    const segs = pts.length - 1
    for (let s = 0; s < segs; s++) {
      const a = pts[s], bPt = pts[s + 1]
      const ax = a.x, az = a.z, bx = bPt.x, bz = bPt.z
      const ay = a.y, dy = bPt.y - ay
      const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx
      const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz
      const minZRaw = Math.floor((sMinZ - reach + half) * invC)
      const maxZRaw = Math.ceil((sMaxZ + reach + half) * invC)
      const minZ = minZRaw > 0 ? minZRaw : 0
      const maxZ = maxZRaw < nMax ? maxZRaw : nMax
      const dx = bx - ax, dz = bz - az
      const len2 = dx * dx + dz * dz
      const hasLen = len2 > 0
      for (let iz = minZ; iz <= maxZ; iz++) {
        const z = -half + iz * c
        const dzMin = z < sMinZ ? sMinZ - z : z > sMaxZ ? z - sMaxZ : 0
        let xSpan = reach
        if (dzMin > 0) {
          const rem2 = r2 - dzMin * dzMin
          if (rem2 < 0) continue
          xSpan = Math.sqrt(rem2) + 1e-6
        }
        const minXRaw = Math.floor((sMinX - xSpan + half) * invC)
        const maxXRaw = Math.ceil((sMaxX + xSpan + half) * invC)
        const minX = minXRaw > 0 ? minXRaw : 0
        const maxX = maxXRaw < nMax ? maxXRaw : nMax
        const zDot = (z - az) * dz
        const izRow = iz * n
        for (let ix = minX; ix <= maxX; ix++) {
          const x = -half + ix * c
          let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const px = ax + dx * t - x
          const pz = az + dz * t - z
          const d2 = px * px + pz * pz
          if (d2 > r2) continue
          const idx = izRow + ix
          const cur = best[idx]
          if (cur < reach && d2 > cur * cur * 1.000001) continue
          const d = Math.sqrt(d2)
          if (d >= cur) continue
          if (cur >= reach) touched[touchedCount++] = idx
          best[idx] = d
          grade[idx] = ay + t * dy
        }
      }
    }
  }
  const hArr = data.heights
  for (let ti = 0; ti < touchedCount; ti++) {
    const i = touched[ti]
    const b = best[i]
    const bankHeight = Math.max(0, b - ROAD_FLAT_HALF) * 0.78
    const h = hArr[i]
    const target = Math.max(grade[i] - bankHeight, Math.min(grade[i] + bankHeight, h))
    hArr[i] = h + (target - h) * smoothstep(reach, reach * 0.6, b)
    best[i] = ROAD_DIST_CAP
  }
}

export const roadsPass: TerrainPass = {
  name: 'roads',
  run(data) {
    const s = new HeightSampler(data)
    const style = data.layout.massif
    const legacySave = isLegacyAlpineSave(data)
    if (style) {
      const { roads, meta } = massifRoads(data, s, style)
      data.roads = roads
      if (style === 1 && data.settings.kind === KIND_VOLCANIC && data.settings.look === 0) {
        supportFireAscent(data, meta.main)
      }
      gradeMassifBanks(data)
      const preHeights = legacySave ? null : data.heights.slice()
      flattenRoads(data, data.roads)
      if (!legacySave && preHeights) {
        pendingRoadFinalizer.set(data, { ...meta, preHeights, postHeights: data.heights.slice() })
      }
      return
    }
    const rimFull = rimRoad(data, s)
    const main = volcanoRoad(data, s, rimFull)
    let rim = rimFull
    let rimClearance = 0
    data.layout.spillway = null
    if (data.settings.dry === 0) {
      const ringR = rimRoadRadius(data)
      const gapClearance = Math.max(ROAD_FLAT_HALF + ROAD_SHOULDER + 15.6, Math.min(ROAD_FLAT_HALF + ROAD_SHOULDER + 25.6, ringR * 0.85))
      const spillway = chooseSpillway(data, main, gapClearance)
      if (spillway) {
        const breached = openRimSpillway(rimFull, data.layout.volcano.x, data.layout.volcano.z, spillway.dirX, spillway.dirZ, gapClearance)
        if (breached) {
          rim = breached
          rimClearance = gapClearance
          data.layout.spillway = spillway
        }
      }
    }
    const foot = footRoad(data, s)
    alignCrossing(main, foot)
    const rawApproaches = approachRoads(data, s, foot)
    const hills = hillRoads(data, s, foot, rawApproaches, main)
    data.roads = [main, rim, foot, ...rawApproaches, ...hills]
    const preHeights = legacySave ? null : data.heights.slice()
    flattenRoads(data, data.roads)
    if (!legacySave && preHeights) {
      pendingRoadFinalizer.set(data, {
        style: 0, main, rim, foot, rawApproaches, hills,
        footClearance: 0, rimClearance, preHeights, postHeights: data.heights.slice(),
      })
    }
  },
}
