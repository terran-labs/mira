/**
 * How a goat of the ledges stays put while a vehicle is about (#820). The owner, 18 December 2026:
 * "Animals should never show fear." A band's round sends all four off to the next ledge together, some of
 * them at a bound, and doing that as a car comes up behind them looks like running from it. So one that
 * is about to set off with a vehicle near stands and grazes until the vehicle has gone, one that is
 * already bounding pulls up, and nobody goes anywhere on the vehicle's account. Stepping out of its way,
 * when it does come at one of them, is bubbleRide.ts.
 *
 * When the vehicle has gone it walks back into its round, to the seat it left or to wherever the round
 * has got to. Like a visit, a trip is a pure function of a few numbers (when, where from, where to, and
 * when it is over) and of the trip it broke off, so every client given the room's records builds the same one.
 */
import { CREATURE_ASIDE, CREATURE_CHAIN_SECONDS, CREATURE_TRIP_LIMITS, GOAT_ASIDE_WALK, GOAT_TRIP_MAX } from '../../../shared/creatureEvents'
import { legDistance, legOn, sideTrip, type CreatureGroup, type CreatureLeg, type CreaturePath } from './plan'
import { pathSeat, roundRests, roundStep, seatOnPath, type CreatureSeat, type CreatureStep } from './pose'
import { arriveFacing, type CreatureVisit } from './visit'

/** A vehicle this near is not gone yet, metres. */
export const NEAR = 12
/** Seconds a goat is back on its round before the round moves on. */
const SETTLED = 1
/** Seconds ahead that a goat considers what it is about to do. It sets off up to one second after deciding. */
const FORESIGHT = 3
/** Seconds more that it stands than the vehicle should need to be gone: a driver slows and turns. */
const SPARE = 2
/** How far ahead on its walk a goat sees a vehicle parked in its way, seconds, how near its way has to go to that one's hull, metres, and
 * how long going round it takes. Nearer than it can pull up in, it is on its way round already and goes on. */
const SEES = 7, BESIDE = 1, ROUND = 8, STOPS = 2
/** As fast as any of them bounds, metres a second. */
const STRIDES = 3.5
/** The longest one trip waits for a vehicle, seconds. Another follows it while the vehicle is still there. */
const PATIENCE = 30
/** A bound that would only clip the edge of near counts as well: it looks ahead in steps, and a leap runs ahead of its pace. */
const EDGE = 1
/** The most a way there, and a way back, may cost it (metres, more on a slope): further round than this is no step aside. */
const WAY_OUT = 30, WAY_BACK = 150
/** How briskly it may walk back, as a scale on its easy pace, tried in turn: still a walk, a metre and a half a second at unit scale. */
const BACK = [1, 1.5]
const LEAST = CREATURE_TRIP_LIMITS[CREATURE_ASIDE].least

/** A vehicle and the way it is going. */
export interface Passing { x: number; z: number; vx: number; vz: number }
/** A vehicle that has stopped, and the radius of its hull. */
export interface Parked { x: number; z: number; hull: number }

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const copy = (from: CreatureSeat, out: CreatureSeat) => { out.x = from.x; out.z = from.z; out.hx = from.hx; out.hz = from.hz; out.ahead = from.ahead }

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
    // Its samples are a metre apart in name only: at nothing apart, asking where it ends divides nothing by nothing.
    path: { n: 2, ds: 1, length: 0, x: two(at.x), z: two(at.z), hx: two(at.hx), hz: two(at.hz), u: two(0) },
    gait: group.members[index].spec.species.walk, start: 0, pre: 0, move: 0, post: 0, speed: 0, ramp: 0, to: 0,
  }
}

/**
 * A walk from `origin` to (tx, tz), a stand there, and a walk back into the round. Given `end` it is the
 * trip that is over at that time, which is how one is rebuilt from a record; given `until` it is the
 * first that stands clear until then, or else the one that stands longest before the optional deadline `by`.
 */
export function planAside(group: CreatureGroup, index: number, origin: Origin, start: number, tx: number, tz: number,
  when: { end: number } | { until: number; by?: number }): CreatureVisit | undefined {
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
  const rests = roundRests(group, index, start, 5)
  // If another car arrives, plan within what the room can still relay.
  const chainStart = prior?.chainStart ?? prior?.start ?? start
  const most = group.aside.maxSeconds === undefined ? GOAT_TRIP_MAX
    : Math.min(group.aside.maxSeconds, chainStart + CREATURE_CHAIN_SECONDS - start)
  const limit = 'until' in when && when.by !== undefined ? Math.min(most, when.by - start) : most
  // Home at an easy walk; only when no seat can be reached in time that way, at a brisker one. A trip rebuilt
  // from its end comes out at the same pace: had an easier one fitted that end, it would have been chosen.
  for (const brisk of BACK) {
    let longest: CreatureVisit | undefined
    // Brisker by quicker steps, not longer ones, which on a slope would bring its belly down to the rock.
    const gait = brisk > 1 ? { ...walk, stride: walk.stride / Math.sqrt(brisk) } : walk
    for (const rest of rests) {
      const latest = Math.min(rest.leave - SETTLED, limit)
      const beeline = Math.sqrt((far.x - rest.seat.x) ** 2 + (far.z - rest.seat.z) ** 2) / (brisk * pace)
      if (given === undefined ? latest < Math.max(rest.arrive, before + LEAST + beeline) : given < rest.arrive || given > latest) continue
      const there = Math.abs(far.x - rest.seat.x) + Math.abs(far.z - rest.seat.z) < 1e-6
      const backPath = there ? undefined : way(far, rest.seat.x, rest.seat.z, WAY_BACK)
      if (!there && !backPath) continue
      const back = backPath ? legOn(backPath, gait, scale, brisk * pace, 0) : nowhere(group, index, far)
      const returned = pathSeat(back.path, true, { x: 0, z: 0, hx: 1, hz: 0 })
      const face = arriveFacing(back.path, spec, rest.seat, returned)
      const after = span(back) + (face ? span(face) : 0)
      // On a sixty-fourth of a second, which a room time holds exactly.
      const length = given ?? Math.min(Math.floor(64 * latest) / 64, Math.ceil(64 * Math.max(rest.arrive, Math.max(until, before + 2) + after)) / 64)
      const hold = length - before - after
      if (length > latest || hold < LEAST) continue
      const trip: CreatureVisit = { member: index, start, end: start + length, gaze: false, home, far, returned, rejoin: rest.seat, out, hold, back, face, halt, prior }
      if (group.aside.maxSeconds !== undefined) trip.chainStart = chainStart
      if (given !== undefined || before + hold >= until) return trip
      if (!longest || hold > longest.hold) longest = trip
    }
    if (longest) return longest
  }
}

/** When a trip stops standing aside and sets off back, in room time. */
export const asideUntil = (trip: CreatureVisit) =>
  trip.start + (trip.halt ? span(trip.halt.leg) - trip.halt.into : 0) + span(trip.out) + trip.hold

const at: CreatureSeat = { x: 0, z: 0, hx: 1, hz: 0 }

/**
 * Until when, in room time, a member should stand where it is because of a vehicle: it would set off, or
 * be bounding, with the vehicle near, or it is standing still for one and would go back while that is
 * still there. A vehicle slower than `least` is as good as parked. Undefined when it need not.
 *
 * A walk it may finish, but for one: with a vehicle parked on its way and this one coming by there, the way
 * round is not free. It pulls up short of them and stands until it is.
 */
export function heedVehicle(group: CreatureGroup, index: number, trip: CreatureVisit | undefined, now: number, p: Passing, least: number,
  parked: readonly Parked[] = []): number | undefined {
  const speed = Math.sqrt(p.vx * p.vx + p.vz * p.vz)
  if (!Number.isFinite(speed + p.x + p.z + now)) return
  // What it is in the middle of. A walk it may finish; whatever comes after that is setting off.
  const current = whereabouts(group, index, trip, now, at)?.leg
  const rx = at.x - p.x, rz = at.z - p.z, off = Math.sqrt(rx * rx + rz * rz)
  if (off > NEAR + EDGE + FORESIGHT * (speed + STRIDES)) return
  // One that has parked it walks round. It does not wait for that to leave.
  if (speed < least) return
  const gone = now + Math.min(PATIENCE, Math.max(0, (rx * p.vx + rz * p.vz) / speed + NEAR) / speed + SPARE)
  const still = trip && !trip.gaze && now >= trip.start ? trip : undefined
  if (still && !current && off < NEAR && creatureStep(group, index, trip, now + 1.75, at)?.leg === still.back && span(still.back) > 0) return gone
  if (parked.length && current && !current.still && !current.gait.bound) for (let ahead = 0; ahead <= SEES; ahead += .5) {
    if (whereabouts(group, index, trip, now + ahead, at)?.leg !== current) break
    const by = parked.find(q => (at.x - q.x) ** 2 + (at.z - q.z) ** 2 < (q.hull + BESIDE) ** 2)
    if (!by) continue
    if (ahead < STOPS) break
    // When the other is nearest to it, how near that is, and until when.
    const qx = by.x - p.x, qz = by.z - p.z, when = (qx * p.vx + qz * p.vz) / (speed * speed), clear = NEAR / speed
    const aside = Math.abs(p.vx * qz - p.vz * qx) / speed
    if (aside < NEAR && when + clear > ahead && when - clear < ahead + ROUND) return now + Math.min(PATIENCE, when + clear + SPARE)
    break
  }
  const step = Math.min(.25, 1.5 / speed)
  for (let ahead = 0; ahead <= FORESIGHT; ahead += step) {
    const doing = whereabouts(group, index, trip, now + ahead, at)
    if (!doing || doing.leg.still || (doing.leg === current && !doing.leg.gait.bound)) continue
    const gx = at.x - p.x - p.vx * ahead, gz = at.z - p.z - p.vz * ahead
    if (gx * gx + gz * gz < (NEAR + EDGE) ** 2) return gone
  }
}
