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
import { distanceToPolyline, normalize2, sq } from './raster'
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

function minRoadDistance(roads: readonly RoadBounds[], x: number, z: number, cutoff: number): number {
  let best = Infinity
  for (let i = 0; i < roads.length; i++) {
    const rb = roads[i]
    if (x < rb.minX - cutoff || x > rb.maxX + cutoff || z < rb.minZ - cutoff || z > rb.maxZ + cutoff) continue
    const d = distanceToPolyline(rb.road.points, rb.road.closed, x, z)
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
  /** Minimum clearance from `hardRoads` required along every non-caldera river point. */
  readonly hardClear: number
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
  const hardRoads = buildRoadBounds(
    fords ? data.roads.filter(r => r.kind !== 'plain' && r.kind !== 'hill') : data.roads,
  )
  const fordRoads = buildRoadBounds(
    fords ? data.roads.filter(r => r.kind === 'plain' || r.kind === 'hill') : [],
  )
  const hardClear = fords ? ROAD_FLAT_HALF + ROAD_SHOULDER + 5 : ROAD_CLEAR_NO_FORD
  // Mild coarse-grid padding; exact edge-midpoint and 6 m refined checks enforce strict road clearance without strangling flanks.
  const hardCellPad = hardClear + cellC * 0.2
  const fordCellPad = ROAD_FLAT_HALF + ROAD_SHOULDER + 2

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
      if (minRoadDistance(hardRoads, wx, wz, hardCellPad) < hardCellPad) {
        f |= FLAG_HARD_BLOCK
      } else if (fords && minRoadDistance(fordRoads, wx, wz, fordCellPad) < fordCellPad) {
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
    hardClear,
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
  const { cellC, half, heights, flags, roadDist, fordRoadY, hardRoads, hardClear, riverOwner, riverSurf, riverDirX, riverDirZ, cost, spill, parent, closed, heap } = ctx
  const sx = worldToCell(startX, half, cellC)
  const sz = worldToCell(startZ, half, cellC)
  const startIdx = sz * GRID + sx
  const maxSaddle = ctx.volcanic ? MAX_SADDLE_CUT_LAVA : MAX_SADDLE_CUT_WATER
  const edgeHardClear = options.allowCalderaStart ? Math.min(hardClear, ROAD_FLAT_HALF + ROAD_SHOULDER + 4) : hardClear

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

      // Verify the segment midpoint clears every hard-blocked road (no diagonal road jump).
      const vwx = cellToWorld(vx, half, cellC)
      const vwz = cellToWorld(vz, half, cellC)
      if (!options.allowCalderaStart || u !== startIdx) {
        if (minRoadDistance(hardRoads, (wx + vwx) * 0.5, (wz + vwz) * 0.5, edgeHardClear) < edgeHardClear) continue
      }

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
      if (nextCost < cost[v]) {
        cost[v] = nextCost
        spill[v] = cut <= 0 ? Math.min(uSpill, hv) : uSpill
        parent[v] = u
        heap.push(v, nextCost)
      }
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
        if (minRoadDistance(hardRoads, nx, nz, edgeHardClear) < edgeHardClear) break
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
        if (ctx.data.roads.some(rd => distanceToPolyline(rd.points, rd.closed, qx, qz) < lakeRoadPad)) break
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
        if (minRoadDistance(ctx.hardRoads, qx, qz, hardClear + 2) < hardClear + 2) continue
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
      if (minRoadDistance(ctx.hardRoads, candX, candZ, hardClear + 0.5) < hardClear + 0.5) continue
      sampled[i].x = candX
      sampled[i].z = candZ
    }
  }

  // Final hard-road clearance, ford carriageway height, and non-self-overlap validation across all refined points.
  let monoY = s.heightAt(sampled[0].x, sampled[0].z) - 1.0
  const fordHalf = ROAD_FLAT_HALF + 2
  for (let i = 0; i < sampled.length; i++) {
    const p = sampled[i]
    if (i >= skipStartRoadChecks && minRoadDistance(ctx.hardRoads, p.x, p.z, hardClear) < hardClear) return []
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
