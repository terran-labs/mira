/** One day on Glacial. Add a walk from a stop on the original round to the
 * family's seats. Walk the same tracks in reverse to leave in the morning.
 * Both walks are ordinary plan legs so a room can rebuild a visitor's trip. */
import { sunSpatialScale } from '../../../../shared/params'
import { sunDayEpoch, sunNightShare } from '../../sky/dayParams'
import { sunTimeOfDay } from '../../sky/skyParams'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { legDistance, legOn, sideTrip, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { pathSeat } from '../pose'
import type { ResidentHome } from './habitat'
import type { YetiGathering } from './yetiLife'
import { coatRadius } from './yetiCrowd'
import { outsideTrack } from './yetiPassage'
import { rackX } from '../../yetiCamp/layout'
import { YETI_MAX_SLOPE } from './yetiSpecies'

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const end = (path: CreaturePath) => pathSeat(path, true, { x: 0, z: 0, hx: 1, hz: 0 })
const reverse = (path: CreaturePath): CreaturePath => ({
  n: path.n, ds: path.ds, length: path.length, u: new Float64Array(path.n),
  x: path.x.slice().reverse(), z: path.z.slice().reverse(),
  hx: path.hx.slice().reverse().map(v => -v), hz: path.hz.slice().reverse().map(v => -v),
})

/** Keep a clear disc around the fire and the parking spot, and enter between
 * the sleds. Keep the same exclusions for subsequent visits and steps aside. */
function campGrid(group: CreatureGroup, site: YetiGathering) {
  if (!group.grid) return
  const { n, cell, corner: [x0, z0] } = group.grid
  const clearance = group.grid.clearance.slice()
  const { hearth, approach, parking } = site
  const px = parking.x - hearth.x, pz = parking.z - hearth.z
  // The planner steers away from small clearances. With a binary mask it
  // chose the shortest way round a blocked corner and the feet cut across it.
  const shoulder = Math.max(...group.members.map(m => m.spec.scale * m.spec.species.radius))
  const corner = cell * Math.SQRT1_2
  for (let k = 0; k < clearance.length; k++) {
    const x = x0 + (k % n + .5) * cell - hearth.x
    const z = z0 + (Math.floor(k / n) + .5) * cell - hearth.z
    const d = x*x + z*z
    if (d > 18 * 18) continue
    const along = x * approach.x + z * approach.z, across = x * approach.z - z * approach.x
    // The visitor sign is the frontmost object, at 4.25 m along the approach.
    // Allow room to walk around the car before turning into the opening.
    const radius = Math.sqrt(d)
    const room = Math.max(5.6 - radius, radius - 9.5, along - 4.9, Math.min(along, 4 - Math.abs(across)))
    // Inside the surveyed clearing the outer row uses the cell centre.
    // Keep the full corner allowance around the fire and parked car.
    const free = Math.min(room + (radius < 5.6 ? corner : 0), radius - 1.6, Math.hypot(x - px, z - pz) - 3.3) - corner
    clearance[k] = free < shoulder ? 0 : Math.min(clearance[k], free)
  }
  return { ...group.grid, clearance }
}

interface Walk {
  into: CreatureLeg
  outside: Pick<CreaturePath, 'x' | 'z'>
  face?: CreatureLeg
  back: CreatureLeg
  home?: CreatureLeg
  radius: number
}

/** Compare centres throughout both walks including the time spent waiting
 * for another walker. A disc includes the reach of a turn in either direction. */
function clearOf(a: Pick<Walk, 'into' | 'radius' | 'outside'>, b: Walk, delay: number, parked = false) {
  const x = a.into, y = b.into
  const p = parked ? a.outside : x.path, q = parked ? b.outside : y.path
  if (parked && p === x.path && q === y.path) return true
  const finish = Math.max(delay + x.move, y.start + y.move)
  const reach = parked ? a.radius + b.radius + .02 : (a.radius + b.radius) * .93 + .08
  for (let t = 0; t <= finish; t += .1) {
    const i = Math.min(x.path.n - 1, Math.round(legDistance(x, t - delay) / x.path.ds))
    const j = Math.min(y.path.n - 1, Math.round(legDistance(y, t - y.start) / y.path.ds))
    if (parked && p.x[i] === x.path.x[i] && p.z[i] === x.path.z[i] &&
      q.x[j] === y.path.x[j] && q.z[j] === y.path.z[j]) continue
    const dx = p.x[i] - q.x[j], dz = p.z[i] - q.z[j]
    if (dx*dx + dz*dz < reach*reach) return false
  }
  return true
}

function walks(group: CreatureGroup, site: YetiGathering, report?: (reason: string) => void) {
  const grid = campGrid(group, site)
  if (!grid || group.members.some(m => !m.legs.length)) return
  const camp = group.stops.length, routes = new Array<Walk>(group.members.length)
  const starts = group.members.map(m => end(m.legs.find(leg => leg.to === site.stop)!.path))
  const sizes = group.members.map(m => m.spec.scale * m.spec.species.radius)
  const trial = { ...group, grid: { ...grid, clearance: grid.clearance.slice() } }
  // Fill both sides of the circle from the back. In family order the first
  // adolescent sat down in the narrow aisle the younger child still needed.
  // Keep the seats and the room indices fixed, only change who goes first.
  const { hearth, approach } = site
  const depth = site.seats.map(s => (s.x - hearth.x)*approach.x + (s.z - hearth.z)*approach.z)
  const across = (p: { x: number; z: number }) => (p.x - hearth.x)*approach.z - (p.z - hearth.z)*approach.x
  // A walker catching up from behind can cut through the shelter or
  // get pinned behind the sleds. Only use a rear approach if the entire
  // waiting file is already beyond the rack on the open side.
  const stop = group.stops[site.stop]
  const forward = (stop.x - hearth.x) * approach.x + (stop.z - hearth.z) * approach.z
  if (forward < -1e-6 && starts.some(p => across(p) > rackX)) return
  const origin = starts[0], side = across(origin)
  const front = (origin.x - hearth.x)*approach.x + (origin.z - hearth.z)*approach.z
  const lateral = Math.abs(side) > Math.abs(front)
  // Fill the near side first on a bend. Otherwise someone waiting for
  // a near seat can block the crossing walker at the gathering stop.
  // Both front seats still wait until the crossing is clear.
  const file = (i: number) => !lateral ? 0 : depth[i] > 3 ? 2 : across(site.seats[i]) * side > 0 ? 0 : 1
  const order = starts.map((_, i) => i).sort((a, b) => file(a) - file(b) || depth[a] - depth[b] || a - b)
  let duration = 0, previous = -1
  for (const i of order) {
    const member = group.members[i]
    const { spec } = member, { species, scale } = spec
    const from = starts[i], seat = site.seats[i]
    // Those ahead in the file may already be sitting. Those behind it may
    // not yet have moved. Only reserve their cells in the planning copy.
    const { n, cell, corner: [x0, z0] } = grid
    const first = Math.floor((from.z - z0) / cell) * n + Math.floor((from.x - x0) / cell)
    // The existing stop may be clear of the vehicle by less than half a
    // cell. Let it step out of its own cell and check the actual prints.
    const initial = grid.clearance[first]
    grid.clearance[first] = group.grid!.clearance[first]
    trial.grid.clearance.set(grid.clearance)
    for (let j = 0; j < starts.length; j++) {
      if (i === j) continue
      const other = routes[j] ? site.seats[j] : starts[j]
      const cx = (other.x - x0) / cell - .5, cz = (other.z - z0) / cell - .5
      const r = (sizes[i] + sizes[j] + 1.5) / cell
      for (let z = Math.ceil(cz-r); z <= cz+r; z++) for (let x = Math.ceil(cx-r); x <= cx+r; x++) {
        if (x < 0 || x >= n || z < 0 || z >= n) continue
        const free = Math.hypot(x-cx, z-cz) * cell - sizes[j] - .24
        const k = z*n + x
        trial.grid.clearance[k] = free < sizes[i] ? 0 : Math.min(trial.grid.clearance[k], free)
      }
    }
    // A walker starting on the other side crosses in the open space in
    // front of the fire, never behind the teacher's back.
    const sideOfSeat = (seat.x - hearth.x)*approach.z - (seat.z - hearth.z)*approach.x
    const cx = (hearth.x - x0) / cell - .5, cz = (hearth.z - z0) / cell - .5
    const r = Math.ceil(5.6 / cell)
    for (let z = Math.ceil(cz-r); z <= cz+r; z++) for (let x = Math.ceil(cx-r); x <= cx+r; x++) {
      if (x < 0 || x >= n || z < 0 || z >= n) continue
      const u = (x-cx)*cell, v = (z-cz)*cell
      if (u*u+v*v < 5.6*5.6 && u*approach.x + v*approach.z < 1.6 &&
        (u*approach.z - v*approach.x)*sideOfSeat < 0) trial.grid.clearance[z*n+x] = 0
    }
    const dx = seat.x - from.x, dz = seat.z - from.z, d = Math.sqrt(dx*dx + dz*dz)
    // A family standing in a knot can leave a narrow gap between two
    // neighbours. In that case timing below supplies the missing space.
    const gait = scale < .8 ? species.fast : species.walk
    const speed = Math.min(.84, gait.speed * scale)
    // Face the seat first. If the first step would enter a reserved cell,
    // turn in place before walking out of the group to either side.
    let walk: Walk | undefined, foundPath = false
    const blockedBy = report && new Set<number>()
    const divert = outsideTrack(site, member, i)
    for (const ground of [trial, { ...group, grid }]) {
      for (const side of [0, 1, -1, .5, -.5]) {
        const across = Math.sin(side * Math.PI / 2), along = Math.cos(side * Math.PI / 2)
        const hx = (along * dx - across * dz) / d, hz = (along * dz + across * dx) / d
        const path = sideTrip(ground, i, from.x, from.z, hx, hz, seat.x, seat.z)
        if (!path) continue
        const { parking, hearth } = site
        if (path.x.some((x, k) => Math.hypot(x - parking.x, path.z[k] - parking.z) < 3.3 + sizes[i] ||
          Math.hypot(x - hearth.x, path.z[k] - hearth.z) < 1.6 + sizes[i])) continue
        const outside = divert ? divert(path) : path
        if (!outside) continue
        foundPath = true
        const into = legOn(path, gait, scale, speed, camp)
        const candidate = { into, outside, radius: sizes[i] }
        // Reserve the entrance in depth order. A shorter outside path
        // cannot let a front sitter overtake the neighbour behind it.
        // Check both ordinary and parked tracks with this delay in place.
        const gap = previous < 0 ? 0 : 2 + (coatRadius(i) + coatRadius(previous)) /
          Math.min(into.speed, routes[previous].into.speed)
        // A walker coming from the other side has to circle the stones
        // before the following neighbour can turn into the same opening.
        const row = duration + gap - into.move
        let delay = Math.max(spec.lag, row)
        let latest = Math.max(delay, duration + 2)
        // One timetable for both paths, independent of traffic on this client.
        // Allow at most five extra .8 s beats after the first ordinary opening.
        while (delay <= latest) {
          if (routes.every((other, j) => {
            if (clearOf(candidate, other, delay)) return true
            blockedBy?.add(j)
            return false
          })) {
            latest = Math.min(latest, delay + 4)
            if (routes.every(other => clearOf(candidate, other, delay, true))) break
          }
          delay += .8
        }
        if (delay > latest) continue
        into.start = delay
        walk = { ...candidate, back: legOn(reverse(path), gait, scale, speed, site.stop) }
        break
      }
      if (walk) break
    }
    grid.clearance[first] = initial
    if (!walk) {
      const cause = foundPath ? 'clear departure past ' + Array.from(blockedBy ?? []).join(', ') : 'walkable path'
      report?.(`Walker ${i} found no ${cause} from ${from.x},${from.z} to ${seat.x},${seat.z}`)
      return
    }
    const { into, back } = walk, { path } = into
    const arrive = end(path), leave = end(back.path)
    into.turn = turnOnSpot(spec, from.x, from.z, from.hx, from.hz, path.hx[0], path.hz[0], camp)
    back.turn = turnOnSpot(spec, seat.x, seat.z, seat.hx, seat.hz, back.path.hx[0], back.path.hz[0], site.stop)
    walk.face = turnOnSpot(spec, seat.x, seat.z, arrive.hx, arrive.hz, seat.hx, seat.hz, camp)
    walk.home = turnOnSpot(spec, from.x, from.z, leave.hx, leave.hz, from.hx, from.hz, site.stop)
    duration = Math.max(duration, into.start + into.move)
    routes[i] = walk
    previous = i
  }
  // Mirror the instant of the first and last moving footfall. Turning and
  // planting both feet can take different amounts of time at the two ends.
  const pad = 6
  for (const { into, face, back, home } of routes) {
    back.start = pad + duration - (into.start + into.move) - back.pre
    into.start += pad - into.pre
    for (const leg of [into, back]) if (leg.turn) leg.turn.start = leg.start - span(leg.turn) - .1
    if (face) face.start = into.start + span(into) + .1
    if (home) home.start = back.start + span(back) + .1
  }
  return { routes, duration: duration + 2 * pad, grid }
}

function shifted(leg: CreatureLeg, offset: number): CreatureLeg {
  return { ...leg, start: offset + leg.start, turn: leg.turn && shifted(leg.turn, offset) }
}

function campClock(home: ResidentHome, size: number, plan: (day: number, daylight: number, phase: number,
  frozenDay: boolean, rest: { arrive: number; leave: number }) => void) {
  const rest = { arrive: 0, leave: 0 }
  let lastDay = NaN, start = NaN, epoch = NaN, night = NaN, spatial = NaN
  function sync() {
    const day = effectiveDayLength()
    if (lastDay === day && start === sunTimeOfDay.value && epoch === sunDayEpoch.value &&
      night === sunNightShare.value && spatial === sunSpatialScale.value) return
    lastDay = day
    start = sunTimeOfDay.value
    epoch = sunDayEpoch.value
    night = sunNightShare.value
    spatial = sunSpatialScale.value
    // At the day clock's anchor we know the solar hour and can read the
    // family's longitude offset, including when the world clock is stopped.
    const local = hourWhere(home.x, size, epoch)
    const dawn = cyclePhaseFromSolarHour(6.75 - (local - start))
    const dusk = cyclePhaseFromSolarHour(17 - (local - start))
    const daylight = ((dusk - dawn + 1) % 1) * day
    const phase = day ? ((cyclePhaseFromSolarHour(start) - dawn + 2) * day - epoch % day) % day : 0
    plan(day, daylight, phase, !day && local >= 7 && local < 17, rest)
  }
  sync()
  return { rest, sync }
}

/** When the file cannot reach the fire, keep each walker in its own part
 * of the circle. By day they take turns rising to watch a neighbour or
 * play in the snow. The ordinary steps turn them back for the evening. */
export function localRound(home: ResidentHome, site: YetiGathering, size: number) {
  const { group } = home
  group.grid = campGrid(group, site)
  group.stops = (['look', 'graze', 'rest'] as const).map(activity => ({ ...site.hearth, activity }))
  return campClock(home, size, (day, daylight, phase, frozenDay, rest) => {
    group.cycle = day || 90
    group.phase = phase
    const awake = frozenDay ? group.cycle : daylight
    rest.arrive = awake
    rest.leave = group.cycle
    group.members.forEach((member, i) => {
      const { x, z, hx, hz } = site.seats[i]
      const legs: CreatureLeg[] = []
      Object.assign(member, { x, z, hx, hz, legs })
      if (awake < 32) return
      const side = member.seed & 1 ? .8 : -.8
      const dx = .6 * hx - side * hz, dz = .6 * hz + side * hx
      const out = turnOnSpot(member.spec, x, z, hx, hz, dx, dz, i % 2)!
      const back = turnOnSpot(member.spec, x, z, dx, dz, hx, hz, 2)!
      const rounds = Math.min(12, Math.max(1, Math.floor(awake / 70)))
      const span = awake / rounds
      for (let n = 0; n < rounds; n++) {
        const start = span * (n + .1 + .35 * ((member.seed >>> 0) % 101) / 100)
        legs.push(shifted(out, start), shifted(back, start + span * .32))
      }
    })
  })
}

/** The whole family is seated from arrive to leave, in group cycle seconds.
 * A frozen evening holds them at the hearth. A frozen day keeps the old round. */
export function campRound(home: ResidentHome, site: YetiGathering, size: number, report?: (reason: string) => void,
  ground?: (x: number, z: number) => number) {
  const { group } = home
  const planned = walks(group, site, report)
  if (!planned) return
  const { routes, duration, grid } = planned
  // Extra sites can be farther from a stop. Check the actual footpath
  // between grid samples before committing to a different walk.
  if (ground) for (const { into: { path: p } } of routes) {
    for (let i = 1; i < p.n; i++) {
      const rise = Math.abs(ground(p.x[i], p.z[i]) - ground(p.x[i-1], p.z[i-1]))
      if (rise > YETI_MAX_SLOPE * Math.hypot(p.x[i] - p.x[i-1], p.z[i] - p.z[i-1])) return
    }
  }
  const original = group.members.map(m => ({ ...m }))
  // The elder and the two smallest children keep the rear seats in sight
  // of the approach. Preserve member indices for room events and let the
  // same passage code handle a parked vehicle throughout the day.
  const host = (i: number) => i === 0 || i === 3 || i === 5
  function stay(i: number) {
    const { x, z, hx, hz } = site.seats[i]
    Object.assign(group.members[i], { x, z, hx, hz, legs: [] })
  }
  const slots = group.stops.map((_, i) => {
    const s = (i + site.stop) % group.stops.length
    const legs = original.map(m => m.legs[s])
    const begin = Math.min(...legs.map(l => (l.turn ?? l).start))
    const finish = Math.max(...legs.map(l => l.start + span(l)))
    return { legs, begin, span: finish - begin }
  })
  const cycle = group.cycle, phase = group.phase
  const minimum = slots.reduce((sum, slot) => sum + slot.span + 3, 0)
  group.grid = grid
  group.stops.push({ x: site.hearth.x, z: site.hearth.z, activity: 'rest' })
  return campClock(home, size, (day, daylight, offset, frozenDay, rest) => {
    const available = daylight - 2 * duration
    if (frozenDay) {
      group.cycle = cycle
      group.phase = phase
      rest.arrive = rest.leave = 0
      group.members.forEach((m, i) => host(i) ? stay(i) : Object.assign(m, original[i]))
      return
    }
    group.cycle = day || cycle
    group.phase = offset
    rest.arrive = daylight
    rest.leave = group.cycle
    // No running to keep up with an artificially short day.
    if (available < 8) {
      rest.arrive = 0
      group.members.forEach((_, i) => stay(i))
      return
    }
    group.members.forEach((member, i) => {
      if (host(i)) return stay(i)
      const { back, home: turnHome, into, face } = routes[i]
      const legs = [back]
      if (turnHome) legs.push(turnHome)
      if (available >= minimum) {
        // Each travel window keeps all ten original starts and speeds. Spread
        // surplus daylight across stops, repeating the round on longer days.
        const laps = Math.max(1, Math.floor(available / cycle))
        // Wait together at the last stop. Give a walker who went round
        // the back of the group time to rejoin before the file sets off.
        const regroup = Math.min(36, available / laps - minimum)
        const wait = (available / laps - minimum - regroup) / slots.length
        let time = duration
        for (let round = 0; round < laps; round++) for (const slot of slots) {
          time += wait + 3
          legs.push(shifted(slot.legs[i], time - slot.begin))
          time += slot.span
          if (slot === slots[slots.length - 1]) time += regroup
        }
      }
      legs.push(shifted(into, daylight - duration))
      if (face) legs.push(shifted(face, daylight - duration))
      // A short day parked each walker at its seat. On a longer day
      // restore the same starting place and heading a new arrival gets.
      Object.assign(member, original[i], { legs })
    })
  })
}
