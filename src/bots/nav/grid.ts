/**
 * Open terrain navigator: plans a route any vehicle profile can travel, on or off road.
 *
 * Two lattices share one origin at the world's corner:
 *
 *   fine    nodes FINE (4 m) apart, exactly on the terrain's own height samples, so a fine
 *           node height is the collider height and an axis step between two of them follows
 *           a collider triangle edge. Ground and liquid heights are sampled lazily and cached.
 *   coarse  CELL (8 m) cells whose centres are every other fine node. A* runs on these,
 *           8 connected. A step between two cell centres passes through the fine node
 *           between them, so every step is checked as two 4 m half steps and a cliff
 *           narrower than a cell cannot be jumped.
 *
 * Step cost is horizontal metres times a grade factor times the road multiplier. Climbing
 * above `maxGrade` or descending or traversing above 1.5 times it is impassable; below that
 * the factor rises with the square of the grade, so a climb is cheapest at about half the
 * limit and a direct line up a steep face loses to switchbacks. Road cells are only those
 * whose ground agrees with the road's own height, so the stacked turns of the volcano spiral
 * never count as one road, and the bank between turns fails the grade check.
 *
 * The cell path is then string pulled: a straight segment replaces a run of cells only when
 * it passes the same checks sampled on the real surface and costs no more than the cells it
 * replaces (so a road or a switchback is not cut). Finally it is thinned to waypoints about
 * 10 to 25 m apart, each with a surface height.
 *
 * Deterministic: no clocks, no random numbers, fixed tie breaking.
 */
import { longFrames } from '../../core/longFrames'
import type { NavPoint, NavProfile, Navigator, Route, RoutePlan } from '../pilot/types'
import type { Terrain, TerrainStaticObstacle } from '../../world/Terrain'
import { wrapDelta } from '../../../shared/wrap'
import { NodeHeap } from './heap'
import { isRoadFord } from './fords'
import { onSeaSettled, seaLevel } from '../../world/seaLevel'
import { waterSeaFrozen } from '../../world/water/params'

/** Coarse cell size in metres. Twice the terrain sample spacing; see the report in tests/bots/nav. */
export const CELL = 8
const FINE = CELL / 2
/** Bots keep this far inside the world edge (as isSafeGround in BotBrain does). */
export const EDGE_MARGIN = 3
/** A 'blocked' vehicle needs ground at least this far above the liquid. */
export const WET_CLEARANCE = 0.5
/** A cell is road only when the road surface is within this of the cell's ground. */
const ROAD_HEIGHT_TOLERANCE = 2
/** Road paint reaches width / 2; the level strip a little further. */
const ROAD_REACH = 2
/**
 * Searches stop after this many expansions and return the closest place reached. A ground
 * vehicle's whole reachable island is 15,000 to 22,000 cells, so a full flood (the cost of
 * proving a goal unreachable) fits; a hovercraft on open sea can be capped. Measured cost
 * is in tests/bots/nav/navigator.test.ts.
 */
export const MAX_EXPANSIONS = 30000
/** Grade weights: factor = 1 + K * (grade / limit)^2 for each component. */
const CLIMB_K = 3
const DESCENT_K = 1
const CROSS_K = 1.5
/** String pulling may replace a run of cells when the straight line costs at most this much more. */
const PULL_SLACK = 1.02
/** Look at most this many cells ahead when string pulling. */
const PULL_LOOK = 24
/** Waypoint spacing after thinning. */
const MIN_SPACING = 10
const MAX_SPACING = 25
/** Aircraft routes: one point every FLY_STEP metres. */
const FLY_STEP = 40
/** Search this many cells around an unusable start for a usable one. */
const SNAP_CELLS = 3
/**
 * An unusable goal (in lava, on a cliff) is replaced by the usable cell nearest it within
 * this many cells, so the search heads somewhere instead of flooding the island.
 */
const GOAL_SNAP_CELLS = 8
/** How far a wheeled vehicle afloat looks for somewhere to stand, cells: across the widest floe basin. */
const AFLOAT_SNAP_CELLS = 32
/** Edge costs are cached for this many distinct profiles (2 MB each on the default island). */
const EDGE_CACHES = 4

export interface NavigatorOptions {
  /** Expansion cap per query. Defaults to MAX_EXPANSIONS. */
  maxExpansions?: number
  /** Enable the render loop queue. Headless simulations have no frame pump. */
  sliced?: boolean
}

export interface GridNavigator extends Navigator {
  /** Spend one shared frame allowance. Returns the number of work chunks processed. */
  advanceRoutes(ms?: number, chunks?: number, now?: () => number): number
  /** Stop listening for terrain regeneration. */
  dispose(): void
  /** What the last `route` call did, for tests and profiling. */
  readonly lastQuery: { expansions: number; capped: boolean }
  /** Bytes held by the caches (allocated up front, filled lazily). */
  readonly memoryBytes: number
}

const LIQUID_BLOCKED = 0
const LIQUID_SURFACE = 1
const LIQUID_IGNORED = 2

/** Per query limits derived from a profile. */
interface Limits {
  mode: number
  climb: number
  descent: number
  slope: number
  slopeSq: number
  invClimb: number
  invDescent: number
  invSlope: number
  road: number
}

const MIN_SPACING_SQ = MIN_SPACING * MIN_SPACING
const INV_CELL = 1 / CELL
const INV_FINE = 1 / FINE
const DIAG_EXTRA = Math.SQRT2 - 1

const limitsCache: Limits = {
  mode: LIQUID_BLOCKED, climb: 0, descent: 0, slope: 0, slopeSq: 0, invClimb: 0, invDescent: 0, invSlope: 0, road: 0,
}
let cachedMaxGrade = NaN, cachedLiquid = '', cachedRoadCost = NaN

function limitsFor(profile: NavProfile): Limits {
  if (profile.maxGrade === cachedMaxGrade && profile.liquid === cachedLiquid && profile.roadCost === cachedRoadCost) {
    return limitsCache
  }
  cachedMaxGrade = profile.maxGrade
  cachedLiquid = profile.liquid
  cachedRoadCost = profile.roadCost
  const climb = Math.max(0.01, profile.maxGrade)
  const descent = climb * 1.5
  const slope = climb * 1.5
  limitsCache.mode = profile.liquid === 'blocked' ? LIQUID_BLOCKED : profile.liquid === 'surface' ? LIQUID_SURFACE : LIQUID_IGNORED
  limitsCache.climb = climb
  limitsCache.descent = descent
  limitsCache.slope = slope
  limitsCache.slopeSq = slope * slope
  limitsCache.invClimb = 1 / climb
  limitsCache.invDescent = 1 / descent
  limitsCache.invSlope = 1 / slope
  limitsCache.road = Math.min(1, Math.max(0.05, profile.roadCost))
  return limitsCache
}

const SQRT2 = Math.SQRT2
const INV_SQRT2 = 1 / SQRT2
const DIAG_RUN = FINE * SQRT2
const INV_DIAG_RUN = 1 / DIAG_RUN
const DIAG_QUARTER = DIAG_RUN * 0.5
const INV_DIAG_QUARTER = 1 / DIAG_QUARTER
const INV_TWO_FINE = 1 / (2 * FINE)
const DX = [1, -1, 0, 0, 1, 1, -1, -1]
const DZ = [0, 0, 1, -1, 1, -1, 1, -1]

const OBS_TARGET_CELL = 32
const OBS_MAX_GRID = 64
const OBS_CELL_PAD = 1e-4
/** How far a listed top may stand above a vehicle's middle and still be the deck it is on, m: a deck is listed 3 m above its floor. */
const STANDS_OVER = 3.5

interface ObstacleSpatialHash {
  readonly gridN: number
  readonly invCell: number
  readonly starts: Int32Array
  readonly items: Int32Array
}

function buildSpatialHash(
  obs: readonly { x: number; z: number; r: number }[],
  size: number,
  halfSize: number,
): ObstacleSpatialHash | null {
  const len = obs.length
  if (len === 0 || !(size > 0)) return null
  const gridN = Math.max(1, Math.min(OBS_MAX_GRID, Math.ceil(size / OBS_TARGET_CELL)))
  const invCell = gridN / size
  const totalCells = gridN * gridN
  const counts = new Int32Array(totalCells)

  for (let i = 0; i < len; i++) {
    const o = obs[i]
    if (!(o.r > 0)) continue
    const padR = o.r + OBS_CELL_PAD
    if (padR * 2 >= size) {
      for (let c = 0; c < totalCells; c++) counts[c]++
      continue
    }
    const ox = o.x - Math.round(o.x / size) * size
    const oz = o.z - Math.round(o.z / size) * size
    const x0 = Math.floor((ox - padR + halfSize) * invCell)
    const x1 = Math.floor((ox + padR + halfSize) * invCell)
    const z0 = Math.floor((oz - padR + halfSize) * invCell)
    const z1 = Math.floor((oz + padR + halfSize) * invCell)
    const spanX = Math.min(gridN, x1 - x0 + 1)
    const spanZ = Math.min(gridN, z1 - z0 + 1)
    for (let dz = 0; dz < spanZ; dz++) {
      let cz = (z0 + dz) % gridN
      if (cz < 0) cz += gridN
      const row = cz * gridN
      for (let dx = 0; dx < spanX; dx++) {
        let cx = (x0 + dx) % gridN
        if (cx < 0) cx += gridN
        counts[row + cx]++
      }
    }
  }

  const starts = new Int32Array(totalCells + 1)
  let total = 0
  for (let c = 0; c < totalCells; c++) {
    starts[c] = total
    total += counts[c]
  }
  starts[totalCells] = total
  const items = new Int32Array(total)
  const cursor = starts.subarray(0, totalCells).slice()

  for (let i = 0; i < len; i++) {
    const o = obs[i]
    if (!(o.r > 0)) continue
    const padR = o.r + OBS_CELL_PAD
    if (padR * 2 >= size) {
      for (let c = 0; c < totalCells; c++) items[cursor[c]++] = i
      continue
    }
    const ox = o.x - Math.round(o.x / size) * size
    const oz = o.z - Math.round(o.z / size) * size
    const x0 = Math.floor((ox - padR + halfSize) * invCell)
    const x1 = Math.floor((ox + padR + halfSize) * invCell)
    const z0 = Math.floor((oz - padR + halfSize) * invCell)
    const z1 = Math.floor((oz + padR + halfSize) * invCell)
    const spanX = Math.min(gridN, x1 - x0 + 1)
    const spanZ = Math.min(gridN, z1 - z0 + 1)
    for (let dz = 0; dz < spanZ; dz++) {
      let cz = (z0 + dz) % gridN
      if (cz < 0) cz += gridN
      const row = cz * gridN
      for (let dx = 0; dx < spanX; dx++) {
        let cx = (x0 + dx) % gridN
        if (cx < 0) cx += gridN
        items[cursor[row + cx]++] = i
      }
    }
  }

  return { gridN, invCell, starts, items }
}

/**
 * The water at rest at (x, z) as the route planner sees it, -Infinity where there is none.
 *
 * A frozen sea is ice to drive on (#892): `liquidLevelAt` reports the sea's rest level over the
 * ice as over open water, so where the world's sea is frozen, the level is the sea's, and no open
 * water is there (`liquidKindAt` names water only in an open lead), there is no liquid. Without
 * this a wheeled bot saw the whole frozen sea as water and never planned a route across it; with
 * it, the leads, pools and basins are the only water out there, and routes go round them.
 */
export function navLiquidLevel(terrain: Terrain, x: number, z: number): number {
  const l = terrain.liquidLevelAt ? terrain.liquidLevelAt(x, z) : terrain.liquidHeightAt?.(x, z)
  if (l == null || Number.isNaN(l)) return -Infinity
  if (waterSeaFrozen.value && l === seaLevel() && terrain.liquidKindAt && terrain.liquidKindAt(x, z) !== 'water') return -Infinity
  return l
}

export function createNavigator(terrain: Terrain, options: NavigatorOptions = {}): GridNavigator {
  const maxExpansions = options.maxExpansions ?? MAX_EXPANSIONS
  let half = terrain.size / 2
  let nf = Math.floor(terrain.size / FINE) + 1
  let nc = Math.floor((nf - 1) / 2)
  let ground = new Float32Array(nf * nf)
  let liquid = new Float32Array(nf * nf)
  let obsBlocked = new Uint8Array(nf * nf)
  let road = new Uint8Array(nc * nc)
  let roadsReady = false
  /** Cells marked as road. With none, the heuristic needs no road discount. */
  let roadCells = 0
  let g = new Float32Array(nc * nc)
  let parent = new Int32Array(nc * nc)
  let seen = new Uint32Array(nc * nc)
  let closed = new Uint32Array(nc * nc)
  let stamp = 0
  /** Per profile: the cost of each of the 8 steps out of every cell. Zero until computed (all steps have positive length). */
  let edgeCaches: { key: string; cost: Float32Array }[] = []
  let groundObs: { x: number; z: number; r: number; r2: number; top: number }[] | null = null
  let flyObs: { x: number; z: number; r: number; r2: number; topY: number }[] | null = null
  let groundHash: ObstacleSpatialHash | null = null
  let flyHash: ObstacleSpatialHash | null = null
  const heap = new NodeHeap()
  const lastQuery = { expansions: 0, capped: false }

  // One search owns the heap, parent links and stamps at a time. A cache reset
  // restarts the unfinished query before any of those arrays can be read again.
  let active: RoutePlan | null = null
  /** What stands in the way is asked again, by an unfinished query too; the ground under it is still known. */
  function forgetObstacles() {
    active = null
    obsBlocked.fill(0)
    edgeCaches = []
    groundObs = null
    flyObs = null
    groundHash = null
    flyHash = null
  }

  function allocate() {
    half = terrain.size / 2
    nf = Math.floor(terrain.size / FINE) + 1
    nc = Math.floor((nf - 1) / 2)
    if (ground.length !== nf * nf) {
      ground = new Float32Array(nf * nf)
      liquid = new Float32Array(nf * nf)
      obsBlocked = new Uint8Array(nf * nf)
    }
    if (road.length !== nc * nc) {
      road = new Uint8Array(nc * nc)
      g = new Float32Array(nc * nc)
      parent = new Int32Array(nc * nc)
      seen = new Uint32Array(nc * nc)
      closed = new Uint32Array(nc * nc)
    }
    ground.fill(NaN)
    forgetObstacles()
    road.fill(0)
    seen.fill(0)
    closed.fill(0)
    stamp = 0
    roadsReady = false
    roadCells = 0
  }
  allocate()

  // The water at rest, where the terrain offers it: a route is cached per cell for minutes,
  // so the waves of the moment do not belong in it, and reading them (two clocks per call)
  // made a bot's first routes cost over 100 ms in one frame.
  const liquidAt = (x: number, z: number): number => navLiquidLevel(terrain, x, z)

  // The leads in a frozen sea are planned after the world is built and again when their settings
  // change; each plan bumps the terrain's lead revision. The cached cells from before it are stale
  // (open water where there is now ice, or ice where a lead now opens), so start again.
  let leadRevision = terrain.seaLeadRevision?.() ?? 0
  const freshLeads = (): void => {
    const rev = terrain.seaLeadRevision?.() ?? 0
    if (rev !== leadRevision) { leadRevision = rev; allocate() }
  }

  // ---- fine lattice ---------------------------------------------------------------------

  /** Load fine node k (row major) into the cache. */
  function load(k: number): void {
    if (ground[k] === ground[k]) return
    const x = -half + (k % nf) * FINE
    const z = -half + Math.floor(k / nf) * FINE
    ground[k] = terrain.heightAt(x, z)
    liquid[k] = liquidAt(x, z)
  }

  /** Surface the profile drives on at fine node k. */
  function surface(k: number, mode: number): number {
    load(k)
    const h = ground[k]
    if (mode === LIQUID_SURFACE) { const l = liquid[k]; return l > h ? l : h }
    return h
  }

  const clampF = (i: number) => (i < 0 ? 0 : i >= nf ? nf - 1 : i)
  const inside = (x: number, z: number) => Math.abs(x) <= half - EDGE_MARGIN && Math.abs(z) <= half - EDGE_MARGIN

  // Gradient of the last `stand` call (x, z), read by the cross slope cost. In a typed array, not
  // two captured variables: a fractional number stored into a closure is boxed, and stand runs
  // thousands of times a second while bots plan routes. The same doubles either way.
  const grad = new Float64Array(2)

  function ensureObstacles(): void {
    if (groundObs !== null) return
    const raw: readonly TerrainStaticObstacle[] = terrain.staticObstacles?.() ?? []
    const gOut: { x: number; z: number; r: number; r2: number; top: number }[] = []
    const fOut: { x: number; z: number; r: number; r2: number; topY: number }[] = []
    for (let i = 0; i < raw.length; i++) {
      const o = raw[i]
      if (!o.airOnly) gOut.push({ x: o.x, z: o.z, r: o.radius, r2: o.radius * o.radius, top: o.topY })
      if (o.groundOnly) continue
      const fr = o.radius + 14
      fOut.push({ x: o.x, z: o.z, r: fr, r2: fr * fr, topY: o.topY })
    }
    groundObs = gOut
    flyObs = fOut
    const size = terrain.size, halfSize = half
    groundHash = buildSpatialHash(gOut, size, halfSize)
    flyHash = buildSpatialHash(fOut, size, halfSize)
    obsBlocked.fill(0)
    if (gOut.length === 0 || !(size > 0)) return
    // Pre-rasterize ground obstacles onto the fine lattice with exact toroidal wrap semantics
    // so stand(fx, fz) runs in O(1) instead of scanning every static obstacle on each A* step.
    for (let i = 0; i < gOut.length; i++) {
      const o = gOut[i]
      if (!(o.r > 0)) continue
      if (o.r >= halfSize) {
        for (let fz = 0; fz < nf; fz++) {
          const z = -halfSize + fz * FINE
          const dz = wrapDelta(z, o.z, size)
          if (dz >= o.r || dz <= -o.r) continue
          const dz2 = dz * dz
          const row = fz * nf
          for (let fx = 0; fx < nf; fx++) {
            const x = -halfSize + fx * FINE
            const dx = wrapDelta(x, o.x, size)
            if (dx * dx + dz2 < o.r2) obsBlocked[row + fx] = 1
          }
        }
        continue
      }
      const ox = o.x - Math.round(o.x / size) * size
      const oz = o.z - Math.round(o.z / size) * size
      for (let sz = -1; sz <= 1; sz++) {
        const cz = oz + sz * size
        if (cz + o.r < -halfSize || cz - o.r > halfSize) continue
        const fz0 = Math.max(0, Math.floor((cz - o.r + halfSize) * INV_FINE))
        const fz1 = Math.min(nf - 1, Math.ceil((cz + o.r + halfSize) * INV_FINE))
        for (let sx = -1; sx <= 1; sx++) {
          const cx = ox + sx * size
          if (cx + o.r < -halfSize || cx - o.r > halfSize) continue
          const fx0 = Math.max(0, Math.floor((cx - o.r + halfSize) * INV_FINE))
          const fx1 = Math.min(nf - 1, Math.ceil((cx + o.r + halfSize) * INV_FINE))
          for (let fz = fz0; fz <= fz1; fz++) {
            const dz = cz - (-halfSize + fz * FINE)
            if (dz >= o.r || dz <= -o.r) continue
            const remSq = o.r2 - dz * dz
            const row = fz * nf
            for (let fx = fx0; fx <= fx1; fx++) {
              const dx = cx - (-halfSize + fx * FINE)
              if (dx * dx < remSq) obsBlocked[row + fx] = 1
            }
          }
        }
      }
    }
  }

  /** How far inside a ground obstacle's circle (x, z) lies, m; negative outside it. */
  const depthIn = (o: { x: number; z: number; r: number }, x: number, z: number): number =>
    o.r - Math.hypot(wrapDelta(x, o.x, terrain.size), wrapDelta(z, o.z, terrain.size))

  /** The ground obstacles whose circles hold (x, z), by index, into `out`. */
  function holding(x: number, z: number, out: number[]): number[] {
    out.length = 0
    if (groundObs === null) ensureObstacles()
    const hash = groundHash
    if (hash === null) return out
    const at = (v: number) => { const c = Math.floor((v + half) * hash.invCell) % hash.gridN; return c < 0 ? c + hash.gridN : c }
    const cell = at(z) * hash.gridN + at(x)
    for (let p = hash.starts[cell]; p < hash.starts[cell + 1]; p++) if (depthIn(groundObs![hash.items[p]], x, z) > 0) out.push(hash.items[p])
    return out
  }
  const heldHere: number[] = [], heldThere: number[] = []

  /**
   * Whether `from` stands on or in something solid itself, a deck or a plaza, and (x, z) lies outwards from there. Without
   * this it had nowhere to go. Straight on and along the side stay closed: a wall may stand there. So does whatever stands
   * on the deck, well above the one who asks; and who is inside that has to get out of it first, whatever the deck does.
   */
  function onTheWayOut(from: NavPoint, x: number, z: number): boolean {
    const held = holding(from.x, from.z, heldHere), obs = groundObs!
    if (!held.length) return false
    const over = (from.y ?? Infinity) + STANDS_OVER, walled = held.some(i => obs[i].top > over)
    let here = 0
    for (const i of held) if (!walled || obs[i].top > over) here = Math.max(here, depthIn(obs[i], from.x, from.z))
    const most = here - 0.5 * Math.hypot(wrapDelta(x, from.x, terrain.size), wrapDelta(z, from.z, terrain.size))
    for (const i of holding(x, z, heldThere)) {
      const wall = obs[i].top > over
      if (wall && !held.includes(i)) return false
      if (wall === walled && depthIn(obs[i], x, z) > most) return false
    }
    return true
  }

  function blockedByObstacle(x: number, z: number): boolean {
    if (groundObs === null) ensureObstacles()
    const hash = groundHash
    if (hash === null) return false
    const obs = groundObs!
    const size = terrain.size, halfSize = half
    let cx = Math.floor((x + halfSize) * hash.invCell) % hash.gridN
    if (cx < 0) cx += hash.gridN
    let cz = Math.floor((z + halfSize) * hash.invCell) % hash.gridN
    if (cz < 0) cz += hash.gridN
    const cell = cz * hash.gridN + cx
    const end = hash.starts[cell + 1]
    const items = hash.items
    for (let p = hash.starts[cell]; p < end; p++) {
      const o = obs[items[p]]
      let dx = o.x - x
      if (dx > halfSize) { dx -= size; if (dx > halfSize) dx = wrapDelta(x, o.x, size) }
      else if (dx < -halfSize) { dx += size; if (dx < -halfSize) dx = wrapDelta(x, o.x, size) }
      if (dx >= o.r || dx <= -o.r) continue
      let dz = o.z - z
      if (dz > halfSize) { dz -= size; if (dz > halfSize) dz = wrapDelta(z, o.z, size) }
      else if (dz < -halfSize) { dz += size; if (dz < -halfSize) dz = wrapDelta(z, o.z, size) }
      if (dz >= o.r || dz <= -o.r) continue
      if (dx * dx + dz * dz < o.r2) return true
    }
    return false
  }

  /** True when the profile may stand at fine node (fx, fz). Leaves the surface gradient in grad. */
  function stand(fx: number, fz: number, L: Limits): boolean {
    const x = -half + fx * FINE
    const z = -half + fz * FINE
    if (!inside(x, z)) return false
    const k = fz * nf + fx
    if (L.mode !== LIQUID_IGNORED && obsBlocked[k] !== 0) return false
    if (ground[k] !== ground[k]) {
      ground[k] = terrain.heightAt(x, z)
      liquid[k] = liquidAt(x, z)
    }
    if (L.mode === LIQUID_BLOCKED && ground[k] < liquid[k] + WET_CLEARANCE && !isRoadFord(terrain, x, z)) return false
    const x0 = fx > 0 ? fx - 1 : 0
    const x1 = fx + 1 < nf ? fx + 1 : nf - 1
    const z0 = fz > 0 ? fz - 1 : 0
    const z1 = fz + 1 < nf ? fz + 1 : nf - 1
    const row = fz * nf
    const gx = (surface(row + x1, L.mode) - surface(row + x0, L.mode)) * (x1 - x0 === 2 ? INV_TWO_FINE : INV_FINE)
    const gz = (surface(z1 * nf + fx, L.mode) - surface(z0 * nf + fx, L.mode)) * (z1 - z0 === 2 ? INV_TWO_FINE : INV_FINE)
    grad[0] = gx; grad[1] = gz
    return gx * gx + gz * gz <= L.slopeSq
  }

  /** Grade factor for travel along (ux, uz) at grade `grade`, using the gradient from the last `stand`. */
  function factor(grade: number, ux: number, uz: number, L: Limits): number {
    if (grade > L.climb || -grade > L.descent) return Infinity
    const cross = Math.abs(grad[0] * uz - grad[1] * ux)
    if (cross > L.slope) return Infinity
    const c = grade > 0 ? grade * L.invClimb : 0
    const d = grade < 0 ? grade * L.invDescent : 0
    const t = cross * L.invSlope
    return 1 + CLIMB_K * c * c + DESCENT_K * d * d + CROSS_K * t * t
  }

  /**
   * Cost of one half step between neighbouring fine nodes, or Infinity. A diagonal from
   * (ix, iz) to (ix + 1, iz + 1) crosses the collider's split line (the anti diagonal, see
   * sampler.ts), where the surface bends; it is checked as two quarter steps through the
   * height on that line, so neither half of the bend can hide a grade over the limit.
   */
  function halfStep(ax: number, az: number, bx: number, bz: number, L: Limits): number {
    if (!stand(bx, bz, L)) return Infinity
    const ddx = bx - ax, ddz = bz - az
    const diagonal = ddx !== 0 && ddz !== 0
    const sa = surface(az * nf + ax, L.mode)
    const sb = surface(bz * nf + bx, L.mode)
    if (diagonal) {
      const ux = ddx * INV_SQRT2
      const uz = ddz * INV_SQRT2
      if (ddx === ddz) {
        const mid = (surface(az * nf + bx, L.mode) + surface(bz * nf + ax, L.mode)) * 0.5
        const f1 = factor((mid - sa) * INV_DIAG_QUARTER, ux, uz, L)
        if (f1 === Infinity) return Infinity
        const f2 = factor((sb - mid) * INV_DIAG_QUARTER, ux, uz, L)
        return f2 === Infinity ? Infinity : DIAG_QUARTER * (f1 + f2)
      }
      return DIAG_RUN * factor((sb - sa) * INV_DIAG_RUN, ux, uz, L)
    }
    return FINE * factor((sb - sa) * INV_FINE, ddx, ddz, L)
  }

  // ---- roads ----------------------------------------------------------------------------

  /** Mark coarse cells on a road whose surface agrees with the cell's ground. */
  function* buildRoads(): Generator<void> {
    const roads = terrain.roadPaths?.() ?? []
    for (const r of roads) {
      const reach = r.width * 0.5 + ROAD_REACH
      const reachSq = reach * reach
      const pts = r.points
      for (let p = 0; p < pts.length; p++) {
        if ((p & 15) === 0) yield
        const a = pts[p]
        // Points are about 4 m apart; add the midpoint to the next so no cell is skipped.
        const b = pts[p + 1] ?? (r.closed ? pts[0] : a)
        for (let s = 0; s < 2; s++) {
          const x = s === 0 ? a.x : (a.x + b.x) * 0.5
          const z = s === 0 ? a.z : (a.z + b.z) * 0.5
          const y = s === 0 ? a.y : (a.y + b.y) * 0.5
          const i0 = Math.max(0, Math.floor((x - reach + half) * INV_CELL))
          const i1 = Math.min(nc - 1, Math.floor((x + reach + half) * INV_CELL))
          const j0 = Math.max(0, Math.floor((z - reach + half) * INV_CELL))
          const j1 = Math.min(nc - 1, Math.floor((z + reach + half) * INV_CELL))
          for (let j = j0; j <= j1; j++) {
            const dz = -half + (j + 0.5) * CELL - z
            const dzSq = dz * dz
            if (dzSq > reachSq) continue
            const remSq = reachSq - dzSq
            const row = j * nc
            const fkRow = (2 * j + 1) * nf
            for (let i = i0; i <= i1; i++) {
              const ci = row + i
              if (road[ci] !== 0) continue
              const dx = -half + (i + 0.5) * CELL - x
              if (dx * dx > remSq) continue
              const k = fkRow + 2 * i + 1
              load(k)
              if (Math.abs(ground[k] - y) <= ROAD_HEIGHT_TOLERANCE) { road[ci] = 1; roadCells++ }
            }
          }
        }
      }
    }
    roadsReady = true
  }

  function roadMultiplier(a: number, b: number, L: Limits): number {
    const n = road[a] + road[b]
    return n === 2 ? L.road : n === 1 ? (1 + L.road) / 2 : 1
  }

  // ---- exact surface checks for smoothing -------------------------------------------------

  /** Surface height the profile drives on at an arbitrary point. */
  function exactSurface(x: number, z: number, mode: number): number {
    const h = terrain.heightAt(x, z)
    if (mode !== LIQUID_SURFACE) return h
    const l = liquidAt(x, z)
    return l > h ? l : h
  }

  const fineIndex = (v: number) => clampF(Math.round((v + half) * INV_FINE))
  const cellOf = (v: number) => {
    const i = Math.floor((v + half) * INV_CELL)
    return i < 0 ? 0 : i >= nc ? nc - 1 : i
  }

  /**
   * Cost of driving the straight segment, sampled every FINE metres or less on the real
   * surface, or Infinity when any sample fails. Standing and cross slope use the nearest
   * fine node; grade uses the exact heights.
   */
  function segmentCost(ax: number, az: number, bx: number, bz: number, L: Limits, maxCost = Infinity): number {
    const dx = bx - ax, dz = bz - az
    const lenSq = dx * dx + dz * dz
    if (lenSq < 1e-12) return 0
    const len = Math.sqrt(lenSq)
    // Lower bound: even on straight flat road, cost >= len * L.road.
    if (len * (roadCells > 0 ? L.road : 1) > maxCost) return Infinity
    const n = Math.ceil(len * INV_FINE)
    const invN = 1 / n
    const run = len * invN, invRun = 1 / run
    const invLen = 1 / len
    const ux = dx * invLen
    const uz = dz * invLen
    let prev = exactSurface(ax, az, L.mode)
    let prevCell = cellOf(az) * nc + cellOf(ax)
    let cost = 0
    for (let s = 1; s <= n; s++) {
      const t = s * invN
      const x = ax + dx * t
      const z = az + dz * t
      if (!inside(x, z)) return Infinity
      if (!stand(fineIndex(x), fineIndex(z), L)) return Infinity
      let y: number
      if (L.mode === LIQUID_BLOCKED) {
        const h = terrain.heightAt(x, z)
        if (h < liquidAt(x, z) + WET_CLEARANCE && !isRoadFord(terrain, x, z)) return Infinity
        y = h
      } else {
        y = exactSurface(x, z, L.mode)
      }
      const f = factor((y - prev) * invRun, ux, uz, L)
      if (f === Infinity) return Infinity
      const cell = cellOf(z) * nc + cellOf(x)
      cost += run * f * roadMultiplier(prevCell, cell, L)
      if (cost > maxCost) return Infinity
      prev = y
      prevCell = cell
    }
    return cost
  }

  // ---- search -----------------------------------------------------------------------------

  const centreX = (cell: number) => -half + ((cell % nc) + 0.5) * CELL
  const centreZ = (cell: number) => -half + (Math.floor(cell / nc) + 0.5) * CELL

  /** The usable cell nearest (x, z) within SNAP_CELLS, or -1. */
  function* snap(x: number, z: number, L: Limits, radius = SNAP_CELLS): Generator<void, number> {
    const ci = cellOf(x)
    const cj = cellOf(z)
    if (stand(2 * ci + 1, 2 * cj + 1, L)) return cj * nc + ci
    let best = -1
    let bestD = Infinity
    const j0 = Math.max(0, cj - radius), j1 = Math.min(nc - 1, cj + radius)
    const i0 = Math.max(0, ci - radius), i1 = Math.min(nc - 1, ci + radius)
    for (let j = j0; j <= j1; j++) {
      if (radius > SNAP_CELLS) yield
      const dz = -half + (j + 0.5) * CELL - z
      const dz2 = dz * dz
      if (dz2 >= bestD) continue
      const row = j * nc
      const fz = 2 * j + 1
      for (let i = i0; i <= i1; i++) {
        const dx = -half + (i + 0.5) * CELL - x
        const d = dx * dx + dz2
        if (d < bestD && stand(2 * i + 1, fz, L)) { bestD = d; best = row + i }
      }
    }
    return best
  }

  /**
   * The open cell to leave by, for a start on a deck or among walls: the one that makes the whole way shortest, among
   * those it gets to by going outwards. The nearest open cell can lie on the side away from the goal, and the
   * way then led all round the deck. Only a metre or two inside an edge there may be none, with cells 8 m apart: then the
   * nearest, which is on its own side.
   */
  function* wayOff(from: NavPoint, to: NavPoint, L: Limits): Generator<void, number> {
    const ci = cellOf(from.x), cj = cellOf(from.z)
    const outward = (x: number, z: number) => [0.25, 0.5, 0.75].every(t => onTheWayOut(from, from.x + (x - from.x) * t, from.z + (z - from.z) * t))
    let best = -1, least = Infinity, any = -1, leastAny = Infinity
    for (let j = Math.max(0, cj - GOAL_SNAP_CELLS); j <= Math.min(nc - 1, cj + GOAL_SNAP_CELLS); j++) {
      yield
      for (let i = Math.max(0, ci - GOAL_SNAP_CELLS); i <= Math.min(nc - 1, ci + GOAL_SNAP_CELLS); i++) {
        const x = -half + (i + 0.5) * CELL, z = -half + (j + 0.5) * CELL
        const way = Math.hypot(x - from.x, z - from.z) + Math.hypot(x - to.x, z - to.z)
        if ((way >= least && way >= leastAny) || !stand(2 * i + 1, 2 * j + 1, L)) continue
        if (way < leastAny) { leastAny = way; any = j * nc + i }
        if (way < least && outward(x, z)) { least = way; best = j * nc + i }
      }
    }
    if (best < 0) best = yield* snap(from.x, from.z, L)
    return best < 0 ? any : best
  }

  function edgesFor(profile: NavProfile): Float32Array {
    const key = `${profile.maxGrade}|${profile.liquid}|${profile.roadCost}`
    const i = edgeCaches.findIndex((e) => e.key === key)
    if (i >= 0) {
      const hit = edgeCaches[i]
      if (i > 0) { edgeCaches.splice(i, 1); edgeCaches.unshift(hit) }
      return hit.cost
    }
    const cost = new Float32Array(nc * nc * 8)
    edgeCaches.unshift({ key, cost })
    if (edgeCaches.length > EDGE_CACHES) edgeCaches.pop()
    return cost
  }

  function* search(start: number, goal: number, L: Limits, edges: Float32Array): Generator<void, { end: number; reached: boolean }> {
    stamp++
    if (stamp === 0xffffffff) { seen.fill(0); closed.fill(0); stamp = 1 }
    heap.clear()
    const gi = goal % nc
    const gj = Math.floor(goal / nc)
    // The cheapest possible step is a road step, so octile distance times that stays admissible.
    const hScale = CELL * (roadCells > 0 ? L.road : 1)
    const hAt = (ci: number, cj: number) => {
      const di = ci > gi ? ci - gi : gi - ci
      const dj = cj > gj ? cj - gj : gj - cj
      return (di > dj ? di + DIAG_EXTRA * dj : dj + DIAG_EXTRA * di) * hScale
    }
    const startH = hAt(start % nc, Math.floor(start / nc))
    g[start] = 0
    parent[start] = -1
    seen[start] = stamp
    heap.push(start, startH)
    let best = start
    let bestH = startH
    let expansions = 0
    let capped = false
    // Count pops, including stale entries, so even draining a heap is bounded.
    let pops = 0
    while (heap.size > 0) {
      if ((pops++ & 15) === 0) yield
      const cell = heap.pop()
      if (closed[cell] === stamp) continue
      closed[cell] = stamp
      if (cell === goal) { lastQuery.expansions = expansions; lastQuery.capped = false; return { end: goal, reached: true } }
      const i = cell % nc
      const j = (cell - i) / nc
      const cdi = i > gi ? i - gi : gi - i
      const cdj = j > gj ? j - gj : gj - j
      const ch = (cdi > cdj ? cdi + DIAG_EXTRA * cdj : cdj + DIAG_EXTRA * cdi) * hScale
      if (ch < bestH || (ch === bestH && g[cell] < g[best])) { bestH = ch; best = cell }
      if (++expansions > maxExpansions) { capped = true; break }
      const fx = 2 * i + 1
      const fz = 2 * j + 1
      const base = g[cell]
      const edgeBase = cell << 3
      for (let d = 0; d < 8; d++) {
        const ni = i + DX[d]
        const nj = j + DZ[d]
        if (ni < 0 || nj < 0 || ni >= nc || nj >= nc) continue
        const next = nj * nc + ni
        if (closed[next] === stamp) continue
        let step = edges[edgeBase + d]
        if (step === 0) {
          const a = halfStep(fx, fz, fx + DX[d], fz + DZ[d], L)
          const b = a === Infinity ? Infinity : halfStep(fx + DX[d], fz + DZ[d], fx + 2 * DX[d], fz + 2 * DZ[d], L)
          // Rounded as the cache stores it, so a cold query and a warm one agree exactly.
          step = Math.fround((a + b) * roadMultiplier(cell, next, L))
          edges[edgeBase + d] = step
        }
        if (step === Infinity) continue
        const value = base + step
        if (seen[next] !== stamp || value < g[next]) {
          seen[next] = stamp
          g[next] = value
          parent[next] = cell
          const ndi = ni > gi ? ni - gi : gi - ni
          const ndj = nj > gj ? nj - gj : gj - nj
          heap.push(next, value + (ndi > ndj ? ndi + DIAG_EXTRA * ndj : ndj + DIAG_EXTRA * ndi) * hScale)
        }
      }
    }
    lastQuery.expansions = expansions
    lastQuery.capped = capped
    return { end: best, reached: false }
  }

  // ---- smoothing --------------------------------------------------------------------------

  interface Node { x: number; z: number; g: number }

  /** Replace runs of cells with straight segments that are no worse; see the header. */
  function* pull(path: Node[], L: Limits): Generator<void, Node[]> {
    const out: Node[] = [path[0]]
    let a = 0
    while (a < path.length - 1) {
      let take = a + 1
      let misses = 0
      for (let t = a + 2; t < path.length && t <= a + PULL_LOOK; t++) {
        yield
        const budget = (path[t].g - path[a].g) * PULL_SLACK + 0.5
        const c = segmentCost(path[a].x, path[a].z, path[t].x, path[t].z, L, budget)
        if (c <= budget) { take = t; misses = 0 } else if (++misses >= 3) break
      }
      out.push(path[take])
      a = take
    }
    return out
  }

  /** Drop points closer than MIN_SPACING where the straight line allows, then split long legs. */
  function* thin(path: Node[], L: Limits): Generator<void, Node[]> {
    const kept: Node[] = [path[0]]
    for (let i = 1; i < path.length - 1; i++) {
      const last = kept[kept.length - 1]
      const p = path[i]
      const nextP = path[i + 1]
      const dpx = p.x - last.x, dpz = p.z - last.z
      if (dpx * dpx + dpz * dpz < MIN_SPACING_SQ) {
        yield
        const budget = (nextP.g - last.g) * PULL_SLACK + 0.5
        if (segmentCost(last.x, last.z, nextP.x, nextP.z, L, budget) <= budget) continue
      }
      kept.push(p)
    }
    if (path.length > 1) kept.push(path[path.length - 1])
    const out: Node[] = [kept[0]]
    for (let i = 1; i < kept.length; i++) {
      const a = kept[i - 1]
      const b = kept[i]
      const bdx = b.x - a.x, bdz = b.z - a.z
      const len = Math.sqrt(bdx * bdx + bdz * bdz)
      const n = Math.ceil(len / MAX_SPACING)
      for (let s = 1; s < n; s++) out.push({ x: a.x + (b.x - a.x) * s / n, z: a.z + (b.z - a.z) * s / n, g: a.g + (b.g - a.g) * s / n })
      out.push(b)
    }
    return out
  }

  // ---- aircraft ---------------------------------------------------------------------------

  function* flyRoute(from: NavPoint, to: NavPoint, profile: NavProfile): Generator<void, Route> {
    const fdx = to.x - from.x, fdz = to.z - from.z
    const len = Math.sqrt(fdx * fdx + fdz * fdz)
    const n = Math.max(1, Math.ceil(len / FLY_STEP))
    const step = len / n
    // Highest surface (ground or liquid) along the line. The collider is linear between its
    // 4 m samples, so the highest of the lattice nodes around a point bounds every triangle
    // near it; sampling every half node with the 3 by 3 nodes around each catches peaks a
    // plain line sample would slip past on a crag.
    const samples = Math.max(1, Math.ceil(len / (FINE / 2)))
    const tops = new Float64Array(samples + 1)
    if (flyObs === null) ensureObstacles()
    const obs = flyObs!
    const fHash = flyHash
    const size = terrain.size, halfSize = half
    let lastFx = -1, lastFz = -1, lastSurfTop = -Infinity
    for (let s = 0; s <= samples; s++) {
      if ((s & 31) === 0) yield
      const t = s / samples
      const sx = from.x + (to.x - from.x) * t
      const sz = from.z + (to.z - from.z) * t
      const fx = fineIndex(sx)
      const fz = fineIndex(sz)
      if (fx !== lastFx || fz !== lastFz) {
        lastFx = fx; lastFz = fz
        let surfTop = -Infinity
        for (let dz = -1; dz <= 1; dz++) {
          const rOff = clampF(fz + dz) * nf
          for (let dx = -1; dx <= 1; dx++) {
            const y = surface(rOff + clampF(fx + dx), LIQUID_SURFACE)
            if (y > surfTop) surfTop = y
          }
        }
        lastSurfTop = surfTop
      }
      let top = lastSurfTop
      if (fHash !== null) {
        let cx = Math.floor((sx + halfSize) * fHash.invCell) % fHash.gridN
        if (cx < 0) cx += fHash.gridN
        let cz = Math.floor((sz + halfSize) * fHash.invCell) % fHash.gridN
        if (cz < 0) cz += fHash.gridN
        const cell = cz * fHash.gridN + cx
        const end = fHash.starts[cell + 1]
        const items = fHash.items
        for (let p = fHash.starts[cell]; p < end; p++) {
          const o = obs[items[p]]
          if (o.topY <= top) continue
          let dx = o.x - sx
          if (dx > halfSize) { dx -= size; if (dx > halfSize) dx = wrapDelta(sx, o.x, size) }
          else if (dx < -halfSize) { dx += size; if (dx < -halfSize) dx = wrapDelta(sx, o.x, size) }
          if (dx > o.r || dx < -o.r) continue
          let dz = o.z - sz
          if (dz > halfSize) { dz -= size; if (dz > halfSize) dz = wrapDelta(sz, o.z, size) }
          else if (dz < -halfSize) { dz += size; if (dz < -halfSize) dz = wrapDelta(sz, o.z, size) }
          if (dz > o.r || dz < -o.r) continue
          if (dx * dx + dz * dz <= o.r2) top = o.topY
        }
      }
      tops[s] = top
    }
    const points: NavPoint[] = []
    for (let i = 0; i <= n; i++) {
      // Window from one leg back to two legs ahead: both ends of every leg then clear
      // everything under it, so the straight climb or descent between them does too.
      const lo = Math.max(0, Math.floor(((i - 1) * step / len) * samples))
      const hi = Math.min(samples, Math.ceil(((i + 2) * step / len) * samples))
      let top = -Infinity
      for (let s = lo; s <= hi; s++) if (tops[s] > top) top = tops[s]
      if (len < 1e-6) top = tops[0]
      const t = i / n
      points.push({ x: from.x + (to.x - from.x) * t, z: from.z + (to.z - from.z) * t, y: top + profile.cruiseAltitude })
    }
    lastQuery.expansions = 0
    lastQuery.capped = false
    return { points, cost: len, reached: true }
  }

  // ---- public -----------------------------------------------------------------------------

  function* solve(from: NavPoint, to: NavPoint, profile: NavProfile): RoutePlan {
    if (!Number.isFinite(from.x) || !Number.isFinite(from.z) || !Number.isFinite(to.x) || !Number.isFinite(to.z)) return null
    if (profile.flies) return yield* flyRoute(from, to, profile)
    if (!roadsReady) yield* buildRoads()
    if (groundObs === null) ensureObstacles()
    // passable() can change the shared limits cache between slices.
    const L = { ...limitsFor(profile) }
    let start = L.mode !== LIQUID_IGNORED && blockedByObstacle(from.x, from.z) ? yield* wayOff(from, to, L) : yield* snap(from.x, from.z, L)
    // Afloat far out in open water (the middle of a floe basin is 200 m from its ice): head for the
    // nearest place to stand, so a bot that went in is never left without a way out.
    if (start < 0 && L.mode === LIQUID_BLOCKED) start = yield* snap(from.x, from.z, L, AFLOAT_SNAP_CELLS)
    if (start < 0) return null
    let goal = yield* snap(to.x, to.z, L)
    const goalUsable = goal >= 0
    if (!goalUsable) goal = yield* snap(to.x, to.z, L, GOAL_SNAP_CELLS)
    if (goal < 0) goal = cellOf(to.z) * nc + cellOf(to.x)
    const found = yield* search(start, goal, L, edgesFor(profile))
    const reached = found.reached && goalUsable
    const cells: number[] = []
    for (let c = found.end; c !== -1; c = parent[c]) cells.push(c)
    cells.reverse()
    let path: Node[] = cells.map((c) => ({ x: centreX(c), z: centreZ(c), g: g[c] }))
    // Begin at the vehicle and end at the goal itself where the line from the cell centre allows.
    const startLeg = segmentCost(from.x, from.z, path[0].x, path[0].z, L)
    if (startLeg !== Infinity) {
      for (const p of path) p.g += startLeg
      if (path.length > 1 || startLeg > 0) path.unshift({ x: from.x, z: from.z, g: 0 })
    }
    const last = path[path.length - 1]
    if (reached) {
      const endLeg = segmentCost(last.x, last.z, to.x, to.z, L)
      if (endLeg !== Infinity) path.push({ x: to.x, z: to.z, g: last.g + endLeg })
    }
    const cost = path[path.length - 1].g
    if (path.length > 2) path = yield* thin(yield* pull(path, L), L)
    const points = path.map((p) => ({ x: p.x, z: p.z, y: exactSurface(p.x, p.z, L.mode) }))
    return { points, cost, reached }
  }

  function route(from: NavPoint, to: NavPoint, profile: NavProfile): Route | null {
    freshLeads()
    active = null
    const start = longFrames.start()
    const work = solve(from, to, profile)
    let step = work.next()
    while (!step.done) step = work.next()
    longFrames.end('bots.pathfinding', start)
    return step.value
  }

  interface Request {
    from: NavPoint
    to: NavPoint
    profile: NavProfile
    result?: Route | null
  }
  const queue: Request[] = []

  function* plan(from: NavPoint, to: NavPoint, profile: NavProfile): RoutePlan {
    // Physics poses and follow targets may be scratch objects reused on the next step.
    const request: Request = { from: { ...from }, to: { ...to }, profile: { ...profile } }
    queue.push(request)
    try {
      while (request.result === undefined) yield
      return request.result
    } finally {
      const i = queue.indexOf(request)
      if (i === 0) active = null
      if (i >= 0) queue.splice(i, 1)
    }
  }

  // The time limit covers the whole queue including setup and smoothing. The chunk
  // ceiling also bounds work when the browser clock is coarse or stopped.
  const clock = () => performance.now()
  function advanceRoutes(ms = 1.25, chunks = 256, now = clock): number {
    if (!queue.length) return 0
    const start = longFrames.start()
    const deadline = now() + ms
    freshLeads()
    let count = 0
    while (queue.length && count < chunks && now() < deadline) {
      const request = queue[0]
      active ??= solve(request.from, request.to, request.profile)
      const step = active.next()
      count++
      if (step.done) {
        request.result = step.value
        queue.shift()
        active = null
      }
    }
    longFrames.end('bots.pathfinding', start)
    return count
  }

  function passable(x: number, z: number, profile: NavProfile, from?: NavPoint): boolean {
    freshLeads()
    if (!inside(x, z)) return false
    if (profile.flies) return true
    if (blockedByObstacle(x, z) && !(from && onTheWayOut(from, x, z))) return false
    const L = limitsFor(profile)
    if (L.mode === LIQUID_BLOCKED && terrain.heightAt(x, z) < liquidAt(x, z) + WET_CLEARANCE && !isRoadFord(terrain, x, z)) return false
    const e = FINE
    const inv2e = 0.5 * INV_FINE
    const gx = (exactSurface(x + e, z, L.mode) - exactSurface(x - e, z, L.mode)) * inv2e
    const gz = (exactSurface(x, z + e, L.mode) - exactSurface(x, z - e, L.mode)) * inv2e
    return gx * gx + gz * gz <= L.slopeSq
  }

  let gone = false
  const unsubscribe = terrain.onRegenerate?.(() => {
    allocate()
    // A world rebuilt in steps tells of its ground first: again once its rocks stand (#993).
    if (terrain.ready === false) void terrain.whenReady?.().then(() => { if (!gone) allocate() })
  })
  // The wet cells are cached; a sea that has glided to a new level makes them stale.
  const unsubscribeSea = onSeaSettled(() => allocate())
  const unsubscribeBuilt = terrain.onBuilt?.(forgetObstacles)

  return {
    route,
    plan: options.sliced ? plan : undefined,
    advanceRoutes,
    passable,
    invalidate: allocate,
    dispose() { gone = true; queue.length = 0; active = null; unsubscribe?.(); unsubscribeSea(); unsubscribeBuilt?.() },
    lastQuery,
    get memoryBytes() {
      const hashBytes =
        (groundHash ? groundHash.starts.byteLength + groundHash.items.byteLength : 0) +
        (flyHash ? flyHash.starts.byteLength + flyHash.items.byteLength : 0)
      return edgeCaches.reduce((a, e) => a + e.cost.byteLength, 0) + ground.byteLength + liquid.byteLength + obsBlocked.byteLength + hashBytes + road.byteLength + g.byteLength + parent.byteLength + seen.byteLength + closed.byteLength
    },
  }
}
