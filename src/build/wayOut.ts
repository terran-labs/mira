/**
 * Whether a player's vehicle can still drive out of where it is, for the Lift me out control (#542).
 *
 * The owner, 24 December 2026, asked whether someone shut in by other players' hills should get a
 * "Lift me out" button: "Yes, add it." It shows only when there is no way to drive out, and only
 * the player's own press moves anything (AGENTS.md: nothing but physics moves a player for where
 * they drove).
 *
 * The question is answered by a flood over the ground from where the vehicle stands, in steps of a
 * terrain sample. A step goes up no bank steeper than this vehicle climbs, goes down anything, and
 * passes over built floors and ramps but not through built walls. The furthest place reached is
 * always tried next, so open country answers in under a hundred steps and only a real pocket is
 * searched to its edges.
 *
 * A pocket the planet made is a place to be and to get out of, not a fault: the control is offered
 * only where the vehicle would have a way out if nobody had shaped the ground or built there.
 */
import { NodeHeap } from '../bots/nav/heap'

/** Step of the search, m: the terrain's own sample spacing, so no ridge can hide between two steps. */
export const WAY_CELL = 4
/**
 * Driving this far from where the vehicle stands, m, is being out. A closed ring up to half as wide
 * again as the widest brush is found from anywhere inside it.
 */
export const WAY_REACH = 300

/**
 * Steepest bank each vehicle drives up, as rise over run, measured on 90 m banks from 8 and 16 m of
 * run-up (24 December 2026). A vehicle with no entry is judged by the weakest climber, so it is
 * offered the control too readily and never too late. 0: it flies, and is never shut in.
 * The tank is not offered to players (available.ts), and the two older buggies are built as this one.
 */
const deg = (d: number): number => Math.tan(d * Math.PI / 180)
const CLIMB: Readonly<Record<string, number>> = { buggy: deg(55), cyber: deg(55), rey: deg(55), omega: deg(50), hovercraft: deg(24), jet: 0 }
export const climbOf = (kind: string): number => CLIMB[kind] ?? CLIMB.hovercraft

export interface WayGround {
  /** Where the terrain's samples lie: a sample is at `origin` plus any number of WAY_CELL. */
  readonly origin: number
  /** What a vehicle rests on at a point: the ground, or the liquid over it (every vehicle leaves a pool by itself). */
  ground(x: number, z: number): number
  /** The highest built floor at a point that is no higher than `top`, or -Infinity. Absent: nothing is built here. */
  floor?(x: number, z: number, top: number): number
  /** Whether something built stands between two points at a vehicle's height. */
  wall?(ax: number, ay: number, az: number, bx: number, by: number, bz: number): boolean
  /** Whether a player shaped the ground here. */
  shaped(x: number, z: number): boolean
}

const C = Math.ceil(WAY_REACH / WAY_CELL) + 1
const W = 2 * C + 2
const STEPS = [[1, 0], [1, 1], [0, 1], [-1, 1], [-1, 0], [-1, -1], [0, -1], [1, -1]] as const
/** A rise this small is a bump, whatever its slope, m. */
const BUMP = 0.5

/** One flood. Drive it with `run`; `out` is null until it knows. */
export class WaySearch {
  out: boolean | null = null
  private readonly x0: number
  private readonly z0: number
  private readonly heights = new Float32Array(W * W).fill(NaN)
  /** The height a vehicle stands at in each place it can reach, NaN where it cannot. */
  private readonly level = new Float32Array(W * W).fill(NaN)
  private readonly heap = new NodeHeap()

  /** `y` is the floor the vehicle stands on. `through`: as if nobody had shaped or built anything. */
  constructor(private readonly g: WayGround, private readonly x: number, y: number, private readonly z: number, private readonly climb: number, private readonly through = false) {
    this.x0 = Math.floor((x - g.origin) / WAY_CELL) * WAY_CELL + g.origin - C * WAY_CELL
    this.z0 = Math.floor((z - g.origin) / WAY_CELL) * WAY_CELL + g.origin - C * WAY_CELL
    for (const [i, j] of [[C, C], [C + 1, C], [C, C + 1], [C + 1, C + 1]]) this.enter(x, y, z, i, j, WAY_CELL)
  }

  /** Look on while `more` allows it. Returns `out`. */
  run(more: () => boolean): boolean | null {
    while (this.out === null) {
      if (!this.heap.size) { this.out = false; break }
      if (!more()) break
      this.expand(this.heap.pop())
    }
    return this.out
  }

  /** Whether a point is in what the vehicle can reach. */
  reaches(x: number, z: number): boolean {
    const i = Math.floor((x - this.x0) / WAY_CELL), j = Math.floor((z - this.z0) / WAY_CELL)
    if (i < 0 || j < 0 || i >= W - 1 || j >= W - 1) return false
    const n = j * W + i
    return this.level[n] === this.level[n] || this.level[n + 1] === this.level[n + 1]
      || this.level[n + W] === this.level[n + W] || this.level[n + W + 1] === this.level[n + W + 1]
  }

  private height(i: number, j: number): number {
    const n = j * W + i, known = this.heights[n]
    if (known === known) return known
    return this.heights[n] = this.g.ground(this.x0 + i * WAY_CELL, this.z0 + j * WAY_CELL)
  }

  private expand(n: number): void {
    const i = n % W, j = (n - i) / W, y = this.level[n]
    const x = this.x0 + i * WAY_CELL, z = this.z0 + j * WAY_CELL
    if (Math.hypot(x - this.x, z - this.z) >= WAY_REACH) { this.out = true; return }
    for (let d = 0; d < 8; d++) {
      const [di, dj] = STEPS[d]
      const run = di && dj ? WAY_CELL * Math.SQRT2 : WAY_CELL
      // A bank met at an angle is as steep as it is, however gently the step itself rises: the
      // places either side of the step are looked at too.
      let steep = false
      if (this.height(i + di, j + dj) - y > BUMP) {
        for (const e of [(d + 1) & 7, (d + 7) & 7]) {
          const [ei, ej] = STEPS[e]
          if (this.height(i + ei, j + ej) - y > this.climb * (ei && ej ? WAY_CELL * Math.SQRT2 : WAY_CELL)) steep = true
        }
      }
      this.enter(x, y, z, i + di, j + dj, run, steep)
    }
  }

  /** Step from a point at height `y` to a place on the lattice, `run` metres off, if the vehicle can. */
  private enter(x: number, y: number, z: number, i: number, j: number, run: number, steep = false): void {
    const n = j * W + i
    const nx = this.x0 + i * WAY_CELL, nz = this.z0 + j * WAY_CELL
    const top = y + Math.max(BUMP, this.climb * run)
    const ground = this.height(i, j)
    let to = ground, can = ground <= top && !steep
    const floor = this.g.floor?.(nx, nz, top) ?? -Infinity
    if (floor > ground + 0.3 && floor <= top) { to = floor; can = true }
    let wall = false
    if (can && this.g.wall?.(x, y, z, nx, to, nz)) { can = false; wall = true }
    if (!can) {
      if (!this.through || !(wall || this.g.shaped(nx, nz) || this.g.shaped(x, z))) return
      to = ground
    }
    // Come back to a place only on a higher floor: a bridge over ground already seen.
    if (this.level[n] === this.level[n] && !(to > this.level[n] + 2)) return
    this.level[n] = to
    this.heap.push(n, -Math.hypot(nx - this.x, nz - this.z))
  }
}

/** Where a shut-in vehicle is set down, and whether it is still in the pocket that shut it in. */
export interface Pocket { readonly x: number; readonly z: number; holds(x: number, z: number): boolean }

/** How far apart the places to be set down on are looked at, m, and how gentle the ground there is. */
const RING = 6
const GENTLE = 0.3
/** A vehicle needs this much level ground round it, m. */
export const STAND = 4

/**
 * Look for a way out, a little at a time: each `next` does a small piece of the work. Ends with
 * null when the vehicle can drive out, or is in a pocket of the planet's own; else with the pocket.
 * `clear` says whether a vehicle may be set down at a point: nothing built, no liquid, nobody there.
 */
export function* lookOut(
  g: WayGround, x: number, y: number, z: number, climb: number, clear: (x: number, z: number) => boolean,
): Generator<void, Pocket | null> {
  if (!(climb > 0)) return null
  function* answer(s: WaySearch): Generator<void, boolean> {
    let left = 0
    while (s.run(() => left-- > 0) === null) { yield; left = 4 }
    return s.out === true
  }
  const here = new WaySearch(g, x, y, z, climb)
  if (yield* answer(here)) return null
  if (!(yield* answer(new WaySearch(g, x, y, z, climb, true)))) return null
  for (let r = RING; r <= WAY_REACH * 1.5; r += RING) {
    const round = Math.max(8, Math.round(r * 0.6))
    for (let k = 0; k < round; k++) {
      yield
      const a = (k / round) * Math.PI * 2, px = x + Math.cos(a) * r, pz = z + Math.sin(a) * r
      if (here.reaches(px, pz)) continue
      const h = g.ground(px, pz)
      if (![[STAND, 0], [-STAND, 0], [0, STAND], [0, -STAND]].every(([dx, dz]) => Math.abs(g.ground(px + dx, pz + dz) - h) <= STAND * GENTLE)) continue
      if (!clear(px, pz)) continue
      if (yield* answer(new WaySearch(g, px, h, pz, climb))) return { x: px, z: pz, holds: (qx, qz) => here.reaches(qx, qz) }
    }
  }
  return null
}

export interface WayHost {
  /** The vehicle the player drives: its place, the floor under it, its speed and what it climbs. Null while it cannot be lifted. */
  vehicle(): { x: number; y: number; z: number; speed: number; climb: number } | null
  /** Changes whenever the ground or what stands on it does. */
  version(): number
  /** Whether anyone shaped or built anything within reach of a point. Asked once a second at most. */
  touched(x: number, z: number): boolean
  /** The ground as it is now. Asked once per look. */
  ground(): WayGround
  clear(x: number, z: number): boolean
}

/** Slower than this, m/s, and for this long, s, a vehicle is standing: then it is worth looking. */
const STANDING = 3
const STANDING_FOR = 1
/** Seconds between two looks, and how long a frame may spend on one, ms. */
const LOOK_EVERY = 3
const FRAME_MS = 1

/**
 * Keeps `pocket` true to where the player's vehicle is: set while it is shut in, null otherwise.
 * Costs nothing in a world nobody has shaped, and next to nothing while the vehicle is moving.
 */
export class WayOut {
  pocket: Pocket | null = null
  private look: Generator<void, Pocket | null> | null = null
  private version = NaN
  private stood = 0
  private wait = 0

  constructor(private readonly host: WayHost, private readonly clock: () => number = () => performance.now()) {}

  update(dt: number): void {
    const v = this.host.vehicle()
    const version = this.host.version()
    if (!v || !(v.climb > 0) || version !== this.version) {
      this.version = version
      this.pocket = null
      this.look = null
      this.wait = 0
      if (!v || !(v.climb > 0)) { this.stood = 0; return }
    }
    // The place to be set down is asked about again until the button is pressed: somebody may have parked there since.
    if (this.pocket && (!this.pocket.holds(v.x, v.z) || !this.host.clear(this.pocket.x, this.pocket.z))) this.pocket = null
    this.stood = v.speed < STANDING ? this.stood + dt : 0
    this.wait -= dt
    if (!this.look) {
      if (this.stood < STANDING_FOR || this.wait > 0) return
      this.wait = LOOK_EVERY
      if (!this.host.touched(v.x, v.z)) { this.pocket = null; return }
      this.look = lookOut(this.host.ground(), v.x, v.y, v.z, v.climb, (x, z) => this.host.clear(x, z))
    }
    const until = this.clock() + FRAME_MS
    do {
      const step = this.look.next()
      if (step.done) {
        // Driven on while it was being worked out: only a pocket the vehicle is still in counts.
        this.pocket = step.value?.holds(v.x, v.z) ? step.value : null
        this.look = null
        return
      }
    } while (this.clock() < until)
  }
}
