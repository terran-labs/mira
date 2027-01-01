/**
 * Whale shark families (issue #717): where they live and what they do, planned once per world.
 *
 * The plan is a pure function of the world: its seed, its terrain and its settled sea. Every
 * client builds the same plan, and `pose.ts` turns it and the room clock into each animal's
 * place, so every player in a room sees the same family in the same place doing the same
 * thing, with nothing sent over the network.
 *
 * Nothing a player does is an input. There is no state to provoke (owner, 14 December 2026:
 * "They should completely ignore laser impacts and other things from the player. We don't
 * want to encourage people to harass them.").
 *
 * Like `terrain/noise.ts`, planning uses integer hashing and + - * / sqrt only, so the same
 * world gives a bit-identical plan in every engine. Trigonometry is kept to `pose.ts`, which
 * only draws.
 *
 * How a plan is made:
 * 1. A depth grid of the world's ocean, cells `CELL` metres across. A cell is open water when
 *    its whole footprint is liquid water ocean at least `minDepth` deep; it is safe when it
 *    and its eight neighbours are open, which leaves a cell of margin round every route.
 * 2. Destinations are the world's real features (thermal vents, sunken structures, reefs, kelp
 *    groves, sea cave mouths), each snapped to the nearest safe cell. Sharks visit the water
 *    off a cave mouth and never go in.
 * 3. Each family gets a home ocean, adults and young, and a closed itinerary: linger at a
 *    stop (gathering at a vent, circling up as a pod elsewhere), migrate to the next stop
 *    along a searched path that never leaves safe cells, and round again.
 * 4. Neighbouring families share a meeting stop at the same moment in the cycle, where their
 *    pods circle each other.
 * 5. Events on top: an adult roams solo and rejoins, an adult breaches, an adult is curious.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import { wrapCoord, wrapDistance } from '../../../../shared/wrap'
import { hash2, subSeed } from '../../terrain/noise'

/**
 * Every mood a whale shark can be in, and nothing else. There is no flee, flinch, distress or
 * avoidance state: no player action can produce one, because none exists. A test holds the list.
 */
export const WHALE_SHARK_MOODS = ['migrating', 'gathering', 'pod', 'solo', 'breach', 'curious'] as const
export type WhaleSharkMood = typeof WHALE_SHARK_MOODS[number]

export type WhaleSiteKind = 'vent' | 'sunken' | 'reef' | 'kelp' | 'cave'

/** A real place in the world a family may visit. `y` is the bed (or the vent's top). */
export interface WhaleSite { x: number; z: number; y: number; kind: WhaleSiteKind }

/** What the planner may ask of the world. */
export interface WhaleSharkWorld {
  seed: number
  /** Side of the wrapping world tile, metres. */
  size: number
  /** Settled sea level. */
  sea: number
  /**
   * Depth of liquid water ocean at (x, z), metres; 0 where it is land, lava, ice, inland water
   * or a cavern. The only gate on where a shark may be.
   */
  oceanDepthAt(x: number, z: number): number
  sites: readonly WhaleSite[]
}

export interface WhaleSharkPlanOptions {
  /** Family count scale (water.whaleSharkFamilies). */
  families: number
  /** Itinerary period, seconds. */
  cycle: number
  /** Migration cruise speed, m/s. */
  cruise: number
  /** Shallowest water a route may cross, metres. */
  minDepth: number
  /** Adult length before each animal's variation, metres. */
  adultLength: number
  /** Breaches per adult per itinerary. */
  breaches: number
}

export const DEFAULT_PLAN_OPTIONS: WhaleSharkPlanOptions = {
  families: 1, cycle: 40 * 60, cruise: 5, minDepth: 14, adultLength: 14, breaches: 1,
}

export interface WhaleSharkMember {
  adult: boolean
  /** Nose to tail fork, metres. */
  length: number
  /** Seeds the spot pattern: no two sharks share one. */
  spotSeed: number
  /** Seeds the glow rhythm (#188: each its own swell). */
  glowSeed: number
  /** Tail beats per second. */
  beat: number
  /** Formation slot in the family frame: right, back, up (metres). */
  slotX: number
  slotZ: number
  slotY: number
  /** Ring slot: angle as a fraction of a turn, and radius scale (young ride inside). */
  ringAt: number
  ringR: number
  ringY: number
  /** Slow sway phase, and its own rate (turns a second), so no two animals sway in step. */
  sway: number
  swayRate: number
  /** Its own stroke: how wide its tail swings against the family's typical, 0.85 to 1.2. */
  stroke: number
}

export interface WhaleSharkLeg {
  kind: 'travel' | 'linger'
  mood: 'migrating' | 'gathering' | 'pod'
  /** Start and length within the cycle, seconds. */
  start: number
  duration: number
  /** Body-centre height through the leg (linger) or at each path vertex (travel). */
  y: number
  /** Linger: the stop. */
  x: number
  z: number
  /** Linger: circling radius and turns per second (signed). */
  ringR: number
  spin: number
  /** Linger meeting: the other family's index, and which side of the stop this ring circles on. */
  partner: number
  side: number
  /** Travel: unwrapped path, x z pairs, starting on the canonical stop it leaves; and per-vertex y and cumulative length. */
  path: Float64Array
  pathY: Float64Array
  cum: Float64Array
  length: number
  /** Travel: seconds to reach cruise speed and to come off it. */
  ramp: number
}

export interface WhaleSharkEvent {
  mood: 'solo' | 'breach' | 'curious'
  member: number
  start: number
  duration: number
  /** Solo: lobe reach (m) and its direction in the family frame (unit right, back). Breach: rise height above cruise (m). */
  reach: number
  dirX: number
  dirZ: number
  /** Curious: an integer key the room hashes with each player's id to choose whom to visit. */
  key: number
}

export interface WhaleSharkFamily {
  index: number
  members: WhaleSharkMember[]
  legs: WhaleSharkLeg[]
  events: WhaleSharkEvent[]
  /** Added to room time before taking the cycle. */
  phase: number
}

export interface WhaleSharkPlan {
  seed: number
  size: number
  sea: number
  cycle: number
  cruise: number
  families: WhaleSharkFamily[]
  watch?: ReservedWater
  /** The safe-cell grid, kept for tests and for curious excursions to check their water. */
  grid: WhaleSharkGrid
}

export interface WhaleSharkGrid {
  cell: number
  n: number
  /** Minimum ocean depth over each cell's footprint. */
  depth: Float32Array
  /** 1 where the cell and all eight neighbours are open water. */
  safe: Uint8Array
}

/** Cell side, metres, before rounding to divide the world evenly. */
export const CELL = 32
/** Body clearance kept above the bed, beyond the body's own half height. */
export const BED_CLEARANCE = 4
/** Seconds a pod takes to blend between travelling formation and its ring. */
export const RING_BLEND = 15
/** Solo, breach and curious event lengths, seconds. */
export const SOLO_SECONDS = 180
export const BREACH_SECONDS = 10
export const CURIOUS_SECONDS = 150
/** Meeting stop length, seconds. */
export const MEET_SECONDS = 240
/** Farthest a curious adult leaves its place in the family, metres. */
export const CURIOUS_REACH = 90
/** Leave time for the first formation to clear the stop before the next one gathers. */
export const MEET_LAG = 4 * RING_BLEND

const PLAN_STREAM = 717

const unit = (h: number): number => (h >>> 0) / 4294967296

/** Deterministic draws for one family: channel k of hash h. */
function draw(seed: number, a: number, k: number): number {
  return unit(hash2(a, k, seed))
}

export function emptyPlan(world: Pick<WhaleSharkWorld, 'seed' | 'size' | 'sea'>, o = DEFAULT_PLAN_OPTIONS): WhaleSharkPlan {
  return {
    seed: world.seed, size: world.size, sea: world.sea, cycle: o.cycle, cruise: o.cruise, families: [],
    grid: { cell: CELL, n: 0, depth: new Float32Array(0), safe: new Uint8Array(0) },
  }
}

/** The least depth in each cell of a world, kept with that world: every kind of swimmer plans over the same one. */
const depths = new WeakMap<WhaleSharkWorld, Float32Array>()

function* cellDepths(world: WhaleSharkWorld, n: number): Generator<SliceStep, Float32Array> {
  const known = depths.get(world)
  if (known) return known
  const depth = new Float32Array(n * n)
  const cell = world.size / n
  const half = world.size / 2
  const q = cell * 0.45
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      const x = -half + (i + 0.5) * cell
      const z = -half + (j + 0.5) * cell
      // The middle and four corners. One dry point settles the cell.
      let d = world.oceanDepthAt(x, z)
      if (d > 0) d = Math.min(d, world.oceanDepthAt(x - q, z - q))
      if (d > 0) d = Math.min(d, world.oceanDepthAt(x + q, z - q))
      if (d > 0) d = Math.min(d, world.oceanDepthAt(x - q, z + q))
      if (d > 0) d = Math.min(d, world.oceanDepthAt(x + q, z + q))
      depth[j * n + i] = Number.isFinite(d) && d > 0 ? d : 0
    }
    yield
  }
  // Kept only when whole: a plan can be given up half way.
  depths.set(world, depth)
  return depth
}

/** Build the ocean depth grid. */
export function buildWhaleSharkGrid(world: WhaleSharkWorld, minDepth: number): WhaleSharkGrid {
  return drain(gridSteps(world, minDepth))
}

/** The same a row at a time. */
export function* gridSteps(world: WhaleSharkWorld, minDepth: number): Generator<SliceStep, WhaleSharkGrid> {
  const n = Math.max(8, Math.round(world.size / CELL))
  const cell = world.size / n
  const depth = yield* cellDepths(world, n)
  const open = new Uint8Array(n * n)
  for (let c = 0; c < open.length; c++) open[c] = depth[c] >= minDepth ? 1 : 0
  const safe = new Uint8Array(n * n)
  for (let j = 0; j < n; j++) {
    for (let i = 0; i < n; i++) {
      let ok = 1
      for (let dj = -1; dj <= 1 && ok; dj++) {
        for (let di = -1; di <= 1 && ok; di++) {
          if (!open[((j + dj + n) % n) * n + ((i + di + n) % n)]) ok = 0
        }
      }
      safe[j * n + i] = ok
    }
  }
  return { cell, n, depth, safe }
}

export function cellOf(grid: WhaleSharkGrid, size: number, x: number, z: number): number {
  const half = size / 2
  const n = grid.n
  const i = ((Math.floor((wrapCoord(x, size) + half) / grid.cell) % n) + n) % n
  const j = ((Math.floor((wrapCoord(z, size) + half) / grid.cell) % n) + n) % n
  return j * n + i
}

export function cellCentre(grid: WhaleSharkGrid, size: number, c: number): [number, number] {
  const half = size / 2
  const i = c % grid.n
  const j = (c - i) / grid.n
  return [-half + (i + 0.5) * grid.cell, -half + (j + 0.5) * grid.cell]
}

/** Is (x, z) over a safe cell? Pure in the plan, so every client agrees. */
export function safeAt(plan: Pick<WhaleSharkPlan, 'grid' | 'size'>, x: number, z: number): boolean {
  if (!plan.grid.n) return false
  return plan.grid.safe[cellOf(plan.grid, plan.size, x, z)] === 1
}

/** Connected components of safe cells (four-neighbour, wrapping). Returns a label per cell, -1 for unsafe. */
function components(grid: WhaleSharkGrid): { label: Int32Array; sizes: number[] } {
  const n = grid.n
  const label = new Int32Array(n * n).fill(-1)
  const sizes: number[] = []
  const stack: number[] = []
  for (let c = 0; c < n * n; c++) {
    if (!grid.safe[c] || label[c] >= 0) continue
    const id = sizes.length
    let count = 0
    label[c] = id
    stack.push(c)
    while (stack.length) {
      const k = stack.pop()!
      count++
      const i = k % n
      const j = (k - i) / n
      const next = [j * n + (i + 1) % n, j * n + (i + n - 1) % n, ((j + 1) % n) * n + i, ((j + n - 1) % n) * n + i]
      for (const m of next) {
        if (grid.safe[m] && label[m] < 0) { label[m] = id; stack.push(m) }
      }
    }
    sizes.push(count)
  }
  return { label, sizes }
}

/** Wrapped grid step from cell a to b, in cells, as the shorter way round. */
function gridDelta(n: number, a: number, b: number): number {
  let d = b - a
  if (d > n / 2) d -= n
  else if (d < -n / 2) d += n
  return d
}

/**
 * A* over safe cells (eight-neighbour, wrapping, no corner cutting), then string-pulled so a
 * route runs straight where the water allows. Returns cells in order, or null.
 */
function searchCells(grid: WhaleSharkGrid, from: number, to: number): number[] | null {
  const n = grid.n
  const total = n * n
  const g = new Float64Array(total).fill(Infinity)
  const came = new Int32Array(total).fill(-1)
  const closed = new Uint8Array(total)
  const ti = to % n, tj = (to - ti) / n
  const h = (c: number): number => {
    const i = c % n, j = (c - i) / n
    const di = Math.abs(gridDelta(n, i, ti)), dj = Math.abs(gridDelta(n, j, tj))
    return Math.max(di, dj) + 0.41421356 * Math.min(di, dj)
  }
  // Binary heap on f, ties broken by cell index so the search is deterministic.
  const heapC: number[] = []
  const heapF: number[] = []
  const less = (a: number, b: number): boolean => heapF[a] < heapF[b] || (heapF[a] === heapF[b] && heapC[a] < heapC[b])
  const swap = (a: number, b: number): void => {
    const c = heapC[a]; heapC[a] = heapC[b]; heapC[b] = c
    const f = heapF[a]; heapF[a] = heapF[b]; heapF[b] = f
  }
  const push = (c: number, f: number): void => {
    heapC.push(c); heapF.push(f)
    let k = heapC.length - 1
    while (k > 0) {
      const p = (k - 1) >> 1
      if (!less(k, p)) break
      swap(k, p); k = p
    }
  }
  const pop = (): number => {
    const top = heapC[0]
    const lastC = heapC.pop()!, lastF = heapF.pop()!
    if (heapC.length) {
      heapC[0] = lastC; heapF[0] = lastF
      let k = 0
      for (;;) {
        const l = 2 * k + 1, r = l + 1
        let m = k
        if (l < heapC.length && less(l, m)) m = l
        if (r < heapC.length && less(r, m)) m = r
        if (m === k) break
        swap(k, m); k = m
      }
    }
    return top
  }
  g[from] = 0
  push(from, h(from))
  const DI = [1, -1, 0, 0, 1, 1, -1, -1]
  const DJ = [0, 0, 1, -1, 1, -1, 1, -1]
  while (heapC.length) {
    const c = pop()
    if (closed[c]) continue
    closed[c] = 1
    if (c === to) break
    const i = c % n, j = (c - i) / n
    for (let k = 0; k < 8; k++) {
      const ni = (i + DI[k] + n) % n, nj = (j + DJ[k] + n) % n
      const m = nj * n + ni
      if (!grid.safe[m] || closed[m]) continue
      if (k >= 4 && (!grid.safe[j * n + ni] || !grid.safe[nj * n + i])) continue
      const cost = g[c] + (k >= 4 ? 1.41421356 : 1)
      if (cost < g[m]) {
        g[m] = cost
        came[m] = c
        push(m, cost + h(m))
      }
    }
  }
  if (from !== to && came[to] < 0) return null
  const cells: number[] = [to]
  for (let c = to; c !== from;) { c = came[c]; cells.push(c) }
  cells.reverse()
  return cells
}

/** Is the straight run between two cells entirely over safe cells? Sampled at a quarter cell. */
function clearRun(grid: WhaleSharkGrid, ai: number, aj: number, bi: number, bj: number): boolean {
  const n = grid.n
  const di = bi - ai, dj = bj - aj
  const steps = Math.ceil(Math.max(Math.abs(di), Math.abs(dj)) * 4) + 1
  for (let s = 0; s <= steps; s++) {
    const u = s / steps
    const fi = ai + di * u + 0.5, fj = aj + dj * u + 0.5
    const i = ((Math.floor(fi) % n) + n) % n, j = ((Math.floor(fj) % n) + n) % n
    if (!grid.safe[j * n + i]) return false
  }
  return true
}

/**
 * A route between two stops as an unwrapped polyline of x z pairs, starting exactly at `a`
 * and ending at `b` (or an image of it across the seam). Null when no safe water joins them.
 */
export function routeBetween(
  grid: WhaleSharkGrid, size: number, ax: number, az: number, bx: number, bz: number,
): Float64Array | null {
  const n = grid.n
  const from = cellOf(grid, size, ax, az)
  const to = cellOf(grid, size, bx, bz)
  const cells = searchCells(grid, from, to)
  if (!cells) return null
  // Unwrap: walk cell to cell in grid units, accumulating the short way round.
  const ui: number[] = [from % n]
  const uj: number[] = [(from - (from % n)) / n]
  for (let k = 1; k < cells.length; k++) {
    const pi = cells[k - 1] % n, pj = (cells[k - 1] - pi) / n
    const ci = cells[k] % n, cj = (cells[k] - ci) / n
    ui.push(ui[k - 1] + gridDelta(n, pi, ci))
    uj.push(uj[k - 1] + gridDelta(n, pj, cj))
  }
  // String pull: keep a vertex only where the straight run from the last kept one breaks.
  const keep: number[] = [0]
  let anchor = 0
  for (let k = 2; k < cells.length; k++) {
    if (!clearRun(grid, ui[anchor], uj[anchor], ui[k], uj[k])) {
      keep.push(k - 1)
      anchor = k - 1
    }
  }
  if (cells.length > 1) keep.push(cells.length - 1)
  const half = size / 2
  const cell = grid.cell
  const ox = -half + (ui[0] + 0.5) * cell
  const oz = -half + (uj[0] + 0.5) * cell
  const pts: number[] = [ax, az]
  for (let k = 1; k < keep.length - 1; k++) {
    const idx = keep[k]
    pts.push(ax + (-half + (ui[idx] + 0.5) * cell - ox), az + (-half + (uj[idx] + 0.5) * cell - oz))
  }
  // End on b's image reached by this path.
  const last = keep[keep.length - 1]
  // The end is the destination itself, in the path's unwrapped frame: its cell's unwrapped
  // centre plus its own offset in that cell (not the start's offset in its cell).
  const endCx = -half + (ui[last] + 0.5) * cell
  const endCz = -half + (uj[last] + 0.5) * cell
  const [bcx, bcz] = cellCentre(grid, size, to)
  pts.push(endCx + (bx - bcx), endCz + (bz - bcz))
  const rough = new Float64Array(pts)
  const smooth = chaikin(pts, 2, grid.cell * 0.5)
  // Keep the rounded route only if every point of it is over safe water; else the straight one.
  return overSafe(grid, size, smooth) ? smooth : rough
}

/** Is every point of a polyline, sampled each eighth of a cell, over a safe cell? */
function overSafe(grid: WhaleSharkGrid, size: number, p: Float64Array): boolean {
  const step = grid.cell / 8
  for (let k = 0; k + 3 < p.length; k += 2) {
    const dx = p[k + 2] - p[k], dz = p[k + 3] - p[k + 1]
    const n = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dz * dz) / step))
    for (let s = 0; s <= n; s++) {
      if (!grid.safe[cellOf(grid, size, p[k] + dx * s / n, p[k + 1] + dz * s / n)]) return false
    }
  }
  return true
}

/**
 * Round a polyline's corners (Chaikin, keeping both ends), so a family banks through a turn
 * rather than pivoting at a vertex. Each cut stays inside the corner's triangle, which the
 * string pull has already shown to be over safe water up to a cell from the line; each cut is
 * held to `maxCut` metres from its corner, and the caller checks the result.
 */
function chaikin(pts: number[], rounds: number, maxCut: number): Float64Array {
  let cur = pts
  for (let r = 0; r < rounds && cur.length >= 6; r++) {
    const next: number[] = [cur[0], cur[1]]
    for (let k = 0; k + 3 < cur.length; k += 2) {
      const ax = cur[k], az = cur[k + 1], bx = cur[k + 2], bz = cur[k + 3]
      // Cut a quarter of the segment, but never more than `maxCut` metres from a corner: a long
      // run's corner is rounded tightly, inside the margin the safe cells leave round the route.
      const len = Math.sqrt((bx - ax) * (bx - ax) + (bz - az) * (bz - az))
      const q = len > 1e-9 ? Math.min(0.25, maxCut / len) : 0.25
      if (k > 0) next.push(ax + (bx - ax) * q, az + (bz - az) * q)
      if (k + 4 < cur.length) next.push(bx + (ax - bx) * q, bz + (az - bz) * q)
    }
    next.push(cur[cur.length - 2], cur[cur.length - 1])
    cur = next
  }
  return new Float64Array(cur)
}

/** A site snapped to safe water: on it when its own cell is safe, else the nearest safe cell within reach. */
function snapSite(grid: WhaleSharkGrid, size: number, s: WhaleSite, reachCells: number): { x: number; z: number; cell: number } | null {
  const c = cellOf(grid, size, s.x, s.z)
  if (grid.safe[c]) return { x: wrapCoord(s.x, size), z: wrapCoord(s.z, size), cell: c }
  const n = grid.n
  const ci = c % n, cj = (c - ci) / n
  let best = -1, bestD = Infinity
  for (let dj = -reachCells; dj <= reachCells; dj++) {
    for (let di = -reachCells; di <= reachCells; di++) {
      const m = ((cj + dj + n) % n) * n + ((ci + di + n) % n)
      if (!grid.safe[m]) continue
      const d = di * di + dj * dj
      if (d < bestD || (d === bestD && m < best)) { bestD = d; best = m }
    }
  }
  if (best < 0) return null
  const [x, z] = cellCentre(grid, size, best)
  return { x, z, cell: best }
}

interface Stop { x: number; z: number; kind: WhaleSiteKind; bed: number; cell: number }

// Opposite bearings are distinct. They swap which pod takes the first exit.
const bearings = [[1, 0], [0, 1], [-1, 0], [0, -1], [.707, .707], [-.707, .707], [-.707, -.707], [.707, -.707]]

function distanceToRoute(path: Float64Array, stop: Stop, size: number): number {
  let best = Infinity
  for (let k = 2; k < path.length; k += 2) {
    const dx = path[k] - path[k - 2], dz = path[k + 1] - path[k - 1]
    const x = wrapCoord(stop.x - path[k - 2], size), z = wrapCoord(stop.z - path[k - 1], size)
    const u = Math.min(1, Math.max(0, (x * dx + z * dz) / (dx * dx + dz * dz || 1)))
    best = Math.min(best, Math.hypot(x - dx * u, z - dz * u))
  }
  return best
}

function pathLength(path: Float64Array, cum: Float64Array): number {
  cum[0] = 0
  for (let k = 1; k < path.length / 2; k++) {
    const dx = path[2 * k] - path[2 * k - 2], dz = path[2 * k + 1] - path[2 * k - 1]
    cum[k] = cum[k - 1] + Math.sqrt(dx * dx + dz * dz)
  }
  return cum[path.length / 2 - 1]
}

/** Shallowest water within one cell of (x, z): the bed a body must clear there. */
function bedNear(grid: WhaleSharkGrid, size: number, sea: number, x: number, z: number): number {
  const n = grid.n
  const c = cellOf(grid, size, x, z)
  const ci = c % n, cj = (c - ci) / n
  let d = Infinity
  for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
    d = Math.min(d, grid.depth[((cj + dj + n) % n) * n + ((ci + di + n) % n)])
  }
  return sea - d
}

/** Body-centre height for cruising at `cruiseDepth` below the surface, never closer to the bed than a body and a clearance. */
function cruiseY(sea: number, bed: number, cruiseDepth: number, bodyHalf: number): number {
  return Math.max(Math.min(sea - cruiseDepth, sea - 2 - bodyHalf), bed + BED_CLEARANCE + bodyHalf)
}

/** Plan every family for a world. Empty when its ocean cannot hold one. */
export function planWhaleSharks(world: WhaleSharkWorld, o: WhaleSharkPlanOptions = DEFAULT_PLAN_OPTIONS): WhaleSharkPlan {
  return drain(planWhaleSharkSteps(world, o))
}

export interface ReservedWater { x: number; z: number; radius: number }

export function* planWhaleSharkSteps(world: WhaleSharkWorld, o: WhaleSharkPlanOptions, reserve?: ReservedWater): Generator<SliceStep, WhaleSharkPlan> {
  const plan = emptyPlan(world, o)
  if (!(o.families > 0) || !Number.isFinite(world.sea) || !(world.size > 0)) return plan
  const grid = yield* gridSteps(world, o.minDepth)
  plan.grid = grid
  // The great whales keep their entire orbit, including the calf's drift.
  // Count the original water for population, but send routes and stops round it.
  let reserved = 0
  if (reserve) {
    const reach = reserve.radius + 2 * o.adultLength + grid.cell * Math.SQRT1_2
    for (let k = 0; k < grid.safe.length; k++) if (grid.safe[k]) {
      const [x, z] = cellCentre(grid, world.size, k)
      if (wrapDistance(x, z, reserve.x, reserve.z, world.size) >= reach) continue
      grid.safe[k] = 0
      reserved++
    }
    yield
  }
  const { label, sizes } = components(grid)
  if (!sizes.length) return plan
  const size = world.size
  const sea = world.sea
  const seed = subSeed(world.seed, PLAN_STREAM)
  const cellArea = grid.cell * grid.cell

  // Snap sites into safe water and group them by ocean.
  const stopsByOcean = new Map<number, Stop[]>()
  const seen = new Set<number>()
  for (const s of world.sites) {
    const snapped = snapSite(grid, size, s, 4)
    if (!snapped || seen.has(snapped.cell)) continue
    seen.add(snapped.cell)
    const ocean = label[snapped.cell]
    const list = stopsByOcean.get(ocean) ?? []
    list.push({ x: snapped.x, z: snapped.z, kind: s.kind, bed: s.y, cell: snapped.cell })
    stopsByOcean.set(ocean, list)
  }
  // Oceans big enough for a family, largest first (ties by label, so the order is fixed).
  const MIN_CELLS = 40
  const oceans = sizes.map((count, id) => ({ id, count }))
    .filter(oc => oc.count >= MIN_CELLS && (stopsByOcean.get(oc.id)?.length ?? 0) >= 2)
    .sort((a, b) => b.count - a.count || a.id - b.id)
  if (!oceans.length) return plan
  const totalArea = oceans.reduce((sum, oc) => sum + oc.count * cellArea, 0)
  const wanted = Math.min(6, Math.max(1, Math.round((totalArea + reserved * cellArea) / 350_000)))
  const familyCount = Math.min(12, Math.round(wanted * o.families))
  if (familyCount <= 0) return plan

  // Share families among oceans by area, at least one for the largest.
  const oceanOf: number[] = []
  for (let f = 0; f < familyCount; f++) {
    let pick = 0
    const r = draw(seed, f, 1) * totalArea
    let acc = 0
    for (let k = 0; k < oceans.length; k++) {
      acc += oceans[k].count * cellArea
      if (r < acc) { pick = k; break }
    }
    oceanOf.push(oceans[pick].id)
  }

  const period = o.cycle
  const families: WhaleSharkFamily[] = []
  const drafts: { stops: Stop[]; cruiseDepth: number; bodyHalf: number }[] = []
  for (let f = 0; f < familyCount; f++) {
    const ocean = oceanOf[f]
    const stops = [...stopsByOcean.get(ocean)!]
    const members = planMembers(seed, f, o.adultLength)
    const bodyHalf = Math.max(...members.map(m => m.length)) * 0.12
    const cruiseDepth = 3 + draw(seed, f, 2) * 5
    // Choose an itinerary: a first stop, then alternate a near stop and a far one.
    const count = Math.min(stops.length, 3 + Math.floor(draw(seed, f, 3) * 3))
    const order: Stop[] = []
    const used = new Set<number>()
    let cur = stops[Math.floor(draw(seed, f, 4) * stops.length)]
    order.push(cur); used.add(cur.cell)
    for (let k = 1; k < count; k++) {
      const far = k % 2 === 0
      let best: Stop | null = null, bestScore = -Infinity
      for (let s = 0; s < stops.length; s++) {
        const cand = stops[s]
        if (used.has(cand.cell)) continue
        const dx = wrapCoord(cand.x - cur.x, size), dz = wrapCoord(cand.z - cur.z, size)
        const d = Math.sqrt(dx * dx + dz * dz)
        const jitter = draw(seed, f * 977 + k, 10 + s) * size * 0.15
        const ventBonus = cand.kind === 'vent' ? size * 0.05 : 0
        const score = (far ? d : -d) + jitter + ventBonus
        if (score > bestScore) { bestScore = score; best = cand }
      }
      if (!best) break
      order.push(best); used.add(best.cell); cur = best
    }
    families.push({ index: f, members, legs: [], events: [], phase: 0 })
    drafts.push({ stops: order, cruiseDepth, bodyHalf })
  }

  // Meetings: pair neighbouring families in the same ocean at a shared stop, ideally a vent.
  const meetOf = new Map<number, { partner: number; stop: Stop; side: number }>()
  for (let f = 0; f + 1 < familyCount; f += 2) {
    if (oceanOf[f] !== oceanOf[f + 1]) continue
    const pool = stopsByOcean.get(oceanOf[f])!
    const vents = pool.filter(s => s.kind === 'vent')
    const from = vents.length ? vents : pool
    const stop = from[Math.floor(draw(seed, f, 5) * from.length)]
    // The first family leaves while its partner is still circling. Check
    // the actual exit, including turns around reefs. In a narrow inlet
    // keep one family on the landmark and give the other the channel.
    const r = Math.max(grid.cell * .75, o.adultLength * 1.75)
    const offset = (dx: number, dz: number): Stop => {
      const x = wrapCoord(stop.x + dx, size), z = wrapCoord(stop.z + dz, size)
      const cell = cellOf(grid, size, x, z)
      return { x, z, cell, kind: stop.kind, bed: sea - grid.depth[cell] }
    }
    let sides = [stop, stop], best = 0
    // Try opposite sides first, then move the pair away from a bank.
    search: for (const shift of [0, 1, -1]) for (const [u, v] of bearings) {
      const a = offset((shift - 1) * r * u, (shift - 1) * r * v)
      const b = offset((shift + 1) * r * u, (shift + 1) * r * v)
      if (label[a.cell] !== oceanOf[f] || label[b.cell] !== oceanOf[f]) continue
      const next = drafts[f].stops.find(s => s.cell !== a.cell && s.cell !== b.cell)
      if (!next) continue
      yield
      const path = routeBetween(grid, size, a.x, a.z, next.x, next.z)
      if (!path) continue
      const room = distanceToRoute(path, b, size)
      if (room > best) { sides = [a, b]; best = room }
      if (room >= r * 1.5) break search
    }
    meetOf.set(f, { partner: f + 1, stop: sides[0], side: 1 })
    meetOf.set(f + 1, { partner: f, stop: sides[1], side: -1 })
  }
  // The partners share the middle of the meeting. Only one family changes formation at a time.
  const meetAt = (f: number): number => draw(seed, Math.min(f, meetOf.get(f)?.partner ?? f), 6) * period

  // Keep the paired itineraries separate elsewhere too. A lone pod
  // can still visit a gathering, but should not become a third party.
  const booked = new Map<number, number>()
  for (const { stop } of meetOf.values()) booked.set(stop.cell, 2)
  for (const fam of families) {
    const f = fam.index
    const ext = { ...drafts[f], index: f, members: fam.members }
    const meet = meetOf.get(f)
    const pool = stopsByOcean.get(oceanOf[f])!
    const stops = ext.stops.filter(s => s.cell !== meet?.stop.cell)
    for (let k = 0; k < stops.length; k++) {
      const stop = stops[k]
      if ((booked.get(stop.cell) ?? 0) >= (meet ? 1 : 2)) {
        let best = Infinity
        for (const other of pool) {
          if (booked.has(other.cell) || stops.includes(other)) continue
          const d = Math.hypot(wrapCoord(other.x - stop.x, size), wrapCoord(other.z - stop.z, size))
          if (d < best) { best = d; stops[k] = other }
        }
      }
      const cell = stops[k].cell
      booked.set(cell, (booked.get(cell) ?? 0) + 1)
    }
    if (meet) {
      stops.unshift(meet.stop)
    }
    const built = yield* buildLegs(grid, size, sea, stops, ext, o, period, meet ? { ...meet, duration: MEET_SECONDS } : null)
    fam.legs = built.legs
    // The second family stays in its ring while the first swims away.
    fam.phase = meet ? ((meetAt(f) - built.meetStart - (meet.side < 0 ? MEET_LAG : 0)) % period + period) % period : draw(seed, f, 7) * period
    fam.events = planEvents(seed, fam, o, period)
    yield
  }
  // A family whose itinerary could not be built (no water route at all) is dropped.
  plan.families = families.filter(fam => fam.legs.length > 0)
  plan.families.forEach((fam, k) => { fam.index = k })
  // Partners are referenced by index; re-map after the drop.
  const remap = new Map<number, number>()
  families.forEach((fam, k) => { if (fam.legs.length) remap.set(k, plan.families.indexOf(fam)) })
  for (const fam of plan.families) {
    for (const leg of fam.legs) if (leg.partner >= 0) leg.partner = remap.get(leg.partner) ?? -1
  }
  return plan
}

function planMembers(seed: number, f: number, adultLength: number): WhaleSharkMember[] {
  const adults = 2 + Math.floor(draw(seed, f, 20) * 3)
  const young = 1 + Math.floor(draw(seed, f, 21) * 3)
  const members: WhaleSharkMember[] = []
  const total = adults + young
  for (let m = 0; m < total; m++) {
    const adult = m < adults
    const r = (k: number): number => draw(seed, f * 64 + m, 30 + k)
    const length = adult ? adultLength * (0.85 + 0.3 * r(0)) : adultLength * (0.3 + 0.2 * r(0))
    // Formation, spaced by body length so no two bodies meet: adults in pairs either side, each
    // pair further out and further back (an echelon); the young in a line down the middle
    // between them, one behind another.
    const side = m % 2 === 0 ? 1 : -1
    const rank = Math.floor(m / 2)
    const k = m - adults
    const slotX = adult ? side * adultLength * (0.38 + 0.42 * rank + 0.04 * r(1)) : adultLength * 0.03 * (r(1) - 0.5)
    const slotZ = adult ? adultLength * (0.6 * rank + 0.05 * r(2)) : adultLength * (0.35 + 0.55 * k)
    const slotY = (r(3) - 0.5) * (adult ? 2 : 1)
    members.push({
      adult, length,
      spotSeed: hash2(f * 64 + m, 40, seed) | 0,
      glowSeed: hash2(f * 64 + m, 41, seed) | 0,
      // Bigger animals beat slower; real whale sharks take several seconds a stroke.
      // Each its own beat, a fifth either side of the family's, so no two adults stroke in step.
      // Spread by the golden ratio from a seeded start, so within a family no two are alike.
      // Giants beat slowly: about seven seconds a stroke for an adult, the young quicker.
      beat: (adult ? 0.14 : 0.28) * (0.8 + 0.4 * ((draw(seed, f, 22) + m * 0.6180339887) % 1)),
      slotX, slotZ, slotY,
      // Ring slots: adults spread evenly round the outer ring, young round an inner one.
      ringAt: adult ? m / adults : (m - adults + 0.5) / young,
      ringR: adult ? 1 : 0.45,
      ringY: (r(5) - 0.5) * 4,
      sway: r(6),
      swayRate: 0.016 + 0.01 * ((draw(seed, f, 23) + m * 0.6180339887) % 1),
      stroke: 0.85 + 0.35 * r(8),
    })
  }
  return members
}

interface MeetSpec { partner: number; stop: Stop; side: number; duration: number }

function* buildLegs(
  grid: WhaleSharkGrid, size: number, sea: number, stopsIn: Stop[],
  ext: { cruiseDepth: number; bodyHalf: number; index: number; members: WhaleSharkMember[] },
  o: WhaleSharkPlanOptions, period: number, meet: MeetSpec | null,
): Generator<SliceStep, { legs: WhaleSharkLeg[]; meetStart: number }> {
  let stops = stopsIn
  const f = ext.index
  // The outer ring holds the adults nose to tail with a third of a length between them; the
  // inner ring, the young, inside it by more than an adult's and a young one's half-width.
  const adultsIn = ext.members.filter(m => m.adult)
  const youngIn = ext.members.filter(m => !m.adult)
  const adultMax = Math.max(...adultsIn.map(m => m.length))
  const youngMax = youngIn.length ? Math.max(...youngIn.map(m => m.length)) : 0
  const ringR = Math.max(12, (adultsIn.length * adultMax * 1.35) / 6.2832, (youngIn.length * youngMax * 1.35) / 6.2832 / 0.45)
  const innerShare = Math.min(0.55, Math.max(0.35, 1 - (0.12 * (adultMax + youngMax) + 2) / ringR))
  for (const m of youngIn) m.ringR = innerShare
  // Routes between consecutive stops, closed. Drop the farthest stop until travel fits in 70% of the cycle.
  for (;;) {
    const paths: Float64Array[] = []
    let ok = true
    let travel = 0
    if (stops.length > 1) {
      for (let k = 0; k < stops.length; k++) {
        const a = stops[k], b = stops[(k + 1) % stops.length]
        yield
        const p = routeBetween(grid, size, a.x, a.z, b.x, b.z)
        if (!p) { ok = false; break }
        paths.push(p)
        const cum = new Float64Array(p.length / 2)
        travel += pathLength(p, cum) / o.cruise + 20
      }
    }
    const lingerTotal = period - travel - (meet ? meet.duration : 0)
    if (ok && lingerTotal >= period * 0.3 * (stops.length > 1 ? 1 : 0)) {
      return assemble(grid, size, sea, stops, paths, ext, o, period, meet, ringR, lingerTotal, f)
    }
    if (stops.length <= 1) return { legs: [], meetStart: 0 }
    // Drop the last stop chosen (never the first, which is the meeting stop when there is one).
    stops = stops.slice(0, -1)
  }
}

function assemble(
  grid: WhaleSharkGrid, size: number, sea: number, stops: Stop[], paths: Float64Array[],
  ext: { cruiseDepth: number; bodyHalf: number }, o: WhaleSharkPlanOptions, period: number,
  meet: MeetSpec | null, ringR: number, lingerTotal: number, f: number,
): { legs: WhaleSharkLeg[]; meetStart: number } {
  const legs: WhaleSharkLeg[] = []
  const seedF = hash2(f, 717, stops.length)
  // Linger time shared out by seeded weights; vents get more (a family lingers socially there).
  const weights = stops.map((s, k) => (s.kind === 'vent' ? 1.6 : 1) * (0.6 + 0.8 * unit(hash2(k, 3, seedF))))
  const meetIdx = meet ? 0 : -1
  const wsum = weights.reduce((a, w, k) => a + (k === meetIdx ? 0 : w), 0) || 1
  let t = 0
  let meetStart = 0
  const empty = new Float64Array(0)
  for (let k = 0; k < stops.length; k++) {
    const s = stops[k]
    const isMeet = k === meetIdx
    const duration = isMeet ? meet!.duration : Math.max(60, lingerTotal * weights[k] / wsum)
    const bed = Math.max(s.bed, bedNear(grid, size, sea, s.x, s.z))
    const gather = s.kind === 'vent' && !isMeet
    // Gatherings sit lower, round the vent's plume; pods ride nearer the surface.
    const depth = gather ? 9 + unit(hash2(k, 5, seedF)) * 8 : ext.cruiseDepth + 1
    const y = cruiseY(sea, bed, depth, ext.bodyHalf)
    if (isMeet) meetStart = t
    legs.push({
      kind: 'linger', mood: gather ? 'gathering' : 'pod', start: t, duration, y,
      x: s.x, z: s.z, ringR: gather ? ringR * 1.3 : ringR,
      spin: (unit(hash2(k, 6, seedF)) < 0.5 ? -1 : 1) * (1.8 / (6.2832 * ringR)),
      partner: isMeet ? meet!.partner : -1, side: isMeet ? meet!.side : 0,
      path: empty, pathY: empty, cum: empty, length: 0, ramp: 0,
    })
    t += duration
    if (paths.length) {
      const p = paths[k]
      const nv = p.length / 2
      const cum = new Float64Array(nv)
      const len = pathLength(p, cum)
      const pathY = new Float64Array(nv)
      for (let v = 0; v < nv; v++) pathY[v] = cruiseY(sea, bedNear(grid, size, sea, p[2 * v], p[2 * v + 1]), ext.cruiseDepth, ext.bodyHalf)
      const ramp = 20
      const dur = len / o.cruise + ramp
      legs.push({
        kind: 'travel', mood: 'migrating', start: t, duration: dur, y: pathY[0],
        x: p[0], z: p[1], ringR: 0, spin: 0, partner: -1, side: 0,
        path: p, pathY, cum, length: len, ramp,
      })
      t += dur
    }
  }
  // A meeting family with no other stop lingers on at the same place for the rest of its cycle.
  if (meet && legs.length === 1) {
    const m = legs[0]
    legs.push({ ...m, mood: 'pod', start: t, duration: Math.max(60, period - m.duration), partner: -1, side: 0 })
    t += legs[1].duration
  }
  // Stretch the legs so the cycle is exactly `period` long (rounding in the shares above). A
  // meeting keeps its exact length so both rings turn at the same rate.
  const fixed = meet ? legs[0].duration : 0
  const scale = (period - fixed) / (t - fixed)
  let acc = 0
  for (let k = 0; k < legs.length; k++) {
    const leg = legs[k]
    if (!(meet && k === 0)) {
      leg.duration *= scale
      if (leg.kind === 'travel') leg.ramp *= scale
    }
    leg.start = acc
    acc += leg.duration
  }
  meetStart = 0
  return { legs, meetStart }
}

/** Solo roams, breaches and curious visits for one family, never two at once for one animal. */
function planEvents(seed: number, fam: WhaleSharkFamily, o: WhaleSharkPlanOptions, period: number): WhaleSharkEvent[] {
  const f = fam.index
  const events: WhaleSharkEvent[] = []
  const adults = fam.members.map((m, k) => m.adult ? k : -1).filter(k => k >= 0)
  if (!adults.length) return events
  const busy = (member: number, start: number, duration: number): boolean => events.some(e =>
    e.member === member && start < e.start + e.duration + 20 && e.start < start + duration + 20)
  const inTravel = (start: number, duration: number): boolean => fam.legs.some(l =>
    l.kind === 'travel' && start >= l.start + l.ramp && start + duration <= l.start + l.duration - l.ramp)
  // Solo: one or two a cycle.
  const solos = 1 + Math.floor(draw(seed, f, 50) * 2)
  for (let k = 0; k < solos; k++) {
    const member = adults[Math.floor(draw(seed, f * 16 + k, 51) * adults.length)]
    const start = draw(seed, f * 16 + k, 52) * (period - SOLO_SECONDS)
    if (busy(member, start, SOLO_SECONDS)) continue
    const a = draw(seed, f * 16 + k, 53)
    // Direction of the lobe: rightward or leftward, swept forward or back.
    const dirX = a < 0.5 ? 1 : -1
    const dirZ = (draw(seed, f * 16 + k, 54) - 0.5) * 1.2
    const norm = Math.sqrt(dirX * dirX + dirZ * dirZ)
    events.push({
      mood: 'solo', member, start, duration: SOLO_SECONDS, reach: 40 + 30 * draw(seed, f * 16 + k, 55),
      dirX: dirX / norm, dirZ: dirZ / norm, key: 0,
    })
  }
  // Breach: per adult, `breaches` a cycle on average, only in open-water travel.
  for (const member of adults) {
    const expected = o.breaches
    let count = Math.floor(expected)
    if (draw(seed, f * 64 + member, 60) < expected - count) count++
    for (let k = 0; k < count; k++) {
      for (let attempt = 0; attempt < 8; attempt++) {
        const start = draw(seed, (f * 64 + member) * 16 + k, 61 + attempt) * (period - BREACH_SECONDS)
        if (!inTravel(start, BREACH_SECONDS) || busy(member, start, BREACH_SECONDS)) continue
        events.push({ mood: 'breach', member, start, duration: BREACH_SECONDS, reach: 0, dirX: 0, dirZ: 0, key: 0 })
        break
      }
    }
  }
  // Curious: one visit a cycle by one adult; whom it visits is chosen in the room from `key`.
  {
    const member = adults[Math.floor(draw(seed, f, 70) * adults.length)]
    for (let attempt = 0; attempt < 8; attempt++) {
      const start = draw(seed, f * 8 + attempt, 71) * (period - CURIOUS_SECONDS)
      if (busy(member, start, CURIOUS_SECONDS)) continue
      events.push({
        mood: 'curious', member, start, duration: CURIOUS_SECONDS, reach: CURIOUS_REACH, dirX: 0, dirZ: 0,
        key: hash2(f, 72, seed) | 0,
      })
      break
    }
  }
  events.sort((a, b) => a.start - b.start || a.member - b.member)
  return events
}
