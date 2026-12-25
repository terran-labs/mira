/** The forest walk and any short trips agreed by the room. */
import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, CREATURE_VISIT, VISIT_FAR, VISIT_KEEPS, VISIT_NEAR,
  GOAT_AHEAD_MAX, GOAT_ASIDE_MAX, creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../shared/creatureEvents'
import { wrapDelta } from '../../../shared/wrap'
import type { WorldPerson } from '../people'
import type { BigfootTrail } from './bigfootTrail'
import { creatureKept, creatureRoom, followCreatureTrip, planHold, proposeCreatureTrip, type CreatureTripState } from './events'
import { followGaze } from './gaze'
import { yetiLookAtRest } from './glacialFauna/yeti'
import { creatureOrigin, heedVehicle, planAside, type Parked } from './makeWay'
import { creaturePose, creatureStanding, newCreaturePose } from './pose'
import { planVisit, visitPose } from './visit'
import { smooth } from './worldFauna/sculpt'

const key = CREATURE_PLANS.alpineBigfoot
// A driver 45 m back is a little farther away once the walker has passed.
const gazeFull = 48
export const bigfootNotice = 55

/** One introduction per quiet stop. The first time he comes only a couple
 * of metres closer. Later visits still leave room for the vehicle. */
export function approach(distance: number, visits: number) {
  return Math.min(distance, VISIT_KEEPS + 2 + Math.min(visits, 3)*.8)
}

interface Guest { x: number; z: number; since: number; last: number; visits: number; met: boolean }

export function bigfootWalker(trail: BigfootTrail, size: number) {
  const { plan, group, member, world } = trail
  const pose = newCreaturePose(member.spec.species.legs.length)
  const look = yetiLookAtRest(), state: CreatureTripState = {}
  const seat = { x: 0, z: 0, hx: 1, hz: 0 }
  const guests = new Map<number, Guest>()
  const parked: Parked[] = []
  let nextCheck = -Infinity, awaiting = -Infinity, last = NaN

  function detour(origin: ReturnType<typeof creatureOrigin>, start: number, until: number, who: number, tx: number, tz: number) {
    const { seat } = origin
    const x = toQuarters(tx), z = toQuarters(tz)
    const trip = planAside(group, 0, origin, start, x/4, z/4, { until })
    if (!trip) return
    const record: CreatureEvent = {
      plan: key, group: 0, member: 0, kind: CREATURE_ASIDE, who, start, end: trip.end, x, z,
      from: [toQuarters(seat.x), toQuarters(seat.z)], after: 0,
    }
    // Rebuild for the room's exact end using the same quarter-metre
    // target. The origin already holds both ways for this departure.
    const agreed = planAside(group, 0, origin, start, x/4, z/4, { end: record.end })
    if (!agreed || !creatureTripFits(record)) return
    creatureRoom()?.send(record)
    return agreed
  }

  // A passing car and a walker already on the same line. Project the
  // closest approach before deciding to leave the path. Start the turn
  // from a planted foot and take the room's ordinary walking detour.
  function passingCar(v: WorldPerson, dx: number, dz: number, t: number, start: number) {
    const vx = v.vx ?? 0, vz = v.vz ?? 0, speed = Math.hypot(vx, vz)
    if (speed < .5 || state.trip) return
    // Drivers aim for the last visible trunk. The resting place is several
    // metres behind it, too far for a collision prediction to notice.
    if (trail.beyond && !pose.moving && Math.hypot(pose.x - trail.to.x, pose.z - trail.to.z) < .1) {
      const trunk = trail.cover[1]
      const x = trunk.x - pose.x - dx, z = trunk.z - pose.z - dz
      const ahead = (x*vx + z*vz) / speed
      if (ahead > 0 && ahead < GOAT_ASIDE_MAX + speed*GOAT_AHEAD_MAX &&
          Math.abs(x*vz - z*vx) / speed < trunk.radius + (v.hull ?? v.radius ?? 2)) {
        const origin = creatureOrigin(group, 0, undefined, start)
        const trip = detour(origin, start, t + ahead/speed + 18, v.id, trail.beyond.x, trail.beyond.z)
        if (trip) return trip
      }
    }
    const ux = vx - pose.speed*pose.hx, uz = vz - pose.speed*pose.hz
    const when = -(dx*ux + dz*uz) / (ux*ux + uz*uz)
    const room = (v.hull ?? v.radius ?? 2) + member.spec.species.radius + .75
    if (!(when > 0 && when < 8 && Math.hypot(dx + when*ux, dz + when*uz) < room)) return
    const origin = creatureOrigin(group, 0, undefined, start), { seat } = origin
    const side = ((pose.x + dx - seat.x)*vz - (pose.z + dz - seat.z)*vx) / speed
    const until = t + when + 2 + room/speed
    if (Math.abs(side) > room) return planHold(plan, key, 0, 0, start, until, v.id,
      undefined, e => creatureRoom()?.send(e))
    for (const sign of [1, -1]) {
      const step = (side < 0 ? -1 : 1) * sign * (room + .4) - side
      const trip = detour(origin, start, until, v.id, seat.x - step*vz/speed, seat.z + step*vx/speed)
      if (trip) return trip
    }
  }

  function makeRoom(t: number, vehicles: readonly WorldPerson[]) {
    const room = creatureRoom()
    parked.length = 0
    for (const v of vehicles) {
      if (Math.hypot(v.vx ?? 0, v.vz ?? 0) >= .5 || Math.abs(v.y - pose.y) > 3) continue
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      if (dx*dx + dz*dz < 30*30)
        parked.push({ x: pose.x + dx, z: pose.z + dz, hull: v.hull ?? v.radius ?? 2 })
    }
    for (const v of vehicles) {
      if (room && !room.speaksFor(v.id)) continue
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      const distance = Math.hypot(dx, dz)
      if (!(distance < 60 && Math.abs(v.y-pose.y) < 2.5 + .4*distance)) continue
      const start = Math.ceil(t*2)/2 + (room ? CREATURE_EVENT_LEAD : 0)
      const since = room ? creatureKept(key, 0, 0, v.id, t, start) : start
      if (since === undefined) continue
      let trip = passingCar(v, dx, dz, t, start)
      if (!trip) {
        const passing = { x: pose.x + dx, z: pose.z + dz, vx: v.vx ?? 0, vz: v.vz ?? 0 }
        const until = heedVehicle(group, 0, state.trip, t, passing, .5, parked)
        if (until === undefined) continue
        trip = planHold(plan, key, 0, 0, start, until, v.id, state.trip, room && (e => room.send(e)), since)
      }
      // The room can still refuse a competing request. Both screens keep
      // following the last agreed walk until the new record arrives.
      if (!room) state.pending = trip
      else if (trip) awaiting = start + .25
      return
    }
  }

  function visit(t: number, person: WorldPerson, guest: Guest, distance: number) {
    if (state.trip || state.pending || t < awaiting || guest.met || t - guest.since < 4 || pose.moving ||
        distance < VISIT_NEAR || distance > VISIT_FAR) return
    const room = creatureRoom()
    if (room && !room.speaksFor(person.id)) return
    const start = Math.ceil(t*2)/2 + (room ? CREATURE_EVENT_LEAD : 0)
    const spare = creatureStanding(plan, 0, 0, start, seat) - 3
    if (spare < 10) return
    const f = approach(distance, guest.visits) / distance
    const x = seat.x + wrapDelta(seat.x, person.x, size)*f
    const z = seat.z + wrapDelta(seat.z, person.z, size)*f
    if (room) proposeCreatureTrip(plan, key, 0, 0, CREATURE_VISIT, t, x, z, person.id)
    else {
      state.trip = planVisit(group, 0, seat, start, x, z, spare)
      if (state.trip) state.visitor = person.id
    }
    // A blocked path is no reason to search the grid every frame.
    guest.met = true
  }

  function advance(t: number, people: readonly WorldPerson[], vehicles: readonly WorldPerson[]) {
    const dt = t - last
    // A room clock correction must not cancel a detour with the walker
    // still beside the car. Hold the pose until the clock catches up.
    if (!Number.isFinite(t) || (dt <= 0 && dt > -CREATURE_EVENT_LEAD)) return
    if (dt < 0) {
      guests.clear()
      state.pending = state.trip = state.visitor = state.tripEnd = undefined
      nextCheck = awaiting = -Infinity
    }
    last = t
    trail.sync()
    if (state.trip && t >= state.trip.end) {
      const guest = state.visitor !== undefined && guests.get(state.visitor)
      if (guest && state.trip.gaze && t - guest.last < 1) guest.visits++
      state.tripEnd = state.trip.end
      state.trip = state.visitor = undefined
    }
    followCreatureTrip(plan, key, 0, 0, t, state)
    const visiting = state.trip ? visitPose(group, state.trip, t, world.ground, pose) : -1
    if (visiting < 0) creaturePose(plan, 0, 0, t, world.ground, pose)
    const check = t >= nextCheck
    if (check) {
      nextCheck = t + .2
      if (t >= awaiting && !state.pending && !(state.trip && t < state.trip.start)) makeRoom(t, vehicles)
      for (const [id, g] of guests) if (t - g.last > 600) guests.delete(id)
    }
    let angle = 0, best = bigfootNotice, nearest = Infinity, passed = 0
    for (const v of people) {
      const dx = wrapDelta(pose.x, v.x, size), dz = wrapDelta(pose.z, v.z, size)
      const distance = Math.hypot(dx, dz)
      const rise = Math.abs(v.y - pose.y)
      if (!(distance < bigfootNotice && rise < 5 + distance*.25)) continue
      if (distance < best || (distance === best && v.id < nearest)) {
        nearest = v.id
        best = distance
        passed = -(pose.hx*dx + pose.hz*dz)
        angle = Math.atan2(pose.hz*dx - pose.hx*dz, -passed)
      }
      // Seeing a parked car across the meadow does not start a visit.
      if (!check || distance >= 28 || rise >= 5) continue
      let guest = guests.get(v.id)
      if (!guest) {
        guest = { x: v.x, z: v.z, since: t, last: t, visits: 0, met: false }
        guests.set(v.id, guest)
      }
      if (t - guest.last > 1 || Math.hypot(v.vx ?? 0, v.vz ?? 0) > .5 ||
          Math.hypot(wrapDelta(guest.x, v.x, size), wrapDelta(guest.z, v.z, size)) > 1) {
        guest.since = t
        guest.x = v.x
        guest.z = v.z
        guest.met = false
      }
      guest.last = t
      visit(t, v, guest, distance)
    }
    // At first the walker looks along the edge. Let the vehicle fall
    // behind before the eyes lead the head and shoulders round.
    const past = smooth(passed, -1, 4) * (1 - smooth(passed, 7, 12))
    const glance = pose.moving ? past * (1 - smooth(Math.abs(angle), 2.2, 2.68)) : .72
    const noticed = 1 - smooth(best, gazeFull, bigfootNotice)
    const watch = Math.max(visiting, glance) * noticed
    look.gaze = followGaze(look.gaze, angle*watch, 1.85, dt > 0 ? dt : Infinity)
    // Watch the upper branches between crossings. The planted turn and
    // any visit take precedence over the idle glance.
    // The round may already be deep into a rest when a detour finishes.
    // Ease into its idle scan from the planted return, not the old arrival.
    const settled = state.tripEnd === undefined ? 1 : smooth(t - state.tripEnd, 0, 1.5)
    // He still glances into the trees, but a visitor draws his attention
    // back. Every screen uses the same room clock and nearest person.
    const attention = noticed * (.8 - .4 * smooth(Math.cos(.93 * t), 0, 1))
    const quiet = (pose.rest + pose.look) * smooth(best, 13, 25) * settled * (1 - attention)
    look.glance = quiet * (.36 + .32 * Math.sin(.33 * t + .6 * Math.sin(.17 * t)))
    look.alert = 1 - .74 * quiet
    look.turn = look.gaze.head
    look.stride = pose.stride
    look.pace = pose.speed / member.spec.species.walk.speed
  }
  return { advance, pose, look, state }
}
