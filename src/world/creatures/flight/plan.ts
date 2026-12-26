/**
 * Flying animals (issue #863): where the air rises, where a bird can sit, and the circuit each
 * bird flies, planned once per world.
 *
 * Like the ground animals (`../plan.ts`) and the whale sharks, a plan is a pure function of the
 * world: its seed and its terrain. Every client builds the same plan, and `pose.ts` turns the plan
 * and the room clock into each bird's place, heading, bank and wings, so every player sees the
 * same bird on the same wingbeat with nothing sent over the network.
 *
 * A circuit is a closed list of knots in time: perch, take off, flap to a thermal, circle up in
 * it, glide to the next losing height, and so on back to the first perch. Between knots the bird
 * follows a cubic through them whose velocity is continuous, so heading and bank come from the
 * curve itself and never snap. After a circuit is laid out it is lifted wherever the curve would
 * pass closer to the ground than the clearance the world asks for.
 *
 * Nothing a player does is an input to a plan. There is no hunting and no prey: a stoop is a dive
 * through empty air for its own sake.
 *
 * Planning uses integer hashing and + - * / sqrt only, so the same world gives a bit-identical
 * plan in every engine. Trigonometry is kept to `pose.ts`, which only draws.
 */
import { drain } from '../../../core/sliced'

export const MODE_PERCH = 0, MODE_FLAP = 1, MODE_SOAR = 2, MODE_GLIDE = 3, MODE_KITE = 4, MODE_STOOP = 5, MODE_ROLL = 6
export type FlightMode = 0 | 1 | 2 | 3 | 4 | 5 | 6

export interface FlightWorld {
  seed: number
  /** Solid ground height. */
  ground(x: number, z: number): number
  /** Liquid surface height where there is any (a lake, the sea, lava); below the ground elsewhere. */
  water?(x: number, z: number): number
  /** False where a trunk or a rock fills the disc. Asked only while planning. */
  clear?(x: number, z: number, radius: number): boolean
  /**
   * The same question for a seat. `clear` gives a cliff only the disc a walking animal steps round; the rest of the
   * crag is a wall of rock through a sitting bird.
   */
  bare?(x: number, z: number, radius: number): boolean
  /** True where long grass grows. A small bird sitting in it is a pair of eyes: such a top is taken only when no other is left. */
  grassy?(x: number, z: number): boolean
  /** Clear air kept above the ground in cruise, metres: the height of the tallest canopy plus a margin. */
  canopy: number
}

export interface Thermal { x: number; z: number; radius: number; floor: number; ceiling: number }
export interface Perch {
  x: number; y: number; z: number
  /** A clear approach from which a visitor can see this bird. */
  watch?: { fx: number; fz: number; ridge: boolean; style: FlightStyle; mate?: { x: number; z: number } }
}

export interface Knot {
  x: number; y: number; z: number
  /** Seconds from the start of the circuit. */
  t: number
  mode: FlightMode
  /** The bird is at rest here: the curve arrives and leaves with no velocity. */
  still: boolean
  /** Unit heading the bird keeps while it has no speed to take one from. */
  fx: number; fz: number
}

export interface FlightPath {
  knots: Knot[]
  /** Seconds for one whole circuit; the last knot is the first again. */
  period: number
  /** Perches this circuit lands on, for the clearance taper. */
  perches: Perch[]
  /** Offset in seconds added to the room clock, so birds on like circuits are out of step. */
  phase: number
  /**
   * A companion flies none of its own knots in the air: it is the lead's finished curve at the same circuit time (its
   * phase already puts it the lead's `behind` seconds later), set to one side and below. Its own knots give only its
   * seats, its knot timing and its wings, and are not lifted. Given knots of its own, a mate on the inside of a sharp turn had a few metres
   * to fly in the time the lead flew twenty, stopped dead there and snapped round (#863).
   */
  follow?: FlightFollow
}

export interface FlightFollow {
  lead: FlightPath
  side: number
  below: number
  seatYaw?: number
  canopy: number
  /** The ground or water surface under a point: the companion keeps its own clear air. */
  surface(x: number, z: number): number
}

export interface FlightPlan {
  thermals: Thermal[]
  perches: Perch[]
  paths: FlightPath[]
  canopy: number
}

export type FlightStyle = 'eagle' | 'hawk' | 'falcon' | 'raven'

export interface FlightSpec {
  style: FlightStyle
  /** Cruising air speed, metres a second. */
  speed: number
  /** Climb in a thermal, metres a second. */
  climb: number
  /** Metres forward for each metre lost on a glide. */
  glide: number
  /** Radius of its thermal circle, metres. */
  circle: number
  /** A companion flies the same circuit beside the bird before it: metres to the side, metres below, seconds behind. */
  follows?: {
    side: number; below: number; behind: number
    /** A group facing a visitor spaces itself along the lookout. */
    seat?: { ahead: number; side: number; yaw: number }
    /** A pair with broad wings needs this much room across the approach, in metres. */
    wingRoom?: number
  }
}

export interface FlightHome { x: number; z: number; range: number }

/** Horizontal distance from a perch over which the cruise clearance tapers to nothing. */
export const PERCH_TAPER = 90

// ------------------------------------------------------------------------------------------
// Integer hashing: identical in every engine.
// ------------------------------------------------------------------------------------------

function hash(a: number, b: number): number {
  let h = Math.imul(a ^ 0x9e3779b9, 0x85ebca6b) ^ Math.imul(b ^ 0xc2b2ae35, 0x27d4eb2f)
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d)
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39)
  return (h ^ (h >>> 15)) >>> 0
}

function stream(seed: number) {
  let s = seed >>> 0, n = 0
  return () => (s = hash(s, ++n)) / 4294967296
}

// Sixteen unit directions round the circle from square roots alone.
const R2 = Math.sqrt(.5), C8 = Math.sqrt((1 + R2) / 2), S8 = Math.sqrt((1 - R2) / 2)
const RING: readonly (readonly [number, number])[] = [
  [1, 0], [C8, S8], [R2, R2], [S8, C8], [0, 1], [-S8, C8], [-R2, R2], [-C8, S8],
  [-1, 0], [-C8, -S8], [-R2, -R2], [-S8, -C8], [0, -1], [S8, -C8], [R2, -R2], [C8, -S8],
]

// ------------------------------------------------------------------------------------------
// The air and the perches
// ------------------------------------------------------------------------------------------

function surface(world: FlightWorld, x: number, z: number): number {
  const g = world.ground(x, z)
  const w = world.water ? world.water(x, z) : -Infinity
  return w > g ? w : g
}

interface Scored extends Perch { score: number }

/** The best of `list`, `apart` from each other and from those already in `out`, until there are `count`. */
function pick<T extends Scored>(list: T[], count: number, apart: number, out: T[] = []): T[] {
  // Highest score first; ties by position so the order never depends on the engine's sort.
  list.sort((a, b) => b.score - a.score || a.x - b.x || a.z - b.z)
  for (const c of list) {
    if (out.length >= count) break
    let ok = true
    for (const o of out) if ((o.x - c.x) ** 2 + (o.z - c.z) ** 2 < apart * apart) { ok = false; break }
    if (ok) out.push(c)
  }
  return out
}

/** A top, and how far it stands over the ground forty metres round it. */
export interface Top extends Scored { over: number }

/** Room for a pair side by side, metres: within it nothing stands higher than a sitting bird's feet, or much lower. */
export const SEAT = 2.4
/** Spacing of the points a top is looked for on, metres. */
const TOPS = 12

/** Whether the top `c` can be sat on: dry, not a needle, under no wall, and with no trunk, boulder or crag over it. */
function sittable(world: FlightWorld, c: Scored): boolean {
  if (world.water && world.water(c.x, c.z) >= c.y - 1.5) return false
  for (const [ax, az] of RING) {
    const h = world.ground(c.x + ax * SEAT, c.z + az * SEAT)
    if (h > c.y + .05 || h < c.y - SEAT) return false
  }
  // No wall over it either. A knoll at the foot of a cliff is a top, but the spiral home round it was lifted over the
  // cliff and left an eagle 250 m over its seat a second before it sat (#863). Nothing within the spiral stands above
  // the line a landing glides down on.
  for (let r = 12; r <= 60; r += 12) for (let k = 0; k < 16; k += 2) {
    if (world.ground(c.x + RING[k][0] * r, c.z + RING[k][1] * r) > c.y + 4 + r * .42) return false
  }
  const bare = world.bare ?? world.clear
  return !bare || bare.call(world, c.x, c.z, SEAT + 1)
}

/** Walk (x, z) uphill to the top it stands below, to a third of a metre. */
function climb(world: FlightWorld, x: number, z: number, y: number, stride: number): [number, number, number] {
  for (; stride > .3; stride *= .5) for (let k = 0; k < 4; k++) {
    let bx = x, bz = z, by = y
    for (const [ax, az] of RING) {
      const h = world.ground(x + ax * stride, z + az * stride)
      if (h > by) { bx = x + ax * stride; bz = z + az * stride; by = h }
    }
    if (by === y) break
    x = bx; z = bz; y = by
  }
  return [x, z, y]
}

/**
 * The tops a bird could sit on: every point of a fine grid with nothing higher beside it, walked up to the top itself.
 * A bird put down on the survey's own points, tens of metres apart, sat wherever they fell: against a hillside with the
 * rock through its tail, or in the long grass (#863).
 *
 * The survey's points are walked up too. On a valley of long ridges few points of the fine grid stand above all eight
 * neighbours, and with the crags ruled out there were none left: the birds went back to the survey's points (#863).
 */
function* tops(world: FlightWorld, home: FlightHome, step: number): Generator<void, Top[]> {
  const n = Math.floor(home.range / TOPS), w = n * 2 + 1, high = new Float64Array(w * w), out: Top[] = []
  for (let i = 0; i < w; i++) {
    if (i % 8 === 0) yield
    for (let j = 0; j < w; j++) high[i * w + j] = world.ground(home.x + (i - n) * TOPS, home.z + (j - n) * TOPS)
  }
  const add = (x: number, z: number, y: number, key: number, stride: number): void => {
    ;[x, z, y] = climb(world, x, z, y, stride)
    let round = 0
    for (let k = 0; k < 16; k += 2) round += world.ground(x + RING[k][0] * 40, z + RING[k][1] * 40)
    const over = y - round / 8
    // Any top that stands thirty metres clear is a fine lookout. Beyond that they are taken as they come, not highest
    // first: a bird on every needle of the skyline is a bird nobody meets.
    const jitter = hash(world.seed ^ 0x3b7d, key) / 4294967296
    out.push({ x, z, y, score: Math.min(30, over) + jitter * 10, over })
  }
  for (let i = 1; i < w - 1; i++) for (let j = 1; j < w - 1; j++) {
    const g = high[i * w + j]
    if ((i - n) ** 2 + (j - n) ** 2 > n * n) continue
    if (high[(i - 1) * w + j] > g || high[(i + 1) * w + j] > g || high[i * w + j - 1] > g || high[i * w + j + 1] > g) continue
    if (high[(i - 1) * w + j - 1] > g || high[(i + 1) * w + j - 1] > g || high[(i - 1) * w + j + 1] > g || high[(i + 1) * w + j + 1] > g) continue
    if (out.length % 8 === 0) yield
    add(home.x + (i - n) * TOPS, home.z + (j - n) * TOPS, g, (i + 512) * 1024 + j + 512, TOPS / 2)
  }
  const m = Math.floor(home.range / step)
  for (let i = -m; i <= m; i++) for (let j = -m; j <= m; j++) {
    if (i * i + j * j > m * m) continue
    const x = home.x + i * step, z = home.z + j * step
    if (out.length % 8 === 0) yield
    add(x, z, world.ground(x, z), 0x100000 + (i + 512) * 1024 + j + 512, step / 2)
  }
  return out
}

/**
 * Thermals stand over the boldest relief (cliffs and sun-warmed slopes throw the strongest lift);
 * perches are tops that stand clear of what is round them.
 */
export function* surveyAirSteps(world: FlightWorld, home: FlightHome,
  lookouts?: (candidates: readonly Top[], directions: typeof RING, spacing: number) => Generator<void, Top[]>,
): Generator<void, { thermals: Thermal[]; perches: Perch[] }> {
  const step = Math.max(24, home.range / 9)
  const lift: Scored[] = [], seats: Scored[] = []
  const n = Math.floor(home.range / step)
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    if (i * i + j * j > n * n) continue
    if (lift.length % 16 === 0) yield
    const x = home.x + i * step, z = home.z + j * step
    const g = world.ground(x, z)
    let lo = g, hi = g, sum = 0
    for (let k = 0; k < 16; k += 2) {
      const h = world.ground(x + RING[k][0] * step * 1.5, z + RING[k][1] * step * 1.5)
      if (h < lo) lo = h
      if (h > hi) hi = h
      sum += h
    }
    const jitter = hash(world.seed ^ 0x51a9, (i + 512) * 1024 + j + 512) / 4294967296
    lift.push({ x, z, score: hi - lo + jitter * 4, y: hi })
    const dry = !world.water || world.water(x, z) < g - 1.5
    // A seat stands above what is round it, and no trunk or boulder crowds it.
    if (dry && (world.clear ? world.clear(x, z, 9) : true)) seats.push({ x, z, score: g - sum / 8 + jitter, y: g })
  }
  const thermals = pick(lift, 6, Math.max(110, home.range * .38)).map((c, i) => {
    const floor = c.y + world.canopy + 12
    return { x: c.x, z: c.z, radius: 1, floor, ceiling: floor + 110 + (hash(world.seed ^ 0x7e41, i) % 90) }
  })
  const apart = Math.max(60, home.range * .22)
  const surveyed = yield* tops(world, home, step)
  const all: Top[] = [], low: Top[] = []
  for (const [i, c] of surveyed.entries()) {
    if (i % 8 === 0) yield
    if (sittable(world, c)) (c.over >= .8 ? all : low).push(c)
  }
  yield
  // A swell in a meadow is a poor lookout, so tops that stand clear come first.
  const bold = all.filter(c => c.over >= 3), open = world.grassy ? bold.filter(c => !world.grassy!(c.x, c.z)) : bold
  // Bare rock and snow first, spread over the valley, then closer together, then the rest.
  // Several walks can reach the same summit. Check its sightline only once.
  const found: Scored[] = lookouts ? yield* lookouts(pick([...all, ...low], surveyed.length, 2), RING, apart * .25) : []
  for (const [list, near] of [[open, 1], [open, .5], [bold, 1], [bold, .5], [all, .5], [all, .25]] as const) pick([...list], 8, apart * near, found)
  // Scarce summits need lower lookouts. Keep every good seat and check
  // the slope, overhang and landing spiral of each substitute too.
  if (found.length < 8) {
    pick(low, 8, apart * .25, found)
    if (found.length < 8) {
      const spare: Scored[] = []
      for (const [i, c] of seats.entries()) {
        if (i % 8 === 0) yield
        if (sittable(world, c)) spare.push(c)
      }
      pick(spare, 8, apart * .25, found)
    }
  }
  const perches = found.map(({ x, y, z, watch }) => watch ? { x, y, z, watch } : { x, y, z })
  return { thermals, perches }
}

// ------------------------------------------------------------------------------------------
// Laying out a circuit
// ------------------------------------------------------------------------------------------

class Circuit {
  readonly knots: Knot[] = []
  readonly used: Perch[] = []
  x = 0; y = 0; z = 0; t = 0
  fx = 1; fz = 0

  constructor(private readonly world: FlightWorld) {}

  private push(mode: FlightMode, still: boolean) {
    this.knots.push({ x: this.x, y: this.y, z: this.z, t: this.t, mode, still, fx: this.fx, fz: this.fz })
  }

  /** A soar with no landing. Keep the loop at one height above the thermal. */
  soar(air: Thermal, spec: FlightSpec) {
    const step = 6.2831853 * spec.circle / (RING.length * spec.speed)
    for (let i = 0; i <= RING.length; i++) {
      const [dx, dz] = RING[i % RING.length]
      this.t = i * step
      this.x = air.x + dx * spec.circle
      this.z = air.z + dz * spec.circle
      this.y = air.ceiling
      this.face(-dz, dx)
      this.push(MODE_SOAR, false)
    }
  }

  private face(dx: number, dz: number) {
    const d = Math.sqrt(dx * dx + dz * dz)
    if (d > 1e-6) { this.fx = dx / d; this.fz = dz / d }
  }

  /** Begin, or come to rest, on a perch, and sit there for `seconds`. */
  sit(perch: Perch, seconds: number) {
    if (!this.used.includes(perch)) this.used.push(perch)
    this.x = perch.x; this.y = perch.y; this.z = perch.z
    if (perch.watch) this.face(perch.watch.fx, perch.watch.fz)
    this.push(MODE_PERCH, true)
    this.t += seconds
    this.push(MODE_PERCH, true)
  }

  /** Fly in a line to a point at `speed`, with a knot every sixty metres or so. */
  to(x: number, y: number, z: number, speed: number, mode: FlightMode) {
    // A hop too short to fly would put two knots almost on top of each other and kink the curve.
    if (Math.sqrt((x - this.x) ** 2 + (y - this.y) ** 2 + (z - this.z) ** 2) < 10) return
    this.comeRound(x, z, speed, mode === MODE_STOOP ? MODE_GLIDE : mode)
    const dx = x - this.x, dy = y - this.y, dz = z - this.z
    const d = Math.sqrt(dx * dx + dy * dy + dz * dz)
    if (d < 10) return
    this.face(dx, dz)
    const parts = Math.max(1, Math.ceil(d / 60))
    const x0 = this.x, y0 = this.y, z0 = this.z
    for (let i = 1; i <= parts; i++) {
      const s = i / parts
      this.x = x0 + dx * s; this.y = y0 + dy * s; this.z = z0 + dz * s
      this.t += d / parts / speed
      this.push(mode, false)
    }
  }

  /**
   * A bird with speed cannot turn on the spot. When the next point lies abeam or behind, fly
   * quarter turns toward it first, at a radius its speed can hold, and report that it did.
   */
  private comeRound(x: number, z: number, speed: number, mode: FlightMode): void {
    const last = this.knots[this.knots.length - 1]
    if (!last || last.still) return
    for (let n = 0; n < 2; n++) {
      const dx = x - this.x, dz = z - this.z
      const d = Math.sqrt(dx * dx + dz * dz)
      if (d < 1 || (dx * this.fx + dz * this.fz) / d > .2) break
      const r = Math.max(14, speed * 1.1)
      const side = this.fx * dz - this.fz * dx >= 0 ? 1 : -1
      const nx = -this.fz * side, nz = this.fx * side
      this.x += (this.fx + nx) * r; this.z += (this.fz + nz) * r
      this.t += 1.5708 * r / speed
      this.fx = nx; this.fz = nz
      this.push(mode, false)
    }
  }

  /** Hang in one place for `seconds` (a hawk kiting into the wind). */
  hold(seconds: number, mode: FlightMode) {
    const last = this.knots[this.knots.length - 1]
    if (last && !last.still) { last.still = true; last.mode = mode }
    else this.push(mode, true)
    this.t += seconds
    this.push(mode, true)
  }

  /**
   * Circle a thermal for a number of eighth-turns, climbing to its ceiling. With `around`, the ring is
   * always the one round the thermal's own centre, even for a bird already near it: a spiral home must
   * end where a landing can be flown from (see descend).
   */
  circle(thermal: Thermal, radius: number, eighths: number, speed: number, climb: number, turn: 1 | -1, mode: FlightMode = MODE_SOAR, leaveAt = -1, around = false) {
    // Join the circle where the bird's line to it is a tangent, so it slides into the turn
    // instead of meeting it square: a quarter turn back from the point straight ahead of it.
    const cx = thermal.x - this.x, cz = thermal.z - this.z
    const cd = Math.sqrt(cx * cx + cz * cz) || 1
    const ex = cz / cd * turn, ez = -cx / cd * turn
    let best = 0, bd = -Infinity
    for (let k = 0; k < 16; k += 2) {
      const d = RING[k][0] * ex + RING[k][1] * ez
      if (d > bd) { bd = d; best = k }
    }
    const dt = 6.2831853 * radius / 8 / speed
    const last = this.knots[this.knots.length - 1]
    let tx = thermal.x, tz = thermal.z
    if (!around && cd < radius * 2 && last && !last.still) {
      // Already inside the lift or on its edge: there is no tangent to fly in on, and turning back to
      // find one is a zigzag. The bird starts circling where it is, on the ring that passes through it
      // in the direction it is already going. Lift is wide; the ring moves less than its own width.
      bd = -Infinity
      for (let j = 0; j < 16; j += 2) {
        const q = (j + turn * 4 + 16) % 16, d = RING[q][0] * this.fx + RING[q][1] * this.fz
        if (d > bd) { bd = d; best = j }
      }
      tx = this.x - RING[best][0] * radius; tz = this.z - RING[best][1] * radius
    } else this.to(tx + RING[best][0] * radius, Math.max(this.y, thermal.floor), tz + RING[best][1] * radius, speed, mode === MODE_SOAR ? MODE_FLAP : mode)
    let k = best
    // Asked to leave at a named point of the ring, keep turning (less than one more turn) until there.
    let extra = 0
    if (leaveAt >= 0) while ((best + turn * 2 * (eighths + extra) + 1600) % 16 !== leaveAt && extra < 8) extra++
    eighths += extra
    for (let i = 0; i < eighths; i++) {
      k = (k + turn * 2 + 16) % 16
      const nx = tx + RING[k][0] * radius, nz = tz + RING[k][1] * radius
      this.face(nx - this.x, nz - this.z)
      this.x = nx; this.z = nz
      if (climb < 0) this.y = Math.max(thermal.floor, this.y + climb * dt)
      else if (this.y < thermal.ceiling) this.y = Math.min(thermal.ceiling, this.y + climb * dt)
      this.t += dt
      this.push(mode, false)
    }
  }

  /** Glide toward a point, losing a metre for every `ratio` flown, never below `floor`. */
  glide(x: number, z: number, floor: number, speed: number, ratio: number, mode: FlightMode = MODE_GLIDE) {
    const d = Math.sqrt((x - this.x) ** 2 + (z - this.z) ** 2)
    this.to(x, Math.max(floor, this.y - d / ratio), z, speed, mode)
  }

  /** Come down onto a perch from the air: a flapping approach from a little above and behind. */
  land(perch: Perch, speed: number) {
    const dx = perch.x - this.x, dz = perch.z - this.z
    const d = Math.sqrt(dx * dx + dz * dz) || 1
    const back = Math.min(45, d * .5)
    this.to(perch.x - dx / d * back, perch.y + 4 + back * .42, perch.z - dz / d * back, speed, MODE_GLIDE)
    this.to(perch.x - dx / d * 5, perch.y + 1.6, perch.z - dz / d * 5, speed * .55, MODE_FLAP)
    this.t += 1.4
    if (!this.used.includes(perch)) this.used.push(perch)
    this.x = perch.x; this.y = perch.y; this.z = perch.z
  }

  /**
   * Come home from wherever the circuit left the bird: glide to within sight of the perch, wind
   * down round it in a spiral until the height is one a landing can use, then land. Without the
   * spiral a bird that ends its flight high over its perch has nowhere to go but straight down.
   * The spiral is round the perch itself. A raven that began it close to its seat (seed 61, #863)
   * was put on a ring through where it was, came off that ring 16 m from the seat at its full
   * height, and dropped 30 m onto it in a second and a half, turning as it fell.
   */
  descend(perch: Perch, canopy: number, speed: number, ratio: number) {
    const floor = perch.y + canopy + 8
    const dx = perch.x - this.x, dz = perch.z - this.z
    const d = Math.sqrt(dx * dx + dz * dz)
    if (d > 220) {
      const k = (d - 120) / d
      this.glide(this.x + dx * k, this.z + dz * k, floor, speed * 1.1, ratio)
    }
    const radius = 48, sink = speed * .45
    const dt = 6.2831853 * radius / 8 / speed
    const high = Math.max(this.y, floor) - floor
    const eighths = Math.max(2, Math.min(48, Math.ceil(high / (sink * dt))))
    this.circle({ x: perch.x, z: perch.z, radius: 1, floor, ceiling: floor }, radius, eighths, speed, -sink, 1, MODE_GLIDE, lowSide(this.world, perch), true)
    this.land(perch, speed)
  }

  /** Leave a perch: drop off it and flap up and away along (dx, dz). */
  launch(dx: number, dz: number, speed: number, climb: FlightMode) {
    const d = Math.sqrt(dx * dx + dz * dz) || 1
    this.to(this.x + dx / d * 14, this.y + 4, this.z + dz / d * 14, speed * .5, MODE_FLAP)
    this.to(this.x + dx / d * 46, this.y + 27, this.z + dz / d * 46, speed * .8, climb)
  }

  ground(x: number, z: number) { return surface(this.world, x, z) }
}

/** The ring direction with the lowest ground a short flight out from a perch. */
function lowSide(world: FlightWorld, perch: Perch): number {
  let best = 0, low = Infinity
  for (let k = 0; k < 16; k += 2) {
    const [dx, dz] = RING[k]
    // The first metres count double so the bird need not climb off its seat.
    const g = surface(world, perch.x + dx * 14, perch.z + dz * 14) * 2
      + surface(world, perch.x + dx * 48, perch.z + dz * 48)
      + surface(world, perch.x + dx * 110, perch.z + dz * 110)
    if (g < low) { low = g; best = k }
  }
  return best
}

/** The final glide and the first downstroke share the same downhill corridor.
 * Try the incoming mate's side first, then the other side of the ridge. */
export function mateSeats(world: FlightWorld, perch: Perch, room: number) {
  const [dx, dz] = RING[lowSide(world, perch)]
  return [room, -room].map(side => ({ x: perch.x + dz * side, z: perch.z - dx * side }))
}

function nearestFirst<T extends { x: number; z: number }>(list: readonly T[], x: number, z: number): T[] {
  return [...list].sort((a, b) => ((a.x - x) ** 2 + (a.z - z) ** 2) - ((b.x - x) ** 2 + (b.z - z) ** 2) || a.x - b.x || a.z - b.z)
}

function layOut(world: FlightWorld, spec: FlightSpec, thermals: Thermal[], perches: readonly Perch[], home: FlightHome, salt: number): Circuit {
  const random = stream(hash(world.seed ^ 0x5ca1e, salt))
  const c = new Circuit(world)
  const int = (lo: number, hi: number) => lo + Math.floor(random() * (hi - lo + 1))
  const turn = (): 1 | -1 => (random() < .5 ? 1 : -1)
  // A direction roughly onward from the way the bird is already heading, never back on itself.
  const onward = (): number => {
    for (let tries = 0; tries < 24; tries++) {
      const k = int(0, 15)
      if (RING[k][0] * c.fx + RING[k][1] * c.fz > .35) return k
    }
    return 0
  }
  // Each bird favours its own perches and thermals: start somewhere of its own in the lists.
  const seats = perches.length ? perches : [{ x: home.x, y: world.ground(home.x, home.z), z: home.z }]
  const first = seats[int(0, seats.length - 1)]
  const second = seats.length > 1 ? nearestFirst(seats.filter(p => p !== first), first.x, first.z)[int(0, Math.min(2, seats.length - 2))] : first
  const air = thermals.length ? thermals : [{ x: home.x, z: home.z, radius: 1, floor: world.ground(home.x, home.z) + world.canopy + 12, ceiling: world.ground(home.x, home.z) + world.canopy + 140 }]
  const order = nearestFirst(air, first.x, first.z)
  const v = spec.speed

  const leg = (from: Perch, to: Perch, lifts: Thermal[]) => {
    c.sit(from, 18 + random() * 40)
    const a = lifts[0]
    // Off the downhill side, as a bird does: the climb toward the lift comes after.
    const off = lowSide(world, from)
    // A watcher at the perch can still see the first roll on the climb.
    c.launch(RING[off][0], RING[off][1], v, spec.style === 'raven' ? MODE_ROLL : MODE_FLAP)
    if (spec.style === 'eagle') {
      // Up one thermal, glide to the next, up again, then the sky-dance: a row of long swoops.
      for (let i = 0; i < Math.min(2, lifts.length); i++) {
        if (i) c.glide(lifts[i].x, lifts[i].z, lifts[i].floor, v * 1.25, spec.glide)
        c.circle(lifts[i], spec.circle + i * 8, int(20, 34), v, spec.climb, turn())
      }
      const dx = to.x - c.x, dz = to.z - c.z, d = Math.sqrt(dx * dx + dz * dz) || 1
      // With the perch almost underfoot there is no room for the dance: go straight to the spiral home.
      const swoops = d > 150 ? Math.max(2, Math.min(5, Math.floor(d / 70))) : 0
      for (let i = 1; i <= swoops; i++) {
        const s = i / (swoops + 1), low = i % 2 === 1
        const gy = c.ground(c.x + dx * s * .9, c.z + dz * s * .9) + world.canopy + 26
        c.to(c.x + dx / (swoops + 1) * .9, Math.max(gy, c.y + (low ? -26 : 20)), c.z + dz / (swoops + 1) * .9, low ? v * 1.7 : v * .9, low ? MODE_STOOP : MODE_GLIDE)
      }
    } else if (spec.style === 'hawk') {
      // Low over the open ground, stopping to hang on the wind, with one thermal between.
      for (let i = 0; i < 3; i++) {
        const s = (i + 1) / 4, jx = (random() - .5) * 90, jz = (random() - .5) * 90
        const x = from.x + (to.x - from.x) * s + (home.x - from.x) * .3 + jx, z = from.z + (to.z - from.z) * s + (home.z - from.z) * .3 + jz
        c.to(x, c.ground(x, z) + world.canopy + 10 + random() * 14, z, v, i ? MODE_GLIDE : MODE_FLAP)
        c.hold(9 + random() * 11, MODE_KITE)
        if (i === 1) c.circle(a, spec.circle, int(10, 18), v, spec.climb, turn())
      }
    } else if (spec.style === 'falcon') {
      // High, then down through empty air as fast as it can go, and up again on the speed.
      c.circle(a, spec.circle, int(22, 30), v, spec.climb, turn())
      for (let i = 0; i < 2; i++) {
        const k = onward(), run = 130 + random() * 70
        const x = c.x + RING[k][0] * run, z = c.z + RING[k][1] * run
        // The air must be empty under the dive and ahead of it, where the bird pulls out: a ridge beyond the bottom
        // would have the clearance pass haul the pull-out up into a wall.
        const bottom = Math.max(c.ground(x, z), c.ground((c.x + x) / 2, (c.z + z) / 2), c.ground(x + RING[k][0] * 45, z + RING[k][1] * 45), c.ground(x + RING[k][0] * 90, z + RING[k][1] * 90), c.ground(x + RING[k][0] * 140, z + RING[k][1] * 140) - 40) + world.canopy + 22
        if (c.y - bottom > 50) {
          c.to(x, bottom, z, v * 3.2, MODE_STOOP)
          c.to(x + RING[k][0] * 90, bottom + (c.y - bottom) * .1 + 55, z + RING[k][1] * 90, v * 1.9, MODE_GLIDE)
        }
        const next = lifts[(i + 1) % lifts.length]
        c.glide(next.x, next.z, next.floor, v * 1.3, spec.glide)
        c.circle(next, spec.circle, int(14, 20), v, spec.climb, turn())
      }
    } else {
      // The first roll moved to the climb. Glide through its old stretch
      // and keep the second roll on the way to the next perch.
      for (let i = 0; i < 2; i++) {
        const s = (i + 1) / 3, jx = (random() - .5) * 70, jz = (random() - .5) * 70
        const x = from.x + (to.x - from.x) * s + jx, z = from.z + (to.z - from.z) * s + jz
        c.to(x, c.ground(x, z) + world.canopy + 8 + random() * 10, z, v, MODE_FLAP)
        const k = onward()
        c.to(c.x + RING[k][0] * 26, c.y + 1, c.z + RING[k][1] * 26, v * 1.15, i ? MODE_ROLL : MODE_GLIDE)
        c.to(c.x + RING[k][0] * 30, c.y + 3, c.z + RING[k][1] * 30, v, MODE_GLIDE)
      }
    }
    c.descend(to, world.canopy, v, spec.glide)
  }

  leg(first, second, order)
  leg(second, first, nearestFirst(air, second.x, second.z).reverse())
  // Close the loop: at rest on the first perch again.
  c.knots.push({ ...c.knots[0], t: c.t })
  return c
}

// ------------------------------------------------------------------------------------------
// The curve through the knots, and keeping it clear of the ground
// ------------------------------------------------------------------------------------------

export interface FlightSample { x: number; y: number; z: number; vx: number; vy: number; vz: number; ax: number; ay: number; az: number }

const AXES = ['x', 'y', 'z'] as const

/** Velocity through knot `i`: none at rest, otherwise the chord across its neighbours. */
function tangent(knots: readonly Knot[], i: number, axis: 'x' | 'y' | 'z'): number {
  const k = knots[i]
  if (k.still) return 0
  if (i === 0 || i === knots.length - 1) {
    const a = knots[knots.length - 2], b = knots[1]
    return (b[axis] - a[axis]) / (knots[knots.length - 1].t - a.t + b.t)
  }
  const a = knots[i - 1], b = knots[i + 1]
  const m = (b[axis] - a[axis]) / (b.t - a.t)
  if (axis !== 'y') return m
  // Height never overshoots a knot: a climb-out that dipped under its perch first, or a landing
  // that ballooned over it, is what a free tangent gives beside a knot at rest. Sideways the
  // free tangent stays, because that is what makes a circle round.
  const before = k.t - a.t, after = b.t - k.t
  if (before <= 0 || after <= 0) return 0
  const d0 = (k.y - a.y) / before, d1 = (b.y - k.y) / after
  if (d0 * d1 <= 0) return 0
  const most = 3 * Math.min(Math.abs(d0), Math.abs(d1))
  return m > most ? most : m < -most ? -most : m
}

/** Place, velocity and acceleration on segment `i` (knot i to i + 1) at time `t` within it. */
export function sampleSegment(knots: readonly Knot[], i: number, t: number, out: FlightSample): FlightSample {
  const a = knots[i], b = knots[i + 1]
  const h = b.t - a.t
  const s = h > 0 ? Math.min(1, Math.max(0, (t - a.t) / h)) : 0
  const s2 = s * s, s3 = s2 * s
  const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2
  const d00 = 6 * s2 - 6 * s, d10 = 3 * s2 - 4 * s + 1, d01 = -d00, d11 = 3 * s2 - 2 * s
  const e00 = 12 * s - 6, e10 = 6 * s - 4, e01 = -e00, e11 = 6 * s - 2
  const o = out as unknown as Record<string, number>
  for (const axis of AXES) {
    const p0 = a[axis], p1 = b[axis], m0 = tangent(knots, i, axis) * h, m1 = tangent(knots, i + 1, axis) * h
    o[axis] = h00 * p0 + h10 * m0 + h01 * p1 + h11 * m1
    o['v' + axis] = h > 0 ? (d00 * p0 + d10 * m0 + d01 * p1 + d11 * m1) / h : 0
    o['a' + axis] = h > 0 ? (e00 * p0 + e10 * m0 + e01 * p1 + e11 * m1) / (h * h) : 0
  }
  return out
}

/** The planner only needs positions. Compute both end tangents just
 * once for the entire stretch, and keep the same cubic as sampleSegment. */
function stretch(knots: readonly Knot[], i: number, out: FlightSample) {
  const a = knots[i], b = knots[i + 1], h = b.t - a.t
  const x0 = tangent(knots, i, 'x') * h, x1 = tangent(knots, i + 1, 'x') * h
  const y0 = tangent(knots, i, 'y') * h, y1 = tangent(knots, i + 1, 'y') * h
  const z0 = tangent(knots, i, 'z') * h, z1 = tangent(knots, i + 1, 'z') * h
  return (j: number, n: number) => {
    const t = a.t + h * j / n
    const s = h > 0 ? Math.min(1, Math.max(0, (t - a.t) / h)) : 0
    const s2 = s * s, s3 = s2 * s
    const h00 = 2 * s3 - 3 * s2 + 1, h10 = s3 - 2 * s2 + s, h01 = -2 * s3 + 3 * s2, h11 = s3 - s2
    out.x = h00 * a.x + h10 * x0 + h01 * b.x + h11 * x1
    out.y = h00 * a.y + h10 * y0 + h01 * b.y + h11 * y1
    out.z = h00 * a.z + h10 * z0 + h01 * b.z + h11 * z1
    return out
  }
}

/** Clear air a bird must have under it at (x, z): the cruise clearance, tapering to nothing at its perches. */
export function requiredClearance(canopy: number, perches: readonly Perch[], x: number, z: number): number {
  let near = Infinity
  for (const p of perches) {
    const d = (p.x - x) ** 2 + (p.z - z) ** 2
    if (d < near) near = d
  }
  const s = Math.min(1, Math.sqrt(near) / PERCH_TAPER)
  return canopy * s * s * (3 - 2 * s)
}

/**
 * Raise knots until the curve between them has the clear air it needs. Perches never move.
 *
 * With `spacing`, each stretch is looked at once every `spacing` metres along the way, and what
 * lies between two looks is allowed for. Sixteen looks a stretch, three or four metres apart, let a
 * peregrine on seed 109 and a hawk on seed 137 pass two or three metres under their clearance over
 * ground that rose six metres for every metre across between two of them (#863). Closer looks
 * alone shrink that gap but never close it, so the air between two looks is taken as low as it
 * could be if it changed no faster than it does at the looks either side: on an even slope that
 * costs nothing, beside a spike or a cliff edge it asks for a few metres more.
 */
function* clearGround(world: FlightWorld, c: Circuit, passes: number, spacing = 0): Generator<void> {
  const scratch = {} as FlightSample
  const fixed = (k: Knot) => k.mode === MODE_PERCH
  // Per look: clear air over what is needed (negative when short), NaN at a bird on its perch; and what was needed.
  const air = new Float64Array(MAX_LOOKS + 1), room = new Float64Array(MAX_LOOKS + 1)
  const previous = new Float64Array(c.knots.length)
  // Count samples, not seconds. A long dive can need sixteen times as many
  // as a short hop. Keep the order of the raises identical on every device.
  let samples = 0
  for (let pass = 0; pass < passes; pass++) {
    let moved = false
    const raise = new Float64Array(c.knots.length)
    for (let i = 0; i < c.knots.length - 1; i++) {
      const a = c.knots[i], b = c.knots[i + 1]
      // A raise only changes the segments whose endpoints or tangents
      // use that height. Always check the two ends of a wrapping circuit.
      if (pass && i > 0 && i + 2 < c.knots.length &&
          previous[i - 1] === c.knots[i - 1].y && previous[i] === a.y &&
          previous[i + 1] === b.y && previous[i + 2] === c.knots[i + 2].y) continue
      const point = stretch(c.knots, i, scratch)
      let short = 0, where = .5, n = 16
      if (spacing > 0) {
        // The way across, measured on the curve's sixteen points: a circling stretch is longer than its chord.
        let len = 0, px = a.x, pz = a.z
        for (let j = 1; j <= 16; j++) {
          const p = point(j, 16)
          len += Math.sqrt((p.x - px) ** 2 + (p.z - pz) ** 2)
          px = p.x; pz = p.z
        }
        n = Math.max(16, Math.min(MAX_LOOKS, Math.ceil(len / spacing)))
      }
      if (samples + n + 1 > 256) { yield; samples = 0 }
      samples += n + 1
      for (let j = 0; j <= n; j++) {
        // A bird on its perch is where it should be: no raise of its neighbour can clear that sample.
        if ((j === 0 && fixed(a)) || (j === n && fixed(b))) { air[j] = NaN; continue }
        const p = point(j, n)
        // The margin fades out with the clearance: a bird sitting on its perch has none and wants none.
        // A fixed margin there read as a shortfall no raise could cure, and lifted the next knot every pass.
        const need = requiredClearance(world.canopy, c.used, p.x, p.z)
        air[j] = p.y - surface(world, p.x, p.z) - need - Math.min(.6, need)
        room[j] = need
        if (-air[j] > short) { short = -air[j]; where = j / n }
      }
      if (spacing > 0) for (let j = 0; j < n; j++) {
        const h0 = air[j], h1 = air[j + 1]
        if (h0 !== h0 || h1 !== h1) continue
        // The fastest the clear air changes from one look to the next, here and either side.
        let rate = Math.abs(h1 - h0)
        if (j > 0 && air[j - 1] === air[j - 1]) rate = Math.max(rate, Math.abs(h0 - air[j - 1]))
        if (j + 1 < n && air[j + 2] === air[j + 2]) rate = Math.max(rate, Math.abs(air[j + 2] - h1))
        // Changing no faster than that, the air between the two looks can fall to (h0 + h1 - rate) / 2.
        // Never more than the clearance itself is asked for what the looks did not see: by a perch, nothing.
        const unseen = Math.min((rate - Math.abs(h1 - h0)) / 2, room[j], room[j + 1])
        const d = unseen - Math.min(h0, h1)
        if (d > short) { short = d; where = (j + .5) / n }
      }
      if (short <= 0) continue
      // The end nearer the shortfall carries it; the far end only when the near one cannot move.
      const nearA = where < .34 || fixed(b), nearB = where > .66 || fixed(a)
      if (!fixed(a) && !(nearB && !nearA) && short + 1 > raise[i]) raise[i] = short + 1
      if (!fixed(b) && !(nearA && !nearB) && short + 1 > raise[i + 1]) raise[i + 1] = short + 1
    }
    for (let i = 0; i < raise.length; i++) {
      previous[i] = c.knots[i].y
      if (raise[i] > 0) { c.knots[i].y += raise[i]; moved = true }
    }
    level(c)
    if (!moved) break
  }
}

/** A hover is two knots in one place: keep them at one height. */
function level(c: Circuit): void {
  for (let i = 0; i < c.knots.length - 1; i++) {
    const a = c.knots[i], b = c.knots[i + 1]
    if (a.still && b.still && a.mode !== MODE_PERCH && b.mode !== MODE_PERCH && a.x === b.x && a.z === b.z) a.y = b.y = Math.max(a.y, b.y)
  }
}

/**
 * No stretch climbs or falls more steeply than a bird can fly it: where one does, the lower knot
 * comes up. Only ever raising keeps what clearGround won. A stoop may be steeper than a glide.
 */
function easeSlopes(c: Circuit): void {
  const fixed = (k: Knot) => k.mode === MODE_PERCH
  for (let pass = 0; pass < 12; pass++) {
    let moved = false
    const ease = (i: number) => {
      const a = c.knots[i], b = c.knots[i + 1]
      const run = Math.sqrt((b.x - a.x) ** 2 + (b.z - a.z) ** 2)
      if (run < 1e-6) return
      const most = run * (b.mode === MODE_STOOP ? 2.4 : 1) + 8
      if (a.y - b.y > most && !fixed(b)) { b.y = a.y - most; moved = true }
      else if (b.y - a.y > most && !fixed(a)) { a.y = b.y - most; moved = true }
    }
    for (let i = 0; i < c.knots.length - 1; i++) ease(i)
    for (let i = c.knots.length - 2; i >= 0; i--) ease(i)
    level(c)
    if (!moved) break
  }
}

/**
 * The coarse look does the heavy lifting; the last look, every two metres along the way, finds what
 * fell between its points. It keeps going until nothing moves, up to 24 passes: it finds more to
 * raise than the coarse look left, and each knot it raises reshapes its neighbours' curves.
 */
function* lift(world: FlightWorld, c: Circuit): Generator<void> {
  yield* clearGround(world, c, 24)
  yield
  easeSlopes(c)
  yield* clearGround(world, c, 24, CHECK_SPACING)
  if (!c.used.length) {
    // Both ends of the airborne loop pass through the same point.
    const height = Math.max(...c.knots.map(k => k.y))
    for (const knot of c.knots) knot.y = height
  }
}

/** Metres along the way between the planner's last looks at the clear air under a bird. */
const CHECK_SPACING = 2
/** Most looks on one stretch: a stretch over half a kilometre is looked at less closely. */
const MAX_LOOKS = 256

/** A companion's circuit: the same knots, a little to one side, a little lower, a little later. */
function beside(world: FlightWorld, lead: Circuit, follows: NonNullable<FlightSpec['follows']>): Circuit {
  const c = new Circuit(world)
  const room = follows.wingRoom
  const lookout = lead.used.some(p => p.watch)
  const mates = room ? lead.used.map(p => p.watch?.mate ?? mateSeats(world, p, room)[0]) : []
  if (!lookout && !room) c.used.push(...lead.used)
  const n = lead.knots.length
  for (let i = 0; i < n; i++) {
    const k = lead.knots[i]
    // To the side of the way the lead is heading; on a perch, along the perch instead.
    let near = Infinity
    for (const p of lead.used) { const d = (p.x - k.x) ** 2 + (p.z - k.z) ** 2; if (d < near) near = d }
    const s = Math.min(1, Math.sqrt(near) / 120), open = s * s * (3 - 2 * s)
    const sign = follows.side < 0 ? -1 : 1, close = Math.min(1.1, Math.abs(follows.side))
    const seated = k.mode === MODE_PERCH
    const seat = seated && lookout ? follows.seat : undefined
    const side = seat?.side ?? (seated ? close : close + (Math.abs(follows.side) - close) * open) * sign
    const ahead = seat?.ahead ?? 0
    const mate = seated && room ? mates[lead.used.findIndex(p => p.x === k.x && p.z === k.z)] : undefined
    const x = mate?.x ?? k.x - k.fz * side + k.fx * ahead
    const z = mate?.z ?? k.z + k.fx * side + k.fz * ahead
    const y = seated ? world.ground(x, z) : k.y - follows.below * open
    c.knots.push({ ...k, x, y, z })
    if (seated && (lookout || mate) && !c.used.some(p => p.x === x && p.z === z)) c.used.push({ x, y, z })
  }
  return c
}

/** A world that knows its own lift or roosts names them here. */
interface Air {
  thermals?: readonly Thermal[]
  perches?: readonly Perch[]
  /** A species with an empty reservation stays aloft. */
  reserved?: Partial<Record<FlightStyle, Perch[]>>
}

export function planFlight(world: FlightWorld, home: FlightHome, specs: readonly FlightSpec[], air: Air = {}): FlightPlan {
  return drain(planFlightSteps(world, home, specs, air))
}

/** Plan the air and every bird's circuit for one home range. */
export function* planFlightSteps(
  world: FlightWorld, home: FlightHome, specs: readonly FlightSpec[], air: Air = {},
): Generator<void, FlightPlan> {
  const surveyed = air.thermals?.length && (air.perches?.length || air.reserved) ? undefined : yield* surveyAirSteps(world, home)
  const thermals = air.thermals?.length ? [...air.thermals] : surveyed!.thermals
  const perches = air.perches && (air.perches.length || air.reserved) ? [...air.perches] : surveyed!.perches
  const paths: FlightPath[] = []
  let lead: Circuit | undefined, leadPhase = 0, leadPath: FlightPath | undefined
  // Reserve a seat for each remaining lead before offering a second one.
  // Mates and the rest of the raven group take their lead's circuit.
  let leads = specs.filter((spec, i) => (!i || !spec.follows) && !air.reserved?.[spec.style]).length
  const reserved = new Set(Object.values(air.reserved ?? {}).flat())
  let free = perches.filter(p => !reserved.has(p))
  for (const [i, spec] of specs.entries()) {
    yield
    let c: Circuit, phase: number
    // A companion flies its lead's lifted curve and keeps its own clear air on it (pose.ts companionAt). Its own
    // knots give only its seats, its timing and its wings, and lifting never moves a seat, so they are not lifted:
    // that was two thirds of the planning for nothing a player could see.
    const companion = Boolean(spec.follows && lead)
    if (spec.follows && lead) {
      c = beside(world, lead, spec.follows)
      phase = leadPhase - spec.follows.behind
    } else {
      const places = air.reserved?.[spec.style]
      if (!free.length && !air.reserved) free = perches
      const available = places ?? (free.length > leads ? free : free.slice(0, 1))
      if (!places) leads--
      if (air.reserved && !available.length) {
        c = new Circuit(world)
        c.soar(thermals[i % thermals.length], spec)
      } else c = layOut(world, spec, thermals, available, home, i)
      const taken = c.used
      free = free.filter(p => !taken.includes(p))
      phase = (hash(world.seed ^ 0xf17, i) % 4096) / 4096 * c.t
      lead = c
      leadPhase = phase
    }
    if (!companion) {
      yield
      yield* lift(world, c)
    }
    const path: FlightPath = { knots: c.knots, period: c.knots[c.knots.length - 1].t, perches: c.used, phase }
    if (spec.follows && leadPath) {
      path.follow = { lead: leadPath, side: spec.follows.side, below: spec.follows.below, canopy: world.canopy, surface: (x, z) => surface(world, x, z) }
      if (spec.follows.seat && leadPath.perches.some(p => p.watch)) path.follow.seatYaw = spec.follows.seat.yaw
    } else leadPath = path
    paths.push(path)
  }
  return { thermals, perches, paths, canopy: world.canopy }
}
