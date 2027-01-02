import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, creatureKey, toQuarters } from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureKept, creatureRoom, currentCreatureEvent, type CreatureRoom } from '../events'
import { legDistance, type CreatureGroup } from '../plan'
import { roundStep, seatOnPath, type CreatureGround } from '../pose'
import { crosses, parked } from './passage'

const key = CREATURE_PLANS.alpineBears
const family = { plan: key, group: 0, member: 0 }
const mother = creatureKey(family)
const cub = creatureKey({ ...family, member: 1 })

/** A cub must arrive behind a mother who is actually there. Pause their
 * common walk before a bumper, without moving the vehicle or splitting
 * the family. Recover room time only where all three are standing still. */
export function grovePassage(group: CreatureGroup, ground: CreatureGround, size: number) {
  const { members, cycle, phase } = group
  const reach = members.map(m => m.spec.scale * m.spec.species.radius)
  const here = { x: 0, z: 0, hx: 1, hz: 0 }, there = { ...here }
  const cars: WorldPerson[] = []
  let last = NaN, shown = NaN, next = -Infinity, clearSince = NaN
  const local = (t: number) => ((t + phase) % cycle + cycle) % cycle

  function seat(i: number, t: number, out: typeof here) {
    const step = roundStep(group, i, t, out)
    if (step) seatOnPath(step.leg.path, legDistance(step.leg, step.into - step.leg.pre), out)
    return !!step
  }

  // During a climb both the mother's back and the landing prints are
  // inside the den. Reserve that space before a cub steps off to climb.
  // With a room given, look only at the cars this game speaks for.
  function blocker(from: number, to: number, room?: CreatureRoom) {
    if (!cars.length) return
    for (let i = 0; i < members.length; i++) {
      seat(i, from, here)
      seat(i, to, there)
      for (const car of cars) {
        if (room && !room.speaksFor(car.id)) continue
        if (crosses(car, size, reach[i] + .12, here.x, here.z, there.x, there.z)) return car
      }
    }
  }

  function together(a: number, b: number) {
    // Never skip any part of the play roll, turn or ride.
    const quiet = (t: number) => {
      const s = local(t)
      return s < 5 || s > 129 || (s > 47 && s < 52) || (s > 72 && s < 75) || (s > 100 && s < 103)
    }
    if (!quiet(a) || !quiet(b)) return false
    for (let i = 0; i < members.length; i++) {
      if (seat(i, a, here) || seat(i, b, there)) return false
      if (Math.hypot(here.x-there.x, here.z-there.z, here.hx-there.hx, here.hz-there.hz) > 1e-5) return false
    }
    return true
  }

  function advance(t: number, vehicles: readonly WorldPerson[]) {
    const dt = t - last, cold = !(dt >= 0 && dt <= 1)
    cars.length = 0
    for (const car of vehicles) {
      if (!parked(car)) continue
      const dx = wrapDelta(members[0].x, car.x, size), dz = wrapDelta(members[0].z, car.z, size)
      if (dx*dx + dz*dz < 28*28 && Math.abs(car.y - ground(car.x, car.z)) < 4) cars.push(car)
    }
    // The mother stops the walk. The first cub starts it again. A room
    // welcome carries both times even after the car has driven away.
    const room = creatureRoom()
    const stop = room && currentCreatureEvent(mother, t)
    const go = room && currentCreatureEvent(cub, t)
    const start = Math.ceil((t + CREATURE_EVENT_LEAD) * 2) / 2
    function agree(member: number, id: number, x: number, z: number) {
      if (t < next || !room?.speaksFor(id) || creatureKept(key, 0, member, id, t, start) === undefined) return
      next = start + .5
      room.send({ ...family, member, kind: CREATURE_ASIDE, who: id, start, end: start + 40, x, z })
    }
    let time = cold || last === shown ? t : Math.min(t, shown + dt)
    if (stop?.kind === CREATURE_ASIDE && t >= stop.start) {
      const leaving = go?.kind === CREATURE_ASIDE && go.start > stop.start && go.who === stop.who
      if (leaving) {
        const delay = go.start - stop.start
        if (cold || t <= go.start) time = stop.start + Math.max(0, t - go.start)
        // Reconstruct a rejoin that happened before a late welcome.
        if (cold && time < t) for (let at = go.start; at < t; at += .25) {
          if (together(at - delay, at)) { time = t; break }
        }
      } else {
        const car = cars.find(v => v.id === stop.who)
        if (car && blocker(stop.start, stop.start + 1.5)) clearSince = NaN
        else {
          if (!Number.isFinite(clearSince)) clearSince = t
          agree(1, stop.who, stop.x, stop.z)
        }
        // A disconnected driver can no longer send the second record.
        if (!Number.isFinite(clearSince) || t < clearSince + 1.5) time = Math.min(time, stop.start)
      }
    } else clearSince = NaN
    if (time < t && together(time, t)) time = t
    if (cold && blocker(time, time)) {
      // Opening on an occupied print: choose the free end of the same
      // ten metre walk before any of the bears has appeared.
      const start = time - local(time)
      for (const stop of [0, 50, 40, 114]) {
        const safe = start + stop - (stop > local(time) ? cycle : 0)
        if (!blocker(safe, safe)) { time = safe; break }
      }
    }
    if (cars.length) {
      // Ask through our own car: another one in the way can belong to a hidden tab (#2056).
      const car = room && !stop && time === t && blocker(time, time + 1.5, room)
      if (car) agree(0, car.id, toQuarters(car.x), toQuarters(car.z))
      // Also cover an unannounced stop between room messages. Test the
      // actual swept step and keep the last safe set of prints.
      if (!cold && blocker(shown, time)) time = shown
    }
    last = t
    shown = time
    return time
  }

  return { advance, at: (t: number) => Number.isFinite(last) ? shown + (t-last) : t }
}
