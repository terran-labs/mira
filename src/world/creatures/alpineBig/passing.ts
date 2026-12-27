import {
  CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, GOAT_AHEAD_MAX, GOAT_ASIDE_FAR,
  creatureTripFits, toQuarters, type CreatureEvent,
} from '../../../../shared/creatureEvents'
import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { creatureKept, creatureRoom, creatureTrip, takeCreatureEvent } from '../events'
import { creatureOrigin, planAside } from '../makeWay'
import { bodiesOverlap, type CreatureGroup } from '../plan'
import { creaturePose, newCreaturePose, roundStep, type CreatureGround } from '../pose'
import { visitPose, type CreatureVisit } from '../visit'
import type { Frame } from './pose'
import { parked } from './passage'

const key = CREATURE_PLANS.alpineElk

/** The shared walking detour uses room seconds. The meadow can repeat while the
 * sun is up, so anchor the departure to the herd's clock and verify the return. */
export function makeRoom(group: CreatureGroup, clock: (t: number) => number, ground: CreatureGround, size: number) {
  const plan = { groups: [group] }
  const trips: (CreatureVisit | undefined)[] = []
  const next = group.members.map(() => -Infinity)
  const radius = group.members.map(({ spec }) => .85 * spec.scale * spec.species.radius)
  const a = newCreaturePose(4), b = newCreaturePose(4)
  const at = (t: number) => ({ ...group, phase: clock(t) - t % group.cycle })

  function fits(trip: CreatureVisit, vehicles: readonly WorldPerson[]) {
    const i = trip.member, home = trip.rejoin ?? trip.home
    // A shortened repeat may end on another leg. Never cut back to it mid-stride.
    if (roundStep(group, i, clock(trip.end), b) ||
        Math.hypot(b.x - home.x, b.z - home.z, b.hx - home.hx, b.hz - home.hz) > 1e-5) return false
    for (let t = trip.start; t < trip.end; t += .2) {
      visitPose(group, trip, t, ground, a)
      for (const v of vehicles) {
        if (!parked(v) || Math.abs(v.y - a.y) > 4) continue
        const keep = (v.hull ?? v.radius ?? 2) + radius[i] + .4
        if (wrapDelta(a.x, v.x, size)**2 + wrapDelta(a.z, v.z, size)**2 < keep ** 2) return false
      }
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

  return (i: number, t: number, frame: Frame, vehicles: readonly WorldPerson[]) => {
    const e = takeCreatureEvent(key, 0, i, t)
    if (e?.kind === CREATURE_ASIDE && e.from) {
      trips[i] = creatureTrip({ groups: [at(e.start)] }, e)
    }
    const trip = trips[i]
    if (!trip || t >= trip.end) {
      trips[i] = undefined
      if (t >= next[i] && vehicles.length) pass(i, t, frame, vehicles)
      return
    }
    if (visitPose(group, trip, t, ground, frame.body) < 0) return
    const ease = Math.min(1, t - trip.start, trip.end - t)
    const { elk } = frame
    elk.lie *= 1 - ease
    elk.bugle *= 1 - ease
    elk.graze *= 1 - ease
  }
}
