import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, GOAT_AHEAD_MAX, GOAT_ASIDE_FAR,
  creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureKept, creatureRoom, creatureTrip, planHold, takeCreatureEvent } from '../events'
import { asideUntil, creatureOrigin, creatureStep, planAside } from '../makeWay'
import { bodiesOverlap, legDistance, type CreatureGroup, type CreaturePlan } from '../plan'
import { creaturePose, newCreaturePose, roundStep, seatOnPath, settlePose, standPose, type CreatureGround } from '../pose'
import { visitPose, type CreatureVisit } from '../visit'
import type { Frame } from './pose'
import { crosses, meadowPassage, parked, travelSpeed } from './passage'
import { along, support } from './pace'

const key = CREATURE_PLANS.alpineElk

/** The shared walking detour uses room seconds. The meadow can repeat while the
 * sun is up, so anchor the departure to the herd's clock and verify the return. */
export function makeRoom(group: CreatureGroup, clock: (t: number) => number, ground: CreatureGround, size: number) {
  const plan = { groups: [group] }
  const passage = meadowPassage(group, ground, size, clock)
  const trips: (CreatureVisit | undefined)[] = []
  const progress = group.members.map(() => ({ time: NaN, delay: 0 }))
  const next = group.members.map(() => -Infinity)
  const radius = group.members.map(({ spec }) => .85 * spec.scale * spec.species.radius)
  const trail = group.members.map((m, i) => {
    const speed = travelSpeed(group, m)
    return { t: NaN, phase: 0, x: 0, y: 0, z: 0, hx: 1, hz: 0, path: plan, speed, height: support(group, i, ground, speed) }
  })
  const a = newCreaturePose(4), b = newCreaturePose(4)
  const aside = group.aside && { ...group.aside, pace: group.aside.pace * along }
  const at = (t: number) => ({ ...group, aside, phase: clock(t) - t % group.cycle })

  // Sweep the recorded walk itself, including its last step onto the round.
  // A driver can park after the room has already agreed to this detour.
  const point = { x: 0, z: 0, hx: 1, hz: 0 }
  function position(trip: CreatureVisit, time: number) {
    if (time >= trip.end) return trip.rejoin ?? trip.home
    const step = creatureStep(group, trip.member, trip, time, point)
    if (step) seatOnPath(step.leg.path, legDistance(step.leg, step.into - step.leg.pre), point)
    return point
  }
  function blocked(trip: CreatureVisit, from: number, to: number, vehicles: readonly WorldPerson[]) {
    if (!vehicles.some(parked)) return false
    const reach = radius[trip.member] + .2
    let { x, z } = position(trip, from)
    do {
      from = Math.min(to, from + .1)
      const p = position(trip, from)
      for (const v of vehicles) {
        if (parked(v) && crosses(v, size, reach, x, z, p.x, p.z) && Math.abs(v.y - ground(x, z)) < 4) return true
      }
      x = p.x
      z = p.z
    } while (from < to)
    return false
  }

  function fits(trip: CreatureVisit, vehicles: readonly WorldPerson[]) {
    const i = trip.member, home = trip.rejoin ?? trip.home
    if (Math.max(trip.out.speed, trip.back.speed) > trail[i].speed * along) return false
    // A shortened repeat may end on another leg. Never cut back to it mid-stride.
    if (roundStep(group, i, clock(trip.end), b) ||
        Math.hypot(b.x - home.x, b.z - home.z, b.hx - home.hx, b.hz - home.hz) > 1e-5) return false
    if (blocked(trip, trip.start, trip.end, vehicles)) return false
    for (let t = trip.start; t < trip.end; t += .2) {
      visitPose(group, trip, t, ground, a)
      for (let j = 0; j < group.members.length; j++) {
        if (j === i) continue
        const other = trips[j]
        if (!other || visitPose(group, other, t, ground, b) < 0) creaturePose(plan, 0, j, clock(t), ground, b)
        if (bodiesOverlap(a.x, a.z, a.hx, a.hz, radius[i], b.x, b.z, b.hx, b.hz, radius[j])) return false
      }
    }
    return true
  }

  function pass(i: number, t: number, { body }: Frame, vehicles: readonly WorldPerson[]) {
    const room = creatureRoom()
    for (const v of vehicles) {
      if (parked(v)) continue
      const dx = wrapDelta(body.x, v.x, size), dz = wrapDelta(body.z, v.z, size)
      if (dx*dx + dz*dz > GOAT_ASIDE_FAR ** 2 || Math.abs(v.y - body.y) > 4) continue
      const vx = v.vx ?? 0, vz = v.vz ?? 0
      const ux = vx - body.hx * body.speed, uz = vz - body.hz * body.speed
      const when = -(dx*ux + dz*uz) / (ux*ux + uz*uz)
      const clearance = (v.hull ?? v.radius ?? 2) + radius[i] + .55
      if (!(when > 0 && when < GOAT_AHEAD_MAX && Math.hypot(dx + when*ux, dz + when*uz) < clearance)) continue
      const start = Math.ceil((t + CREATURE_EVENT_LEAD) * 2) / 2
      if (room && (!room.speaksFor(v.id) || creatureKept(key, 0, i, v.id, t, start) === undefined)) continue
      next[i] = t + 1
      const herd = at(start), origin = creatureOrigin(herd, i, undefined, start), { seat } = origin
      const speed = Math.hypot(ux, uz), nx = -uz / speed, nz = ux / speed
      const across = (seat.x - body.x - dx)*nx + (seat.z - body.z - dz)*nz
      for (const side of [across < 0 ? -1 : 1, across < 0 ? 1 : -1]) {
        const step = side * (clearance + .4) - across
        const x = toQuarters(seat.x + nx*step), z = toQuarters(seat.z + nz*step)
        if (x === toQuarters(seat.x) && z === toQuarters(seat.z)) continue
        const trip = planAside(herd, i, origin, start, x/4, z/4, { until: t + when + 2 + clearance/speed })
        if (!trip) continue
        const record: CreatureEvent = { plan: key, group: 0, member: i, kind: CREATURE_ASIDE,
          who: v.id, start, end: trip.end, x, z, from: [toQuarters(seat.x), toQuarters(seat.z)] }
        if (!creatureTripFits(record)) continue
        const agreed = planAside(herd, i, origin, start, x/4, z/4, { end: trip.end })
        if (!agreed || !fits(agreed, vehicles)) continue
        if (room) room.send(record)
        else trips[i] = agreed
        return
      }
      return
    }
  }

  // Extend a blocked return while its record is still live. The room
  // keeps the whole chain, including the step that took it off the trail.
  function extend(trip: CreatureVisit, t: number, vehicles: readonly WorldPerson[]) {
    const i = trip.member, back = asideUntil(trip)
    if (t < back - trip.hold || t + CREATURE_EVENT_LEAD >= trip.end || t < next[i]) return
    if (trip.prior && t < back - 2) return
    const room = creatureRoom()
    if (!room) return
    for (const v of vehicles) {
      if (!parked(v) || !room.speaksFor(v.id) || !blocked(trip, Math.max(t, back), trip.end, [v])) continue
      // If the bull has already stepped off, finish that stride. The
      // shared halt planner reproduces the same landing from the prior trip.
      const start = Math.ceil((t+CREATURE_EVENT_LEAD)*2)/2
      if (start >= trip.end) continue
      const since = creatureKept(key, 0, i, v.id, t, start)
      if (since === undefined) continue
      next[i] = t + 1
      planHold({ groups: [at(start)] }, key, 0, i, start, trip.end + 2, v.id, trip, e => room.send(e), since)
      return
    }
  }

  // Read the records before testing the normal trail. A new visitor
  // must know which animals have already stepped off it.
  function advance(t: number, phase: number, vehicles: readonly WorldPerson[]) {
    let away = 0
    for (let i = 0; i < group.members.length; i++) {
      for (let e = takeCreatureEvent(key, 0, i, t); e; e = takeCreatureEvent(key, 0, i, t)) {
        if (e.kind !== CREATURE_ASIDE || !e.from || passage.accept(e)) continue
        const trip = creatureTrip({ groups: [at(e.start)] }, e, e.after ? trips[i] : undefined)
        if (!trip) continue
        trips[i] = trip
        progress[i].time = NaN
        progress[i].delay = 0
      }
      const trip = trips[i]
      if (trip && t >= (trip.chainStart ?? trip.start)) {
        away |= 1 << i
        extend(trip, t, vehicles)
      }
    }
    return passage.advance(t, phase, vehicles, away)
  }

  function playTrip(i: number, t: number, frame: Frame, vehicles: readonly WorldPerson[], route?: CreaturePlan) {
    const play = progress[i]
    let trip = trips[i]
    while (trip && t < trip.start && trip.prior) trip = trip.prior
    if (!trip) {
      if (!route && t >= next[i] && vehicles.length) pass(i, t, frame, vehicles)
      return
    }
    if (t < trip.start) return
    const back = asideUntil(trip)
    const first = t > back ? t : t >= back - trip.hold ? back - trip.hold : trip.start
    const previous = Number.isFinite(play.time) ? play.time : first
    let time = Math.min(t - play.delay, trip.end)
    // At the far stop, check the whole way home before lifting a hoof.
    // After that, check each actual step in case a car pulls across it.
    const leaving = previous >= back - trip.hold && previous <= back && time > back
    const stop = leaving ? back : previous
    const seat = trip.rejoin ?? trip.home
    const missed = time >= trip.end && Math.hypot(frame.body.x-seat.x, frame.body.z-seat.z) > 1e-5
    const wait = missed || blocked(trip, previous, leaving ? trip.end : time, vehicles)
    if (wait) {
      time = Math.min(stop, trip.end - 1e-6)
      play.delay = t - time
    } else if (time >= trip.end) {
      trips[i] = undefined
      play.time = NaN
      play.delay = 0
      return
    }
    play.time = time
    const p = frame.body
    if (visitPose(group, trip, time, ground, p) < 0) return
    if (wait && p.moving) {
      standPose(group.members[i], p, ground, p)
      settlePose(group.members[i], ground, p)
    }
    const ease = Math.min(1, time - trip.start, trip.end - time)
    const { elk } = frame
    elk.lie *= 1 - ease
    elk.bugle *= 1 - ease
    elk.graze *= 1 - ease
    return trip
  }
  // A vehicle can touch down or drift into a trail after we chose it.
  // Never cut across to another plan. Continue the actual leg on its
  // original prints, waiting if necessary, up to a matching position.
  function apply(i: number, t: number, frame: Frame, vehicles: readonly WorldPerson[], route?: CreaturePlan) {
    const trip = playTrip(i, t, frame, vehicles, route)
    const last = trail[i], p = frame.body, dt = t-last.t
    let phase = clock(t), path = route ?? plan
    if (p.moving) p.y = Math.min(p.y, last.height(path, trip ? progress[i].time : phase, trip))
    if (dt > 0 && dt <= 1) {
      const step = last.speed * dt + 1e-8
      const safe = () => {
        if (Math.hypot(p.x-last.x, p.y-last.y, p.z-last.z) > step) return false
        for (const v of vehicles) {
          if (!parked(v) || Math.abs(v.y - p.y) > 4) continue
          // Include the corners of the turned body, not only its nose.
          const reach = Math.hypot(radius[i], .32 * radius[i]) + .05
          if (crosses(v, size, reach, last.x+(v.vx ?? 0)*dt, last.z+(v.vz ?? 0)*dt, p.x, p.z)) return false
        }
        return true
      }
      if (!safe()) {
        phase = last.phase + dt
        path = last.path
        creaturePose(path, 0, i, phase, ground, p)
        if (p.moving) p.y = Math.min(p.y, last.height(path, phase))
        if (!safe()) {
          phase = last.phase
          standPose(group.members[i], last, ground, p)
          settlePose(group.members[i], ground, p)
        }
      }
    }
    last.t = t
    last.phase = phase
    last.path = path
    last.x = p.x
    last.y = p.y
    last.z = p.z
    last.hx = p.hx
    last.hz = p.hz
  }
  return { advance, apply, at: passage.at }
}
