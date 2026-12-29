/**
 * Ground animals (issue #762): where each group lives and what it does, planned once per world.
 *
 * Like the whale sharks (`water/whaleSharks/plan.ts`), a plan is a pure function of the world:
 * its seed and its terrain. Every client builds the same plan, and `pose.ts` turns the plan and
 * the room clock into each animal's body and feet, so every player and every late joiner sees
 * the same animal in the same place on the same footfall, with nothing sent over the network.
 *
 * Nothing a player does is an input to a plan, and there is no flee, flinch or distress
 * activity to provoke (owner, 18 December 2026: "Animals should never show fear").
 *
 * Planning uses integer hashing and + - * / sqrt only, so the same world gives a bit-identical
 * plan in every engine. Trigonometry is kept to `pose.ts`, which only draws.
 *
 * How a plan is made:
 * 1. A walkability grid over the group's home range: dry, gentle enough, clear of obstacles.
 *    A chamfer pass turns it into clearance (metres to the nearest blocked cell).
 * 2. Stops are seeded cells the whole group fits in, all reachable from home on foot. One stop
 *    may be the nearest reachable ground to open water, where the group drinks.
 * 3. Each member has its own spot at each stop and its own searched path between spots. A
 *    curvature-limited pursuit smooths the path and starts it on the heading the animal
 *    arrived with, so nothing turns on the spot or cuts through a blocked cell.
 * 4. The itinerary is a closed cycle on the shared clock: linger at a stop (graze, look about,
 *    rest, drink), then walk on. Followers leave late and hurry.
 * 5. Stride follows speed, so steps shorten as an animal pulls up. `pose.ts` keys footfalls to
 *    distance along the path: a planted foot is one fixed world point until it lifts.
 */
import { NodeHeap } from '../../bots/nav/heap'
import { drain, type SliceStep } from '../../core/sliced'
import { hash2, subSeed } from '../terrain/noise'
import { drinkingPlaces, type DrinkingPlace } from './shore'
import { pieceGap, type KeepOut } from '../terrain/scatter'
import { wrapDelta } from '../../../shared/wrap'
import { piecesStanding } from './ways'

/** Everything a ground animal does. There is no fear state because none exists. */
export const CREATURE_ACTIVITIES = ['graze', 'look', 'rest', 'drink'] as const
export type CreatureActivity = typeof CREATURE_ACTIVITIES[number]

export interface LegSpec {
  /** Hip or shoulder pivot in the body frame at unit scale: +X forward, +Y up from the ground, +Z right. */
  hipX: number; hipY: number; hipZ: number
  /** Where the sole rests when standing square, body frame. */
  footX: number; footZ: number
  /** Bone lengths from the pivot down: humerus or femur, forearm or gaskin, and the cannon. */
  upper: number; lower: number; cannon: number
  /** Height of the fetlock above the sole, where the cannon ends. */
  ankle: number
  fore: boolean
}

export interface GaitSpec {
  /** Where in the cycle each leg lifts off the previous stance, as a fraction of a stride. */
  phases: readonly number[]
  /** Share of a stride each foot spends planted. */
  duty: number
  /** Stride length at cruise, metres at unit scale. */
  stride: number
  /** Cruise speed, m/s at unit scale. */
  speed: number
  /** Peak foot lift, metres at unit scale. */
  lift: number
  /** Vertical bob of the body, metres at unit scale, and how many bobs per stride. */
  bob: number; bobRate: number
  /** Pitch rock per stride, radians (a bounding gait rocks; a walk barely does). */
  rock: number
  /** Seconds to reach cruise from a standstill, and to pull up again. 1.1 when absent; a chipmunk's is a blink. */
  ramp?: number
  /**
   * A bounding gait. The body is airborne from `at` for `span` of each stride (both shares of a
   * stride, after the feet's `phases`): it rises in an arc `bob` high instead of bobbing, pitches
   * nose up at take-off and nose down at landing by `rock`, and surges, moving up to `surge`
   * faster than its mean speed at the top of the arc and as much slower on the ground. The feet
   * are keyed to distance exactly as in a walk, so a planted foot still never slides.
   */
  bound?: { at: number; span: number; surge: number }
}

export interface SpeciesSpec {
  legs: readonly LegSpec[]
  /** Body clearance radius, metres at unit scale. */
  radius: number
  walk: GaitSpec
  fast: GaitSpec
  /** Tightest turn, metres at unit scale. */
  turnRadius: number
  /** Legs shorter than this many metres are travelled at the walk. */
  hurryOver: number
  /**
   * Where the trunk reads the ground for its pitch, metres fore and aft of the body origin at
   * unit scale (aft is negative). A four-legged animal leaves this unset and its shoulders and
   * haunches are used. A biped has only hips, which would be a span of nothing: it names the
   * chest and the tail root it balances between.
   */
  trunk?: { fore: number; aft: number }
  /**
   * How far the trunk leans with the ground, radians: nose up or down, and to either side.
   * 0.42 and 0.2 when absent, which suits a meadow animal. One that lives on a hillside keeps
   * its back along the slope, so its legs stay under it.
   */
  tilt?: { pitch: number; roll: number }
  /**
   * How far ahead of its square place one forefoot stands while the animal drinks, metres at unit
   * scale. Which one is the animal's own habit. The last step of its walk to the water puts the foot
   * there, it stays, and the first step away leaves from there. Absent, it drinks standing square.
   */
  shore?: number
}

/** One foot standing ahead of its square place, by metres at unit scale. */
export interface CreatureStagger { foot: number; by: number }

export interface MemberSpec {
  species: SpeciesSpec
  scale: number
  /** Seconds this member waits after the leader sets off. */
  lag: number
  /** Metres to the leader's right it stands at a stop. A leader turning right round swings left, away from its followers. */
  side: number
  /**
   * A follower that travels this many times the leader's speed, up to its own fast gait: with a
   * long `lag` it sets off late and makes the ground up. Unset, it keeps the leader's speed.
   */
  hurry?: number
}

export interface GroupSpec {
  id: number
  home: { x: number; z: number; radius: number }
  members: readonly MemberSpec[]
  /** Stops in the itinerary beyond home. */
  stops: number
  /** Whether one stop is the shore. */
  drinks: boolean
  /** Let followers leave with the leader if every delayed start blocks another walker. */
  flexibleLag?: boolean
  /** Lip reach in metres at unit scale. Seek dry footing with water this far ahead. */
  shallows?: number
  /** Use the same planted forefoot on grass as at water. */
  grazeStep?: boolean
  /** What it does at its stops, home's first and the rest drawn from them all. Mostly grazing when absent. */
  activities?: readonly CreatureActivity[]
  /** The steepest ground anybody stops on, rise over run across a body's length. They may walk over steeper. */
  stands?: number
  /** Seconds at a stop, shortest and longest. */
  linger: readonly [number, number]
  /** Grid cell, metres. */
  cell: number
  /** Furthest apart two consecutive stops may be, metres. */
  reach: number
  /** Steepest ground this group walks, rise over run. */
  maxSlope: number
  /** How far its stops keep from trunks and rocks, metres: the reach of a crown over a tall animal. */
  canopy?: number
  /**
   * How strongly its stops favour sparse or short cover, where a small animal can be seen:
   * the cover at a stop, 0 to 1, is taken this many times off its score. Needs `cover`.
   */
  sparse?: number
  /**
   * A swimming group: water at least this many metres deep is its ground and dry land is
   * blocked. Slope means nothing afloat. Pose it with the water's surface as the ground.
   */
  swim?: number
  /**
   * Followers walk round companions who are standing, as the leader already does: those still
   * waiting to set off from the stop it is leaving, and those already arrived where it is going.
   * Without it a follower walks the leader's line whoever stands on it, which three deer get
   * away with and a family of ten does not (#1012). Off by default: it changes a group's paths.
   */
  courteous?: boolean
  /**
   * Extra metres between any two members' standing spots, beyond their bodies and a hand's width.
   * A large family needs it so that one of them can walk out between two others (#1012).
   */
  spread?: number
  /** Share of long legs taken at the fast gait, 0 to 1. A quarter when absent. */
  hurry?: number
  /**
   * How many metres on the level a metre of climb is worth going round for. A group with it
   * works its way along the hill and up by easy lines, as goats do, instead of straight over.
   */
  contour?: number
}

export interface CreatureWorld {
  seed: number
  ground(x: number, z: number): number
  /** Settled water level. Ground within `shoreMargin` of it is not walked on. */
  water: number
  /** False where a trunk, boulder or built thing fills the disc. */
  clear?(x: number, z: number, radius: number): boolean
  /** Final check of the swept body after turns and smoothing move the route off the grid. */
  clearPath?(path: CreaturePath, radius: number): boolean
  /**
   * How thick or tall the plant cover is, 0 bare to 1 dense. Read only by groups that ask for
   * `sparse` stops. It must depend on the world alone, never on a player's graphics settings,
   * or two players would plan different rounds. For an animal of the ledges it is how poor a
   * perch the ground makes instead (worldFauna/goatHabitat.ts): 0 a ledge, 1 nothing to stand for.
   */
  cover?(x: number, z: number): number
}

/** A smoothed path sampled every `ds` metres. */
export interface CreaturePath {
  n: number
  ds: number
  length: number
  x: Float64Array; z: Float64Array
  /** Unit heading at each sample. */
  hx: Float64Array; hz: Float64Array
  /** Strides taken by each sample: footfalls are keyed to this, so steps shorten at each end. */
  u: Float64Array
  /** The foot that comes down ahead of the others where the path ends (`SpeciesSpec.shore`). */
  ahead?: CreatureStagger
}

export interface CreatureLeg {
  path: CreaturePath
  gait: GaitSpec
  /** Seconds after the cycle starts that this member begins to step off, and each phase's length. */
  start: number
  pre: number; move: number; post: number
  /** Cruise speed and the ramp to it, in world metres and seconds. */
  speed: number; ramp: number
  /** The stop this leg arrives at. */
  to: number
  /** A turn on the spot: the path's headings change and its positions do not. */
  still?: boolean
  /**
   * The turn made on the spot just before this leg, when the way on lies behind the animal.
   * Without it the animal would walk a loop to come about, through whoever stands beside it.
   */
  turn?: CreatureLeg
}

export interface CreatureMember {
  spec: MemberSpec
  legs: CreatureLeg[]
  /** Optional ways back to the stops of a long walk, keyed by destination cell. */
  returns?: Map<number, ReturnField>
  /** Fixed while the group cannot travel: where it stands. */
  x: number; z: number; hx: number; hz: number
  seed: number
}

export interface CreatureStop { x: number; z: number; activity: CreatureActivity }

export interface CreatureGroup {
  id: number
  stops: CreatureStop[]
  members: CreatureMember[]
  /** Cycle length and this group's offset into it, seconds. */
  cycle: number
  phase: number
  /** The walkable ground the round was planned on, kept for short walks off the timetable. */
  grid?: CreatureGrid
  /** Visits must leave room for this group and the visitors' own family. */
  tripNeighbours?: CreatureGroup
  /**
   * For a group that walks off a vehicle's line (`makeWay.ts`), its pace in m/s for an animal at unit
   * scale. A smaller one is slower by the root of its size. Long walks
   * can specify their own time limit for getting back to the next stop.
   */
  aside?: { pace: number; maxSeconds?: number }
}

export interface CreaturePlan { groups: CreatureGroup[] }

const SQRT2 = 1.4142135623730951
const unit = (a: number, b: number, seed: number) => hash2(a, b, seed) / 4294967296

/** Walkable ground round a group's home. Opaque outside this file. */
export type CreatureGrid = Grid
interface Grid {
  n: number; cell: number
  clearPath?: CreatureWorld['clearPath']
  /**
   * World x and z of its corner. In an array of its own, not two numbers on the map: planning the bears
   * after the Yeti family left the family's map, now and then, with a bear shore's corner in place of its
   * own, though nothing here ever writes one again. The family then stood off its own map, found no way to
   * its camp, and one player had a camp where another had none (#1065, 24 December 2026). It came and went
   * with how warm the code was: seen only in Node 24.18 with both of its optimising compilers on; not reproduced
   * outside the game; not seen in a browser. Numbers in an array stay put.
   */
  corner: Float64Array
  /** Metres to the nearest blocked cell, 0 when blocked. */
  clearance: Float32Array
  /** Metres to the nearest cell under water. */
  shore: Float32Array
  /** Ground height and the price of climbing it, only for a group that follows the contour. */
  height?: Float32Array
  contour?: number
  /** Whether the ground under a path is as walkable as its round's, for a group on a steep hillside. */
  even?(path: CreaturePath, half: number): boolean
}

function* chamferSteps(field: Float32Array, n: number, cell: number): Generator<SliceStep, void> {
  const diag = cell * SQRT2
  for (let z = 0; z < n; z++) for (let x = 0; x < n; x++) {
    const i = z * n + x
    if (i % 2048 === 0) yield
    let d = field[i]
    if (x > 0) d = Math.min(d, field[i - 1] + cell)
    if (z > 0) {
      d = Math.min(d, field[i - n] + cell)
      if (x > 0) d = Math.min(d, field[i - n - 1] + diag)
      if (x < n - 1) d = Math.min(d, field[i - n + 1] + diag)
    }
    field[i] = d
  }
  for (let z = n - 1; z >= 0; z--) for (let x = n - 1; x >= 0; x--) {
    const i = z * n + x
    if (i % 2048 === 0) yield
    let d = field[i]
    if (x < n - 1) d = Math.min(d, field[i + 1] + cell)
    if (z < n - 1) {
      d = Math.min(d, field[i + n] + cell)
      if (x < n - 1) d = Math.min(d, field[i + n + 1] + diag)
      if (x > 0) d = Math.min(d, field[i + n - 1] + diag)
    }
    field[i] = d
  }
}

type GridSpec = Pick<GroupSpec, 'home' | 'cell' | 'maxSlope' | 'swim' | 'contour'>

export function buildGrid(world: CreatureWorld, spec: GridSpec): Grid {
  return drain(buildGridSteps(world, spec))
}

/** Sample the ground and test clearance in batches, before any paths use the grid. */
export function* buildGridSteps(world: CreatureWorld, spec: GridSpec): Generator<SliceStep, Grid> {
  const { cell } = spec, { x, z, radius } = spec.home
  const n = Math.max(8, Math.ceil(2 * radius / cell))
  const x0 = x - n * cell / 2, z0 = z - n * cell / 2
  const maxSlope = spec.maxSlope
  const height = new Float32Array(n * n)
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    if (i === 0 && j > 0 && j % 16 === 0) yield
    height[j * n + i] = world.ground(x0 + (i + .5) * cell, z0 + (j + .5) * cell)
  }
  const clearance = new Float32Array(n * n), shore = new Float32Array(n * n)
  const far = 4 * radius
  for (let j = 0; j < n; j++) for (let i = 0; i < n; i++) {
    const k = j * n + i, h = height[k]
    if (k % 256 === 0) yield
    const cx = x0 + (i + .5) * cell, cz = z0 + (j + .5) * cell
    const dx = cx - x, dz = cz - z
    shore[k] = h < world.water ? 0 : far
    const swim = spec.swim
    let open = Number.isFinite(h) && (swim === undefined ? h > world.water + .06 : h < world.water - swim)
      && dx * dx + dz * dz < radius * radius && i > 0 && j > 0 && i < n - 1 && j < n - 1
    if (open && swim !== undefined) open = world.clear?.(cx, cz, cell * .75) ?? true
    else if (open) {
      const rise = Math.max(Math.abs(height[k - 1] - h), Math.abs(height[k + 1] - h),
        Math.abs(height[k - n] - h), Math.abs(height[k + n] - h))
      // Steepness is the whole gradient, not the worse of two axes: a diagonal slope is
      // steeper than either reading.
      const gx = (height[k + 1] - height[k - 1]) / (2 * cell), gz = (height[k + n] - height[k - n]) / (2 * cell)
      open = rise <= maxSlope * cell * 1.2 && gx * gx + gz * gz <= maxSlope * maxSlope
        && (world.clear?.(cx, cz, cell * .75) ?? true)
      if (open) {
        // A ledge narrower than a cell hides between cell centres: look half a cell out too.
        const q = cell * .5
        const lip = Math.max(Math.abs(world.ground(cx - q, cz) - h), Math.abs(world.ground(cx + q, cz) - h),
          Math.abs(world.ground(cx, cz - q) - h), Math.abs(world.ground(cx, cz + q) - h))
        open = lip <= maxSlope * q * 1.1
      }
    }
    clearance[k] = open ? far : 0
  }
  yield* chamferSteps(clearance, n, cell)
  yield* chamferSteps(shore, n, cell)
  const corner = Float64Array.of(x0, z0)
  const grid: Grid = { n, cell, corner, clearance, shore }
  if (world.clearPath) grid.clearPath = world.clearPath
  return spec.contour ? { ...grid, height, contour: spec.contour, even: (path, half) => even(world, spec, path, half) } : grid
}

/** Metres round a piece within which it can turn a walk aside: the widest animal, and the room every way prefers. */
const PIECE_REACH = 6
const rounded = new WeakMap<Grid, { pieces: readonly KeepOut[]; grid: Grid }>()
/**
 * A round's ground with what players have built since on it, for a walk off the round. The ground itself where no piece is near,
 * or where the round was planned with every one of them: such a piece closed the ground it stands on (buildGridSteps).
 */
function besidePieces(g: Grid): Grid {
  const { pieces, size } = piecesStanding(), known = rounded.get(g)
  if (!pieces.length) return g
  if (known?.pieces === pieces) return known.grid
  let clearance: Float32Array | undefined
  // The ground lies as it was planned on: beyond the edge of the world too, and a piece may be told from the other side.
  const [x0, z0] = g.corner, half = g.n * g.cell / 2
  for (const k of pieces) {
    const x = x0 + half + wrapDelta(x0 + half, k.x, size), z = z0 + half + wrapDelta(z0 + half, k.z, size)
    const x2 = x + wrapDelta(k.x, k.x2, size), z2 = z + wrapDelta(k.z, k.z2, size), reach = k.r + PIECE_REACH
    const at = (v: number, from: number) => Math.max(0, Math.min(g.n, Math.floor((v - from) / g.cell)))
    const i1 = at(Math.max(x, x2) + reach + g.cell, x0), j1 = at(Math.max(z, z2) + reach + g.cell, z0)
    const near: [cell: number, gap: number][] = []
    let known = true
    for (let j = at(Math.min(z, z2) - reach, z0); j < j1; j++) for (let i = at(Math.min(x, x2) - reach, x0); i < i1; i++) {
      const cell = j * g.n + i, gap = Math.max(0, pieceGap(k, x0 + (i + .5) * g.cell, z0 + (j + .5) * g.cell, size) - k.r)
      if (gap < g.cell * .75 && g.clearance[cell] > 0) known = false
      if (gap < g.clearance[cell]) near.push([cell, gap])
    }
    if (known) continue
    for (const [cell, gap] of near) (clearance ??= g.clearance.slice())[cell] = Math.min(clearance[cell], gap)
  }
  const grid = clearance ? { ...g, clearance } : g
  rounded.set(g, { pieces, grid })
  return grid
}

const cellX = (g: Grid, k: number) => g.corner[0] + (k % g.n + .5) * g.cell
const cellZ = (g: Grid, k: number) => g.corner[1] + (Math.floor(k / g.n) + .5) * g.cell
function cellAt(g: Grid, x: number, z: number): number {
  const i = Math.floor((x - g.corner[0]) / g.cell), j = Math.floor((z - g.corner[1]) / g.cell)
  return i < 0 || j < 0 || i >= g.n || j >= g.n ? -1 : j * g.n + i
}
function clearanceAt(g: Grid, x: number, z: number): number {
  const k = cellAt(g, x, z)
  return k < 0 ? 0 : g.clearance[k]
}

const NDX = [1, -1, 0, 0, 1, 1, -1, -1]
const NDZ = [0, 0, 1, -1, 1, -1, 1, -1]
const NW = [1, 1, 1, 1, SQRT2, SQRT2, SQRT2, SQRT2]

interface SearchResult { cost: Float64Array; prev: Int32Array }

/**
 * Cheapest walk from `from` to every cell that keeps `need` metres of clearance. Cost prefers
 * open ground, so paths keep off the edge of a thicket when there is room. Ties break on the
 * cell index, so every engine expands in the same order. A way that costs over `most` is not looked for.
 */
function* searchSteps(g: Grid, from: number, need: number, to = -1, most = Infinity, second = to): Generator<SliceStep, SearchResult> {
  const size = g.n * g.n
  const cost = new Float64Array(size).fill(Infinity), prev = new Int32Array(size).fill(-1)
  const heap: number[] = [from]
  const less = (a: number, b: number) => cost[a] < cost[b] || (cost[a] === cost[b] && a < b)
  cost[from] = 0
  const done = new Uint8Array(size)
  const comfort = need + 1.2
  let pops = 0
  while (heap.length) {
    if (++pops % 256 === 0) yield
    const top = heap[0], last = heap.pop() as number
    if (heap.length) {
      let i = 0
      for (;;) {
        let c = 2 * i + 1
        if (c >= heap.length) break
        if (c + 1 < heap.length && less(heap[c + 1], heap[c])) c++
        if (!less(heap[c], last)) break
        heap[i] = heap[c]; i = c
      }
      heap[i] = last
    }
    if (done[top]) continue
    done[top] = 1
    if (top === to) {
      if (done[second]) break
      to = second
    }
    const tx = top % g.n, tz = (top - tx) / g.n
    const baseCost = cost[top]
    for (let ni = 0; ni < 8; ni++) {
      const x = tx + NDX[ni], z = tz + NDZ[ni]
      if (x < 0 || z < 0 || x >= g.n || z >= g.n) continue
      const k = z * g.n + x
      if (done[k] || g.clearance[k] < need) continue
      const crowd = Math.max(0, comfort - g.clearance[k]) / comfort
      let next = baseCost + NW[ni] * g.cell * (1 + 2.5 * crowd)
      if (g.height && g.contour) next += g.contour * Math.abs(g.height[k] - g.height[top])
      if (next < cost[k] && next <= most) {
        cost[k] = next; prev[k] = top
        let i = heap.push(k) - 1
        while (i > 0) {
          const p = (i - 1) >> 1
          if (!less(k, heap[p])) break
          heap[i] = heap[p]; i = p
        }
        heap[i] = k
      }
    }
  }
  return { cost, prev }
}

function sight(g: Grid, ax: number, az: number, bx: number, bz: number, need: number): boolean {
  const dx = bx - ax, dz = bz - az
  const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dz * dz) / (g.cell * .5)))
  for (let i = 0; i <= steps; i++) {
    if (clearanceAt(g, ax + dx * i / steps, az + dz * i / steps) < need) return false
  }
  return true
}

/** Metres of up and down along the straight line between two cells. */
function climb(g: Grid, height: Float32Array, a: number, b: number): number {
  const ax = cellX(g, a), az = cellZ(g, a), dx = cellX(g, b) - ax, dz = cellZ(g, b) - az
  const steps = Math.max(1, Math.ceil(Math.sqrt(dx * dx + dz * dz) / g.cell))
  let total = 0, last = height[a]
  for (let i = 1; i <= steps; i++) {
    const h = height[cellAt(g, ax + dx * i / steps, az + dz * i / steps)]
    total += Math.abs(h - last); last = h
  }
  return total
}

/**
 * The searched cells, pulled taut wherever a straight line keeps its clearance and, for a group
 * that follows the contour, climbs no more than the way round it found.
 */
function route(g: Grid, from: number, to: number, need: number, taut: boolean, { prev, cost }: SearchResult): number[] | undefined {
  if (!(cost[to] < Infinity)) return
  const cells: number[] = []
  for (let k = to; k >= 0; k = prev[k]) cells.push(k)
  return routePoints(g, cells.reverse(), need, taut)
}

function routePoints(g: Grid, cells: number[], need: number, taut: boolean): number[] {
  const { height } = g
  const climbed = height ? [0] : undefined
  if (height && climbed) for (let k = 1; k < cells.length; k++) climbed.push(climbed[k - 1] + Math.abs(height[cells[k]] - height[cells[k - 1]]))
  const points: number[] = []
  let i = 0
  while (i < cells.length) {
    points.push(cellX(g, cells[i]), cellZ(g, cells[i]))
    if (i === cells.length - 1) break
    let j = i + 1
    if (taut) {
      for (let k = cells.length - 1; k > i + 1; k--) {
        if (height && climbed && climb(g, height, cells[i], cells[k]) > climbed[k] - climbed[i] + .5 * g.cell) continue
        if (sight(g, cellX(g, cells[i]), cellZ(g, cells[i]), cellX(g, cells[k]), cellZ(g, cells[k]), need + g.cell * .5)) { j = k; break }
      }
    }
    i = j
  }
  return points
}

const PATH_MARGIN = .1

interface ReturnField { cost: Float64Array; next: Int32Array }

/**
 * A second driver can interrupt a detour off the route. Work back from each
 * rest to every possible starting cell, in slices, before showing the walker.
 * Keep the heap private across yields and publish the complete set at once.
 */
export function* prepareReturns(group: CreatureGroup, index: number): Generator<void> {
  const g = group.grid
  if (!g) return
  const member = group.members[index], { species, scale } = member.spec
  const need = species.radius * scale + PATH_MARGIN, comfort = need + 1.2
  const fields = new Map<number, ReturnField>()
  const size = g.n * g.n, heap = new NodeHeap()
  const settled = new Uint8Array(size)
  for (const { path } of member.legs) {
    const goal = cellAt(g, path.x[path.n - 1], path.z[path.n - 1])
    if (goal < 0 || fields.has(goal)) continue
    yield
    const cost = new Float64Array(size).fill(Infinity), next = new Int32Array(size).fill(-1)
    cost[goal] = 0
    settled.fill(0)
    heap.push(goal, 0)
    let count = 0
    while (heap.size) {
      if (++count % 128 === 0) yield
      const b = heap.pop()
      if (settled[b]) continue
      settled[b] = 1
      // In the forward walk a -> b, the price and clearance test belong
      // to b. A tight starting cell can be left, but never entered.
      if (g.clearance[b] < need) continue
      const crowd = Math.max(0, comfort - g.clearance[b]) / comfort
      const bx: number = b % g.n, bz: number = (b - bx) / g.n
      for (let i = 0; i < 8; i++) {
        const x: number = bx + NDX[i], z: number = bz + NDZ[i]
        if (x < 0 || z < 0 || x >= g.n || z >= g.n) continue
        const a = z * g.n + x
        if (settled[a]) continue
        let price = cost[b] + NW[i] * g.cell * (1 + 2.5 * crowd)
        if (g.height && g.contour) price += g.contour * Math.abs(g.height[a] - g.height[b])
        if (price < cost[a]) {
          cost[a] = price
          next[a] = b
          heap.push(a, price)
        } else if (price === cost[a] && b < next[a]) next[a] = b
      }
    }
    fields.set(goal, { cost, next })
  }
  member.returns = fields
}

/**
 * Walk a polyline the way an animal would: start on the heading it already has, turn no
 * tighter than `turn`, and arrive exactly on the last point. Returns undefined when the
 * smoothed line would leave ground with `need` metres of clearance.
 */
function pursue(g: Grid, points: number[], sx: number, sz: number, hx: number, hz: number,
  turn: number, look: number, ds: number, need: number, shy = 0, bank?: DrinkingPlace): CreaturePath | undefined {
  const count = points.length / 2
  const startX = hx, startZ = hz
  const cum = [0]
  for (let i = 1; i < count; i++) {
    cum.push(cum[i - 1] + Math.sqrt((points[2 * i] - points[2 * i - 2]) ** 2 + (points[2 * i + 1] - points[2 * i - 1]) ** 2))
  }
  const total = cum[count - 1]
  const gx = points[2 * count - 2], gz = points[2 * count - 1]
  // Keep the lookahead coordinates local. A blocked visit can sample
  // thousands of points while trying the two sides of the herd.
  let seg = 0, tx = 0, tz = 0
  function at(q: number): void {
    while (seg < count - 2 && cum[seg + 1] < q) seg++
    while (seg > 0 && cum[seg] > q) seg--
    const span = cum[seg + 1] - cum[seg]
    const t = span > 0 ? Math.min(1, Math.max(0, (q - cum[seg]) / span)) : 0
    tx = points[2 * seg] + (points[2 * seg + 2] - points[2 * seg]) * t
    tz = points[2 * seg + 1] + (points[2 * seg + 3] - points[2 * seg + 1]) * t
  }
  const xs = bank ? [bank.x, sx] : [sx], zs = bank ? [bank.z, sz] : [sz]
  let x = sx, z = sz, q = 0
  const limit = Math.ceil((3 * total + 12 * turn + 4) / ds)
  for (let step = 0; step < limit; step++) {
    at(q)
    while (q < total && (tx - x) ** 2 + (tz - z) ** 2 < look * look) {
      q = Math.min(total, q + ds * .5)
      at(q)
    }
    const dx = tx - x, dz = tz - z
    const d = Math.sqrt(dx * dx + dz * dz)
    if (q >= total && d < ds * 1.2) break
    const cross = d > 0 ? (hx * dz - hz * dx) / d : 0
    const dot = d > 0 ? (hx * dx + hz * dz) / d : 1
    // Turning right round, a leader swings away from the side its followers stand on.
    let bend = dot < 0 ? (shy ? -shy : cross < 0 ? -1 : 1) / turn : 2 * cross / Math.max(d, look * .5)
    bend = Math.max(-1 / turn, Math.min(1 / turn, bend))
    const nx = hx - hz * bend * ds, nz = hz + hx * bend * ds
    const inv = 1 / Math.sqrt(nx * nx + nz * nz)
    hx = nx * inv; hz = nz * inv
    x += hx * ds; z += hz * ds
    // A smoothed line may cut a cell's width into ground with too little room, but never onto
    // blocked ground itself. Without the first test an animal whose `need` is under a cell was
    // never refused anything: Glacial's Yeti leader walked over the spots held for its own
    // family as it left a stop (#1012). A group that follows the contour has every path judged
    // against the ground itself (`even`), and keeps the rounds it was approved with (#820).
    const room = clearanceAt(g, x, z)
    if ((room <= 0 && !g.contour) || room < need - g.cell) return
    xs.push(x); zs.push(z)
    if (step === limit - 1) return
  }
  // Land exactly on the goal: spread the last short miss over the final approach.
  const m = Math.min(xs.length - 1, Math.max(1, Math.round(1.5 * look / ds)))
  const ex = gx - xs[xs.length - 1], ez = gz - zs[zs.length - 1]
  for (let i = 1; i <= m; i++) {
    const k = xs.length - 1 - m + i
    xs[k] += ex * i / m; zs[k] += ez * i / m
  }
  // Even samples by distance, so a lookup by distance is one multiply.
  const run = [0]
  for (let i = 1; i < xs.length; i++) run.push(run[i - 1] + Math.sqrt((xs[i] - xs[i - 1]) ** 2 + (zs[i] - zs[i - 1]) ** 2))
  const length = run[run.length - 1]
  if (!(length > ds)) return
  const n = Math.ceil(length / ds) + 1, step = length / (n - 1)
  const path: CreaturePath = {
    n, ds: step, length, x: new Float64Array(n), z: new Float64Array(n),
    hx: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n),
  }
  let k = 0
  for (let i = 0; i < n; i++) {
    const s = Math.min(length, i * step)
    while (k < run.length - 2 && run[k + 1] < s) k++
    const span = run[k + 1] - run[k], t = span > 0 ? (s - run[k]) / span : 0
    path.x[i] = xs[k] + (xs[k + 1] - xs[k]) * t
    path.z[i] = zs[k] + (zs[k + 1] - zs[k]) * t
  }
  path.x[n - 1] = gx; path.z[n - 1] = gz
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
    const dx = path.x[b] - path.x[a], dz = path.z[b] - path.z[a]
    const inv = 1 / Math.sqrt(dx * dx + dz * dz)
    path.hx[i] = dx * inv; path.hz[i] = dz * inv
  }
  // It sets off on exactly the heading it stood on, so standing and stepping off agree.
  path.hx[0] = startX; path.hz[0] = startZ
  if (g.clearPath && !g.clearPath(path, need - PATH_MARGIN)) return
  return path
}

/** Short steps while pulling away and pulling up, full stride at cruise. */
function countStrides(path: CreaturePath, stride: number): void {
  const ease = Math.min(path.length * .5, 1.6 * stride)
  let u = 0
  for (let i = 0; i < path.n; i++) {
    const s = i * path.ds
    const edge = Math.min(1, Math.min(s, path.length - s) / ease)
    const local = stride * (.4 + .6 * edge * edge * (3 - 2 * edge))
    path.u[i] = u
    u += path.ds / local
  }
}

/** Metres covered `t` seconds into the moving part of a leg. */
export function legDistance(leg: CreatureLeg, t: number): number {
  const { speed, ramp, move, path } = leg
  if (t <= 0) return 0
  if (t >= move) return path.length
  if (t < ramp) return speed * t * t / (2 * ramp)
  if (t < move - ramp) return speed * (t - ramp * .5)
  const left = move - t
  return path.length - speed * left * left / (2 * ramp)
}

/**
 * Whether two animals' bodies overlap on the ground. A body is a box as long as its clearance
 * radius reaches fore and aft and about a third as wide, turned to its heading; two boxes are
 * apart when some axis of either separates them.
 */
export function bodiesOverlap(ax: number, az: number, ahx: number, ahz: number, ar: number,
  bx: number, bz: number, bhx: number, bhz: number, br: number): boolean {
  const dx = bx - ax, dz = bz - az, wide = .32
  const dot = Math.abs(ahx * bhx + ahz * bhz), cross = Math.abs(ahx * bhz - ahz * bhx)
  if (Math.abs(dx * ahx + dz * ahz) > ar + br * (dot + wide * cross)) return false
  if (Math.abs(dz * ahx - dx * ahz) > ar * wide + br * (cross + wide * dot)) return false
  if (Math.abs(dx * bhx + dz * bhz) > br + ar * (dot + wide * cross)) return false
  if (Math.abs(dz * bhx - dx * bhz) > br * wide + ar * (cross + wide * dot)) return false
  return true
}

/** Clearance written over ground somebody is standing on while a companion's path is planned round them. */
const OCCUPIED = -8

/**
 * Whether member `m`, setting off `wait` seconds into leg `s`, would overlap an earlier member
 * at any moment of the leg, with a tenth to spare. Earlier members' starts are relative to the
 * same moment.
 *
 * The count stops once it reaches `stopAt`: the timetable only asks whether this wait beats the
 * best so far, and a count can only grow. Two bodies further apart than both boxes' corners can
 * reach are passed over without the box test. Neither changes any timetable; together they took
 * this from most of a ten-strong family's planning time to a small part of it (#1012).
 */
function crowds(built: CreatureMember[], s: number, m: number, wait: number, stopAt = Infinity): number {
  const mine = built[m].legs[s], reachM = built[m].spec.species.radius * built[m].spec.scale
  const mTurn = mine.turn, mTurnStart = mTurn ? wait - (mTurn.pre + mTurn.move + mTurn.post) - .1 : wait
  let score = 0
  for (let j = 0; j < m; j++) {
    const other = built[j].legs[s], lead = other.start
    const oTurn = other.turn, oTurnStart = oTurn ? lead - (oTurn.pre + oTurn.move + oTurn.post) - .1 : lead
    const reachJ = built[j].spec.species.radius * built[j].spec.scale
    // A box `r` long and .32 r wide reaches r * sqrt(1 + .32 * .32) from its middle; 1.1 is the wider test below.
    const far = (reachM + reachJ) * 1.1 * 1.05, far2 = far * far
    const start = Math.min(0, mTurnStart, oTurnStart)
    const end = Math.max(wait + mine.pre + mine.move, lead + other.pre + other.move)
    for (let t = start; t <= end; t += .1) {
      let ax: number, az: number, ahx: number, ahz: number
      if (mTurn && t < wait) {
        const k = t <= mTurnStart ? 0 : Math.min(mTurn.path.n - 1, Math.round(legDistance(mTurn, t - mTurnStart - mTurn.pre) / mTurn.path.ds))
        ax = mTurn.path.x[k]; az = mTurn.path.z[k]; ahx = mTurn.path.hx[k]; ahz = mTurn.path.hz[k]
      } else {
        const a = Math.min(mine.path.n - 1, Math.round(legDistance(mine, t - wait - mine.pre) / mine.path.ds))
        ax = mine.path.x[a]; az = mine.path.z[a]; ahx = mine.path.hx[a]; ahz = mine.path.hz[a]
      }
      let bx: number, bz: number, bhx: number, bhz: number
      if (oTurn && t < lead) {
        const k = t <= oTurnStart ? 0 : Math.min(oTurn.path.n - 1, Math.round(legDistance(oTurn, t - oTurnStart - oTurn.pre) / oTurn.path.ds))
        bx = oTurn.path.x[k]; bz = oTurn.path.z[k]; bhx = oTurn.path.hx[k]; bhz = oTurn.path.hz[k]
      } else {
        const b = Math.min(other.path.n - 1, Math.round(legDistance(other, t - lead - other.pre) / other.path.ds))
        bx = other.path.x[b]; bz = other.path.z[b]; bhx = other.path.hx[b]; bhz = other.path.hz[b]
      }
      if ((bx - ax) * (bx - ax) + (bz - az) * (bz - az) > far2) continue
      if (bodiesOverlap(ax, az, ahx, ahz, reachM * .85, bx, bz, bhx, bhz, reachJ * .85)) score += 1000
      else if (bodiesOverlap(ax, az, ahx, ahz, reachM * 1.1, bx, bz, bhx, bhz, reachJ * 1.1)) score += 1
      if (score >= stopAt) return score
    }
  }
  return score
}

/** A leg along `path` at `speed`: stride count and timing. `start` is left for the timetable. */
export function legOn(path: CreaturePath, gait: GaitSpec, scale: number, speed: number, to: number): CreatureLeg {
  // Stride lengthens with speed, as the square root of it.
  const stride = gait.stride * scale * Math.sqrt(speed / (gait.speed * scale))
  countStrides(path, stride)
  const ramp = Math.min(gait.ramp ?? 1.1, path.length / speed)
  const cadence = speed / stride
  return {
    path, gait, start: 0, pre: .55 / Math.max(.8, cadence), post: 1 / Math.max(1, cadence),
    move: path.length / speed + ramp, speed, ramp, to,
  }
}

/**
 * A short walk off the timetable: from where a member stands, on the heading it has, to a
 * point nearby, over the same walkable ground its round was planned on. Undefined when the
 * point cannot be reached with the member's clearance, or not by a way that costs `most` or less.
 */
export function sideTrip(group: CreatureGroup, index: number, x: number, z: number, hx: number, hz: number,
  toX: number, toZ: number, most = Infinity, via?: { x: number; z: number }): CreaturePath | undefined {
  const planned = group.grid, member = group.members[index]
  if (!planned) return
  const g = besidePieces(planned)
  const species = member.spec.species, scale = member.spec.scale
  const need = species.radius * scale + PATH_MARGIN
  const from = cellAt(g, x, z), goal = cellAt(g, toX, toZ)
  if (from < 0 || goal < 0 || g.clearance[goal] < need) return
  const ds = Math.max(.03, .1 * scale * species.radius / .7), turn = species.turnRadius * scale
  // A fawn may try both sides of a parent. Its short excursions use
  // just the cells they cross. Never search the entire hillside for
  // each variation on a stop a few metres away.
  if (group.tripNeighbours) {
    if (!(Math.hypot(toX - x, toZ - z) > ds)) return
    const points = via ? [x, z, via.x, via.z, toX, toZ] : [x, z, toX, toZ]
    for (const tight of [.5, .28]) {
      const path = pursue(g, points, x, z, hx, hz, turn * tight, Math.max(2 * ds, 1.5 * turn * tight), ds, need)
      if (path && (g.even?.(path, species.radius * scale * .3) ?? true)) return path
    }
    return
  }
  const home = member.returns?.get(goal)
  let cells: number[] | undefined
  if (home) {
    if (!Number.isFinite(home.cost[from]) || home.cost[from] > most) return
    cells = []
    for (let k = from; k >= 0; k = home.next[k]) cells.push(k)
    // Worked out before a piece stood on it, that way is closed. Looking for another would take the whole wood in one frame, and
    // somebody who hides behind a tree asks for a dozen: whoever asks has other places to go, or stays on the round.
    if (g !== planned && cells.some(k => k !== from && g.clearance[k] < need)) return
  }
  const found = cells ? undefined : drain(searchSteps(g, from, need, goal, most))
  // Straight there, or on a hillside by the way its round would go when straight is too steep.
  for (const taut of g.even ? [true, false] : [true]) for (const tight of [1, .5, .28]) {
    const points = cells ? routePoints(g, cells, need, taut) : route(g, from, goal, need, taut, found!)
    if (!points) return
    points[0] = x; points[1] = z
    if (points.length < 4) points.push(toX, toZ)
    points[points.length - 2] = toX; points[points.length - 1] = toZ
    const path = pursue(g, points, x, z, hx, hz, turn * tight, Math.max(2 * ds, 1.5 * turn * tight), ds, need)
    if (path && (g.even?.(path, species.radius * scale * .3) ?? true)) return path
  }
}

/**
 * A turn on the spot from one heading to another, as a leg whose path stays where it is while
 * its heading comes round. The feet step through it like any other leg. Undefined when the
 * headings are already close.
 */
export function turnOnSpot(member: MemberSpec, x: number, z: number, ax: number, az: number, bx: number, bz: number, to: number): CreatureLeg | undefined {
  const dot = ax * bx + az * bz
  if (dot > .99999) return
  const strides = dot > .5 ? 2 : dot > -.5 ? 3 : 4
  const n = strides * 12 + 1
  const path: CreaturePath = {
    n, ds: 1, length: n - 1, x: new Float64Array(n).fill(x), z: new Float64Array(n).fill(z),
    hx: new Float64Array(n), hz: new Float64Array(n), u: new Float64Array(n),
  }
  // Round by way of the side it is nearer to, so a full about-turn never passes through zero.
  const side = ax * bz - az * bx < 0 ? -1 : 1
  const mx = dot < 0 ? -az * side : (ax + bx) * .5, mz = dot < 0 ? ax * side : (az + bz) * .5
  for (let i = 0; i < n; i++) {
    const f = i / (n - 1), t = f < .5 ? f * 2 : f * 2 - 1
    const hx = f < .5 ? ax + (mx - ax) * t : mx + (bx - mx) * t
    const hz = f < .5 ? az + (mz - az) * t : mz + (bz - mz) * t
    const inv = 1 / Math.sqrt(hx * hx + hz * hz)
    path.hx[i] = hx * inv; path.hz[i] = hz * inv
    path.u[i] = strides * f
  }
  path.hx[n - 1] = bx; path.hz[n - 1] = bz
  const gait = member.species.walk
  // Small, quick-footed animals (such as a chipmunk) turn briskly; deer stay at 1.5 strides/s.
  const rate = Math.min(4.5, Math.max(1.5, (gait.speed / Math.max(0.05, gait.stride)) * 0.6))
  const move = strides / rate + Math.min(.3, .45 / rate)
  return { path, gait, start: 0, pre: (1 - gait.duty) / rate, post: (1 - gait.duty * .5) / rate, move, speed: path.length * rate / strides, ramp: Math.min(.3, .45 / rate), to, still: true }
}

/** How far a crest may stand above the ground a body length ahead and behind, as a share of that length. */
const MAX_CREST = .2
/**
 * The steepest ground a contour group walks and bounds over, as rise over run under the length of a body.
 * With the legs at their limit on a slope the trunk comes down, and a bound rocks it besides: measured on
 * carved shelves, a bounding belly is 25 cm clear at .5 and in the rock at .85, a walking kid's not until .85.
 */
const WALK_SLOPE = .8
export const BOUND_SLOPE = .72

/**
 * Whether the ground along a path, and a foot's width to either side of it, rises and falls no
 * faster than the group walks. The walkability grid looks every half cell; a ledge between
 * its samples shows up here, where the feet will actually land. On a hillside no crest may stand up
 * under the trunk either: with its feet reaching down either side, the belly would meet the rock. Given
 * `bounds`, whether it may be taken at a bound as well.
 */
function even(world: CreatureWorld, spec: GridSpec, path: CreaturePath, half: number, bounds = false): boolean {
  const { maxSlope } = spec
  const every = Math.max(1, Math.round(.2 / path.ds)), run = every * path.ds
  const most = maxSlope * run * 1.25 + .02
  let a = 0, b = 0, c = 0
  for (let i = 0; i < path.n; i += every) {
    const x = path.x[i], z = path.z[i], sx = -path.hz[i] * half, sz = path.hx[i] * half
    const na = world.ground(x, z), nb = world.ground(x + sx, z + sz), nc = world.ground(x - sx, z - sz)
    if (i && (Math.abs(na - a) > most || Math.abs(nb - b) > most || Math.abs(nc - c) > most)) return false
    a = na; b = nb; c = nc
  }
  if (!spec.contour) return true
  const body = half / .3
  for (let i = 0; i < path.n; i += every) {
    const x = path.x[i], z = path.z[i], fx = path.hx[i] * body, fz = path.hz[i] * body
    const fore = world.ground(x + fx, z + fz), hind = world.ground(x - fx, z - fz)
    if (world.ground(x, z) - (fore + hind) / 2 > MAX_CREST * body) return false
    if (Math.abs(fore - hind) > 2 * (bounds ? BOUND_SLOPE : WALK_SLOPE) * body) return false
  }
  return true
}

/** Leave room for earlier walkers. A score of 1000 means even the best departure overlaps. */
function* spaceWalkerSteps(built: CreatureMember[], s: number, flexibleLag = false): Generator<SliceStep, boolean> {
  let clear = true
  for (let m = 0; m < built.length; m++) {
    const leg = built[m].legs[s]
    // Set off after the usual pause, or later still if that would put this animal
    // inside one that has already been given its start.
    let wait = built[m].spec.lag
    if (m) {
      const options: number[] = []
      for (let k = 0; k < 36; k++) options.push(wait + .8 * k)
      // Failing all of those, it waits until everyone ahead has arrived and is standing.
      let arrived = 0
      for (let j = 0; j < m; j++) arrived = Math.max(arrived, built[j].legs[s].start + built[j].legs[s].pre + built[j].legs[s].move + built[j].legs[s].post)
      const mTurnSpan = leg.turn ? leg.turn.pre + leg.turn.move + leg.turn.post + .2 : 0
      options.push(arrived + 1, arrived + 3, arrived + mTurnSpan + 1, arrived + mTurnSpan + 3)
      let bestWait = wait, bestScore = Infinity
      for (const option of options) {
        yield
        const sVal = crowds(built, s, m, option, bestScore)
        if (sVal < bestScore) { bestScore = sVal; bestWait = option; if (sVal === 0) break }
      }
      if (bestScore >= 1000) {
        // A walker waiting in another's path can get clear by leaving with the leader.
        // While choosing a shore we can still try a different route with the usual lag.
        if (flexibleLag && wait > 0 && crowds(built, s, m, 0, 1000) < 1000) bestWait = 0
        else clear = false
      }
      wait = bestWait
    }
    leg.start = wait
  }
  return clear
}

/**
 * Walk inland from a drinking place, starting with the straight stretch already
 * checked hoof by hoof. Reverse that line for an arrival so it ends facing the lake.
 * The grid itself stays dry for all other walks, including visits.
 */
function bankWalks(world: CreatureWorld, spec: GroupSpec, g: Grid, seat: DrinkingPlace,
  member: CreatureMember, before: number, after: number): CreatureLeg[] | undefined {
  const { species, scale } = member.spec, need = species.radius * scale + PATH_MARGIN
  const x = seat.x - seat.approach * seat.hx, z = seat.z - seat.approach * seat.hz
  const incoming = member.legs[before], outgoing = member.legs[after]
  const last = outgoing.path.n - 1
  const from = cellAt(g, x, z)
  const start = cellAt(g, incoming.path.x[0], incoming.path.z[0])
  const finish = cellAt(g, outgoing.path.x[last], outgoing.path.z[last])
  if (from < 0 || start < 0 || finish < 0 || g.clearance[from] < need) return
  // Both walks start at the same dry approach. Settle both destinations once.
  const found = drain(searchSteps(g, from, need, start, Infinity, finish))
  const walk = (old: CreatureLeg, to: number, arriving: boolean): CreatureLeg | undefined => {
    const end = arriving ? 0 : old.path.n - 1
    const ds = old.path.ds
    for (const tight of [1, .5, .35]) {
      const points = route(g, from, to, need, tight === 1, found)
      if (!points || points.length < 4) return
      points[0] = x; points[1] = z
      points[points.length - 2] = old.path.x[end]; points[points.length - 1] = old.path.z[end]
      const turn = species.turnRadius * scale * tight
      const path = pursue(g, points, x, z, -seat.hx, -seat.hz, turn, 1.5 * turn, ds, need, 0, seat)
      if (!path || !even(world, spec, path, species.radius * scale * .3)) continue
      if (arriving) {
        path.x.reverse(); path.z.reverse(); path.hx.reverse(); path.hz.reverse()
        for (let i = 0; i < path.n; i++) { path.hx[i] *= -1; path.hz[i] *= -1 }
      }
      // The outgoing path can end at grass with a forefoot ahead, too.
      if (old.path.ahead) path.ahead = old.path.ahead
      return legOn(path, old.gait, scale, old.speed, old.to)
    }
  }
  const arrival = walk(incoming, start, true)
  if (!arrival) return
  const leaving = walk(outgoing, finish, false)
  if (!leaving) return
  const legs = member.legs.slice()
  legs[before] = arrival
  legs[after] = leaving
  return legs
}

/** Try only the walks either side of the water. Do not redraw any other stop or consume a new seed. */
function* seatAtWater(world: CreatureWorld, spec: GroupSpec, g: Grid, built: CreatureMember[], stops: CreatureStop[]): Generator<SliceStep> {
  const s = stops.findIndex(stop => stop.activity === 'drink')
  if (s < 0) return
  const n = stops.length, before = (s + n - 1) % n
  const rows = drinkingPlaces(world, spec, g, built, before)
  // An inaccessible bank can offer hundreds of dry rows. At most one
  // search per member per row, then graze at the original stop.
  for (let tried = 0; tried < 8; tried++) {
    yield
    const { done, value: row } = rows.next()
    if (done) break
    const trial: CreatureMember[] = []
    for (const [m, member] of built.entries()) {
      yield
      const legs = bankWalks(world, spec, g, row[m], member, before, s)
      if (!legs) break
      // A changed arrival heading changes the turn at the following stop too.
      for (const i of [before, s, (s + 1) % n]) {
        const a = legs[(i + n - 1) % n].path, b = legs[i].path, k = a.n - 1
        legs[i] = { ...legs[i], turn: turnOnSpot(member.spec, a.x[k], a.z[k], a.hx[k], a.hz[k], b.hx[0], b.hz[0], i) }
      }
      trial.push({ ...member, legs })
    }
    if (trial.length !== built.length) continue
    if (!(yield* spaceWalkerSteps(trial, before)) || !(yield* spaceWalkerSteps(trial, s))) continue
    for (const [i, member] of trial.entries()) built[i].legs = member.legs
    stops[s].x = row[0].x; stops[s].z = row[0].z
    return
  }
  // The old stop was a safe place to feed. Keep the step only for grazers that use it.
  stops[s].activity = 'graze'
  if (!spec.grazeStep) for (const member of built) delete member.legs[before].path.ahead
}

function* planGroupSteps(world: CreatureWorld, spec: GroupSpec): Generator<SliceStep, CreatureGroup> {
  const seed = subSeed(world.seed, 0x6c1d + spec.id * 31)
  const g = yield* buildGridSteps(world, spec)
  yield
  const members = spec.members
  const radii = members.map(m => m.species.radius * m.scale)
  const widest = Math.max(...radii)
  const pace = Math.min(...members.map(m => 1.1 * m.species.fast.speed * m.scale))
  const room = widest + .35
  const level = (k: number) => {
    if (spec.stands === undefined) return true
    const x = cellX(g, k), z = cellZ(g, k), { ground } = world
    const a = ground(x + widest, z) - ground(x - widest, z), b = ground(x, z + widest) - ground(x, z - widest)
    return Math.sqrt(a * a + b * b) <= 2 * widest * spec.stands
  }
  let home = -1, best = Infinity
  for (let k = 0; k < g.n * g.n; k++) {
    if (k && k % 2048 === 0) yield
    if (g.clearance[k] < room) continue
    const d = (cellX(g, k) - spec.home.x) ** 2 + (cellZ(g, k) - spec.home.z) ** 2
    if (d < best && level(k)) { best = d; home = k }
  }
  const group: CreatureGroup = { id: spec.id, stops: [], members: [], cycle: 60, phase: 0 }
  const stand = (k: number) => {
    // Nowhere to go: the group stays where it stands and still lives (feeds, looks, rests).
    group.stops = [{ x: spec.home.x, z: spec.home.z, activity: 'graze' }]
    group.members = members.map((m, i) => ({
      spec: m, legs: [], x: k < 0 ? spec.home.x : cellX(g, k) + (i ? (i % 2 ? 1 : -1) * (radii[0] + radii[i]) : 0),
      z: k < 0 ? spec.home.z : cellZ(g, k) + (i > 1 ? radii[0] + radii[i] : 0), hx: 1, hz: 0, seed: subSeed(seed, 700 + i),
    }))
    return group
  }
  if (home < 0) return stand(-1)
  const reachable = (yield* searchSteps(g, home, widest + .1)).cost
  const candidates: number[] = []
  for (let k = 0; k < g.n * g.n; k++) {
    if (k % 1024 === 0) yield
    if (!(reachable[k] < Infinity) || g.clearance[k] < room + .6 || !level(k)) continue
    // A stop under a tree's skirt looks wrong however clear the trunk is.
    if (spec.canopy && world.clear && !world.clear(cellX(g, k), cellZ(g, k), spec.canopy)) continue
    candidates.push(k)
  }
  if (candidates.length < 4) return stand(home)

  // Stops: home first, then seeded picks a walk apart. The shore stop is the reachable
  // ground nearest open water, visited in the middle of the round.
  const stops: { cell: number; activity: CreatureActivity }[] = [{ cell: home, activity: spec.activities?.[0] ?? 'graze' }]
  let shoreStop = -1
  if (spec.drinks) {
    let near = Infinity
    for (const k of candidates) {
      const d = g.shore[k] + unit(k, 3, seed) * g.cell
      if (g.shore[k] < spec.home.radius && d < near) { near = d; shoreStop = k }
    }
  }
  const activities = spec.activities ?? ['graze', 'look', 'graze', 'rest'] as const
  const minGap = Math.min(spec.reach * .45, 6 * widest)
  for (let s = 0; s < spec.stops; s++) {
    const at = stops[stops.length - 1].cell
    if (shoreStop >= 0 && s === Math.floor(spec.stops / 2)) {
      stops.push({ cell: shoreStop, activity: 'drink' })
      continue
    }
    let pick = -1, score = -Infinity
    for (let attempt = 0; attempt < 48; attempt++) {
      const k = candidates[Math.floor(unit(s * 64 + attempt, 11, seed) * candidates.length)]
      const d = Math.sqrt((cellX(g, k) - cellX(g, at)) ** 2 + (cellZ(g, k) - cellZ(g, at)) ** 2)
      if (d < minGap || d > spec.reach) continue
      let apart = true
      for (const other of stops) {
        if ((cellX(g, k) - cellX(g, other.cell)) ** 2 + (cellZ(g, k) - cellZ(g, other.cell)) ** 2 < minGap * minGap) apart = false
      }
      let value = unit(k, 17 + s, seed) + Math.min(1, g.clearance[k] / (4 * widest))
      // Cover is read in sixteenths, so a last-bit difference between engines cannot change
      // which stop wins except exactly on a step.
      if (apart && spec.sparse && world.cover) value -= spec.sparse * Math.round(16 * Math.min(1, Math.max(0, world.cover(cellX(g, k), cellZ(g, k))))) / 16
      if (apart && value > score) { score = value; pick = k }
    }
    if (pick >= 0) stops.push({ cell: pick, activity: activities[Math.floor(unit(s, 23, seed) * activities.length)] })
  }
  if (stops.length < 2) return stand(home)

  // A follower's spot at a stop is its place in the formation as the leader arrives there:
  // to its own side and a little behind, on the nearest ground it fits. It keeps that side all
  // the way, so it never has to cross the leader to reach its spot.
  function spot(m: number, lead: CreaturePath, taken: number[], mirror: number): number {
    const e = lead.n - 1, member = members[m]
    const side = mirror * member.side
    const back = Math.min(2.5, .5 + member.lag * .5) * (radii[0] + radii[m])
    const tx = lead.x[e] - lead.hz[e] * side - lead.hx[e] * back * .5
    const tz = lead.z[e] + lead.hx[e] * side - lead.hz[e] * back * .5
    const c = cellAt(g, tx, tz)
    const sx = c < 0 ? taken[0] % g.n : c % g.n, sz = Math.floor((c < 0 ? taken[0] : c) / g.n)
    const apart = spec.spread ?? 0
    const span = Math.ceil((2 * widest + 2.5 + 2 * apart) / g.cell)
    const last = taken[taken.length - 1]
    const behind = taken.length > 1 ? (cellX(g, last) - lead.x[e]) * lead.hx[e] + (cellZ(g, last) - lead.z[e]) * lead.hz[e] : .25
    let pick = -1, score = Infinity
    for (let dz = -span; dz <= span; dz++) for (let dx = -span; dx <= span; dx++) {
      const x = sx + dx, z = sz + dz
      if (x < 1 || z < 1 || x >= g.n - 1 || z >= g.n - 1) continue
      const k = z * g.n + x
      if (!(reachable[k] < Infinity) || g.clearance[k] < radii[m] + .15 || !level(k)) continue
      // A follower keeps out from under the trees too, by a little less than the stop itself.
      if (spec.canopy && world.clear && !world.clear(cellX(g, k), cellZ(g, k), spec.canopy * .45)) continue
      // Each follower stands further back along the way they came than the one before it,
      // so a later arrival never has to walk past an earlier one to reach its spot.
      if ((cellX(g, k) - lead.x[e]) * lead.hx[e] + (cellZ(g, k) - lead.z[e]) * lead.hz[e] > behind - .25) continue
      let free = true
      for (let o = 0; o < taken.length; o++) {
        const d = Math.sqrt((cellX(g, k) - cellX(g, taken[o])) ** 2 + (cellZ(g, k) - cellZ(g, taken[o])) ** 2)
        if (d < radii[m] + radii[o] + .3 + apart) free = false
      }
      const value = (cellX(g, k) - tx) ** 2 + (cellZ(g, k) - tz) ** 2
      if (free && value < score) { score = value; pick = k }
    }
    return pick
  }

  for (let attempt = 0; attempt < 6 && stops.length >= 2; attempt++) {
    const places: number[][] = stops.map(stop => [stop.cell])
    const mirrors: number[] = []
    let failed = -1
    const built: CreatureMember[] = []
    for (let m = 0; m < members.length && failed < 0; m++) {
      const member = members[m], species = member.species, scale = member.scale
      const need = radii[m] + PATH_MARGIN
      const ds = Math.max(.03, .1 * scale * species.radius / .7)
      const own = subSeed(seed, 700 + m)
      const fores = species.legs.flatMap((leg, i) => leg.fore ? [i] : [])
      const stagger = species.shore && fores.length ? { foot: fores[(own >>> 0) % fores.length], by: species.shore } : undefined
      const legs: CreatureLeg[] = []
      if (m) {
        for (let s = 0; s < stops.length && failed < 0; s++) {
          const arriving = built[0].legs[(s + stops.length - 1) % stops.length].path
          // The leader's own planning may already have placed everyone at this stop.
          if (places[s].length > m) continue
          const k = spot(m, arriving, places[s], mirrors[s] ?? 1)
          if (k < 0) failed = s
          else places[s].push(k)
        }
        if (failed >= 0) break
      }
      const first = places[0][m]
      let x = cellX(g, first), z = cellZ(g, first)
      // Seeded first heading; the last leg's arrival replaces it on the second pass.
      let hx = unit(m, 51, seed) - .5, hz = unit(m, 52, seed) - .5
      const inv = 1 / Math.sqrt(hx * hx + hz * hz + 1e-9)
      hx *= inv; hz *= inv
      const startX = x, startZ = z
      for (let pass = 0; pass < 2 && failed < 0; pass++) {
        for (let s = 0; s < stops.length; s++) {
          if (pass && s > 0) break
          yield
          const to = (s + 1) % stops.length
          const goal = places[to][m]
          const from = cellAt(g, x, z)
          // The leader leaves a stop round its companions, not through them: once it has
          // arrived somewhere, where each of them stands there is known, and for the length
          // of this search those places are solid ground to it.
          const held: number[] = []
          const waiting = !m && members.length > 1 ? legs[(s + stops.length - 1) % stops.length] : undefined
          if (waiting && (pass || s > 0)) {
            for (let f = places[s].length; f < members.length && failed < 0; f++) {
              const k = spot(f, waiting.path, places[s], 1)
              if (k < 0) failed = s
              else places[s].push(k)
            }
            if (failed >= 0) break
            for (let f = 1; f < members.length; f++) {
              const c = places[s][f], cx = c % g.n, cz = (c - cx) / g.n
              const reach = radii[f] + .85 * radii[0], span = Math.ceil(reach / g.cell)
              for (let dz = -span; dz <= span; dz++) for (let dx = -span; dx <= span; dx++) {
                const ix = cx + dx, iz = cz + dz
                if (ix < 0 || iz < 0 || ix >= g.n || iz >= g.n || (dx * dx + dz * dz) * g.cell * g.cell > reach * reach) continue
                const k = iz * g.n + ix
                // Never the ground the leader itself is standing on.
                if ((cellX(g, k) - x) ** 2 + (cellZ(g, k) - z) ** 2 < (radii[0] + .3) ** 2) continue
                held.push(k, g.clearance[k])
                g.clearance[k] = 0
              }
            }
          }
          if (m && spec.courteous) {
            const gx = cellX(g, goal), gz = cellZ(g, goal)
            const standing: number[] = []
            // Everyone behind it in the order is still at this stop; everyone ahead is at the next by the time it arrives.
            for (let f = m + 1; f < members.length; f++) if (places[s][f] !== undefined) standing.push(places[s][f], f)
            for (let f = 0; f < m; f++) if (places[to][f] !== undefined) standing.push(places[to][f], f)
            for (let i = 0; i < standing.length; i += 2) {
              const c = standing[i], f = standing[i + 1], cx = c % g.n, cz = (c - cx) / g.n
              // Half a cell further than the bodies reach, since a point is judged by the cell it falls in.
              const reach = radii[f] + .85 * radii[m] + .5 * g.cell, span = Math.ceil(reach / g.cell)
              for (let dz = -span; dz <= span; dz++) for (let dx = -span; dx <= span; dx++) {
                const ix = cx + dx, iz = cz + dz
                if (ix < 0 || iz < 0 || ix >= g.n || iz >= g.n || (dx * dx + dz * dz) * g.cell * g.cell > reach * reach) continue
                const k = iz * g.n + ix
                // Never the ground it stands on, or the spot it is walking to.
                if ((cellX(g, k) - x) ** 2 + (cellZ(g, k) - z) ** 2 < (radii[m] + .3) ** 2) continue
                if ((cellX(g, k) - gx) ** 2 + (cellZ(g, k) - gz) ** 2 < (radii[m] + .3) ** 2) continue
                if (g.clearance[k] <= 0) continue
                held.push(k, g.clearance[k])
                // Below zero, not zero: a smoothed line is allowed a cell's width of blocked ground
                // (`pursue`), which for a small animal on a coarse grid is all of it.
                g.clearance[k] = OCCUPIED
              }
            }
          }
          const release = (): void => { for (let i = held.length - 2; i >= 0; i -= 2) g.clearance[held[i]] = held[i + 1] }
          let path: CreaturePath | undefined
          const turn = species.turnRadius * scale
          // The heading it sets off on: its own when the way on is ahead of it, otherwise
          // straight down the line, after a turn on the spot. A swimmer just swims round.
          let sx = hx, sz = hz
          const face = (points: number[]): void => {
            sx = hx; sz = hz
            if (spec.swim !== undefined) return
            let i = 2
            while (i + 2 < points.length && (points[i] - x) ** 2 + (points[i + 1] - z) ** 2 < (1.5 * turn) ** 2) i += 2
            const dx = points[i] - x, dz = points[i + 1] - z, d = Math.sqrt(dx * dx + dz * dz)
            if (d > 1e-6 && (hx * dx + hz * dz) / d < .5) { sx = dx / d; sz = dz / d }
          }
          const ahead = m ? built[0].legs[pass ? 0 : s] : undefined
          // Where the leader of a hillside band bounds, those behind it have to be able to.
          const bounds = Boolean(spec.contour && ahead?.gait.bound)
          if (ahead) {
            // A follower walks the leader's own line, in file behind it as deer do, leaving
            // its spot at one end and peeling off to its spot at the other. The pause before
            // it sets off is what keeps it clear of the animal in front.
            const lp = ahead.path, every = Math.max(1, Math.round(1 / lp.ds))
            const gx = cellX(g, goal), gz = cellZ(g, goal)
            const points = [x, z]
            for (let i = 2 * every; i < lp.n - 2 * every; i += every) {
              const f = i / (lp.n - 1), w = Math.min(1, f / .2, (1 - f) / .2)
              const ox = (x - lp.x[0]) * (1 - f) + (gx - lp.x[lp.n - 1]) * f
              const oz = (z - lp.z[0]) * (1 - f) + (gz - lp.z[lp.n - 1]) * f
              const px = lp.x[i] + ox * (1 - w), pz = lp.z[i] + oz * (1 - w)
              if (clearanceAt(g, px, pz) >= need) points.push(px, pz)
              else points.push(lp.x[i], lp.z[i])
            }
            points.push(gx, gz)
            face(points)
            path = pursue(g, points, x, z, sx, sz, turn, Math.max(2 * ds, 1.5 * turn), ds, need)
            if (path && spec.contour && !even(world, spec, path, radii[m] * .3, bounds)) path = undefined
          }
          // Tightening the turn changes how the animal follows the route.
          // Only releasing the blocked cells changes the search itself.
          let found: SearchResult | undefined
          for (const [taut, tight] of [[true, 1], [false, 1], [false, .5], [false, .28]] as const) {
            if (path) break
            if (from < 0) break
            found ??= yield* searchSteps(g, from, need, goal)
            const points = route(g, from, goal, need, taut, found)
            if (!points) break
            points[0] = x; points[1] = z
            if (points.length < 4) points.push(cellX(g, goal), cellZ(g, goal))
            face(points)
            path = pursue(g, points, x, z, sx, sz, turn * tight, Math.max(2 * ds, 1.5 * turn * tight), ds, need, m ? 0 : 1)
            // A line that crosses a ledge is no line: try the next way round.
            // A swimmer never touches the bed it passes over.
            if (path && spec.swim === undefined && !even(world, spec, path, radii[m] * .3, bounds)) path = undefined
            if (path) break
          }
          release()
          // At a tight shore stop, blocking companions' spots can seal the only way out: retry
          // on the real ground rather than dropping the stop.
          if (!path && held.length) {
            found = undefined
            for (const [taut, tight] of [[true, 1], [false, 1], [false, .5], [false, .28]] as const) {
              if (from < 0) break
              found ??= yield* searchSteps(g, from, need, goal)
              const points = route(g, from, goal, need, taut, found)
              if (!points) break
              points[0] = x; points[1] = z
              if (points.length < 4) points.push(cellX(g, goal), cellZ(g, goal))
              face(points)
              path = pursue(g, points, x, z, sx, sz, turn * tight, Math.max(2 * ds, 1.5 * turn * tight), ds, need, m ? 0 : 1)
              if (path && spec.swim === undefined && !even(world, spec, path, radii[m] * .3, bounds)) path = undefined
              if (path) break
            }
          }
          if (!path) { failed = to; break }
          // The leader sets the pace, now and then at its fast gait over a long leg. Everyone
          // else travels at exactly that speed, so the gaps in the file never close: a
          // short-legged follower has to trot where the leader walks.
          const lead = m ? built[0].legs[s] : undefined
          const gentle = !spec.contour || bounds || even(world, spec, path, radii[m] * .3, true)
          let gait = species.walk, speed = gait.speed * scale
          if (!lead) {
            if (path.length > species.hurryOver * scale && unit(s, 60, seed) < (spec.hurry ?? .25) && gentle) gait = species.fast
            // Never faster than the slowest member can follow.
            speed = Math.min(gait.speed * scale, pace)
          } else {
            speed = lead.speed
            if (member.hurry) speed = Math.min(species.fast.speed * scale, speed * member.hurry)
            if (speed > 1.25 * species.walk.speed * scale && gentle) gait = species.fast
          }
          const leg = legOn(path, gait, scale, speed, to)
          if (stagger && (stops[to].activity === 'drink' || (spec.grazeStep && stops[to].activity === 'graze'))) {
            path.ahead = stagger
          }
          if (path.hx[0] !== hx || path.hz[0] !== hz) leg.turn = turnOnSpot(member, x, z, hx, hz, path.hx[0], path.hz[0], s)
          x = path.x[path.n - 1]; z = path.z[path.n - 1]
          hx = path.hx[path.n - 1]; hz = path.hz[path.n - 1]
          if (pass) {
            legs[0] = leg
            // Re-planning leg 0 can change its arrival heading at stop 1: keep leg 1's turn
            // starting from that exact new arrival heading so there is never a snap.
            if (legs.length > 1) {
              const next = legs[1]
              next.turn = (next.path.hx[0] !== hx || next.path.hz[0] !== hz)
                ? turnOnSpot(member, x, z, hx, hz, next.path.hx[0], next.path.hz[0], 1)
                : undefined
            }
          } else legs.push(leg)
        }
      }
      built.push({ spec: member, legs, x: startX, z: startZ, hx: 1, hz: 0, seed: own })
      if (!m) for (let s = 0; s < stops.length; s++) mirrors.push(1)
    }
    if (failed < 0) {
      group.stops = stops.map(stop => ({ x: cellX(g, stop.cell), z: cellZ(g, stop.cell), activity: stop.activity }))
      if (spec.shallows) yield* seatAtWater(world, spec, g, built, group.stops)
      // The shared timetable: linger, then a window long enough for the slowest member.
      let t = 0
      for (let s = 0; s < stops.length; s++) {
        t += spec.linger[0] + (spec.linger[1] - spec.linger[0]) * unit(s, 71, seed)
          + (group.stops[s].activity === 'rest' ? spec.linger[1] * .5 : 0)
        // Room in the stop for whoever has to turn round before leaving it.
        let turning = 0
        for (const member of built) { const turn = member.legs[s].turn; if (turn) turning = Math.max(turning, turn.pre + turn.move + turn.post) }
        t += turning
        yield* spaceWalkerSteps(built, s, spec.flexibleLag)
        let window = 0
        for (const member of built) {
          const leg = member.legs[s]
          window = Math.max(window, leg.start + leg.pre + leg.move + leg.post)
          leg.start += t
          if (leg.turn) leg.turn.start = leg.start - (leg.turn.pre + leg.turn.move + leg.turn.post) - .1
        }
        t += window + .5
      }
      group.cycle = t
      group.grid = g
      group.phase = unit(spec.id, 91, seed) * t
      group.members = built
      return group
    }
    // A stop somebody could not reach leaves the itinerary, and the round is planned again.
    stops.splice(failed === 0 ? stops.length - 1 : failed, 1)
  }
  return stand(home)
}

export function planCreatures(world: CreatureWorld, groups: readonly GroupSpec[]): CreaturePlan {
  return drain(planCreatureSteps(world, groups))
}

/** `planCreatures`, one walk of one animal at a time. */
export function* planCreatureSteps(world: CreatureWorld, groups: readonly GroupSpec[]): Generator<SliceStep, CreaturePlan> {
  const planned: CreaturePlan['groups'][number][] = []
  for (const spec of groups) {
    planned.push(yield* planGroupSteps(world, spec))
    yield
  }
  return { groups: planned }
}
