import { wrapDelta } from '../../../../shared/wrap'
import type { WorldPerson } from '../../people'
import { legDistance, legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreatureMember } from '../plan'
import { pathSeat, type CreatureGround, type CreatureSeat } from '../pose'

export const parked = (v: WorldPerson) => (v.vx ?? 0) ** 2 + (v.vz ?? 0) ** 2 < .5 ** 2
const radius = (m: CreatureMember) => m.spec.species.radius * m.spec.scale
const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post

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
function shorten(m: CreatureMember, cutoff: number, skipLap: boolean) {
  const out = m.legs[m.legs.length-2], back = m.legs[m.legs.length-1]
  const home = pathSeat(back.path, true, { x: 0, z: 0, hx: 1, hz: 0 })
  if (cutoff === Infinity) return { ...m, ...home, legs: m.legs.slice(-2) }
  const legs = skipLap ? [] : m.legs.slice(0, -2)
  const distance = legDistance(out, cutoff - out.start - out.pre)
  const n = Math.min(out.path.n, Math.floor(distance / out.path.ds) + 1)
  if (n > 1) {
    const end = (leg: CreatureLeg, offset: number) => {
      const p = leg.path
      return legOn({ n, length: p.ds * (n-1), ds: p.ds, u: new Float64Array(n),
        x: p.x.subarray(offset, offset+n), z: p.z.subarray(offset, offset+n),
        hx: p.hx.subarray(offset, offset+n), hz: p.hz.subarray(offset, offset+n) },
      leg.gait, m.spec.scale, leg.speed, leg.to)
    }
    const there = end(out, 0), here = end(back, back.path.n-n)
    there.start = out.start
    there.turn = out.turn
    here.start = back.start + span(back) - span(here)
    const p = there.path, q = here.path
    here.turn = turnOnSpot(m.spec, p.x[n-1], p.z[n-1], p.hx[n-1], p.hz[n-1], q.hx[0], q.hz[0], there.to)
    if (here.turn) here.turn.start = here.start - span(here.turn) - .1
    legs.push(there, here)
  }
  return { ...m, ...home, legs }
}

// Cut the whole file at one instant, before the first body reaches a hull.
// Derive this instant from the paths and the shared cars, never from the
// frame on which this observer started watching or last saw a brake light.
function firstApproach(leg: CreatureLeg, reach: number, cars: readonly WorldPerson[], size: number) {
  const p = leg.path
  for (let k = 1; k < p.n; k++) {
    if (!cars.some(v => crosses(v, size, reach, p.x[k-1], p.z[k-1], p.x[k], p.z[k]))) continue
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

/** A parked car can outlast a whole excursion. An observer joining after
 * departure reconstructs the shortened outing on the same room clock. */
export function meadowPassage(group: CreatureGroup, ground: CreatureGround, size: number) {
  const { members } = group, centre = members[0]
  const cars: WorldPerson[] = []
  let signature = '', shown = NaN, last = NaN
  let route: { groups: CreatureGroup[] } | undefined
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
    return { ...group, stops, members: members.map(m => shorten(m, cutoff, skipLap)) }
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
      [Math.round(v.x*32), Math.round(v.z*32), v.hull ?? v.radius].join(',')).sort().join('/')
    const cold = !(t-last >= 0 && t-last <= 1)
    const together = phase <= 3 || (phase >= 28 && phase <= 38) || phase >= 136
    if (cold || (key !== signature && (cars.length || together || !route))) {
      const changed = choose(away)
      route = changed ? { groups: [changed] } : undefined
      signature = key
    }
    last = t
    shown = phase
    return route
  }

  // A meet link can preview another hour without advancing the room clock.
  return { advance, at: (t: number, phase: number) => last === t && shown === phase ? route : undefined }
}
