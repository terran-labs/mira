/** Each forager has a private trail beyond the camp and a reserved time
 * to cross the shared entrance. A visitor can sample any leg on arrival. */
import { sunSpatialScale } from '../../../../shared/params'
import { drain, type SliceStep } from '../../../core/sliced'
import { sunDayEpoch, sunNightShare } from '../../sky/dayParams'
import { sunTimeOfDay } from '../../sky/skyParams'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../../sky/dayCycle'
import { hourWhere } from '../../sky/hourWhere'
import { legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { pathSeat } from '../pose'
import type { ResidentHome } from './habitat'
import type { YetiGathering } from './yetiLife'
import { coatRadius } from './yetiCrowd'
import { outsideTrack } from './yetiPassage'
import { YETI_MAX_SLOPE } from './yetiSpecies'

const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const end = (path: CreaturePath) => pathSeat(path, true, { x: 0, z: 0, hx: 1, hz: 0 })
const reverse = (path: CreaturePath): CreaturePath => ({
  n: path.n, ds: path.ds, length: path.length, u: new Float64Array(path.n),
  x: path.x.slice().reverse(), z: path.z.slice().reverse(),
  hx: path.hx.slice().reverse().map(v => -v), hz: path.hz.slice().reverse().map(v => -v),
})

/** Keep visits off the fire, the parking spot and the camp furniture. */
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

type Point = { x: number; z: number }
type Offset = [across: number, along: number]

// Fill from the back. Each side has its own fan of waiting places beyond
// the lanterns, facing away from the parking space. The two front seats
// empty first at dawn, leaving the way clear for the rest of the family.
const file = [1, 4, 2, 6, 7, 9, 8]
const rows: Record<number, { angle: number; via: Offset[] }> = {
  1: { angle: 93, via: [[2.86, -2.26], [3.085, -1.6], [3.51, -.68], [3.55, .3], [3.5, 2.1]] },
  2: { angle: 62, via: [[3.63, 1.6]] },
  7: { angle: 31, via: [[3.68, 3.14]] },
  9: { angle: 0, via: [] },
  4: { angle: 90, via: [[3.99, .65], [3.55, 1.86], [2.92, 2.61], [2.36, 3.1], [2.15, 3.74]] },
  6: { angle: 45, via: [[3.33, 3.13]] },
  8: { angle: 0, via: [] },
}

// Round the corners, then resample by distance so legOn and the feet
// agree on how far the body has walked even in the bend by the fire.
function track(points: Point[]): CreaturePath {
  for (let pass = 0; pass < 3; pass++) {
    const curve = [points[0]]
    for (let i = 1; i < points.length; i++) {
      const a = points[i - 1], b = points[i]
      for (const t of [.25, .75]) curve.push({ x: a.x + (b.x-a.x)*t, z: a.z + (b.z-a.z)*t })
    }
    curve.push(points[points.length - 1])
    points = curve
  }
  const distance = [0]
  for (let i = 1; i < points.length; i++) {
    const a = points[i - 1], b = points[i]
    distance.push(distance[i - 1] + Math.hypot(b.x-a.x, b.z-a.z))
  }
  const length = distance[distance.length - 1], n = 1 + Math.ceil(length / .05), ds = length / (n - 1)
  const x = new Float64Array(n), z = new Float64Array(n), hx = new Float64Array(n), hz = new Float64Array(n)
  for (let i = 0, k = 1; i < n; i++) {
    const d = Math.min(length, i * ds)
    while (distance[k] < d) k++
    const a = points[k - 1], b = points[k], t = (d-distance[k-1])/(distance[k]-distance[k-1])
    x[i] = a.x + (b.x-a.x)*t
    z[i] = a.z + (b.z-a.z)*t
  }
  for (let i = 0; i < n; i++) {
    const l = Math.max(0, i-2), r = Math.min(n-1, i+2)
    const dx = x[r]-x[l], dz = z[r]-z[l], d = Math.hypot(dx, dz)
    hx[i] = dx / d
    hz[i] = dz / d
  }
  return { n, x, z, hx, hz, length, ds, u: new Float64Array(n) }
}

// The nearest point of every segment must clear the reserved disc.
// Checking only the samples would miss a grazing contact between them.
function misses(path: Pick<CreaturePath, 'x' | 'z'>, p: Point, r: number) {
  const { x, z } = path
  for (let k = 1; k < x.length; k++) {
    const ax = x[k-1] - p.x, az = z[k-1] - p.z, dx = x[k]-x[k-1], dz = z[k]-z[k-1]
    const t = Math.max(0, Math.min(1, -(ax*dx + az*dz) / (dx*dx + dz*dz || 1)))
    if ((ax + dx*t)**2 + (az + dz*t)**2 < r*r) return false
  }
  return true
}

function* walks(group: CreatureGroup, site: YetiGathering, ground?: (x: number, z: number) => number,
  report?: (reason: string) => void) {
  const grid = campGrid(group, site)
  if (!grid || group.members.some(m => !m.legs.length)) return
  const { hearth: h, approach: a, seats } = site
  const camp = group.stops.length
  const route = (i: number) => {
    const { spec, seed } = group.members[i], seat = seats[i]
    const { scale, species } = spec, gait = scale < .8 ? species.fast : species.walk
    const speed = Math.min(.84, gait.speed * scale)
    const leg = (path: CreaturePath, to: number) => legOn(path, gait, scale, speed, to)
    const sign = Math.sign((seat.x-h.x)*a.z - (seat.z-h.z)*a.x)
    const point = (u: number, v: number) => ({ x: h.x + sign*u*a.z + v*a.x, z: h.z + v*a.z - sign*u*a.x })
    const { angle, via } = rows[i], radians = angle * Math.PI / 180
    const ray = (d: number) => point(4.55 + d*Math.cos(radians), 8.55 + d*Math.sin(radians))
    const wait = ray(6)
    const path = track([seat, ...via.map(([u,v]) => point(u,v)), point(2.52, 4.35), point(2.4, 6.95), ray(0), wait])
    const back = leg(path, site.stop), into = leg(reverse(path), camp)
    const face = turnOnSpot(spec, seat.x, seat.z, -path.hx[0], -path.hz[0], seat.hx, seat.hz, camp)
    back.turn = turnOnSpot(spec, seat.x, seat.z, seat.hx, seat.hz, path.hx[0], path.hz[0], site.stop)
    const body = species.radius * scale
    const safe = (p: CreaturePath) => {
      const { n, cell, corner, clearance, clearPath } = group.grid!
      if (clearPath && !clearPath(p, body)) return false
      for (let k = 0; k < p.n; k++) {
        const x = Math.floor((p.x[k]-corner[0])/cell), z = Math.floor((p.z[k]-corner[1])/cell)
        if (x < 0 || z < 0 || x >= n || z >= n || clearance[z*n+x] < body) return false
        if (ground && k && Math.abs(ground(p.x[k], p.z[k])-ground(p.x[k-1], p.z[k-1])) > YETI_MAX_SLOPE*p.ds) return false
      }
      return misses(p, site.parking, 3.3 + body)
    }
    const outside = outsideTrack(site, group.members[i], i)
    const parked = outside ? outside(into.path) : into.path
    // Beyond the wait, each trail continues out along its own ray.
    // Distances to every other ray increase from here on. Stop short
    // of a trunk, steep ground or the edge of the surveyed range.
    let forage: CreatureLeg | undefined
    for (let d = 14 + (seed >>> 0) % 7; d >= 10; d -= 3) {
      const p = track([wait, ray(d)])
      if (safe(p)) { forage = leg(p, (site.stop + 1) % camp); break }
    }
    return { i, back, into, face, wait, parked, forage, free: safe(path) }
  }
  const routes: ReturnType<typeof route>[] = []
  for (const i of file) {
    routes.push(route(i))
    yield
  }

  // The waiting places stay clear even when every one of them is occupied.
  // A neighbor deeper in the circle is already seated on the way in, and
  // still seated on the way out. An unreachable seat stays occupied too.
  const home = new Set(group.members.map((_, i) => i))
  for (let k = routes.length - 1; k >= 0; k--) {
    const { i, into, parked, free } = routes[k]
    if (!free || !parked) { report?.('Blocked approach for ' + i); continue }
    const clear = (p: Point, r: number) => misses(into.path, p, r) && misses(parked, p, r)
    if (!clear(h, 1.99 + coatRadius(i)) ||
      routes.some(b => b.i !== i && !clear(b.wait, coatRadius(i) + coatRadius(b.i))) ||
      seats.some((s,j) => j !== i && home.has(j) && !clear(s, coatRadius(i) + coatRadius(j)))) {
      report?.('Occupied approach for ' + i)
      continue
    }
    home.delete(i)
  }
  return { routes: routes.filter(r => !home.has(r.i)), grid }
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

/** Give each transfer sole use of the entrance, including the turn to
 * sit. All decisions land on the room clock. creaturePose interpolates
 * each leg analytically, so there is no frame history to replay on join. */
export function campRound(home: ResidentHome, site: YetiGathering, size: number, report?: (reason: string) => void,
  ground?: (x: number, z: number) => number, allowPartial = false) {
  return drain(campRoundSteps(home, site, size, report, ground, allowPartial))
}

/** `campRound`, a walker at a time (#866). */
export function* campRoundSteps(home: ResidentHome, site: YetiGathering, size: number, report?: (reason: string) => void,
  ground?: (x: number, z: number) => number, allowPartial = false): Generator<SliceStep, ReturnType<typeof campClock> | undefined> {
  const { group } = home
  const planned = yield* walks(group, site, ground, report)
  if (!planned?.routes.length || (!allowPartial && planned.routes.length < file.length)) return
  const { routes, grid } = planned
  const cycle = group.cycle, phase = group.phase
  group.grid = grid
  group.stops.push({ x: site.hearth.x, z: site.hearth.z, activity: 'rest' })
  const tick = (time: number) => Math.ceil(time * 60) / 60
  const turnTime = (leg?: CreatureLeg) => leg ? span(leg) + .1 : 0
  const slot = ({ back, face }: typeof routes[number]) =>
    tick(span(back) + Math.max(turnTime(back.turn), turnTime(face)) + 2.2)
  return campClock(home, size, (day, daylight, offset, frozenDay, rest) => {
    // Use twilight on shorter days, sharing the extra time evenly between
    // dawn and dusk. Reserve at least two fifths of the day for rest.
    const need = routes.reduce((sum, route) => sum + 2 * slot(route), 24)
    const extra = Math.max(0, Math.min(day * .6, need) - daylight)
    daylight += extra
    offset += extra / 2
    group.cycle = frozenDay ? cycle : day || cycle
    group.phase = frozenDay ? phase : offset
    rest.arrive = frozenDay ? 0 : daylight
    rest.leave = frozenDay ? 0 : group.cycle
    group.members.forEach((member, i) => {
      const { x, z, hx, hz } = site.seats[i]
      Object.assign(member, { x, z, hx, hz, legs: [] })
    })
    let left = 2, right = Math.floor(daylight * 60) / 60 - 2
    // Reverse order on departure. On a short day the deeper seats stay
    // occupied instead of shortening the turns or making anyone run.
    for (let k = routes.length - 1; k >= 0; k--) {
      const { i, back, into, face, forage } = routes[k]
      const duration = slot(routes[k])
      if (!frozenDay && right - left < 2 * duration + 10) break
      const member = group.members[i], { spec } = member
      const legs: CreatureLeg[] = []
      const add = (leg: CreatureLeg, start: number, previous: CreatureLeg) => {
        const before = end(previous.path)
        const turn = turnOnSpot(spec, before.x, before.z, before.hx, before.hz,
          leg.path.hx[0], leg.path.hz[0], leg.to)
        if (turn) turn.start = start - turnTime(turn)
        legs.push({ ...leg, start, turn })
      }
      if (!frozenDay) {
        const leave = shifted(back, left + turnTime(back.turn))
        if (leave.turn) leave.turn.start = left
        legs.push(leave)
        left += duration
        right -= duration
      }
      // The meadow stays active on long days and when the sun is held
      // overhead. Every trip returns to this walker's own starting place.
      const from = frozenDay ? 0 : left, until = frozenDay ? cycle : right
      if (forage && until - from > 2 * span(forage) + 28 + spec.lag) {
        const homeward = legOn(reverse(forage.path), forage.gait, spec.scale, forage.speed, site.stop)
        const visits = Math.max(1, Math.floor((until - from) / (150 + spec.lag * 2)))
        const period = (until - from) / visits
        const pause = 8 + spec.lag / 2
        for (let j = 0; j < visits; j++) {
          const out = tick(from + period * j + pause)
          add(forage, out, legs.at(-1) ?? homeward)
          add(homeward, tick(from + period * (j + 1) - pause - span(homeward)), forage)
        }
      }
      if (!frozenDay) {
        add(into, right, legs.at(-1)!)
        if (face) legs.push(shifted(face, right + span(into) + .1))
      } else if (!legs.length) Object.assign(member, end(back.path))
      member.legs = legs
    }
    if (left === 2) rest.arrive = 0
  })
}
