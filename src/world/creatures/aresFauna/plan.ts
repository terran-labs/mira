/**
 * Ares residents (issue #863): where the Rust tumblers and Dust skimmers live and what their
 * day is, planned once from the world's seed and terrain.
 *
 * The site is shared. Each Tumbler follows its own closed route on the room clock.
 * Pairs meet for a game of tag. The skimmers draft behind the scout.
 *
 * Everything here is arithmetic on the seed and the ground (+ - * / and sqrt, integer hashing):
 * two players build the same plan to the last bit. Angles appear only in pose.ts.
 */

import { drain, type SliceStep } from '../../../core/sliced'

/** What the plan needs to know of a world. */
export interface AresWorld {
  seed: number
  ground(x: number, z: number): number
  /** Liquid surface height, or far below the ground where there is none. */
  liquid(x: number, z: number): number
  /** False within `radius` of a road, a pad, a base or anything else the animals keep off. */
  clear(x: number, z: number, radius: number): boolean
  /** The prevailing wind, a unit vector: the tumblers' longest roll runs before it. */
  windX: number
  windZ: number
}

export const TUMBLERS = 5
export const SKIMMERS = 3
/** A tumbler's rolling radius, metres (the model's). */
export const TUMBLER_RADIUS = .25

/** The timetable's fixed numbers, seconds and metres. */
export const ARES = {
  /** Curling up, and opening again. */
  furl: 1.1,
  // The original maximum steps on a tenth-second sample are 1 and 3 metres.
  // Hold them at other frame rates as well, including a vehicle detour.
  tumbleLimit: 10,
  flightLimit: 30,
  /** The fastest each may turn its body, radians a second. A tumbler's own turns at a stop peak near 3.4. */
  tumbleTurn: 6,
  flightTurn: 4,
  /** Mean speed of a roll and of the trot back up the dune, m/s. */
  rollSpeed: 4.6,
  trotSpeed: 1.7,
  look: 7.5,
  turn: 1.5,
  /** Site radius at full scale, and the rings the round and the dune are looked for inside. */
  site: 85,
  round: 44,
  dune: 38,
  duneRun: 26,
} as const

export const Activity = {
  Watch: 0, Forage: 1, Dig: 2, Climb: 3, Rim: 4, JoyRoll: 5,
  Chase: 6, Tag: 7, Lounge: 8, Nap: 9, Roam: 10, WindRoll: 11,
} as const
export type Activity = typeof Activity[keyof typeof Activity]

export interface Personality {
  curiosity: number
  boldness: number
  playfulness: number
  laziness: number
  social: number
}

export interface Leg {
  activity: Activity
  start: number
  duration: number
  ax: number; az: number
  bx: number; bz: number
  ex: number; ez: number
  /** Travel excludes turning, curling and unfolding. */
  travel: number
  turns: number
}

export interface Routine {
  personality: Personality
  legs: Leg[]
  period: number
  offset: number
  partner: number
}

/** The shared downwind crossing, including each individual's lane and departure. */
export interface Segment {
  kind: 'roll'
  start: number
  duration: number
  ex: number; ez: number
  ax: number[]; az: number[]
  bx: number[]; bz: number[]
  delay: number[]
  travel: number
}

export interface SkimmerPlan {
  /** Radius of its arcs round the tumblers, metres, and how far that breathes. */
  radius: number
  swell: number
  /** Radians per second round the arc, its starting angle, and its wave's own beat. */
  rate: number
  phase: number
  beat: number
  /** Its place in the dusk ring, and the unit heading that faces the middle. */
  ringX: number; ringZ: number
  inX: number; inZ: number
}

export interface AresPlan {
  seed: number
  site: { x: number; z: number; radius: number }
  /** 1 on open desert, smaller where only a smaller disc was free. */
  scale: number
  /** True when the round includes a dune face to roll down. */
  dune: boolean
  routines: Routine[]
  segments: Segment[]
  cycle: number
  skimmers: SkimmerPlan[]
}

// Sixteen compass directions, as literals so no trigonometry enters the plan.
const C = .9238795325112867, S = .3826834323650898, H = .7071067811865476
export const RING16: readonly (readonly [number, number])[] = [
  [1, 0], [C, S], [H, H], [S, C], [0, 1], [-S, C], [-H, H], [-C, S],
  [-1, 0], [-C, -S], [-H, -H], [-S, -C], [0, -1], [S, -C], [H, -H], [C, -S],
]

export function hash(a: number, b: number): number {
  let h = (Math.imul(a | 0, 0x9e3779b1) ^ Math.imul((b | 0) + 0x7f4a7c15, 0x85ebca6b)) >>> 0
  h = Math.imul(h ^ (h >>> 15), 0x2c1b3c6d) >>> 0
  h = Math.imul(h ^ (h >>> 12), 0x297a2d39) >>> 0
  return (h ^ (h >>> 15)) >>> 0
}
const unit = (a: number, b: number) => hash(a, b) / 4294967296

/**
 * A disc is a site when every point of an 8 m grid in it is clear, dry and not a cliff. The
 * clearance asked at each point is wider than the grid, so nothing between two points is
 * nearer a road, a pad or a base than the animals may go.
 */
function* siteOk(world: AresWorld, x: number, z: number, radius: number): Generator<SliceStep, boolean> {
  let sampled = 0
  const n = Math.ceil(radius / 8) + 1
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    const dx = i * 8, dz = j * 8
    if (dx * dx + dz * dz > (radius + 6) * (radius + 6)) continue
    if (++sampled % 48 === 0) yield
    const px = x + dx, pz = z + dz
    if (!world.clear(px, pz, 14)) return false
    const g = world.ground(px, pz)
    if (!(g > world.liquid(px, pz) + 1.2)) return false
    // Nothing here rolls up or skims over a wall.
    const rise = world.ground(px + 5, pz) - g, run = world.ground(px, pz + 5) - g
    if (rise * rise + run * run > 4.4 * 4.4) return false
  }
  return true
}

/** Keep the first safe flat as a fallback, but prefer a place with a playable slope.
 * A cheap relief check skips the long stretches of level canyon floor. */
function* findSite(world: AresWorld, pad: { x: number; z: number }) {
  const turn = hash(world.seed, 0xa7e5) % 16
  let fallback: { x: number; z: number; radius: number; scale: number; run?: Run } | undefined
  for (const scale of [1, .8, .62, .48]) {
    const radius = ARES.site * scale
    for (const out of [130, 190, 260, 340, 430, 540, 680]) for (let k = 0; k < 16; k++) {
      const [cx, cz] = RING16[(k + turn) % 16]
      const x = pad.x + cx * out, z = pad.z + cz * out
      if (k % 4 === 0) yield
      const reach = ARES.dune * scale, centre = world.ground(x, z)
      const relief = RING16.some(([dx, dz]) => Math.abs(world.ground(x + dx * reach, z + dz * reach) - centre) > .75)
      if (fallback && !relief) continue
      if (!(yield* siteOk(world, x, z, radius))) continue
      const site = { x, z, radius, scale }
      fallback ??= site
      if (relief) {
        const run = yield* findDune(world, site, scale)
        if (run) return { ...site, run }
      }
    }
  }
  return fallback
}

interface Run { tx: number; tz: number; bx: number; bz: number; dx: number; dz: number; drop: number }

/** The best dune face in the site to roll down: a steady fall, neither a step nor a ramp too gentle to enjoy. */
function* findDune(world: AresWorld, site: { x: number; z: number }, scale: number): Generator<SliceStep, Run | undefined> {
  const reach = ARES.dune * scale, length = ARES.duneRun * scale
  let best: Run | undefined
  const n = Math.floor(reach / 6)
  for (let i = -n; i <= n; i++) for (let j = -n; j <= n; j++) {
    if (j === 0) yield
    if (i * i + j * j > n * n) continue
    const tx = site.x + i * 6, tz = site.z + j * 6
    const top = world.ground(tx, tz)
    for (let k = 0; k < 16; k++) {
      const [dx, dz] = RING16[k]
      const ex = tx + dx * length - site.x, ez = tz + dz * length - site.z
      if (ex * ex + ez * ez > reach * reach) continue
      let last = top, steady = true
      for (let s = 1; s <= 6 && steady; s++) {
        const g = world.ground(tx + dx * length * s / 6, tz + dz * length * s / 6)
        // Always downhill, and never a drop the next ball would fall off.
        if (g > last - .04 || last - g > length * .12) steady = false
        last = g
      }
      if (!steady) continue
      const drop = top - last
      if (drop < 1.6 || drop > length * .42) continue
      if (!best || drop > best.drop + 1e-9) best = { tx, tz, bx: tx + dx * length, bz: tz + dz * length, dx, dz, drop }
    }
  }
  return best
}

interface Point { x: number; z: number }
const distance = (a: Point, b: Point) => Math.sqrt((a.x - b.x) ** 2 + (a.z - b.z) ** 2)

/** Follow the face uphill as far as the actual lip, stopping before a wall or a dip.
 * Each animal samples its own line. A neighbouring line may cross a gully. */
function crest(world: AresWorld, foot: Point, dx: number, dz: number, scale: number) {
  let top = foot, height = world.ground(foot.x, foot.z)
  const base = height
  for (let d = .5; d <= (ARES.duneRun + 13) * scale; d += .5) {
    const x = foot.x - dx * d, z = foot.z - dz * d
    const y = world.ground(x, z)
    if (y < height - .008 || y - height > .34 || y <= world.liquid(x, z) + 1 || !world.clear(x, z, 1)) break
    if (y > height) { top = { x, z }; height = y }
  }
  return height - base > 1 && distance(top, foot) >= 5 ? top : undefined
}

/**
 * Metres between the middles of any two tumblers, at the least. All five are one size, so it goes by their radius. In the
 * survey of public Mars (#1303) shells met at .61 m and nothing touched at .82. A game of tag comes as close as .84.
 */
export const APART = 3.3 * TUMBLER_RADIUS
/** No two get up within this many seconds of each other. */
export const WAKES_APART = 3
/** Seconds between two hours tried, and between two lengths of the wait at home. */
const HOUR = 1, WAIT = 2
/** Seconds the shared round is longer than the longest of the five, the next where one is too short. */
const SPARE = [4, 12, 24, 40] as const
/** Seconds to a step of the table of meetings. */
const STEP = .1

const ease = (x: number) => { const k = x < 0 ? 0 : x > 1 ? 1 : x; return k * k * (3 - 2 * k) }
const wrap = (x: number, d: number) => ((x % d) + d) % d

/** A stretch of a round spent at about one place. */
interface Stretch { from: number; to: number; x: number; z: number }
/** A round cut up. What comes after the game of tag can start later than the timetable says. */
interface Round { legs: { leg: Leg; late: 0 | 1; way: Stretch[] }[]; home: Point; rest: number; end: number; wake: number }
/**
 * Two rounds held against each other once. `gaps` has the closest the two come by how many seconds further on the second
 * is, for each half of the one against each half of the other. `visits` are the moments one is near the other's home.
 */
interface Meeting { gaps: Float32Array[]; visits: [Visit[], Visit[]] }
interface Visit { from: number; to: number; gap: number; late: 0 | 1 }
interface Place { i: number; wait: number; offset: number }

function cut(r: Routine): Round {
  const tag = r.partner < 0 ? r.legs.length : r.legs.findIndex(s => s.activity === Activity.Tag)
  const nap = r.legs.find(s => s.activity === Activity.Nap)!
  return {
    home: { x: r.legs[0].ax, z: r.legs[0].az }, rest: r.legs[tag + 1]?.start ?? r.period, end: r.period, wake: nap.start + nap.duration,
    legs: r.legs.map((s, j) => {
      const way: Stretch[] = [], end = s.start + s.duration
      let from = s.start, x = s.ax, z = s.az
      // As pose.ts has it: still while it turns or curls up, then off and to a stop again. A hand's width to a stretch.
      const set = s.start + (s.turns ? ARES.furl : ARES.turn)
      if (s.travel) for (let t = set; t < set + s.travel; t += .05) {
        const u = ease((t - set) / s.travel), px = s.ax + (s.bx - s.ax) * u, pz = s.az + (s.bz - s.az) * u
        if ((px - x) * (px - x) + (pz - z) * (pz - z) < .04) continue
        way.push({ from, to: t, x: (x + px) / 2, z: (z + pz) / 2 })
        from = t; x = px; z = pz
      }
      way.push({ from, to: end, x: (x + s.bx) / 2, z: (z + s.bz) / 2 })
      return { leg: s, late: j > tag ? 1 : 0, way }
    }),
  }
}

/** Only where two lanes pass near each other is anything compared. */
function meeting(a: Round, b: Round): Meeting {
  // Half a stretch of each may lie nearer than their middles do.
  const near = APART + .03, zero = Math.ceil(a.end / STEP), bins = zero + Math.ceil(b.end / STEP) + 2
  const gaps = [0, 1, 2, 3].map(() => new Float32Array(bins).fill(near))
  for (const B of b.legs) for (const q of B.way) for (const A of a.legs) {
    const s = A.leg, lx = s.bx - s.ax, lz = s.bz - s.az, l2 = lx * lx + lz * lz
    const u = l2 ? Math.max(0, Math.min(1, ((q.x - s.ax) * lx + (q.z - s.az) * lz) / l2)) : 0
    const ox = s.ax + lx * u - q.x, oz = s.az + lz * u - q.z
    if (ox * ox + oz * oz >= near * near) continue
    const row = gaps[2 * A.late + B.late]
    for (const p of A.way) {
      const dx = p.x - q.x, dz = p.z - q.z, d2 = dx * dx + dz * dz
      if (d2 >= near * near) continue
      const gap = Math.sqrt(d2), last = Math.floor((q.to - p.from) / STEP) + zero
      for (let k = Math.floor((q.from - p.to) / STEP) + zero; k <= last; k++) if (gap < row[k]) row[k] = gap
    }
  }
  const visits = (who: Round, { x, z }: Point) => {
    const list: Visit[] = []
    for (const { late, way } of who.legs) for (const p of way) {
      const dx = p.x - x, dz = p.z - z, gap = Math.sqrt(dx * dx + dz * dz), last = list[list.length - 1]
      if (gap >= near) continue
      if (last?.to === p.from && last.late === late) { last.to = p.to; last.gap = Math.min(last.gap, gap) }
      else list.push({ from: p.from, to: p.to, gap, late })
    }
    return list
  }
  return { gaps, visits: [visits(b, a.home), visits(a, b.home)] }
}

/**
 * The closest two come in a round of `period` seconds, the second `ahead` seconds further on, each with its wait.
 * Anything at or under `floor` is no use to the caller, so the first such meeting ends it.
 */
function closest(m: Meeting, a: Round, wa: number, b: Round, wb: number, ahead: number, period: number, floor: number) {
  const zero = Math.ceil(a.end / STEP)
  let gap = Infinity
  for (let half = 0; half < 4; half++) {
    const row = m.gaps[half], d = wrap(ahead + (half > 1 ? wa : 0) - (half % 2 ? wb : 0), period)
    const k = Math.floor(d / STEP) + zero, back = Math.floor((d - period) / STEP) + zero
    if (k < row.length && row[k] < gap) gap = row[k]
    if (back >= 0 && row[back] < gap) gap = row[back]
    if (gap <= floor) return gap
  }
  // At home with nothing to do: the wait after the game, and what is left of the round.
  for (let side = 0; side < 2; side++) {
    const r = side ? b : a, own = side ? wb : wa, other = side ? wa : wb, on = side ? -ahead : ahead
    for (const v of m.visits[side]) {
      if (v.gap >= gap) continue
      const from = v.from + other * v.late, long = v.to - v.from
      if (own && wrap(on - from + r.rest + own, period) <= long + own
        || wrap(on - from + period, period) <= long + period - r.end - own) gap = v.gap
      if (gap <= floor) return gap
    }
  }
  return gap
}

/**
 * Hours for all five in a round of `period` seconds. Two friends set out as near their seeded hour as the others allow,
 * and wait at home after their game as short as they can. `any` takes the widest berth there is, off a coarser grid,
 * where the plain search would give up.
 */
function* hoursIn(period: number, routines: Routine[], rounds: Round[], meetings: Meeting[][], any: boolean): Generator<SliceStep, Place[] | undefined> {
  const placed: Place[] = [{ i: 0, wait: 0, offset: routines[0].offset }]
  const waitBy = any ? 4 * WAIT : WAIT, hourBy = any ? 3 * HOUR : HOUR, hours = Math.floor(period / hourBy)
  /** How much room `q` has beside `p`. None at all when the two would get up together. */
  const room = (p: Place, q: Place, floor: number) => {
    const a = rounds[p.i], b = rounds[q.i]
    const wakes = wrap(b.wake - q.offset - a.wake + p.offset + (b.wake > b.rest ? q.wait : 0) - (a.wake > a.rest ? p.wait : 0), period)
    if (Math.min(wakes, period - wakes) < WAKES_APART) return -1
    return closest(meetings[q.i][p.i], a, p.wait, b, q.wait, q.offset - p.offset, period, floor)
  }
  for (let i = 1; i < routines.length; i += 2) {
    const hour = routines[i].offset, left = [period - routines[i].period, period - routines[i + 1].period]
    const known: Float64Array[][] = [[], []]
    let found: Place[] | undefined, top = any ? -Infinity : APART - 1e-9
    /** What one of the two has beside everybody who has a place. Looked up when it is asked for, and once. */
    const beside = (side: 0 | 1, wait: number, h: number) => {
      const list = known[side][wait] ??= new Float64Array(hours).fill(NaN)
      if (list[h] === list[h]) return list[h]
      const q = { i: i + side, wait, offset: hour + h * hourBy }
      let gap = Infinity
      for (const p of placed) {
        gap = Math.min(gap, room(p, q, top))
        if (gap <= top) break
      }
      return list[h] = gap
    }
    for (let both = 0; both <= left[0] + left[1] && top < APART; both += waitBy) for (let a = 0; a <= both && top < APART; a += waitBy) {
      const b = both - a
      if (a > left[0] || b > left[1]) continue
      const own = room({ i, wait: a, offset: 0 }, { i: i + 1, wait: b, offset: 0 }, top)
      if (own <= top) continue
      yield
      for (let k = 0; k < hours; k++) {
        // Later and earlier by turns, out from their own hour.
        const h = k % 2 ? (k + 1) / 2 : (hours - k / 2) % hours, first = beside(0, a, h)
        if (first <= top) continue
        const gap = Math.min(own, first, beside(1, b, h))
        if (gap <= top) continue
        const offset = hour + h * hourBy
        found = [{ i, wait: a, offset }, { i: i + 1, wait: b, offset }]
        top = gap
        if (gap >= APART) break
      }
    }
    if (!found) return
    placed.push(...found)
  }
  return placed
}

/**
 * Hours at which no two tumblers want the same ground (#1303). Their lanes cross, and while each had a round of its own
 * length every crossing came about sooner or later. With one length for all, a meeting that is not in the first round
 * is in none. Everybody keeps its own errands and gets up at a moment of its own.
 */
function* shareRound(routines: Routine[]): Generator<SliceStep, void> {
  const rounds: Round[] = [], meetings: Meeting[][] = []
  for (const r of routines) {
    yield
    rounds.push(cut(r))
  }
  for (let j = 0; j < rounds.length; j++) {
    meetings[j] = []
    for (let i = 0; i < j; i++) {
      yield
      meetings[j][i] = meeting(rounds[i], rounds[j])
    }
  }
  const longest = Math.ceil(Math.max(...routines.map(r => r.period)))
  let places: Place[] | undefined, period = 0
  for (const spare of SPARE) {
    period = longest + spare
    places = yield* hoursIn(period, routines, rounds, meetings, false)
    if (places) break
  }
  places ??= yield* hoursIn(period, routines, rounds, meetings, true)
  for (const p of places ?? []) settle(routines[p.i], p, period)
}

/** Write the wait into a timetable, and idle at home until the round is over. */
function settle(r: Routine, { wait, offset }: Place, period: number) {
  const idle = (from: Leg, start: number, duration: number): Leg =>
    ({ ...from, ax: from.bx, az: from.bz, travel: 0, turns: 0, activity: duration < 3 ? Activity.Watch : Activity.Lounge, start, duration })
  r.offset = offset
  if (wait) {
    const tag = r.legs.findIndex(s => s.activity === Activity.Tag), next = r.legs[tag + 1]
    for (let j = tag + 1; j < r.legs.length; j++) r.legs[j].start += wait
    // Lying down already: it stays down longer, and does not get up in between.
    if (next.activity === Activity.Lounge) { next.start -= wait; next.duration += wait }
    else r.legs.splice(tag + 1, 0, { ...idle(r.legs[tag], next.start - wait, wait), activity: Activity.Watch })
    r.period += wait
  }
  if (period > r.period) r.legs.push(idle(r.legs[r.legs.length - 1], r.period, period - r.period))
  r.period = period
}

/** Plan from the room clock, never the viewer or elapsed frames. Friends meet for a
 * short race, then take different routes and breaks until their next rendezvous. */
function* routinesFor(world: AresWorld, site: Point, scale: number, run: Run | undefined, a: Point, b: Point) {
  const length = distance(a, b), ex = (b.x - a.x) / length, ez = (b.z - a.z) / length
  const wind: Segment = {
    kind: 'roll', start: ARES.look, duration: 2 * ARES.furl + length / ARES.rollSpeed,
    ex, ez, ax: [], az: [], bx: [], bz: [], delay: [], travel: length / ARES.rollSpeed,
  }
  const dx = run?.dx ?? ex, dz = run?.dz ?? ez
  const nest = run ? { x: run.bx, z: run.bz } : site
  const routines: Routine[] = []
  const crossing = (legs: Leg[]) => legs.find(s => s.activity === Activity.WindRoll)!
  for (let i = 0; i < TUMBLERS; i++) {
    yield
    const seed = hash(world.seed, i + 201)
    const personality: Personality = {
      curiosity: unit(seed, 0), boldness: unit(seed, 1), playfulness: unit(seed, 2),
      laziness: unit(seed, 3), social: unit(seed, 4),
    }
    const { curiosity, boldness, playfulness, laziness, social } = personality
    // Two pairs on either side of the scout. Even at the tag, leave room for two shells.
    const side = i === 0 ? 0 : (i < 3 ? -1 : 1) * (i % 2 ? 1.35 : 2.65)
    const near = (along: number, across = side): Point => ({
      x: nest.x + dx * along - dz * across, z: nest.z + dz * along + dx * across,
    })
    const home = near(-unit(seed, 5) * 2)
    const start = { x: a.x - ez * side, z: a.z + ex * side }
    const end = { x: b.x - ez * side, z: b.z + ex * side }
    wind.ax.push(start.x); wind.az.push(start.z); wind.bx.push(end.x); wind.bz.push(end.z)
    const legs: Leg[] = []
    let here = home, clock = 0, hx = dx, hz = dz
    function step(activity: Activity, duration: number, to = here, travel = 0, turns = 0) {
      const d = distance(here, to)
      if (d > 0) { hx = (to.x - here.x) / d; hz = (to.z - here.z) / d }
      legs.push({ activity, start: clock, duration, ax: here.x, az: here.z, bx: to.x, bz: to.z, ex: hx, ez: hz, travel, turns })
      clock += duration
      here = to
    }
    const walk = (activity: Activity, to: Point, speed: number) => {
      const travel = distance(here, to) / speed
      step(activity, ARES.turn + travel, to, travel)
    }
    const roll = (activity: Activity, to: Point, speed: number) => {
      const d = distance(here, to), travel = d / speed
      if (d < 1.5) { walk(Activity.Roam, to, 1); return }
      // Face the run on four feet before tucking in.
      hx = (to.x - here.x) / d; hz = (to.z - here.z) / d
      step(activity === Activity.JoyRoll ? Activity.Rim : Activity.Watch, ARES.turn + (activity === Activity.JoyRoll ? 1.3 + playfulness : 0))
      step(activity, 2 * ARES.furl + travel, to, travel, Math.round(d / (2 * Math.PI * TUMBLER_RADIUS)))
    }
    const partner = i === 0 ? -1 : i % 2 ? i + 1 : i - 1
    if (partner >= 0) {
      // The first to run out waits for its friend, who gets the first roll back.
      const lead = i % 2 === 1
      step(lead ? Activity.Watch : Activity.Dig, (lead ? 1.7 : 2.65) + .32 * (1 - social))
      const lane = side + Math.sign(side) * (lead ? 1 : -1) * .23 * social
      walk(Activity.Chase, near(-8 - playfulness, lane), 2.1 + .35 * playfulness)
      if (lead) step(Activity.Watch, 1.85)
      roll(Activity.Tag, home, 3.1 + playfulness)
    }
    const feed = () => {
      const lane = side + (unit(seed, 6) - .5) * (1 - social * .6)
      walk(Activity.Forage, near(1.8 + curiosity * 2, lane), .48 + .28 * curiosity)
      step(Activity.Dig, 2.2 + 3 * curiosity)
      walk(Activity.Forage, home, .62 + .37 * boldness)
    }
    const rest = () => {
      step(Activity.Lounge, 5 + 11 * laziness)
      step(Activity.Nap, 7 + 14 * laziness)
      step(Activity.Watch, 2 + 4 * curiosity)
    }
    const climb = () => {
      const top = run && crest(world, home, dx, dz, scale)
      if (!top) { step(Activity.Watch, 3 + 4 * boldness); return }
      walk(Activity.Climb, top, ARES.trotSpeed * (.68 + .34 * boldness))
      roll(Activity.JoyRoll, home, ARES.rollSpeed * (.78 + .3 * boldness))
    }
    function explore() {
      roll(Activity.Roam, start, ARES.rollSpeed)
      step(Activity.Watch, 2 + 4 * curiosity)
      roll(Activity.WindRoll, end, ARES.rollSpeed)
      step(Activity.Dig, 2 + 3 * curiosity)
      roll(Activity.Roam, home, ARES.rollSpeed)
    }
    // Alternate the first errand of each pair and vary the rest by temperament.
    const errands = i % 2 ? [feed, rest, climb, explore] : [rest, climb, explore, feed]
    if (boldness > laziness) [errands[1], errands[2]] = [errands[2], errands[1]]
    for (const errand of errands) errand()
    const offset = i === 0 ? crossing(legs).start - wind.start : (i < 3 ? 13 : 57) + unit(world.seed, i < 3 ? 70 : 71) * 14
    routines.push({ personality, legs, period: clock, offset, partner })
  }
  yield* shareRound(routines)
  for (const r of routines) wind.delay.push(crossing(r.legs).start - r.offset - wind.start)
  return { routines, wind }
}

/**
 * The plan for one world, or nothing where no open desert lies in reach of the pad.
 */
export function planAres(world: AresWorld, pad: { x: number; z: number }): AresPlan | undefined {
  return drain(planAresSteps(world, pad))
}

export function* planAresSteps(world: AresWorld, pad: { x: number; z: number }): Generator<SliceStep, AresPlan | undefined> {
  const site = yield* findSite(world, pad)
  if (!site) return undefined
  const { scale, run } = site
  const seed = world.seed
  yield
  // Keep the long crossing downwind.
  const far = ARES.round * scale
  let turn = 0, fair = -Infinity
  for (let k = 0; k < 16; k++) {
    const a = RING16[k], b = RING16[(k + 5) % 16]
    const dx = b[0] - a[0], dz = b[1] - a[1]
    const downwind = (dx * world.windX + dz * world.windZ) / Math.sqrt(dx * dx + dz * dz)
    if (downwind > fair + 1e-9) { fair = downwind; turn = k }
  }
  const stop = (k: number, salt: number) => {
    const [cx, cz] = RING16[(turn + k) % 16], r = far * (.86 + .14 * unit(seed, salt))
    return { x: site.x + cx * r, z: site.z + cz * r }
  }
  const { routines, wind } = yield* routinesFor(world, site, scale, run, stop(0, 1), stop(5, 2))

  // The skimmers: three arcs of different sizes and beats, and a ring at the middle for the night.
  const RING3: readonly (readonly [number, number])[] = [[1, 0], [-.5, .8660254037844386], [-.5, -.8660254037844386]]
  const skimmers: SkimmerPlan[] = []
  for (let j = 0; j < SKIMMERS; j++) {
    skimmers.push({
      radius: (13 + 4 * j + 3 * unit(seed, 60 + j)) * scale,
      swell: (4 + 2 * unit(seed, 70 + j)) * scale,
      rate: .27 - .035 * j,
      phase: j * 2.0943951023931953 + unit(seed, 80 + j),
      beat: 5.2 + .7 * unit(seed, 90 + j),
      ringX: site.x + RING3[j][0] * 1.75, ringZ: site.z + RING3[j][1] * 1.75,
      inX: -RING3[j][0], inZ: -RING3[j][1],
    })
  }
  return { seed, site: { x: site.x, z: site.z, radius: site.radius }, scale, dune: routines.some(r => r.legs.some(s => s.activity === Activity.JoyRoll)), routines, segments: [wind], cycle: routines[0].period, skimmers }
}
