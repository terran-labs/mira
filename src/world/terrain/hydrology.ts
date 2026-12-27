/**
 * Deterministic coarse-grid watershed & saddle-breach river router (#569 Pillar 3).
 *
 * Replaces the myopic 1-step greedy gradient walker with a fast 128x128 priority-flood /
 * saddle-breach Dijkstra over typed arrays (zero per-cell allocations, ~2-4 ms total per world).
 * Rivers flow continuously to ocean water (<= -1.5 m) whenever reachable across shallow saddles,
 * merge naturally as tributaries into primary rivers at acute angles, and only form broad,
 * gentle-shored terminal lakes (radius 26..48 m, never cramped 9..14 m box canyons) inside
 * genuinely landlocked basins.
 *
 * Pure TypeScript: zero Three.js or Rapier imports; identical across Workers, server, and tests.
 */
import { type TerrainData, SPAWN_BLEND_RADIUS } from './generate'
import { distanceToPolylineCapped, normalize2, sq, withinPolyline } from './raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from './roadConstants'
import type { HeightSampler } from './sampler'
import { KIND_VOLCANIC } from './settings'

const GRID = 128
const CELLS = GRID * GRID

const FLAG_OCEAN = 1
const FLAG_HARD_BLOCK = 2
const FLAG_ROAD = 4
const FLAG_CALDERA = 8

const DX8 = [1, -1, 0, 0, 1, 1, -1, -1]
const DZ8 = [0, 0, 1, -1, 1, -1, 1, -1]
const DIST8 = [1, 1, 1, 1, Math.SQRT2, Math.SQRT2, Math.SQRT2, Math.SQRT2]

const MIN_WATERSHED_LENGTH = 70
const MAX_SADDLE_CUT_WATER = 14
const MAX_SADDLE_CUT_LAVA = 10
const BREACH_WEIGHT = 18
const ROAD_PENALTY_FACTOR = 3.5
/** Matches lava.ts ROAD_CLEARANCE (`ROAD_FLAT_HALF + ROAD_SHOULDER + CHANNEL_HALF * 1.6 + 4`) without circular imports. */
const ROAD_CLEAR_NO_FORD = ROAD_FLAT_HALF + ROAD_SHOULDER + 6 * 1.6 + 4

interface RoadBounds {
  readonly road: TerrainData['roads'][number]
  readonly minX: number
  readonly maxX: number
  readonly minZ: number
  readonly maxZ: number
}

function buildRoadBounds(roads: TerrainData['roads']): RoadBounds[] {
  return roads.map(road => {
    let minX = Infinity, maxX = -Infinity, minZ = Infinity, maxZ = -Infinity
    for (const p of road.points) {
      if (p.x < minX) minX = p.x
      if (p.x > maxX) maxX = p.x
      if (p.z < minZ) minZ = p.z
      if (p.z > maxZ) maxZ = p.z
    }
    return { road, minX, maxX, minZ, maxZ }
  })
}

/** Stamp every grid sample (at `origin + g * step`) strictly within `radius` of any road segment in `roads`. */
function stampRoadsOnGrid(
  roads: readonly RoadBounds[],
  gridW: number,
  origin: number,
  step: number,
  radius: number,
  out: Uint8Array,
): void {
  if (roads.length === 0 || !(radius > 0)) return
  const invStep = 1 / step
  const maxG = gridW - 1
  const pad = radius + 1e-6
  const r2 = radius * radius * (1 + 1e-12)
  for (let ri = 0; ri < roads.length; ri++) {
    const road = roads[ri].road
    const pts = road.points
    const ptsLen = pts.length
    const segs = road.closed ? ptsLen : ptsLen - 1
    for (let s = 0; s < segs; s++) {
      const a = pts[s]
      const b = pts[s + 1 < ptsLen ? s + 1 : 0]
      const ax = a.x, az = a.z, bx = b.x, bz = b.z
      const sMinX = ax < bx ? ax : bx, sMaxX = ax > bx ? ax : bx
      const sMinZ = az < bz ? az : bz, sMaxZ = az > bz ? az : bz
      const gMinXRaw = Math.floor((sMinX - pad - origin) * invStep)
      const gMaxXRaw = Math.ceil((sMaxX + pad - origin) * invStep)
      const gMinZRaw = Math.floor((sMinZ - pad - origin) * invStep)
      const gMaxZRaw = Math.ceil((sMaxZ + pad - origin) * invStep)
      const gMinX = gMinXRaw > 0 ? gMinXRaw : 0
      const gMaxX = gMaxXRaw < maxG ? gMaxXRaw : maxG
      const gMinZ = gMinZRaw > 0 ? gMinZRaw : 0
      const gMaxZ = gMaxZRaw < maxG ? gMaxZRaw : maxG
      if (gMinX > gMaxX || gMinZ > gMaxZ) continue
      const dx = bx - ax, dz = bz - az
      const len2 = dx * dx + dz * dz
      const hasLen = len2 > 0
      for (let gz = gMinZ; gz <= gMaxZ; gz++) {
        const z = origin + gz * step
        const zDot = (z - az) * dz
        const row = gz * gridW
        for (let gx = gMinX; gx <= gMaxX; gx++) {
          const idx = row + gx
          if (out[idx]) continue
          const x = origin + gx * step
          let t = hasLen ? ((x - ax) * dx + zDot) / len2 : 0
          t = t < 0 ? 0 : t > 1 ? 1 : t
          const px = ax + dx * t - x
          const pz = az + dz * t - z
          const d2 = px * px + pz * pz
          if (d2 <= r2 && Math.sqrt(d2) < radius) out[idx] = 1
        }
      }
    }
  }
}

function withinRoads(roads: readonly RoadBounds[], x: number, z: number, cutoff: number): boolean {
  for (let i = 0; i < roads.length; i++) {
    const rb = roads[i]
    if (x < rb.minX - cutoff || x > rb.maxX + cutoff || z < rb.minZ - cutoff || z > rb.maxZ + cutoff) continue
    if (withinPolyline(rb.road.points, rb.road.closed, x, z, cutoff)) return true
  }
  return false
}

function minRoadDistance(roads: readonly RoadBounds[], x: number, z: number, cutoff: number): number {
  let best = Infinity
  for (let i = 0; i < roads.length; i++) {
    const rb = roads[i]
    const cap = best < cutoff ? best : cutoff
    if (x < rb.minX - cap || x > rb.maxX + cap || z < rb.minZ - cap || z > rb.maxZ + cap) continue
    const d = distanceToPolylineCapped(rb.road.points, rb.road.closed, x, z, cap)
    if (d < best) best = d
  }
  return best
}

function nearestRoadHeight(roads: readonly RoadBounds[], x: number, z: number, cutoff: number): number {
  let bestD2 = cutoff * cutoff
  let bestY = -Infinity
  for (let i = 0; i < roads.length; i++) {
    const rb = roads[i]
    if (x < rb.minX - cutoff || x > rb.maxX + cutoff || z < rb.minZ - cutoff || z > rb.maxZ + cutoff) continue
    const pts = rb.road.points
    for (let j = 0; j < pts.length; j++) {
      const p = pts[j]
      const d2 = sq(p.x - x) + sq(p.z - z)
      if (d2 < bestD2) { bestD2 = d2; bestY = p.y }
    }
  }
  return bestY
}

/** Reusable binary min-heap backed by flat typed arrays (zero GC churn across rivers). */
class MinHeap {
  readonly idx = new Int32Array(CELLS * 4)
  readonly key = new Float32Array(CELLS * 4)
  size = 0

  clear(): void { this.size = 0 }

  push(i: number, k: number): void {
    if (this.size >= this.idx.length) return
    let pos = this.size++
    this.idx[pos] = i
    this.key[pos] = k
    while (pos > 0) {
      const parent = (pos - 1) >> 1
      if (this.key[parent] <= k) break
      this.idx[pos] = this.idx[parent]
      this.key[pos] = this.key[parent]
      pos = parent
    }
    this.idx[pos] = i
    this.key[pos] = k
  }

  pop(): number {
    const top = this.idx[0]
    const n = --this.size
    if (n > 0) {
      const li = this.idx[n]
      const lk = this.key[n]
      let pos = 0
      while (true) {
        let l = (pos << 1) + 1
        if (l >= n) break
        const r = l + 1
        let best = l
        if (r < n && this.key[r] < this.key[l]) best = r
        if (lk <= this.key[best]) break
        this.idx[pos] = this.idx[best]
        this.key[pos] = this.key[best]
        pos = best
      }
      this.idx[pos] = li
      this.key[pos] = lk
    }
    return top
  }
}

export interface WatershedContext {
  readonly data: TerrainData
  readonly sampler: HeightSampler
  readonly cellC: number
  readonly half: number
  readonly fords: boolean
  readonly volcanic: boolean
  readonly heights: Float32Array
  readonly flags: Uint8Array
  readonly roadDist: Float32Array
  /** Exact carriageway elevation of the nearest fordable road inside a `FLAG_ROAD` cell (-Infinity otherwise). */
  readonly fordRoadY: Float32Array
  /** Roads a river may never cross (`volcano`/`rim` always, plus `plain`/`hill` when `!fords`). */
  readonly hardRoads: readonly RoadBounds[]
  /** Roads a forded water river may cross gently (`plain`/`hill` when `fords`). */
  readonly fordRoads: readonly RoadBounds[]
  /** All roads with precomputed AABBs for terminal lake bowl clearance checks. */
  readonly allRoads: readonly RoadBounds[]
  /** Minimum clearance from `hardRoads` required along every non-caldera river point. */
  readonly hardClear: number
  /** Pre-stamped 256x256 half-cell grid (`-half + h * cellC * 0.5`) of midpoints within `hardClear` of `hardRoads`. */
  readonly hardHalfGrid: Uint8Array
  /** River index occupying a coarse cell (-1 if none), for tributary confluences. */
  readonly riverOwner: Int16Array
  /** Water surface elevation of the owning river at that cell. */
  readonly riverSurf: Float32Array
  /** Unit flow direction of the owning river at that cell (for acute join-angle checks). */
  readonly riverDirX: Float32Array
  readonly riverDirZ: Float32Array
  readonly cost: Float32Array
  readonly spill: Float32Array
  readonly parent: Int32Array
  readonly closed: Uint8Array
  readonly heap: MinHeap
}

export interface RoutedWatershed {
  readonly pts: { x: number; z: number }[]
  readonly outcome: 'sea' | 'tributary' | 'lake'
  /** Target river index when `outcome === 'tributary'`. */
  readonly hostRiver?: number
  /** Target surface elevation at the confluence or sea mouth. */
  readonly endSurface?: number
  /** Suggested broad natural terminal lake radius (26..48 m) when `outcome === 'lake'`. */
  readonly lakeRadius?: number
}

function cellToWorld(g: number, half: number, cellC: number): number {
  return -half + (g + 0.5) * cellC
}

function worldToCell(w: number, half: number, cellC: number): number {
  return Math.max(1, Math.min(GRID - 2, Math.floor((w + half) / cellC)))
}

/** Build the reusable 128x128 coarse watershed grid once per `lavaPass`. */
export function buildWatershedContext(data: TerrainData, sampler: HeightSampler, fords: boolean): WatershedContext {
  const half = data.size * 0.5
  const cellC = data.size / GRID
  const heights = new Float32Array(CELLS)
  const flags = new Uint8Array(CELLS)
  const roadDist = new Float32Array(CELLS)
  const fordRoadY = new Float32Array(CELLS).fill(-Infinity)
  const riverOwner = new Int16Array(CELLS).fill(-1)
  const riverSurf = new Float32Array(CELLS).fill(Infinity)
  const riverDirX = new Float32Array(CELLS)
  const riverDirZ = new Float32Array(CELLS)

  const v = data.layout.volcano
  const calderaR2 = sq(v.calderaRadius + cellC * 0.5)
  const spawns = data.layout.spawns
  const spawnPadR2 = sq(SPAWN_BLEND_RADIUS + 8)
  const res = data.resolution
  const invCell = 1 / data.cell
  const volcanic = data.settings.kind === KIND_VOLCANIC
  const allowOcean = data.settings.dry === 0
  // `volcano` climb roads and `rim` overlooks are never fordable (only `plain`/`hill` grade fords in lava.ts).
  const allRoads = buildRoadBounds(data.roads)
  const hardRoads = fords
    ? allRoads.filter(rb => rb.road.kind !== 'plain' && rb.road.kind !== 'hill')
    : allRoads
  const fordRoads = fords
    ? allRoads.filter(rb => rb.road.kind === 'plain' || rb.road.kind === 'hill')
    : []
  const hardClear = fords ? ROAD_FLAT_HALF + ROAD_SHOULDER + 5 : ROAD_CLEAR_NO_FORD
  // Mild coarse-grid padding; exact edge-midpoint and 6 m refined checks enforce strict road clearance without strangling flanks.
  const hardCellPad = hardClear + cellC * 0.2
  const fordCellPad = ROAD_FLAT_HALF + ROAD_SHOULDER + 2

  // Pre-stamp road proximity directly from segment boxes instead of querying all roads per grid cell (#151).
  const hardCellGrid = new Uint8Array(CELLS)
  stampRoadsOnGrid(hardRoads, GRID, -half + 0.5 * cellC, cellC, hardCellPad, hardCellGrid)
  const fordCellGrid = fords && fordRoads.length > 0 ? new Uint8Array(CELLS) : null
  if (fordCellGrid) stampRoadsOnGrid(fordRoads, GRID, -half + 0.5 * cellC, cellC, fordCellPad, fordCellGrid)
  const halfGridW = GRID * 2
  const hardHalfGrid = new Uint8Array(halfGridW * halfGridW)
  stampRoadsOnGrid(hardRoads, halfGridW, -half, cellC * 0.5, hardClear, hardHalfGrid)

  for (let gz = 0; gz < GRID; gz++) {
    const wz = cellToWorld(gz, half, cellC)
    const fiz = Math.max(0, Math.min(res - 1, Math.round((wz + half) * invCell)))
    const row = gz * GRID
    const fRow = fiz * res
    for (let gx = 0; gx < GRID; gx++) {
      const wx = cellToWorld(gx, half, cellC)
      const fix = Math.max(0, Math.min(res - 1, Math.round((wx + half) * invCell)))
      const idx = row + gx
      // Average center + 4 quarter-cell offsets so coarse cells capture narrow gullies and sea channels.
      const q = cellC * 0.25
      const h = (
        sampler.heightAt(wx, wz) * 2 +
        sampler.heightAt(wx - q, wz) +
        sampler.heightAt(wx + q, wz) +
        sampler.heightAt(wx, wz - q) +
        sampler.heightAt(wx, wz + q)
      ) / 6
      heights[idx] = h
      const rd = data.roadDist[fRow + fix]
      roadDist[idx] = rd

      let f = 0
      if (allowOcean && h <= -1.0) f |= FLAG_OCEAN
      if (sq(wx - v.x) + sq(wz - v.z) < calderaR2) f |= FLAG_CALDERA
      let nearSpawn = false
      for (let si = 0; si < spawns.length; si++) {
        if (sq(wx - spawns[si].x) + sq(wz - spawns[si].z) < spawnPadR2) { nearSpawn = true; break }
      }
      if (nearSpawn) f |= FLAG_HARD_BLOCK
      if (hardCellGrid[idx]) {
        f |= FLAG_HARD_BLOCK
      } else if (fordCellGrid && fordCellGrid[idx]) {
        f |= FLAG_ROAD
        fordRoadY[idx] = nearestRoadHeight(fordRoads, wx, wz, fordCellPad + 12)
      }
      flags[idx] = f
    }
  }

  return {
    data,
    sampler,
    cellC,
    half,
    fords,
    volcanic,
    heights,
    flags,
    roadDist,
    fordRoadY,
    hardRoads,
    fordRoads,
    allRoads,
    hardClear,
    hardHalfGrid,
    riverOwner,
    riverSurf,
    riverDirX,
    riverDirZ,
    cost: new Float32Array(CELLS),
    spill: new Float32Array(CELLS),
    parent: new Int32Array(CELLS),
    closed: new Uint8Array(CELLS),
    heap: new MinHeap(),
  }
}

/** Register an accepted river onto the coarse grid so downstream springs can join it as tributaries. */
export function registerWatershedRiver(
  ctx: WatershedContext,
  riverIndex: number,
  points: readonly { x: number; y: number; z: number }[],
): void {
  const { half, cellC, riverOwner, riverSurf, riverDirX, riverDirZ } = ctx
  for (let i = 0; i < points.length; i++) {
    const p = points[i]
    const prev = points[Math.max(0, i - 1)]
    const next = points[Math.min(points.length - 1, i + 1)]
    const [dx, dz] = normalize2(next.x - prev.x, next.z - prev.z)
    const gx = worldToCell(p.x, half, cellC)
    const gz = worldToCell(p.z, half, cellC)
    const idx = gz * GRID + gx
    if (p.y < riverSurf[idx]) {
      riverOwner[idx] = riverIndex
      riverSurf[idx] = p.y
      riverDirX[idx] = dx
      riverDirZ[idx] = dz
    }
  }
}

/**
 * Route a single river downhill from `(startX, startZ)` using least-cost saddle-breach Dijkstra.
 * Prefers ocean mouths first, acute tributary confluences second, and broad natural lakes only
 * inside truly landlocked basins.
 */
export function routeWatershed(
  ctx: WatershedContext,
  startX: number,
  startZ: number,
  startSurface: number,
  options: {
    allowCalderaStart?: boolean
    allowTributary?: boolean
    initDirX?: number
    initDirZ?: number
    existingPools?: readonly { x: number; z: number; radius: number }[]
  } = {},
): RoutedWatershed | null {
  const { cellC, half, heights, flags, roadDist, fordRoadY, hardRoads, hardClear, hardHalfGrid, riverOwner, riverSurf, riverDirX, riverDirZ, cost, spill, parent, closed, heap } = ctx
  const sx = worldToCell(startX, half, cellC)
  const sz = worldToCell(startZ, half, cellC)
  const startIdx = sz * GRID + sx
  const maxSaddle = ctx.volcanic ? MAX_SADDLE_CUT_LAVA : MAX_SADDLE_CUT_WATER
  const edgeHardClear = options.allowCalderaStart ? Math.min(hardClear, ROAD_FLAT_HALF + ROAD_SHOULDER + 4) : hardClear
  const exactHalfGrid = edgeHardClear === hardClear
  const halfGridW = GRID * 2

  cost.fill(Infinity)
  parent.fill(-1)
  closed.fill(0)
  heap.clear()

  cost[startIdx] = 0
  spill[startIdx] = startSurface
  heap.push(startIdx, 0)

  let seaTarget = -1
  let tribTarget = -1
  let tribHost = -1
  let tribSurf = 0
  let bestLakeCell = -1
  let bestLakeScore = Infinity

  const existingPools = options.existingPools ?? []
  const minStepsSq = sq(MIN_WATERSHED_LENGTH)

  while (heap.size > 0) {
    const u = heap.pop()
    if (closed[u]) continue
    closed[u] = 1

    const ux = u % GRID
    const uz = (u - ux) / GRID
    const uCost = cost[u]
    const uSpill = spill[u]
    const wx = cellToWorld(ux, half, cellC)
    const wz = cellToWorld(uz, half, cellC)
    const distFromStartSq = sq(wx - startX) + sq(wz - startZ)

    // 1. Ocean sink reached!
    if ((flags[u] & FLAG_OCEAN) !== 0 && distFromStartSq >= minStepsSq * 0.5) {
      seaTarget = u
      break
    }

    // 2. Natural tributary confluence into an already-routed river at an acute angle (< 80 deg).
    if (options.allowTributary && riverOwner[u] >= 0 && distFromStartSq >= minStepsSq * 0.5) {
      const hostY = riverSurf[u]
      const pu = parent[u]
      if (pu >= 0 && hostY <= uSpill - 1.0) {
        const px = pu % GRID, pz = (pu - px) / GRID
        const [inX, inZ] = normalize2(ux - px, uz - pz)
        const dot = inX * riverDirX[u] + inZ * riverDirZ[u]
        if (dot > 0.17) {
          tribTarget = u
          tribHost = riverOwner[u]
          tribSurf = hostY
          break
        }
      }
    }

    // Track lowest well-placed inland basin depression in case no ocean/tributary path exists.
    if (
      distFromStartSq >= minStepsSq &&
      roadDist[u] > ROAD_FLAT_HALF + ROAD_SHOULDER + 28 &&
      (flags[u] & (FLAG_HARD_BLOCK | FLAG_CALDERA | FLAG_ROAD)) === 0 &&
      ux >= 4 && ux <= GRID - 5 && uz >= 4 && uz <= GRID - 5
    ) {
      const hU = heights[u]
      // Prefer lower depressions well below the start elevation and clear of existing pools.
      if (hU < startSurface - 4) {
        const clearPools = existingPools.every(p => sq(p.x - wx) + sq(p.z - wz) > sq(p.radius + 42))
        if (clearPools) {
          const score = hU + uCost * 0.004
          if (score < bestLakeScore) {
            bestLakeScore = score
            bestLakeCell = u
          }
        }
      }
    }

    // Stop exploring excessively long detours once we've covered plenty of terrain.
    if (uCost > ctx.data.size * 3.5) continue

    const pu = parent[u]
    let inDirX = 0, inDirZ = 0, hasInDir = false
    if (pu >= 0) {
      const pux = pu % GRID, puz = (pu - pux) / GRID
      const [ix, iz] = normalize2(ux - pux, uz - puz)
      inDirX = ix; inDirZ = iz; hasInDir = true
    } else if (options.initDirX !== undefined && options.initDirZ !== undefined) {
      inDirX = options.initDirX; inDirZ = options.initDirZ; hasInDir = true
    }

    for (let dir = 0; dir < 8; dir++) {
      const vx = ux + DX8[dir]
      const vz = uz + DZ8[dir]
      if (vx < 1 || vx > GRID - 2 || vz < 1 || vz > GRID - 2) continue
      const v = vz * GRID + vx
      if (closed[v]) continue

      const vf = flags[v]
      if ((vf & FLAG_HARD_BLOCK) !== 0) continue
      if (!options.allowCalderaStart && (vf & FLAG_CALDERA) !== 0) continue

      const stepInv = 1 / DIST8[dir]
      const outDirX = DX8[dir] * stepInv
      const outDirZ = DZ8[dir] * stepInv
      // Prevent sharp hairpins / fold-backs that cause riverStripAt self-overlap on steep flanks.
      if (hasInDir && inDirX * outDirX + inDirZ * outDirZ < 0.25) continue

      const hv = heights[v]
      const stepDist = DIST8[dir] * cellC
      const isRoad = (vf & FLAG_ROAD) !== 0
      const effectiveH = isRoad && fordRoadY[v] > hv ? fordRoadY[v] : hv
      const cut = effectiveH - uSpill
      // Coarse 32 m grid allows modest road saddles so valid Alpine fords route; exact 6 m check below blocks trenches.
      const limit = isRoad ? Math.min(2.0, maxSaddle) : maxSaddle
      if (cut > limit) continue

      let edgeCost: number
      if (cut <= 0) {
        const slope = Math.max(0, (heights[u] - hv) / stepDist)
        edgeCost = stepDist * (1.0 - 0.14 * Math.min(1, slope))
      } else {
        edgeCost = stepDist + BREACH_WEIGHT * cut * cut
      }
      if (isRoad) edgeCost += stepDist * ROAD_PENALTY_FACTOR

      const nextCost = uCost + edgeCost
      if (nextCost >= cost[v]) continue

      // Verify the segment midpoint clears every hard-blocked road (no diagonal road jump).
      if (!options.allowCalderaStart || u !== startIdx) {
        const hIdx = (uz * 2 + 1 + DZ8[dir]) * halfGridW + (ux * 2 + 1 + DX8[dir])
        if (hardHalfGrid[hIdx]) {
          if (exactHalfGrid) continue
          const vwx = cellToWorld(vx, half, cellC)
          const vwz = cellToWorld(vz, half, cellC)
          if (withinRoads(hardRoads, (wx + vwx) * 0.5, (wz + vwz) * 0.5, edgeHardClear)) continue
        }
      }

      cost[v] = nextCost
      spill[v] = cut <= 0 ? Math.min(uSpill, hv) : uSpill
      parent[v] = u
      heap.push(v, nextCost)
    }
  }

  let endCell = -1
  let outcome: 'sea' | 'tributary' | 'lake' = 'lake'
  if (seaTarget >= 0) {
    endCell = seaTarget
    outcome = 'sea'
  } else if (tribTarget >= 0) {
    endCell = tribTarget
    outcome = 'tributary'
  } else if (bestLakeCell >= 0) {
    endCell = bestLakeCell
    outcome = 'lake'
  } else {
    return null
  }

  // Reconstruct coarse cell path from end back to start.
  const rev: { x: number; z: number }[] = []
  let cur = endCell
  let guard = CELLS
  while (cur >= 0 && guard-- > 0) {
    const gx = cur % GRID
    const gz = (cur - gx) / GRID
    rev.push({ x: cellToWorld(gx, half, cellC), z: cellToWorld(gz, half, cellC) })
    if (cur === startIdx) break
    cur = parent[cur]
  }
  if (rev.length < 3) return null
  rev.reverse()
  // Anchor exact headwater start coordinate and drop an initial coarse snap if it folds backward.
  rev[0] = { x: startX, z: startZ }
  while (rev.length >= 3) {
    const [d0x, d0z] = normalize2(rev[1].x - rev[0].x, rev[1].z - rev[0].z)
    const [d1x, d1z] = normalize2(rev[2].x - rev[1].x, rev[2].z - rev[1].z)
    const badInit = options.initDirX !== undefined && options.initDirZ !== undefined
      && d0x * options.initDirX + d0z * options.initDirZ < 0.25
    if (badInit || d0x * d1x + d0z * d1z < 0.25) rev.splice(1, 1)
    else break
  }

  // Extend ocean mouths 2 steps (~20 m) deeper into sub-sea water (<= -1.8 m) so coastal clipping is seamless.
  if (outcome === 'sea' && rev.length >= 2) {
    const a = rev[rev.length - 2]
    const b = rev[rev.length - 1]
    const [dx, dz] = normalize2(b.x - a.x, b.z - a.z)
    for (let k = 1; k <= 2; k++) {
      const nx = b.x + dx * (k * 10)
      const nz = b.z + dz * (k * 10)
      if (Math.abs(nx) < half - 8 && Math.abs(nz) < half - 8) {
        if (withinRoads(hardRoads, nx, nz, edgeHardClear)) break
        rev.push({ x: nx, z: nz })
        if (ctx.sampler.heightAt(nx, nz) <= -2.0) break
      }
    }
  }

  // Smooth coarse cell turns and relax gently into fine 4 m terrain gullies.
  const refined = refineRiverPolyline(ctx, rev, outcome === 'sea', edgeHardClear, options.allowCalderaStart ? 6 : 0)
  if (refined.length < 8) return null

  if (outcome === 'lake') {
    const end = refined[refined.length - 1]
    const endH = ctx.sampler.heightAt(end.x, end.z)
    const lakeRoadPad = ctx.fords ? ROAD_FLAT_HALF + ROAD_SHOULDER + 12 : ROAD_CLEAR_NO_FORD + 4
    // Measure open bowl width around the depression to size a broad, natural terminal lake (26..48 m).
    let openSum = 0
    for (let k = 0; k < 8; k++) {
      const ang = (k * Math.PI) / 4
      const ca = Math.cos(ang), sa = Math.sin(ang)
      let reach = 26
      for (let r = 20; r <= 52; r += 4) {
        const qx = end.x + ca * r, qz = end.z + sa * r
        if (Math.abs(qx) > half - 18 || Math.abs(qz) > half - 18) break
        if (withinRoads(ctx.allRoads, qx, qz, lakeRoadPad)) break
        if (ctx.sampler.heightAt(qx, qz) > endH + 8) break
        reach = r
      }
      openSum += reach
    }
    const avgReach = openSum / 8
    const lakeRadius = Math.max(26, Math.min(48, avgReach * 0.85))
    return { pts: refined, outcome: 'lake', lakeRadius }
  }

  if (outcome === 'tributary') {
    return { pts: refined, outcome: 'tributary', hostRiver: tribHost, endSurface: tribSurf }
  }

  return { pts: refined, outcome: 'sea', endSurface: -1.2 }
}

/**
 * Chaikin-smooth the coarse path, resample to ~6 m segments, and perform 2 bounded lateral
 * valley-seeking relaxation passes so the river locks onto real 4 m heightfield gullies.
 */
export function refineRiverPolyline(
  ctx: WatershedContext,
  coarse: readonly { x: number; z: number }[],
  seaMouth: boolean,
  hardClear = ctx.hardClear,
  skipStartRoadChecks = 0,
): { x: number; z: number }[] {
  let pts = coarse.map(p => ({ x: p.x, z: p.z }))

  // 2 Chaikin corner-cutting passes preserving exact endpoints.
  for (let pass = 0; pass < 2; pass++) {
    const next: { x: number; z: number }[] = [pts[0]]
    for (let i = 0; i < pts.length - 1; i++) {
      const a = pts[i], b = pts[i + 1]
      if (i > 0) next.push({ x: a.x * 0.75 + b.x * 0.25, z: a.z * 0.75 + b.z * 0.25 })
      if (i < pts.length - 2) next.push({ x: a.x * 0.25 + b.x * 0.75, z: a.z * 0.25 + b.z * 0.75 })
    }
    next.push(pts[pts.length - 1])
    pts = next
  }

  // Resample to uniform 6 m spacing.
  const STEP = 6
  const sampled: { x: number; z: number }[] = [pts[0]]
  let carry = 0
  for (let i = 1; i < pts.length; i++) {
    const a = pts[i - 1], b = pts[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const segLen = Math.hypot(dx, dz)
    if (segLen < 1e-4) continue
    let dist = STEP - carry
    while (dist <= segLen) {
      const t = dist / segLen
      sampled.push({ x: a.x + dx * t, z: a.z + dz * t })
      dist += STEP
    }
    carry = segLen - (dist - STEP)
  }
  const lastRaw = pts[pts.length - 1]
  const lastOut = sampled[sampled.length - 1]
  if (Math.hypot(lastRaw.x - lastOut.x, lastRaw.z - lastOut.z) > 2) {
    sampled.push({ x: lastRaw.x, z: lastRaw.z })
  }

  // 2 passes of bounded lateral valley relaxation (±4.5 m) toward local minimum of high-res heights,
  // skipping endpoints, roads, and sub-sea estuary tips.
  const s = ctx.sampler
  const half = ctx.half
  const res = ctx.data.resolution
  const invCell = 1 / ctx.data.cell
  const roadClear = ROAD_FLAT_HALF + ROAD_SHOULDER + 6

  for (let pass = 0; pass < 2; pass++) {
    const copy = sampled.map(p => ({ x: p.x, z: p.z }))
    const endFreeze = seaMouth ? Math.max(2, sampled.length - 4) : sampled.length - 2
    for (let i = 2; i < endFreeze; i++) {
      const prev = copy[i - 1], cur = copy[i], next = copy[i + 1]
      const [d0x, d0z] = normalize2(cur.x - prev.x, cur.z - prev.z)
      const [d1x, d1z] = normalize2(next.x - cur.x, next.z - cur.z)
      if (d0x * d1x + d0z * d1z < 0.35) continue
      const [tx, tz] = normalize2(next.x - prev.x, next.z - prev.z)
      const nx = -tz, nz = tx
      const ix = Math.max(0, Math.min(res - 1, Math.round((cur.x + half) * invCell)))
      const iz = Math.max(0, Math.min(res - 1, Math.round((cur.z + half) * invCell)))
      if (ctx.data.roadDist[iz * res + ix] < roadClear) continue
      const curH = s.heightAt(cur.x, cur.z)
      const prevH = s.heightAt(prev.x, prev.z)
      const nextH = s.heightAt(next.x, next.z)
      const span = Math.max(1, Math.hypot(next.x - prev.x, next.z - prev.z))
      // Keep steep flank chutes straight so lateral shifts cannot induce bends on drops.
      if (Math.abs(prevH - nextH) / span > 0.35) continue

      let bestOff = 0
      let bestH = curH
      for (const off of [-4.5, -2.5, 2.5, 4.5]) {
        const qx = cur.x + nx * off, qz = cur.z + nz * off
        if (Math.abs(qx) > half - 12 || Math.abs(qz) > half - 12) continue
        if (withinRoads(ctx.hardRoads, qx, qz, hardClear + 2)) continue
        const qh = s.heightAt(qx, qz)
        if (qh < bestH - 0.15) {
          bestH = qh
          bestOff = off
        }
      }
      // Blend lateral shift with mild curvature smoothing so the channel never kinks.
      const midX = (prev.x + next.x) * 0.5
      const midZ = (prev.z + next.z) * 0.5
      const shift = bestOff * 0.45
      const candX = cur.x + nx * shift + (midX - cur.x) * 0.18
      const candZ = cur.z + nz * shift + (midZ - cur.z) * 0.18
      if (withinRoads(ctx.hardRoads, candX, candZ, hardClear + 0.5)) continue
      sampled[i].x = candX
      sampled[i].z = candZ
    }
  }

  // Final hard-road clearance, ford carriageway height, and non-self-overlap validation across all refined points.
  let monoY = s.heightAt(sampled[0].x, sampled[0].z) - 1.0
  const fordHalf = ROAD_FLAT_HALF + 2
  for (let i = 0; i < sampled.length; i++) {
    const p = sampled[i]
    if (i >= skipStartRoadChecks && withinRoads(ctx.hardRoads, p.x, p.z, hardClear)) return []
    const g = s.heightAt(p.x, p.z)
    if (ctx.fords && ctx.fordRoads.length > 0) {
      const fd = minRoadDistance(ctx.fordRoads, p.x, p.z, fordHalf + 20)
      if (fd < fordHalf) {
        const roadY = nearestRoadHeight(ctx.fordRoads, p.x, p.z, ROAD_FLAT_HALF + 6)
        // Reject if approaching water would arrive deep below a canyon/embankment road carriageway.
        const roadCutLimit = skipStartRoadChecks > 0 ? 1.5 : 0.95
        if (roadY > monoY + roadCutLimit) return []
        monoY = Math.min(monoY - 0.012, roadY)
      } else {
        // Match lava.ts:866 shallowing toward a ford so valid Alpine fords are preserved.
        const u = Math.max(0, Math.min(1, (fd - fordHalf) / 20))
        const drop = u * u * (3 - 2 * u)
        monoY = Math.min(monoY - 0.012, g - drop)
      }
    }
    for (let j = i + 4; j < sampled.length; j++) {
      if (sq(sampled[j].x - p.x) + sq(sampled[j].z - p.z) < 13 * 13) return []
    }
  }

  return sampled
}

/**
 * Curvature-limited smoothing + Catmull-Rom arc-length resampling for already-accepted volcanic
 * lava flows (#1319). Runs after all rivers are planned so coarse watershed registration and
 * river/pool selection stay bit-identical across seeds.
 */
export function smoothVolcanicRiverPolyline(
  ctx: WatershedContext,
  pts: readonly { x: number; z: number }[],
  seaMouth: boolean,
  hardClear = ctx.hardClear,
  skipStartRoadChecks = 0,
): { x: number; z: number }[] {
  if (!ctx.volcanic || pts.length < 4) return pts.map(p => ({ x: p.x, z: p.z }))
  const STEP = 6
  const half = ctx.half
  const smoothed = pts.map(p => ({ x: p.x, z: p.z }))
  const startFreeze = Math.max(1, skipStartRoadChecks)
  const endFreeze = seaMouth ? Math.max(startFreeze + 1, smoothed.length - 3) : smoothed.length - 1
  for (let pass = 0; pass < 6; pass++) {
    const prevCopy = smoothed.map(p => ({ x: p.x, z: p.z }))
    for (let i = startFreeze; i < endFreeze; i++) {
      const a = prevCopy[i - 1], b = prevCopy[i], c = prevCopy[i + 1]
      const [d0x, d0z] = normalize2(b.x - a.x, b.z - a.z)
      const [d1x, d1z] = normalize2(c.x - b.x, c.z - b.z)
      const dot = d0x * d1x + d0z * d1z
      const w = dot < 0.94 ? 0.55 : 0.28
      const midX = (a.x + c.x) * 0.5
      const midZ = (a.z + c.z) * 0.5
      const candX = b.x + (midX - b.x) * w
      const candZ = b.z + (midZ - b.z) * w
      if (Math.abs(candX) > half - 12 || Math.abs(candZ) > half - 12) continue
      if (i >= skipStartRoadChecks && withinRoads(ctx.hardRoads, candX, candZ, hardClear + 0.5)) continue
      smoothed[i].x = candX
      smoothed[i].z = candZ
    }
  }
  // Resample smoothed curve uniformly at STEP metres using Catmull-Rom interpolation.
  const dense: { x: number; z: number }[] = [smoothed[0]]
  const m = smoothed.length
  for (let i = 0; i < m - 1; i++) {
    const p0 = smoothed[i > 0 ? i - 1 : 0]
    const p1 = smoothed[i]
    const p2 = smoothed[i + 1]
    const p3 = smoothed[i + 2 < m ? i + 2 : m - 1]
    const subs = 4
    for (let k = 1; k <= subs; k++) {
      const t = k / subs
      const t2 = t * t, t3 = t2 * t
      const x = 0.5 * ((2 * p1.x) + (-p0.x + p2.x) * t + (2 * p0.x - 5 * p1.x + 4 * p2.x - p3.x) * t2 + (-p0.x + 3 * p1.x - 3 * p2.x + p3.x) * t3)
      const z = 0.5 * ((2 * p1.z) + (-p0.z + p2.z) * t + (2 * p0.z - 5 * p1.z + 4 * p2.z - p3.z) * t2 + (-p0.z + 3 * p1.z - 3 * p2.z + p3.z) * t3)
      dense.push({ x, z })
    }
  }
  const uniformPts: { x: number; z: number }[] = [dense[0]]
  let carryU = 0
  for (let i = 1; i < dense.length; i++) {
    const a = dense[i - 1], b = dense[i]
    const dx = b.x - a.x, dz = b.z - a.z
    const segLen = Math.hypot(dx, dz)
    if (segLen < 1e-4) continue
    let dist = STEP - carryU
    while (dist <= segLen) {
      const t = dist / segLen
      uniformPts.push({ x: a.x + dx * t, z: a.z + dz * t })
      dist += STEP
    }
    carryU = segLen - (dist - STEP)
  }
  const endP = smoothed[m - 1]
  const lastU = uniformPts[uniformPts.length - 1]
  if (Math.hypot(endP.x - lastU.x, endP.z - lastU.z) > 2) uniformPts.push({ x: endP.x, z: endP.z })
  else { lastU.x = endP.x; lastU.z = endP.z }
  let smoothedSafe = uniformPts.length >= 4
  for (let i = 0; i < uniformPts.length && smoothedSafe; i++) {
    const p = uniformPts[i]
    if (i >= skipStartRoadChecks && withinRoads(ctx.hardRoads, p.x, p.z, hardClear)) { smoothedSafe = false; break }
    for (let j = i + 4; j < uniformPts.length; j++) {
      if (sq(uniformPts[j].x - p.x) + sq(uniformPts[j].z - p.z) < 13 * 13) { smoothedSafe = false; break }
    }
  }
  return smoothedSafe ? uniformPts : pts.map(p => ({ x: p.x, z: p.z }))
}

/**
 * Verify a flank spring site has solid back-slope mass and lateral shoulder support
 * for Pillar 2's enlarged vaulted caverns (rejecting thin knife-edge mountain spurs).
 */
export function hasSpringHeadwaterSupport(
  s: HeightSampler,
  x: number,
  z: number,
  dirX: number,
  dirZ: number,
  surfaceY: number,
  chamberRadius: number,
  chamberHeight: number,
  poolCenterBack: number,
  halfWidth: number,
): boolean {
  const backX = x - dirX * (poolCenterBack + chamberRadius * 0.45)
  const backZ = z - dirZ * (poolCenterBack + chamberRadius * 0.45)
  const backH = s.heightAt(backX, backZ)
  if (backH < surfaceY + Math.min(chamberHeight * 0.38, 5.0)) return false

  // Check lateral flanks at both chamber center and portal mouth.
  const flankChamber = chamberRadius + 3.5
  const cx = x - dirX * poolCenterBack
  const cz = z - dirZ * poolCenterBack
  const leftChamberH = s.heightAt(cx + dirZ * flankChamber, cz - dirX * flankChamber)
  const rightChamberH = s.heightAt(cx - dirZ * flankChamber, cz + dirX * flankChamber)
  if (Math.min(leftChamberH, rightChamberH) < surfaceY + 0.5) return false

  const flankMouth = halfWidth + 4.5
  const leftMouthH = s.heightAt(x + dirZ * flankMouth, z - dirX * flankMouth)
  const rightMouthH = s.heightAt(x - dirZ * flankMouth, z + dirX * flankMouth)
  // Require at least modest hillside support near the portal shoulders (not hanging off a spire).
  if (Math.min(leftMouthH, rightMouthH) < surfaceY - 4.5) return false

  // Ensure genuine downhill gradient forward of the mouth.
  const frontH = s.heightAt(x + dirX * 14, z + dirZ * 14)
  return backH - frontH >= 3.5
}
