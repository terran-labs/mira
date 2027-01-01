/**
 * Swim core (issue #863): where sea animals live and what they do, planned once per world.
 *
 * A plan is a pure function of the world: its seed, its sea floor and its settled surface.
 * Every client builds the same plan and `pose.ts` turns it and the room clock into each
 * animal's place, so everyone in a room sees the same pod at the same spot with nothing sent
 * over the network.
 *
 * Planning uses integer hashing and + - * / sqrt only, like `terrain/noise.ts` and the whale
 * sharks, so a world gives a bit-identical plan in every engine. Trigonometry is kept to
 * `pose.ts`, which only draws.
 *
 * Three kinds of resident, shared by every sea that has liquid water:
 * - a pod travels a closed circuit between the sea's real places of interest, mills round
 *   each one, and comes up to breathe on a rhythm;
 * - a school holds a loose shape round a home and follows its leader's path, so a turn
 *   passes through it as a wave;
 * - a bottom dweller keeps a den on the floor and makes short outings from it.
 *
 * There is no flee, flinch or alarm anywhere in a plan: nothing a player does is an input.
 * What an animal does about a vehicle lives in `behave.ts`, and every response there is an
 * approach, a look, or a calm departure by a means the animal naturally has.
 */
import { drain, type SliceStep } from '../../../core/sliced'
import { wrapCoord } from '../../../../shared/wrap'
import { hash2, subSeed } from '../../terrain/noise'
import { gridSteps, cellCentre, cellOf, routeBetween, type WhaleSharkGrid, type WhaleSharkWorld } from '../../water/whaleSharks/plan'

/**
 * What a planner may ask of a sea. The same view the whale sharks plan over, so one gate
 * decides where anything swims: `oceanDepthAt` is 0 on land, lava, ice, inland water and
 * caverns, and anything standing on the bed counts as bed.
 */
export type SwimSea = WhaleSharkWorld

const unit = (h: number): number => (h >>> 0) / 4294967296
/** Channel `k` of the draw for item `a` in a stream. */
export const draw = (seed: number, a: number, k: number): number => unit(hash2(a, k, seed))

/** A closed route swum at a set speed on each stretch. Unwrapped: it may leave the tile. */
export interface SwimPath {
  /** x z pairs; the last vertex joins the first. */
  xz: Float64Array
  /** Seconds from the start of the circuit at each vertex, then the period at the end. */
  at: Float64Array
  /** Circuit length in seconds. */
  period: number
  /** Whole circuit shift across the seam after one period (0 for a path that closes on itself). */
  shiftX: number
  shiftZ: number
}

/**
 * Build a closed path from vertices and the speed (m/s) of the stretch leaving each one. A
 * circuit that goes round the world closes on the first vertex one tile on: `shift` is that step.
 */
export function closedPath(points: readonly number[], speeds: readonly number[], shiftX = 0, shiftZ = 0, waits?: readonly number[]): SwimPath {
  const n = points.length / 2
  const xz = Float64Array.from(points)
  const at = new Float64Array(n + 1)
  for (let i = 0; i < n; i++) {
    const j = (i + 1) % n, wrap = i + 1 === n ? 1 : 0
    const dx = points[j * 2] + wrap * shiftX - points[i * 2], dz = points[j * 2 + 1] + wrap * shiftZ - points[i * 2 + 1]
    // A wait is time spent on a stretch beyond what its length takes: a pause at a vertex.
    at[i + 1] = at[i] + Math.sqrt(dx * dx + dz * dz) / Math.max(0.05, speeds[i]) + (waits?.[i] ?? 0)
  }
  return { xz, at, period: at[n], shiftX, shiftZ }
}

/** Where the path is `t` seconds into its circuit (any t). Straight between vertices. */
export function pathAt(path: SwimPath, t: number, out: { x: number; z: number }): void {
  const n = path.xz.length / 2
  if (!n || !(path.period > 0)) { out.x = path.xz[0] ?? 0; out.z = path.xz[1] ?? 0; return }
  const laps = Math.floor(t / path.period)
  const u = t - laps * path.period
  let lo = 0, hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (path.at[mid] <= u) lo = mid
    else hi = mid
  }
  const j = (lo + 1) % n, wrap = lo + 1 === n ? 1 : 0
  const span = path.at[lo + 1] - path.at[lo]
  const f = span > 0 ? (u - path.at[lo]) / span : 0
  const ax = path.xz[lo * 2], az = path.xz[lo * 2 + 1]
  out.x = ax + (path.xz[j * 2] + wrap * path.shiftX - ax) * f + laps * path.shiftX
  out.z = az + (path.xz[j * 2 + 1] + wrap * path.shiftZ - az) * f + laps * path.shiftZ
}

/** The index of the vertex whose stretch the path is on at `t`. */
export function pathVertexAt(path: SwimPath, t: number): number {
  const n = path.xz.length / 2
  if (!n || !(path.period > 0)) return 0
  const u = t - Math.floor(t / path.period) * path.period
  let lo = 0, hi = n
  while (hi - lo > 1) {
    const mid = (lo + hi) >> 1
    if (path.at[mid] <= u) lo = mid
    else hi = mid
  }
  return lo
}

/** Corners of a unit octagon, without trigonometry. */
const R2 = Math.sqrt(0.5)
const OCT: readonly (readonly [number, number])[] = [[1, 0], [R2, R2], [0, 1], [-R2, R2], [-1, 0], [-R2, -R2], [0, -1], [R2, -R2]]

/** Depth of the shallowest point of a ring of eight round (x, z), and at it. */
function ringDepth(sea: SwimSea, x: number, z: number, r: number): number {
  let d = sea.oceanDepthAt(x, z)
  for (const [ox, oz] of OCT) d = Math.min(d, sea.oceanDepthAt(x + ox * r, z + oz * r))
  return Number.isFinite(d) && d > 0 ? d : 0
}

/** The nearest safe cell to (x, z) within `reach` cells, or -1. Ties go to the lowest cell index. */
function nearestSafe(grid: WhaleSharkGrid, size: number, x: number, z: number, reach: number): number {
  const n = grid.n
  if (!n) return -1
  const c = cellOf(grid, size, x, z)
  const ci = c % n, cj = (c - ci) / n
  let best = -1, bestD = Infinity
  for (let dj = -reach; dj <= reach; dj++) for (let di = -reach; di <= reach; di++) {
    const k = ((cj + dj + n) % n) * n + ((ci + di + n) % n)
    if (!grid.safe[k]) continue
    const d = di * di + dj * dj
    if (d < bestD || (d === bestD && k < best)) { best = k; bestD = d }
  }
  return best
}

// ---------------------------------------------------------------------------------------
// Pods

export interface PodOptions {
  /** Stream number: two pods of one world differ by it. */
  stream: number
  members: number
  /** Shallowest water a circuit may cross, metres. */
  minDepth: number
  /** Travelling and milling speed, m/s. */
  cruise: number
  mill: number
  /** Most places of interest on one circuit. */
  stops: number
  /** Seconds between breaths, and how long a breath keeps the back out. */
  breathEvery: number
  breathFor: number
  /** Body-centre depth below the surface while travelling, metres. */
  cruiseDepth: number
  /** Leaps per member per circuit, and spy-hops per member per circuit. */
  leaps: number
  spyHops: number
  /** Seconds the pod settles on the bed at each stop, part way round its milling; 0 for none. */
  restFor?: number
  /** Stops over water no deeper than this are taken first (a pod that rests wants shallow bed). */
  stopDepth?: number
  /** Body length, metres (2 if not given): members keep about one of these apart. */
  body?: number
}

export interface PodMember {
  /** Size against the species' typical, 0.8 to 1.1. */
  scale: number
  /** Formation slot in the pod frame: right, back, down (metres). */
  right: number
  back: number
  down: number
  /** Breathing partner group: members of one group surface together. */
  group: number
  /** Seconds this member's group breathes after the pod's beat. */
  breathLag: number
  /** Slow sway phase and rate (turns a second), so no two sway in step. */
  sway: number
  swayRate: number
  /** Tail beats a second. */
  beat: number
  seed: number
}

export type PodEventKind = 'leap' | 'spyhop' | 'pass'

/** Something one member does on top of the circuit. Times are seconds into the circuit. */
export interface PodEvent {
  kind: PodEventKind
  member: number
  start: number
  duration: number
  /** Leap: height of the body centre above the surface at the top, metres. */
  height: number
  /** Leap: whole turns about the body axis, two to seven (a spinner manages up to seven in the air). Pass: the member receiving. */
  turns: number
}

export interface PodPlan {
  seed: number
  size: number
  sea: number
  options: PodOptions
  path: SwimPath
  /** True on stretches where the pod mills round a stop, per path vertex. */
  milling: Uint8Array
  /** True on the stretch that is a rest on the bed, per path vertex. */
  resting: Uint8Array
  members: PodMember[]
  /** Sorted by start. */
  events: PodEvent[]
  /** The stops, for the minimap and for tests. */
  stops: { x: number; z: number }[]
  grid: WhaleSharkGrid
}

export const EMPTY_PATH: SwimPath = { xz: new Float64Array(0), at: new Float64Array(1), period: 0, shiftX: 0, shiftZ: 0 }

/** A pod that is nowhere: what a sea with no room for one gets. */
export function emptyPod(sea: Pick<SwimSea, 'seed' | 'size' | 'sea'>, options: PodOptions): PodPlan {
  return {
    seed: sea.seed, size: sea.size, sea: sea.sea, options, path: EMPTY_PATH, milling: new Uint8Array(0), resting: new Uint8Array(0),
    members: [], events: [], stops: [], grid: { cell: 32, n: 0, depth: new Float32Array(0), safe: new Uint8Array(0) },
  }
}

/** Plan a pod's circuit, members and events. Empty when the sea has no safe water for it. */
export function planPod(sea: SwimSea, options: PodOptions, restOk?: (x: number, z: number) => boolean): PodPlan {
  return drain(planPodSteps(sea, options, restOk))
}

/** Pods needing the same depth in the same sea can share their chart, even on a sliced entry. */
export function* planPodSteps(
  sea: SwimSea, options: PodOptions, restOk?: (x: number, z: number) => boolean, chart?: WhaleSharkGrid,
): Generator<SliceStep, PodPlan> {
  const seed = subSeed(sea.seed, 8630 + options.stream)
  const grid = chart ?? (yield* gridSteps(sea, options.minDepth))
  yield
  const empty = (): PodPlan => ({ ...emptyPod(sea, options), grid })
  if (!(options.members > 0) || !grid.n) return empty()

  // Candidate stops: the sea's real places first, in a hashed order, then hashed open water.
  const cells: number[] = []
  const order = sea.sites.map((_, i) => i).sort((a, b) => hash2(a, 1, seed) - hash2(b, 1, seed) || a - b)
  for (const i of order) {
    const c = nearestSafe(grid, sea.size, sea.sites[i].x, sea.sites[i].z, 6)
    if (c >= 0 && !cells.includes(c)) cells.push(c)
  }
  const shallow = options.stopDepth
  for (let i = 0; i < (shallow ? 400 : 64) && (shallow ? true : cells.length < options.stops * 3); i++) {
    const x = (draw(seed, i, 2) - 0.5) * sea.size, z = (draw(seed, i, 3) - 0.5) * sea.size
    const c = nearestSafe(grid, sea.size, x, z, 3)
    if (c >= 0 && !cells.includes(c)) cells.push(c)
  }
  if (!cells.length) return empty()
  if (shallow) {
    // Shallow stops first, each group in the order it was found.
    const depthOf = (c: number): number => { const p = cellCentre(grid, sea.size, c); return sea.oceanDepthAt(p[0], p[1]) }
    const near = cells.filter(c => depthOf(c) <= shallow), deep = cells.filter(c => !(depthOf(c) <= shallow))
    cells.length = 0
    cells.push(...near, ...deep)
  }

  // Keep stops the first one can reach, far enough apart to be a journey.
  const stops: [number, number][] = [cellCentre(grid, sea.size, cells[0])]
  const apart = grid.cell * 3
  for (let k = 1; k < cells.length && stops.length < options.stops; k++) {
    const p = cellCentre(grid, sea.size, cells[k])
    let near = false
    for (const s of stops) {
      const dx = wrapCoord(p[0] - s[0], sea.size), dz = wrapCoord(p[1] - s[1], sea.size)
      if (dx * dx + dz * dz < apart * apart) near = true
    }
    if (near) continue
    yield
    if (routeBetween(grid, sea.size, stops[0][0], stops[0][1], p[0], p[1])) stops.push(p)
  }

  // One closed circuit: mill an octagon at each stop, then travel to the next.
  const points: number[] = [], speeds: number[] = [], milling: number[] = [], resting: number[] = [], waits: number[] = []
  const restFor = options.restFor ?? 0
  // The routes first: each octagon is entered and left where it already runs the way the pod
  // is going, so the path has no hairpin. (It used to run from the last corner in to the stop's
  // middle and out again, sometimes straight back on itself, and a pod following its own path
  // met itself there.)
  const routes: Float64Array[] = []
  for (let k = 0; k < stops.length && stops.length > 1; k++) {
    const here = stops[k], next = stops[(k + 1) % stops.length]
    yield
    const route = routeBetween(grid, sea.size, here[0], here[1], next[0], next[1])
    if (!route || route.length < 4) return empty()
    routes.push(route)
  }
  // The corner of the octagon whose stretch (arriving at it, or leaving it) runs most nearly along (dx, dz).
  const cornerAlong = (dx: number, dz: number, turn: number, leaving: boolean): number => {
    let best = 0, most = -Infinity
    for (let c = 0; c < 8; c++) {
      const from = OCT[(((leaving ? c : c - turn) % 8) + 8) % 8], to = OCT[(((leaving ? c + turn : c) % 8) + 8) % 8]
      const along = (to[0] - from[0]) * dx + (to[1] - from[1]) * dz
      if (along > most) { most = along; best = c }
    }
    return best
  }
  let ox = 0, oz = 0
  const stopVertex: number[] = []
  for (let k = 0; k < stops.length; k++) {
    const here = stops[k]
    stopVertex.push(points.length / 2)
    const r = grid.cell * (0.28 + 0.14 * draw(seed, k, 5))
    const turn = draw(seed, k, 6) < 0.5 ? 1 : -1
    let first = Math.floor(draw(seed, k, 7) * 8), round = 8
    if (routes.length) {
      const before = routes[(k + routes.length - 1) % routes.length], after = routes[k]
      const n = before.length
      first = cornerAlong(before[n - 2] - before[n - 4], before[n - 1] - before[n - 3], turn, true)
      const last = cornerAlong(after[2] - after[0], after[3] - after[1], turn, false)
      // Once right round, then on to the corner it leaves by.
      round = 8 + ((((last - first) * turn) % 8) + 8) % 8
    }
    // Where on the round it settles: half way if the bed there is clear, else the nearest corner
    // that is. A stop with no bed fit to lie on (a lagoon whose shelves are too narrow or too
    // deep) still has its rest: the animal sleeps afloat at the surface, half way round.
    let restAt = -1, restKind = 1
    for (const v of [4, 3, 5, 2, 6, 1, 7]) {
      const [cx, cz] = OCT[(((first + turn * v) % 8) + 8) % 8]
      if (!restOk || restOk(here[0] + cx * r, here[1] + cz * r)) { restAt = v; break }
    }
    if (restAt < 0) { restAt = 4; restKind = 2 }
    for (let v = 0; v <= round; v++) {
      const [cx, cz] = OCT[(((first + turn * v) % 8) + 8) % 8]
      points.push(here[0] + ox + cx * r, here[1] + oz + cz * r)
      speeds.push(v < round ? options.mill : options.cruise)
      milling.push(v < round ? 1 : 0)
      resting.push(0); waits.push(0)
      if (restFor > 0 && v === restAt) {
        // Settle: the same point again, with the rest as the wait between the two.
        resting[resting.length - 1] = restKind; waits[waits.length - 1] = restFor
        speeds[speeds.length - 1] = options.mill
        points.push(here[0] + ox + cx * r, here[1] + oz + cz * r)
        speeds.push(options.mill); milling.push(1); resting.push(0); waits.push(0)
      }
    }
    if (routes.length) {
      const next = stops[(k + 1) % stops.length], route = routes[k]
      // The route runs from this stop's middle to the next one's (or an image of it). Both ends
      // are left out: the octagons stand in for them.
      for (let v = 1; v + 1 < route.length / 2; v++) {
        points.push(route[v * 2] + ox, route[v * 2 + 1] + oz)
        speeds.push(options.cruise)
        milling.push(0); resting.push(0); waits.push(0)
      }
      const ex = route[route.length - 2] + ox, ez = route[route.length - 1] + oz
      ox = ex - next[0]; oz = ez - next[1]
    }
  }
  // A circuit that goes round the world ends one tile from where it began: carry that shift.
  const path = closedPath(points, speeds, ox, oz, waits)
  if (!(path.period > 0)) return empty()

  const members: PodMember[] = []
  const body = options.body ?? 2
  const groups = Math.max(1, Math.ceil(options.members / 3))
  for (let m = 0; m < options.members; m++) {
    const row = Math.floor((m + 1) / 2), side = m === 0 ? 0 : m % 2 ? 1 : -1
    // Two lanes either side of the leader, in echelon: the next member along is always in the
    // other lane, two thirds of a body length further back, so the one ahead in its own lane is
    // a body length and a third away. The lanes are close to the path, well inside the bend of
    // any corner, so they never cross (the first frames had one dolphin's beak through another's
    // belly, and wider lanes crossed at corners). `MEMBER_DRIFT` in the pose is the drift this
    // leaves room for.
    members.push({
      scale: 0.8 + 0.3 * draw(seed, m, 11),
      right: side * body * (0.55 + 0.08 * draw(seed, m, 12)),
      back: m ? body * (0.65 * m + 0.65 + 0.1 * (draw(seed, m, 13) - 0.5)) : 0,
      down: 0.5 * draw(seed, m, 14) + 0.25 * row,
      group: m % groups,
      breathLag: (m % groups) * (1.4 + 0.5 * draw(seed, m % groups, 15)),
      sway: draw(seed, m, 16),
      swayRate: 0.05 + 0.05 * draw(seed, m, 17),
      beat: 1.5 + 0.5 * draw(seed, m, 18),
      seed: hash2(m, 19, seed),
    })
  }

  // Events on a fixed lattice of slots, so two never overlap for one member.
  const events: PodEvent[] = []
  const slot = 9
  const slots = Math.floor(path.period / slot)
  const want = Math.round(options.members * (options.leaps + options.spyHops))
  for (let e = 0; e < want && slots > 2; e++) {
    const member = e % options.members
    const s = Math.floor(draw(seed, e, 21) * slots)
    const start = s * slot + 1 + (member % 3) * 0.35
    if (events.some(ev => ev.member === member && Math.abs(ev.start - start) < slot)) continue
    const leap = draw(seed, e, 22) * (options.leaps + options.spyHops) < options.leaps
    events.push(leap
      ? { kind: 'leap', member, start, duration: 1.9 + 0.5 * draw(seed, e, 23), height: 0.7 + 0.8 * draw(seed, e, 24), turns: 2 + Math.floor(draw(seed, e, 25) * 6) }
      : { kind: 'spyhop', member, start, duration: 5 + 2 * draw(seed, e, 23), height: 0, turns: 0 })
  }
  // A strand of seaweed handed from one to the next while the pod mills (one hand-over per stop).
  for (let k = 0; k < stops.length && options.members > 1; k++) {
    const from = Math.floor(draw(seed, k, 31) * options.members)
    const to = (from + 1 + Math.floor(draw(seed, k, 32) * (options.members - 1))) % options.members
    events.push({ kind: 'pass', member: from, start: path.at[stopVertex[k]] + 4, duration: 14, height: 0, turns: to })
  }
  events.sort((a, b) => a.start - b.start || a.member - b.member)
  return {
    seed, size: sea.size, sea: sea.sea, options, path, milling: Uint8Array.from(milling), resting: Uint8Array.from(resting), members, events,
    stops: stops.map(([x, z]) => ({ x, z })), grid,
  }
}

// ---------------------------------------------------------------------------------------
// Schools

export interface SchoolOptions {
  stream: number
  /** How many schools to place, and fish in each. */
  schools: number
  fish: number
  /** Water the home must have over the bed, metres, and the band above the bed it swims in. */
  minDepth: number
  above: number
  /** Deepest a school swims below the surface, metres, however deep its bed; none when absent. */
  maxDepth?: number
  /** Loop radius and swimming speed. */
  radius: number
  speed: number
  /** Half extents of the school's loose shape: along, across, vertical (metres). */
  long: number
  wide: number
  tall: number
  /** Kinds of place it prefers, in order; anything else is hashed open water. */
  prefer: readonly SwimSea['sites'][number]['kind'][]
}

export interface SchoolFish {
  /** Place in the school: back along the leader's path (metres), across and up. */
  back: number
  across: number
  up: number
  scale: number
  /** Own wander phase and tail phase, 0 to 1. */
  phase: number
}

export interface School {
  seed: number
  path: SwimPath
  /** Height of the school's centre, world metres. */
  y: number
  /** The bed under the loop at its highest, so nothing in the school is put below it. */
  floor: number
  speed: number
  fish: SchoolFish[]
}

export interface SchoolPlan {
  seed: number
  size: number
  sea: number
  options: SchoolOptions
  schools: School[]
}

/** Plan every school of one species. */
export function planSchools(sea: SwimSea, options: SchoolOptions): SchoolPlan {
  const seed = subSeed(sea.seed, 8640 + options.stream)
  const plan: SchoolPlan = { seed, size: sea.size, sea: sea.sea, options, schools: [] }
  if (!(options.schools > 0) || !(options.fish > 0)) return plan
  // Homes: preferred places first in a hashed order, then hashed points.
  const homes: [number, number][] = []
  for (const kind of options.prefer) {
    const of = sea.sites.map((s, i) => [s, i] as const).filter(([s]) => s.kind === kind)
      .sort((a, b) => hash2(a[1], 41, seed) - hash2(b[1], 41, seed) || a[1] - b[1])
    for (const [s] of of) homes.push([s.x, s.z])
  }
  for (let i = 0; i < 400; i++) homes.push([(draw(seed, i, 42) - 0.5) * sea.size, (draw(seed, i, 43) - 0.5) * sea.size])

  const need = options.minDepth + options.tall
  const taken: [number, number][] = []
  for (let h = 0; h < homes.length && plan.schools.length < options.schools; h++) {
    const sseed = hash2(h, 44, seed)
    // Slide off the site itself (a reef's own top is bed) to the open water beside it.
    let hx = homes[h][0], hz = homes[h][1], found = false
    for (let ring = 0; ring < 4 && !found; ring++) {
      for (let o = 0; o < 8 && !found; o++) {
        const [cx, cz] = OCT[(o + (sseed & 7)) % 8]
        const x = homes[h][0] + cx * ring * options.radius * 1.5, z = homes[h][1] + cz * ring * options.radius * 1.5
        if (ringDepth(sea, x, z, options.radius + options.wide) >= need) { hx = x; hz = z; found = true }
        if (!ring) break
      }
    }
    if (!found) continue
    let close = false
    for (const t of taken) {
      const dx = wrapCoord(hx - t[0], sea.size), dz = wrapCoord(hz - t[1], sea.size)
      if (dx * dx + dz * dz < options.radius * options.radius * 16) close = true
    }
    if (close) continue
    taken.push([hx, hz])
    // A wobbly loop: the octagon with each corner pulled in or out.
    const points: number[] = [], speeds: number[] = []
    const turn = sseed & 8 ? 1 : -1
    let shallow = Infinity
    for (let v = 0; v < 8; v++) {
      const [cx, cz] = OCT[(((turn * v) % 8) + 8) % 8]
      const r = options.radius * (0.55 + 0.45 * draw(sseed, v, 45))
      const x = hx + cx * r, z = hz + cz * r
      points.push(x, z)
      speeds.push(options.speed * (0.8 + 0.4 * draw(sseed, v, 46)))
      shallow = Math.min(shallow, ringDepth(sea, x, z, options.wide))
    }
    if (!(shallow >= need)) continue
    const floor = sea.sea - shallow
    // Keep the whole shape under the surface with a little water over it.
    // Over a deep bed it keeps to lit water instead of following the bed down into the dark.
    const y = Math.min(Math.max(floor + options.above + options.tall, sea.sea - (options.maxDepth ?? Infinity)), sea.sea - options.tall - 0.6)
    const fish: SchoolFish[] = []
    for (let f = 0; f < options.fish; f++) {
      // A point in a loose ellipsoid: rejection keeps it round without trigonometry.
      let a = 0, b = 0, c = 0
      for (let tries = 0; tries < 6; tries++) {
        a = draw(sseed, f * 8 + tries, 47) * 2 - 1; b = draw(sseed, f * 8 + tries, 48) * 2 - 1; c = draw(sseed, f * 8 + tries, 49) * 2 - 1
        if (a * a + b * b + c * c <= 1) break
      }
      fish.push({
        back: (a + 1) * options.long, across: b * options.wide, up: c * options.tall,
        scale: 0.8 + 0.4 * draw(sseed, f, 50), phase: draw(sseed, f, 51),
      })
    }
    plan.schools.push({ seed: sseed, path: closedPath(points, speeds), y, floor, speed: options.speed, fish })
  }
  return plan
}

// ---------------------------------------------------------------------------------------
// Bottom dwellers

export interface DwellerOptions {
  /** A garden eel or a circle builder never follows a foraging path. */
  siteOnly?: boolean
  stream: number
  count: number
  /** Depth band the den's floor must sit in, metres of water over it. */
  minDepth: number
  maxDepth: number
  /** How far an outing goes from the den, and how fast. */
  range: number
  speed: number
  /** Seconds of one round of resting at home and going out. */
  cycle: number
  /** Least distance between two dens. */
  apart: number
  prefer: readonly SwimSea['sites'][number]['kind'][]
}

export interface Dweller {
  seed: number
  /** The den's mouth on the floor. */
  x: number
  z: number
  y: number
  /** The outing: a closed loop that starts and ends at the den, swum once per cycle. */
  path: SwimPath
  /** Seconds into the cycle the outing begins, and the cycle length. */
  leaves: number
  cycle: number
  scale: number
}

export interface DwellerPlan {
  seed: number
  size: number
  sea: number
  options: DwellerOptions
  dwellers: Dweller[]
}

interface FirstHomes {
  /** A pause while looking for sand does not consume a candidate index. */
  sites: Iterable<readonly [number, number] | undefined>
  depth(x: number, z: number): number
}

/** Plan dens and their outings. */
export function planDwellers(
  sea: SwimSea, options: DwellerOptions, ok?: (x: number, z: number, den: boolean) => boolean,
  first?: FirstHomes,
): DwellerPlan {
  return drain(planDwellersSteps(sea, options, ok, first))
}

export function* planDwellersSteps(
  sea: SwimSea, options: DwellerOptions, ok?: (x: number, z: number, den: boolean) => boolean,
  first?: FirstHomes,
): Generator<SliceStep, DwellerPlan> {
  const seed = subSeed(sea.seed, 8650 + options.stream)
  const plan: DwellerPlan = { seed, size: sea.size, sea: sea.sea, options, dwellers: [] }
  if (!(options.count > 0)) return plan
  const spots: [number, number][] = []
  for (const kind of options.prefer) {
    sea.sites.forEach((s, i) => {
      if (s.kind !== kind) return
      // Beside the place, not on it: its own footprint counts as bed far above the sand.
      for (let o = 0; o < 8; o++) {
        const [cx, cz] = OCT[(o + (hash2(i, 61, seed) & 7)) % 8]
        const far = 12 + 30 * draw(seed, i * 8 + o, 62)
        spots.push([s.x + cx * far, s.z + cz * far])
      }
    })
  }
  for (let i = 0; i < 200; i++) spots.push([(draw(seed, i, 63) - 0.5) * sea.size, (draw(seed, i, 64) - 0.5) * sea.size])
  // Searching for the shelf can cross hundreds of metres of deep water.
  // Sound the bare terrain there. Always check the actual sea at the home.
  const depth = first?.depth ?? ((x: number, z: number) => sea.oceanDepthAt(x, z))
  function tryHome(x: number, z: number, i: number) {
    let d = depth(x, z)
    if (i >= 0 && d > options.maxDepth) {
      // Too deep: walk one way until the bed rises into the band, then close in on it. A deep
      // sea has its shallows in narrow shelves that a hashed point seldom lands on.
      const [cx, cz] = OCT[hash2(i, 70, seed) & 7]
      let lx = x, lz = z
      for (let step = 0; step < 160; step++) {
        const nx = lx + cx * 8, nz = lz + cz * 8, nd = depth(nx, nz)
        if (nd > options.maxDepth) { lx = nx; lz = nz; continue }
        let hx = nx, hz = nz
        x = nx; z = nz; d = nd
        for (let b = 0; b < 8 && !(d >= options.minDepth && d <= options.maxDepth); b++) {
          x = (lx + hx) / 2; z = (lz + hz) / 2; d = depth(x, z)
          if (d > options.maxDepth) { lx = x; lz = z } else if (d < options.minDepth) { hx = x; hz = z }
        }
        break
      }
    }
    if (!(d >= options.minDepth && d <= options.maxDepth)) return
    if (first && !(sea.oceanDepthAt(x, z) > 0)) return
    if (ok && !ok(x, z, true)) return
    let close = false
    for (const o of plan.dwellers) {
      const dx = wrapCoord(x - o.x, sea.size), dz = wrapCoord(z - o.z, sea.size)
      if (dx * dx + dz * dz < options.apart * options.apart) close = true
    }
    if (close) return
    const dseed = hash2(i, 65, seed)
    // The outing: a lopsided loop of five points to one side of the den, all over water as deep.
    const [ax, az] = OCT[dseed & 7]
    const points: number[] = [x, z], speeds: number[] = [options.speed]
    let fine = true
    for (let v = 0; !options.siteOnly && v < 4 && fine; v++) {
      const [cx, cz] = OCT[((dseed & 7) + v * 2 + 7) % 8]
      const r = options.range * (0.35 + 0.3 * draw(dseed, v, 66))
      const px = x + ax * options.range * 0.5 + cx * r, pz = z + az * options.range * 0.5 + cz * r
      if (!(sea.oceanDepthAt(px, pz) >= options.minDepth) || (ok && !ok(px, pz, false))) fine = false
      points.push(px, pz)
      speeds.push(options.speed * (0.7 + 0.5 * draw(dseed, v, 67)))
    }
    // Between its corners too, the outing stays over open water that is clear.
    for (let v = 0; !options.siteOnly && v < points.length / 2 && fine; v++) {
      const w = (v + 1) % (points.length / 2)
      for (const f of [0.25, 0.5, 0.75]) {
        const mx = points[v * 2] + (points[w * 2] - points[v * 2]) * f, mz = points[v * 2 + 1] + (points[w * 2 + 1] - points[v * 2 + 1]) * f
        if (!(sea.oceanDepthAt(mx, mz) >= options.minDepth * 0.5) || (ok && !ok(mx, mz, false))) fine = false
      }
    }
    if (!fine) return
    const path = closedPath(points, speeds)
    // An outing must leave time at home in every round.
    if (!(path.period < options.cycle * 0.7)) return
    plan.dwellers.push({
      seed: dseed, x, z, y: sea.sea - d, path,
      leaves: draw(dseed, 0, 68) * options.cycle, cycle: options.cycle, scale: 0.85 + 0.3 * draw(dseed, 0, 69),
    })
  }
  // Local candidates have their own indices. No number of attempts changes
  // the hash, direction or timing of an existing offshore candidate.
  if (first) {
    let local = 0
    for (const point of first.sites) {
      if (!point) { yield; continue }
      if (local % 16 === 0) yield
      tryHome(point[0], point[1], --local)
      if (plan.dwellers.length) break
    }
  }
  for (let i = 0; i < spots.length && plan.dwellers.length < options.count; i++) {
    if (i % 16 === 0) yield
    tryHome(spots[i][0], spots[i][1], i)
  }
  return plan
}

// ---------------------------------------------------------------------------------------
// Hoppers at the water's edge

export interface HopperOptions {
  stream: number
  /** Groups to place along the shore, and hoppers in each. */
  groups: number
  hoppers: number
  /** The band of water a perch must stand in, metres deep. */
  minDepth: number
  maxDepth: number
  /** How far from the group's middle a perch may be, and the least distance between groups. */
  spread: number
  apart: number
  /** Seconds between hops, shortest and longest. */
  everyMin: number
  everyMax: number
}

export interface Hopper {
  seed: number
  /** Its perches as x, z pairs, and the bed's height at each. */
  perches: number[]
  beds: number[]
  /** Seconds between its hops, and its own offset into that rhythm. */
  every: number
  lag: number
  scale: number
}

export interface HopperGroup { x: number; z: number; hoppers: Hopper[] }

export interface HopperPlan {
  seed: number
  size: number
  sea: number
  options: HopperOptions
  groups: HopperGroup[]
}

/**
 * Plan groups of hoppers in the shallows. A shore is found by walking from a hashed point of
 * open water in one of eight directions until the water thins, then halving the last step
 * until the depth is inside the band. No trigonometry: every client finds the same shore.
 */
export function planHoppers(sea: SwimSea, options: HopperOptions): HopperPlan {
  const seed = subSeed(sea.seed, 8660 + options.stream)
  const plan: HopperPlan = { seed, size: sea.size, sea: sea.sea, options, groups: [] }
  if (!(options.groups > 0) || !(options.hoppers > 0)) return plan
  const inBand = (x: number, z: number): boolean => {
    const d = sea.oceanDepthAt(x, z)
    return d >= options.minDepth && d <= options.maxDepth
  }
  for (let i = 0; i < 240 && plan.groups.length < options.groups; i++) {
    let lx = (draw(seed, i, 91) - 0.5) * sea.size, lz = (draw(seed, i, 92) - 0.5) * sea.size
    if (!(sea.oceanDepthAt(lx, lz) > options.maxDepth)) continue
    const [cx, cz] = OCT[hash2(i, 93, seed) & 7]
    let hx = lx, hz = lz, found = false
    for (let step = 0; step < 90; step++) {
      hx = lx + cx * 3; hz = lz + cz * 3
      if (!(sea.oceanDepthAt(hx, hz) > options.maxDepth)) { found = true; break }
      lx = hx; lz = hz
    }
    if (!found) continue
    // (lx, lz) is too deep and (hx, hz) is not: close in on the band between them.
    let sx = hx, sz = hz, ok = inBand(hx, hz)
    for (let b = 0; b < 14 && !ok; b++) {
      sx = (lx + hx) / 2; sz = (lz + hz) / 2
      const d = sea.oceanDepthAt(sx, sz)
      if (d > options.maxDepth) { lx = sx; lz = sz }
      else if (d < options.minDepth) { hx = sx; hz = sz }
      else ok = true
    }
    if (!ok) continue
    let close = false
    for (const g of plan.groups) {
      const dx = wrapCoord(sx - g.x, sea.size), dz = wrapCoord(sz - g.z, sea.size)
      if (dx * dx + dz * dz < options.apart * options.apart) close = true
    }
    if (close) continue
    const gseed = hash2(i, 94, seed)
    const group: HopperGroup = { x: sx, z: sz, hoppers: [] }
    for (let h = 0; h < options.hoppers; h++) {
      const hseed = hash2(h, 95, gseed)
      const perches: number[] = [], beds: number[] = []
      for (let tries = 0; tries < 28 && perches.length < 8; tries++) {
        const px = sx + (draw(hseed, tries, 96) * 2 - 1) * options.spread, pz = sz + (draw(hseed, tries, 97) * 2 - 1) * options.spread
        if (!inBand(px, pz)) continue
        perches.push(px, pz)
        beds.push(sea.sea - sea.oceanDepthAt(px, pz))
      }
      // One perch is a hopper with nowhere to hop to.
      if (perches.length < 4) continue
      group.hoppers.push({
        seed: hseed, perches, beds,
        every: options.everyMin + (options.everyMax - options.everyMin) * draw(hseed, 0, 98),
        lag: draw(hseed, 0, 99) * options.everyMax, scale: 0.8 + 0.4 * draw(hseed, 1, 98),
      })
    }
    if (group.hoppers.length) plan.groups.push(group)
  }
  return plan
}
