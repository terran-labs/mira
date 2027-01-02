import { wrapDelta } from '../../../../shared/wrap'
import { CREATURE_ASIDE, CREATURE_EVENT_LEAD, CREATURE_PLANS, creatureTripFits, toQuarters, type CreatureEvent } from '../../../../shared/creatureEvents'
import type { WorldPerson } from '../../people'
import { creatureKept, creatureRoom } from '../events'
import { legDistance, legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreatureMember } from '../plan'
import { pathSeat, type CreatureGround, type CreatureSeat } from '../pose'

export const parked = (v: WorldPerson) => (v.vx ?? 0) ** 2 + (v.vz ?? 0) ** 2 < .5 ** 2
// A turn has an angular clock, not a ground speed. A detour uses the
// walking pace in makeWay, scaled for the size of the animal.
export function travelSpeed(group: CreatureGroup, m: CreatureMember) {
  let top = (group.aside?.pace ?? 0) * Math.sqrt(m.spec.scale)
  for (const leg of m.legs) if (!leg.still) top = Math.max(top, leg.speed)
  return top
}
const radius = (m: CreatureMember) => m.spec.species.radius * m.spec.scale
const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const key = CREATURE_PLANS.alpineElk

function portion(m: CreatureMember, leg: CreatureLeg, offset: number, n: number) {
  const p = leg.path
  return legOn({ n, length: p.ds * (n-1), ds: p.ds, u: new Float64Array(n),
    x: p.x.subarray(offset, offset+n), z: p.z.subarray(offset, offset+n),
    hx: p.hx.subarray(offset, offset+n), hz: p.hz.subarray(offset, offset+n) },
  leg.gait, m.spec.scale, leg.speed, leg.to)
}

// The room records a stand in quarter metres. Use the first print in
// that square on both clients, including the client that chose it.
function print(leg: CreatureLeg, x: number, z: number) {
  const p = leg.path
  for (let k = 0; k < p.n; k++) {
    if (toQuarters(p.x[k]) === x && toQuarters(p.z[k]) === z) return k
  }
  return -1
}

// Distance from a hull to the whole step, including a bumper between samples.
// Each endpoint is in the same (unwrapped) world image as the last one.
export function crosses(v: WorldPerson, size: number, reach: number,
  ax: number, az: number, bx = ax, bz = az) {
  const x = wrapDelta(ax, v.x, size), z = wrapDelta(az, v.z, size)
  const dx = bx-ax, dz = bz-az, d = dx*dx + dz*dz
  const f = d ? Math.min(1, Math.max(0, (x*dx + z*dz) / d)) : 0
  return (x-f*dx)**2 + (z-f*dz)**2 < ((v.hull ?? v.radius ?? 2) + reach)**2
}

/** Keep the approved trail, shortening it from the lake end. Come home on
 * those same prints, with the ordinary planted turn and original arrival.
 * No leg in the world's timetable is edited. */
function shorten(m: CreatureMember, cutoff: number, skipLap: boolean, turnAt: number) {
  const out = m.legs[m.legs.length-2], back = m.legs[m.legs.length-1]
  const home = pathSeat(back.path, true, { x: 0, z: 0, hx: 1, hz: 0 })
  if (cutoff === Infinity) return { ...m, ...home, legs: m.legs.slice(-2) }
  const legs = skipLap ? [] : m.legs.slice(0, -2)
  const distance = legDistance(out, cutoff - out.start - out.pre)
  const k = Math.min(out.path.n-1, Math.floor(distance / out.path.ds))
  const n = print(out, toQuarters(out.path.x[k]), toQuarters(out.path.z[k])) + 1
  if (n > 1) {
    const there = portion(m, out, 0, n), here = portion(m, back, back.path.n-n, n)
    there.start = out.start
    there.turn = out.turn
    here.start = back.start + span(back) - span(here)
    const p = there.path, q = here.path
    here.turn = turnOnSpot(m.spec, p.x[n-1], p.z[n-1], p.hx[n-1], p.hz[n-1], q.hx[0], q.hz[0], there.to)
    if (here.turn) here.turn.start = here.start - span(here.turn) - .1
    legs.push(there, here)
  } else if (out.turn) {
    // Turn both calves together while the file is stopped. The trailing
    // calf need not keep stepping round after the others have settled.
    legs.push({ ...out.turn, start: Math.min(out.turn.start, turnAt) })
    const p = out.path
    const face = turnOnSpot(m.spec, home.x, home.z, p.hx[0], p.hz[0], home.hx, home.hz, 0)
    if (face) {
      face.start = back.start + span(back) - span(face)
      legs.push(face)
    }
  }
  return { ...m, ...home, legs }
}

// Cut the whole file at one instant, before the first body reaches a hull.
// Derive this instant from the paths and the shared cars, never from the
// frame on which this observer started watching or last saw a brake light.
function firstApproach(leg: CreatureLeg, reach: number, cars: readonly WorldPerson[], size: number) {
  const p = leg.path
  for (let k = 1; k < p.n; k++) {
    if (!cars.some(v => crosses(v, size, reach, p.x[k-1], p.z[k-1], p.x[k], p.z[k]) ||
      // A slow rolling driver can reach the trail before the herd does.
      crosses(v, size, reach + p.ds, p.x[k], p.z[k],
        p.x[k] - (v.vx ?? 0)*leg.move, p.z[k] - (v.vz ?? 0)*leg.move))) continue
    const s = (k-1)*p.ds, ramp = leg.ramp
    const time = s < .5 * leg.speed * ramp ? Math.sqrt(2*s*ramp/leg.speed) : s/leg.speed + .5*ramp
    return leg.start + leg.pre + time
  }
  return Infinity
}

/** When both ends are occupied, reserve a clear stand for each member
 * from the same dry ground its route planner checked. */
function refuge(group: CreatureGroup, cars: readonly WorldPerson[], size: number) {
  const taken: (CreatureSeat & { r: number })[] = []
  for (const m of group.members) {
    const r = radius(m), path = m.legs[m.legs.length-1].path
    function free(x: number, z: number) {
      return !cars.some(v => crosses(v, size, r + .2, x, z)) &&
        !taken.some(p => (p.x-x)**2 + (p.z-z)**2 < (r+p.r)**2)
    }
    let place: CreatureSeat | undefined
    for (let k = path.n-1; k >= 0; k--) {
      if (!free(path.x[k], path.z[k])) continue
      place = { x: path.x[k], z: path.z[k], hx: path.hx[k], hz: path.hz[k] }
      break
    }
    const grid = group.grid
    if (!place && grid) {
      let nearest = Infinity
      for (let k = 0; k < grid.clearance.length; k++) {
        if (grid.clearance[k] < r + grid.cell) continue
        const x = grid.corner[0] + (k%grid.n+.5)*grid.cell, z = grid.corner[1] + (Math.floor(k/grid.n)+.5)*grid.cell
        const d = (m.x-x)**2 + (m.z-z)**2
        if (d >= nearest || !free(x,z)) continue
        nearest = d
        place = { x, z, hx: m.hx, hz: m.hz }
      }
    }
    if (!place) return
    taken.push({ ...place, r })
  }
  return group.members.map((m,i) => ({ ...m, ...taken[i], legs: [] }))
}

// A hold is an ordinary aside with the same origin and destination. Its
// return follows the tested trail to water. The general detour grid stops
// short of the wet edge, so it cannot supply that last part of the walk.
function resume(m: CreatureMember, e: CreatureEvent, arrival: number, turnAt: number) {
  const out = m.legs[m.legs.length-2], back = m.legs[m.legs.length-1]
  const k = print(out, e.x, e.z)
  if (k < 0 || k >= out.path.n-1 || arrival >= (back.turn ?? back).start) return
  const legs = m.legs.slice(0, -2)
  const walk = portion(m, out, k, out.path.n-k)
  walk.start = arrival - span(walk)
  if (walk.start < out.start) return
  if (k) {
    const first = portion(m, out, 0, k+1)
    first.turn = out.turn
    first.start = out.start
    first.to = 0
    if (first.start + span(first) > walk.start) return
    legs.push(first)
  } else if (out.turn) walk.turn = { ...out.turn, start: Math.min(out.turn.start, turnAt) }
  legs.push(walk, back)
  return { ...m, legs }
}

/** A parked car can outlast a whole excursion. An observer joining after
 * departure reconstructs the shortened outing on the same room clock. */
export function meadowPassage(group: CreatureGroup, ground: CreatureGround, size: number,
  clock: (t: number) => number = t => t % group.cycle) {
  const { members } = group, centre = members[0]
  const turnAt = Math.min(...members.filter(m => m.legs.length > 2)
    .map(m => m.legs[m.legs.length-2].turn?.start ?? Infinity))
  const cars: WorldPerson[] = []
  const holds: ({ end: number; member: CreatureMember } | undefined)[] = []
  let signature = '', shown = NaN, last = NaN
  let route: { groups: CreatureGroup[] } | undefined, stopped: CreatureGroup | undefined
  let dirty = false
  function accept(e: CreatureEvent) {
    if (!e.from || e.after || e.x !== e.from[0] || e.z !== e.from[1]) return false
    const member = resume(members[e.member], e, clock(e.end), turnAt)
    if (!member) return false
    holds[e.member] = { end: e.end, member }
    dirty = true
    return true
  }
  function reserve(t: number, phase: number, waiting: CreatureGroup, car: WorldPerson) {
    const room = creatureRoom()
    if (room && !room.speaksFor(car.id)) return
    const start = Math.ceil((t + CREATURE_EVENT_LEAD)*2)/2
    const records: CreatureEvent[] = []
    for (const [i, m] of members.entries()) {
      const out = m.legs[m.legs.length-2], rest = waiting.members[i]
      const there = rest.legs.find(l => l.to === out.to)
      const k = there ? there.path.n-1 : 0
      if (k >= out.path.n-1 || (room && creatureKept(key, 0, i, car.id, t, start) === undefined)) return
      const x = toQuarters(out.path.x[k]), z = toQuarters(out.path.z[k])
      // The cow and both calves start together, in the same order as
      // their meadow prints. A calf leaving first overtakes the cow.
      const cow = members[1]
      const delay = i ? Math.max(0, cow.legs[cow.legs.length-2].start - phase) : 0
      const walk = portion(m, out, k, out.path.n-k)
      const end = Math.ceil((start + 10 + delay + span(walk))*64)/64
      const e: CreatureEvent = { plan: key, group: 0, member: i, kind: CREATURE_ASIDE,
        start, end, who: car.id, x, z, from: [x,z] }
      if (!creatureTripFits(e) || !resume(m, e, clock(end), turnAt)) return
      records.push(e)
    }
    for (const e of records) {
      if (room) room.send(e)
      else accept(e)
    }
  }
  function choose(away: number) {
    if (!cars.length) return
    const occupied = (m: CreatureMember, k: number) => {
      const p = m.legs[m.legs.length-1].path
      return cars.some(v => crosses(v, size, radius(m)+.2, p.x[k], p.z[k]))
    }
    // A driver across an agreed return has parked on an empty print.
    // Only the returning animal waits there. Its neighbours stay put.
    if (members.some((m, i) => !(away & (1 << i)) && occupied(m, m.legs[m.legs.length-1].path.n-1))) {
      const clearBank = members.every(m => !occupied(m, 0))
      const seats = clearBank ? members.map(m => ({ ...m,
        ...pathSeat(m.legs[m.legs.length-2].path, true, { x: 0, z: 0, hx: 1, hz: 0 }), legs: [] })) : refuge(group, cars, size)
      return seats && { ...group, members: seats }
    }
    let cutoff = Infinity, skipLap = false
    for (const m of members) {
      if (m.legs.length > 2 && firstApproach(m.legs[0], radius(m)+.2, cars, size) < Infinity) skipLap = true
      const leg = m.legs[m.legs.length-2]
      cutoff = Math.min(cutoff, firstApproach(leg, radius(m)+.2, cars, size))
    }
    if (!skipLap && cutoff === Infinity) return
    // They browse on dry ground when they have stopped short of water.
    const stops = cutoff === Infinity ? group.stops : group.stops.map(s => ({ ...s, activity: 'graze' as const }))
    return { ...group, stops, members: members.map(m => shorten(m, cutoff, skipLap, turnAt)) }
  }
  function advance(t: number, phase: number, vehicles: readonly WorldPerson[], away = 0) {
    cars.length = 0
    for (const v of vehicles) {
      if (!parked(v)) continue
      const dx = wrapDelta(centre.x, v.x, size), dz = wrapDelta(centre.z, v.z, size)
      if (dx*dx+dz*dz <= 32**2 && Math.abs(v.y-ground(centre.x+dx, centre.z+dz)) <= 4) cars.push(v)
    }
    // A stopped chassis can rock by millimetres. Keep the same prints.
    const key = !cars.length ? '' : away + '/' + cars.map(v =>
      [Math.round(v.x*32), Math.round(v.z*32), v.hull ?? v.radius, Math.round((v.vx ?? 0)*32),
        Math.round((v.vz ?? 0)*32)].join(',')).sort().join('/')
    const cold = !(t-last >= 0 && t-last <= 1)
    const together = phase <= 3 || (phase >= 28 && phase <= 38) || phase >= 136
    for (let i = 0; i < holds.length; i++) {
      if (holds[i] && t >= holds[i]!.end) { holds[i] = undefined; dirty = true }
    }
    const held = holds.some(Boolean)
    if (cold || (key !== signature && (cars.length || together || !stopped || held))) {
      const changed = choose(away)
      const first = members[0].legs[0]
      if (!cold && !stopped && changed && !away && !held && changed.stops !== group.stops &&
          phase >= first.start && phase < first.start + span(first)) {
        // Each game asks through its own parked car and the room takes the first to ask. The first
        // in the list can belong to a hidden tab, which asks for nothing (#2056).
        const room = creatureRoom(), own = room ? cars.find(v => room.speaksFor(v.id)) : cars[0]
        if (own) reserve(t, phase, changed, own)
      }
      // The refuge is a place to open a world. A herd already on the
      // trail must stop on its own prints, even with both ends blocked.
      if (cold || !changed || changed.members.some(m => m.legs.length)) stopped = changed
      dirty = true
      signature = key
    }
    if (dirty) {
      const active = stopped ?? (held ? { ...group, members: members.map((m, i) => holds[i]?.member ?? m) } : undefined)
      route = active ? { groups: [active] } : undefined
      dirty = false
    }
    last = t
    shown = phase
    return route
  }

  // A meet link can preview another hour without advancing the room clock.
  return { advance, accept, at: (t: number, phase: number) => last === t && shown === phase ? route : undefined }
}
