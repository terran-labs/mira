/**
 * How a herd of the ledges makes way (#820). The owner, 18 December 2026: "Animals should never show
 * fear." So a goat on a vehicle's line walks off it, in its own time, and stands there grazing until
 * the vehicle has been and gone. It never hurries, never goes along the line, and never bounds while
 * a vehicle is near.
 *
 * Whatever it was in the middle of (standing, walking its round, bounding to the next ledge, visiting
 * somebody, or already standing aside for another vehicle) it pulls up from first. When the vehicle has
 * gone it walks back into its round, to the seat it left or to wherever the round has got to.
 *
 * Like a visit, a trip is a pure function of a few numbers (when, where from, where to, and when it is
 * over) and of the trip it broke off, so every client given the room's records builds the same one.
 */
import { CREATURE_ASIDE, CREATURE_TRIP_LIMITS, GOAT_ASIDE_WALK, GOAT_TRIP_MAX } from '../../../shared/creatureEvents'
import { legDistance, legOn, sideTrip, type CreatureGroup, type CreatureLeg, type CreaturePath } from './plan'
import { pathSeat, roundRests, roundStep, seatOnPath, type CreatureSeat, type CreatureStep } from './pose'
import { arriveFacing, type CreatureVisit } from './visit'

/** A vehicle this near is not gone yet, metres. */
export const NEAR = 12
/** Seconds a goat is back on its round before the round moves on. */
const SETTLED = 1
/** Seconds ahead that a goat considers what it is about to do. It sets off up to one second after deciding. */
const FORESIGHT = 3
/** As fast as any of them bounds, metres a second. */
const STRIDES = 3.5
/** The longest one trip waits for a vehicle, seconds. Another follows it while the vehicle is still there. */
const PATIENCE = 30
/** How much further than it must a goat walks off the line, and how much less will do once it is on its way, metres. */
const ROOM = .25, ENOUGH = .4
/** A bound that would only clip the edge of near counts as well: it looks ahead in steps, and a leap runs ahead of its pace. */
const EDGE = 1
/** The most a way there, and a way back, may cost it (metres, more on a slope): further round than this is no step aside. */
const WAY_OUT = 30, WAY_BACK = 150
/** A driver goes along a shelf when heading within about fifty degrees of it (the cosine), or toward its end from this near, metres. */
const ALONG = .64, COMING = 25
const LEAST = CREATURE_TRIP_LIMITS[CREATURE_ASIDE].least

/** A vehicle and the way it is going. */
export interface Passing {
  x: number; z: number
  vx: number; vz: number
  /** How fast it is turning, radians a second, from x toward z. */
  turn?: number
  /** The shelf or trail here, as points of x, z, height and half width: a driver on it is taken to follow it. */
  line?: ArrayLike<number>
  /** How far from the vehicle's middle the animal's middle is clear of it, metres. */
  clear: number
  /** Whether a spot is somebody else's. Decided by whoever proposes the trip, and carried in its target. */
  taken?(x: number, z: number): boolean
}

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const quarter = (v: number) => Math.round(v * 4) / 4
const copy = (from: CreatureSeat, out: CreatureSeat) => { out.x = from.x; out.z = from.z; out.hx = from.hx; out.hz = from.hz }

/** What a member is in the middle of at room time `t`, on its round or a trip; nothing, and `out` its seat, while it stands. */
export function creatureStep(group: CreatureGroup, index: number, trip: CreatureVisit | undefined, t: number, out: CreatureSeat): CreatureStep | undefined {
  if (!trip || t >= trip.end || (t < trip.start && !trip.prior)) return roundStep(group, index, t, out)
  if (t < trip.start) return creatureStep(group, index, trip.prior, t, out)
  let into = t - trip.start
  if (trip.halt) {
    const { leg, into: begun, from } = trip.halt, rest = span(leg) - begun
    if (into < rest) return { leg, into: begun + into, from }
    into -= rest
  }
  if (into < span(trip.out)) return { leg: trip.out, into, from: trip.home }
  if ((into -= span(trip.out)) < trip.hold) { copy(trip.far, out); return }
  if ((into -= trip.hold) < span(trip.back)) return { leg: trip.back, into, from: trip.far }
  if (trip.face && (into -= span(trip.back)) < span(trip.face)) return { leg: trip.face, into, from: trip.returned }
  copy(trip.rejoin ?? trip.home, out)
}

/** Where a member is at room time `t`, near enough to plan by. */
function whereabouts(group: CreatureGroup, index: number, trip: CreatureVisit | undefined, t: number, out: CreatureSeat): CreatureStep | undefined {
  const step = creatureStep(group, index, trip, t, out)
  if (step) seatOnPath(step.leg.path, step.leg.still ? 0 : legDistance(step.leg, step.into - step.leg.pre), out)
  return step
}

/**
 * The same leg, ending as soon as the animal can pull up from `into` seconds into it. Until it begins
 * to slow it is the very same walk, and every hoof in the air comes down where it was going to.
 */
export function pullUp(leg: CreatureLeg, into: number): CreatureLeg {
  const { path, speed, ramp, move } = leg, t = into - leg.pre
  if (leg.still || t >= move - ramp) return leg
  let k = Math.min(path.n - 1, Math.ceil(legDistance(leg, t) / path.ds))
  const promised = path.u[k] + 1
  while (k < path.n - 1 && path.u[k] < promised) k++
  k = Math.max(k, Math.ceil(speed * Math.max(t, ramp) / path.ds))
  if (k >= path.n - 1) return leg
  const n = k + 1, length = k * path.ds
  return {
    ...leg, turn: undefined, move: length / speed + ramp,
    path: { n, ds: path.ds, length, x: path.x.subarray(0, n), z: path.z.subarray(0, n), hx: path.hx.subarray(0, n), hz: path.hz.subarray(0, n), u: path.u.subarray(0, n) },
  }
}

interface Origin {
  seat: CreatureSeat; halt?: CreatureStep; pausing: number; prior?: CreatureVisit
  /** Ways already looked for from here, so trying another length of stand does not search the ground again. */
  ways: Map<string, CreaturePath | undefined>
}

/** Where a trip that begins at `start` sets off from, once the member has pulled up from what it was doing. */
export function creatureOrigin(group: CreatureGroup, index: number, prior: CreatureVisit | undefined, start: number): Origin {
  const seat = { x: 0, z: 0, hx: 1, hz: 0 }, step = creatureStep(group, index, prior, start, seat)
  const broken = prior && start < prior.end ? prior : undefined
  if (!step) return { seat, pausing: 0, prior: broken, ways: new Map() }
  const halt = { ...step, leg: pullUp(step.leg, step.into) }
  pathSeat(halt.leg.path, true, seat)
  return { seat, halt, pausing: span(halt.leg) - halt.into, prior: broken, ways: new Map() }
}

/** A leg that goes nowhere and takes no time, for an animal already where it would walk to. */
function nowhere(group: CreatureGroup, index: number, at: CreatureSeat): CreatureLeg {
  const two = (v: number) => new Float64Array([v, v])
  return {
    path: { n: 2, ds: 0, length: 0, x: two(at.x), z: two(at.z), hx: two(at.hx), hz: two(at.hz), u: two(0) },
    gait: group.members[index].spec.species.walk, start: 0, pre: 0, move: 0, post: 0, speed: 0, ramp: 0, to: 0,
  }
}

/**
 * A walk from `origin` to (tx, tz), a stand there, and a walk back into the round. Given `end` it is the
 * trip that is over at that time, which is how one is rebuilt from a record; given `until` it is the
 * first that stands clear until then, or else the one that stands longest. Undefined when there is none.
 */
export function planAside(group: CreatureGroup, index: number, origin: Origin, start: number, tx: number, tz: number,
  when: { end: number } | { until: number }): CreatureVisit | undefined {
  const { seat: home, halt, pausing, prior, ways } = origin
  const way = (a: CreatureSeat, x: number, z: number, most: number) => {
    const key = `${a.x},${a.z},${x},${z}`
    if (!ways.has(key)) ways.set(key, sideTrip(group, index, a.x, a.z, a.hx, a.hz, x, z, most))
    return ways.get(key)
  }
  const spec = group.members[index].spec, { scale } = spec, { walk } = spec.species
  const dx = tx - home.x, dz = tz - home.z, wide = Math.sqrt(dx * dx + dz * dz)
  if (!group.aside || !(wide <= GOAT_ASIDE_WALK)) return
  // Never out of a walk, there or back.
  const pace = group.aside.pace * Math.sqrt(scale)
  const outPath = wide < .3 ? undefined : way(home, tx, tz, WAY_OUT)
  if (!outPath && wide >= .3) return
  const far = outPath ? pathSeat(outPath, true, { x: 0, z: 0, hx: 1, hz: 0 }) : home
  const out = outPath ? legOn(outPath, walk, scale, pace, 0) : nowhere(group, index, home), before = pausing + span(out)
  const given = 'end' in when ? when.end - start : undefined
  const until = 'until' in when ? when.until - start : 0
  let longest: CreatureVisit | undefined
  for (const rest of roundRests(group, index, start, 5)) {
    const latest = Math.min(rest.leave - SETTLED, GOAT_TRIP_MAX)
    const beeline = Math.sqrt((far.x - rest.seat.x) ** 2 + (far.z - rest.seat.z) ** 2) / pace
    if (given === undefined ? latest < Math.max(rest.arrive, before + LEAST + beeline) : given < rest.arrive || given > latest) continue
    const there = Math.abs(far.x - rest.seat.x) + Math.abs(far.z - rest.seat.z) < 1e-6
    const backPath = there ? undefined : way(far, rest.seat.x, rest.seat.z, WAY_BACK)
    if (!there && !backPath) continue
    const back = backPath ? legOn(backPath, walk, scale, pace, 0) : nowhere(group, index, far)
    const returned = pathSeat(back.path, true, { x: 0, z: 0, hx: 1, hz: 0 })
    const face = arriveFacing(back.path, spec, rest.seat, returned)
    const after = span(back) + (face ? span(face) : 0)
    // On a sixty-fourth of a second, which a room time holds exactly.
    const length = given ?? Math.min(Math.floor(64 * latest) / 64, Math.ceil(64 * Math.max(rest.arrive, Math.max(until, before + 2) + after)) / 64)
    const hold = length - before - after
    if (length > latest || hold < LEAST) continue
    const trip = { member: index, start, end: start + length, gaze: false, home, far, returned, rejoin: rest.seat, out, hold, back, face, halt, prior }
    if (given !== undefined || before + hold >= until) return trip
    if (!longest || hold > longest.hold) longest = trip
  }
  return longest
}

/** When a trip stops standing aside and sets off back, in room time. */
export const asideUntil = (trip: CreatureVisit) =>
  trip.start + (trip.halt ? span(trip.halt.leg) - trip.halt.into : 0) + span(trip.out) + trip.hold

/** Metres between the points of a course. */
const STEP = .5
/** Off a shelf, a vehicle that is turning turns less and less, by this many seconds, and is taken to turn no faster than this. */
const TURNS = 6, TURN_MOST = .35

/**
 * The way a vehicle is expected to go: a point every STEP metres from where it is now. One driving along
 * a shelf goes on along it, as far to the side of its middle as now. Any other goes on as it is turning.
 * Taking every driver to go straight put goats into the way of one following a shelf round its bend.
 */
function courseOf(p: Passing, length: number): { x: number[]; z: number[] } {
  const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz) || 1, xs = [p.x], zs = [p.z], n = Math.min(400, Math.max(2, Math.ceil(length / STEP)))
  let x = p.x, z = p.z, dx = p.vx / speed, dz = p.vz / speed, spare = 0
  /** On toward (tx, tz), leaving a point at every step. */
  const on = (tx: number, tz: number) => {
    const wide = Math.sqrt((tx - x) ** 2 + (tz - z) ** 2)
    if (wide < 1e-3) return
    dx = (tx - x) / wide; dz = (tz - z) / wide
    for (let d = STEP - spare; d <= wide && xs.length < n; d += STEP) { xs.push(x + dx * d); zs.push(z + dz * d) }
    spare = (spare + wide) % STEP
    x = tx; z = tz
  }
  const { line } = p, last = line ? line.length / 4 - 1 : 0
  if (line && last > 0) {
    let k = 0, best = Infinity
    for (let i = 0; i <= last; i++) { const d = (line[4 * i] - x) ** 2 + (line[4 * i + 1] - z) ** 2; if (d < best) { best = d; k = i } }
    const tangent = (i: number, way: number) => {
      const a = 4 * Math.max(0, i - 1), b = 4 * Math.min(last, i + 1), tx = (line[b] - line[a]) * way, tz = (line[b + 1] - line[a + 1]) * way
      const inv = 1 / (Math.sqrt(tx * tx + tz * tz) || 1)
      return [tx * inv, tz * inv]
    }
    let [tx, tz] = tangent(k, 1)
    const way = tx * dx + tz * dz < 0 ? -1 : 1
    tx *= way; tz *= way
    const rx = x - line[4 * k], rz = z - line[4 * k + 1], half = line[4 * k + 3], along = tx * rx + tz * rz, side = tx * rz - tz * rx
    // On it or coming up to its end, and going its way.
    if (tx * dx + tz * dz > ALONG && Math.abs(side) < half + 1 && Math.abs(along) < COMING) {
      const lane = Math.max(-half, Math.min(half, side))
      for (let i = along > 0 ? k + way : k; i >= 0 && i <= last && xs.length < n; i += way) {
        const [ax, az] = tangent(i, way)
        on(line[4 * i] - az * lane, line[4 * i + 1] + ax * lane)
      }
    }
  }
  if (xs.length === 1 && p.turn) {
    const turn = Math.max(-TURN_MOST, Math.min(TURN_MOST, p.turn))
    for (let t = 0; xs.length < n && t < 3 * TURNS; t += STEP / speed) {
      const a = turn * Math.exp(-t / TURNS) * STEP / speed, c = Math.cos(a), q = Math.sin(a), ux = dx
      dx = ux * c - dz * q; dz = ux * q + dz * c
      on(x + dx * STEP, z + dz * STEP)
    }
  }
  if (xs.length < n) on(x + dx * n * STEP, z + dz * n * STEP)
  return { x: xs, z: zs }
}

/** Where on its course a vehicle passes (x, z), which way it is going there, and how far it still has to come; below 0 when it is past. */
function alongside(course: { x: number[]; z: number[] }, x: number, z: number) {
  let k = 0, best = Infinity
  for (let i = 0; i < course.x.length - 1; i++) { const d = (course.x[i] - x) ** 2 + (course.z[i] - z) ** 2; if (d < best) { best = d; k = i } }
  const wx = course.x[k + 1] - course.x[k], wz = course.z[k + 1] - course.z[k], wide = Math.sqrt(wx * wx + wz * wz) || 1
  const dx = wx / wide, dz = wz / wide, rx = x - course.x[k], rz = z - course.z[k]
  return { x: course.x[k], z: course.z[k], dx, dz, along: k * STEP + dx * rx + dz * rz, off: dx * rz - dz * rx }
}

/** A driver seldom keeps to a line: room to spare for each metre the vehicle still has to come, and the most of it. */
const SPARE = .3, SPARE_MOST = 4
/** And it makes way for one that would only just miss it: by this much more for each metre off, out to so many metres. */
const DOUBT = .1, DOUBT_FAR = 10
/** Spots tried, best first: how much of the room to spare it takes, and paces along the line. */
const SIDESTEPS = [[1, 0], [.5, 0], [1, 1.5], [.5, 1.5], [0, 0], [0, 1.25], [0, 2.5]] as const

/**
 * Where an animal standing at `home` could walk to be off the line of a vehicle coming toward it, best
 * first, on the quarter metre. Straight off to the side it is already on, or already walking to
 * (`bound`), or the other side when that is a drop or a wall: never along the line, which would be
 * running from it. The spot it is on when it is already clear or the vehicle is not coming its way.
 */
export function sidesteps(home: CreatureSeat, p: Passing, bound?: CreatureSeat): [number, number][] {
  const stay: [number, number][] = [[quarter(home.x), quarter(home.z)]]
  const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz)
  if (!(speed > .05) || !Number.isFinite(speed + p.x + p.z + p.clear)) return stay
  const away = Math.sqrt((home.x - p.x) ** 2 + (home.z - p.z) ** 2), course = courseOf(p, 1.5 * away + 2 * p.clear)
  const by = alongside(course, home.x, home.z), { dx, dz, off } = by
  if (!(by.along > 0) || Math.abs(off) >= p.clear + DOUBT * Math.min(DOUBT_FAR, away)) return stay
  const toward = bound ? dx * (bound.z - by.z) - dz * (bound.x - by.x) : off
  const near = toward < 0 ? -1 : 1, spare = Math.min(SPARE_MOST, SPARE * by.along), spots: [number, number][] = []
  for (const side of [near, -near]) for (const [more, on] of SIDESTEPS) {
    // A walk of less than a metre is a shuffle.
    const walk = side * Math.max(p.clear + ROOM + more * spare, side * off + 1) - off
    if (walk * walk + on * on > (GOAT_ASIDE_WALK - .5) ** 2) continue
    const x = quarter(home.x - dz * walk + dx * on), z = quarter(home.z + dx * walk + dz * on)
    // Where the course bends, a spot off this part of it may be on another.
    if (Math.abs(alongside(course, x, z).off) >= p.clear && !p.taken?.(x, z)) spots.push([x, z])
  }
  return spots
}

/** When a vehicle will be gone, and when it will at least have passed, in room time; and whether the member would only be bounding near it, not in its way. */
export interface Heed { gone: number; passed: number; bounding?: boolean }

const at: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }

/**
 * Whether a member should do something about a vehicle, given what it is doing now and is about to do:
 * the vehicle is coming at it, or it would bound off with the vehicle near, or it is standing aside and
 * would go back while the vehicle is still there. `notice` is how far off it notices this one, metres,
 * and 0 for one that is as good as parked.
 */
export function heedVehicle(group: CreatureGroup, index: number, trip: CreatureVisit | undefined, now: number, p: Passing, notice: number): Heed | undefined {
  const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz)
  if (!Number.isFinite(speed + p.x + p.z + p.clear + now)) return
  const standing = !whereabouts(group, index, trip, now, at)
  const rx = at.x - p.x, rz = at.z - p.z, off = Math.sqrt(rx * rx + rz * rz)
  // Near enough to answer, or for its next bounds to bring it near.
  if (off > Math.max(notice, NEAR + FORESIGHT * (speed + STRIDES))) return
  const most = !(speed > 0) ? 0 : off > notice ? FORESIGHT : Math.min(16, (1.5 * off + p.clear) / speed + 1)
  const course = speed > .2 ? courseOf(p, most * speed + 1) : undefined, along = course ? alongside(course, at.x, at.z).along : 0
  const heed = {
    gone: now + (speed > .2 ? Math.min(PATIENCE, Math.max(0, along + NEAR) / speed) : 20),
    passed: now + (speed > .2 ? Math.min(PATIENCE, Math.max(0, along + p.clear + 1) / speed) : 6),
  }
  const aside = trip && !trip.gaze && now >= trip.start ? trip : undefined
  if (aside && standing && off < NEAR && creatureStep(group, index, trip, now + 1.75, at)?.leg === aside.back && span(aside.back) > 0) return heed
  if (!(notice > 0) || !course) return
  // One that is on its way aside does not start over because the vehicle weaves a little.
  const clear = aside ? p.clear - ENOUGH : p.clear + DOUBT * Math.min(DOUBT_FAR, off)
  // Nor does one already walking to a spot that is clear: it is doing what it can.
  const reach = aside ? Math.abs(alongside(course, aside.far.x, aside.far.z).off) : 0, step = Math.min(.25, 1.5 / speed)
  for (let ahead = 0; ahead <= most; ahead += step) {
    const doing = whereabouts(group, index, trip, now + ahead, at)
    if (aside && doing && (doing.leg === aside.halt?.leg || doing.leg === aside.out) && reach >= clear) continue
    const k = Math.min(course.x.length - 2, Math.floor(ahead * speed / STEP)), gx = at.x - course.x[k], gz = at.z - course.z[k], gap = gx * gx + gz * gz
    if (off <= notice && gap < clear * clear && gx * (course.x[k + 1] - course.x[k]) + gz * (course.z[k + 1] - course.z[k]) > 0) return heed
    if (ahead <= FORESIGHT && gap < (NEAR + EDGE) ** 2 && doing?.leg.gait.bound && !doing.leg.still) return { ...heed, bounding: true }
  }
}
