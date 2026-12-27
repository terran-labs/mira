/** Each forager has a private trail beyond the camp and a reserved time
 * to cross the shared entrance. A visitor can sample any leg on arrival. */
import { sunSpatialScale } from '../../../../shared/params'
import { sunDayEpoch, sunNightShare } from '../../sky/dayParams'
import { sunTimeOfDay } from '../../sky/skyParams'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../../sky/dayCycle'
import { dailyLightAt, hourWhere } from '../../sky/hourWhere'
import { legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { pathSeat } from '../pose'
import type { ResidentHome } from './habitat'
import type { YetiGathering } from './yetiLife'
import { hallTripSteps, type Hall, type HallTrip, type Trail } from './yetiHallWalk'
import { coatRadius } from './yetiCrowd'
import { outsideTrack } from './yetiPassage'
import { meadowTrails, misses, type Meadow } from './yetiForage'
import { DAY_PLAYER, harpSteps, installEvening, reserveHarp, type HarpSite, type HarpWork } from './yetiHarpWalk'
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

// Fill from the back and empty the front seats first at dawn.
const file = [1, 4, 2, 6, 7, 9, 8]
const rows: Record<number, Offset[]> = {
  1: [[2.86, -2.26], [3.085, -1.6], [3.51, -.68], [3.55, .3], [3.5, 2.1]],
  2: [[3.63, 1.6]],
  7: [[3.68, 3.14]],
  9: [],
  4: [[3.99, .65], [3.55, 1.86], [2.92, 2.61], [2.36, 3.1], [2.15, 3.74]],
  6: [[3.33, 3.13]],
  8: [],
}

function entrance(site: YetiGathering, i: number) {
  const { hearth: h, approach: a } = site, seat = site.seats[i]
  const sign = Math.sign((seat.x-h.x)*a.z - (seat.z-h.z)*a.x)
  const point = (u: number, v: number) => ({ x: h.x + sign*u*a.z + v*a.x, z: h.z + v*a.z - sign*u*a.x })
  const approach = [seat, ...rows[i].map(([u,v]) => point(u,v)), point(2.52, 4.35), point(2.4, 6.95), point(4.55, 8.55)]
  return { approach, point }
}

function* walks(group: CreatureGroup, site: YetiGathering, size: number, meadow: Meadow, allowPartial: boolean,
  report?: (reason: string) => void) {
  if (!group.grid || group.members.some(m => !m.legs.length)) return
  const { hearth: h, approach: a, seats } = site
  const camp = group.stops.length
  const choose = meadowTrails(h, size, meadow)
  const { ground } = meadow
  const walks = []
  for (const i of file) {
    yield
    const { spec } = group.members[i], seat = seats[i]
    const { scale, species } = spec, gait = scale < .8 ? species.fast : species.walk
    const speed = Math.min(.84, gait.speed * scale)
    const leg = (path: CreaturePath, to: number) => legOn(path, gait, scale, speed, to)
    const { approach, point } = entrance(site, i)
    const body = species.radius * scale
    const { n, cell, corner, clearance, clearPath } = group.grid!
    const onGrid = (px: number, pz: number) => {
      // Beyond the entrance keep the curve outside the lamps and present hut.
      const dx = px-h.x, dz = pz-h.z
      if (dx*dx+dz*dz < 12*12 && Math.abs(dx*a.z-dz*a.x) > 5 && dx*a.x+dz*a.z < 8) return false
      const x = Math.floor((px-corner[0])/cell), z = Math.floor((pz-corner[1])/cell)
      return x >= 0 && z >= 0 && x < n && z < n && clearance[z*n+x] >= body
    }
    const safe = (p: CreaturePath) => {
      let previous = 0
      for (let k = 0; k < p.n; k++) {
        const height = ground(p.x[k], p.z[k])
        if (k && Math.abs(height-previous) > YETI_MAX_SLOPE*p.ds) return false
        previous = height
      }
      if (clearPath && !clearPath(p, body)) return false
      return misses(p, point(4.98, 5.94), coatRadius(i) + .34) && misses(p, site.parking, 3.3 + body)
    }
    const trail = yield* choose(i, approach, species.turnRadius * scale, onGrid, safe)
    if (!trail) {
      report?.('Blocked approach for ' + i)
      if (!allowPartial) return
      continue
    }
    walks.push({ i, trail, leg, seat, spec })
  }
  const routes = []
  for (const { i, trail, leg, seat, spec } of walks) {
    yield
    const { back: path, forage: pick } = trail()
    const wait = end(path)
    const back = leg(path, site.stop), into = leg(reverse(path), camp)
    const face = turnOnSpot(spec, seat.x, seat.z, -path.hx[0], -path.hz[0], seat.hx, seat.hz, camp)
    back.turn = turnOnSpot(spec, seat.x, seat.z, seat.hx, seat.hz, path.hx[0], path.hz[0], site.stop)
    const outside = outsideTrack(site, group.members[i], i)
    const parked = outside ? outside(into.path) : into.path
    const forage = pick && leg(pick, (site.stop + 1) % camp)
    routes.push({ i, back, into, face, wait, parked, forage })
  }

  // The waiting places stay clear even when every one of them is occupied.
  // A neighbor deeper in the circle is already seated on the way in, and
  // still seated on the way out. An unreachable seat stays occupied too.
  const home = new Set(group.members.map((_, i) => i))
  for (let k = routes.length - 1; k >= 0; k--) {
    yield
    const { i, into, parked } = routes[k]
    if (!parked) { report?.('Blocked approach for ' + i); continue }
    const clear = (p: Point, r: number) => misses(into.path, p, r) && misses(parked, p, r)
    if (!clear(h, 1.99 + coatRadius(i)) ||
      routes.some(b => b.i !== i && !clear(b.wait, coatRadius(i) + coatRadius(b.i))) ||
      seats.some((s,j) => j !== i && home.has(j) && !clear(s, coatRadius(i) + coatRadius(j)))) {
      report?.('Occupied approach for ' + i)
      continue
    }
    home.delete(i)
  }
  const routesOut = routes.filter(r => !home.has(r.i))
  if (!routesOut.length || (!allowPartial && routesOut.length < file.length)) return
  return { routes: routesOut, grid: campGrid(group, site) }
}

function shifted(leg: CreatureLeg, offset: number): CreatureLeg {
  return { ...leg, start: offset + leg.start, turn: leg.turn && shifted(leg.turn, offset) }
}

function campClock(home: ResidentHome, size: number, plan: (day: number, daylight: number, phase: number,
  frozenDay: boolean, rest: { arrive: number; leave: number }, trip?: HallTrip, harp?: HarpSite) => void,
trails: (Trail & { wait?: ReturnType<typeof end> })[] = []) {
  let trip: HallTrip | undefined, harp: HarpSite | undefined, verse = 0
  const rest = { arrive: 0, leave: 0 }
  let lastDay = NaN, start = NaN, epoch = NaN, night = NaN, spatial = NaN, lastSunset = NaN
  function sync() {
    const day = effectiveDayLength()
    const { sunrise, sunset } = dailyLightAt(home, size)
    if (lastSunset === sunset && lastDay === day && start === sunTimeOfDay.value && epoch === sunDayEpoch.value &&
      night === sunNightShare.value && spatial === sunSpatialScale.value) return
    lastSunset = sunset
    lastDay = day
    start = sunTimeOfDay.value
    epoch = sunDayEpoch.value
    night = sunNightShare.value
    spatial = sunSpatialScale.value
    // At the day clock's anchor we know the solar hour and can read the
    // family's longitude offset, including when the world clock is stopped.
    const local = hourWhere(home.x, size, epoch)
    const leave = sunrise + .75, gather = sunset - 1
    const dawn = cyclePhaseFromSolarHour(leave - (local - start))
    const daylight = Math.max(0, gather - leave) * day / 24
    const phase = day ? ((cyclePhaseFromSolarHour(start) - dawn + 2) * day - epoch % day) % day : 0
    // A shortened day must still leave time for a real visit and for
    // night at the camp. Otherwise keep the ordinary meadow timetable.
    const visit = trip && day * 2/3 >= trip.outward + trip.inward + 34 ? trip : undefined
    plan(day, daylight, phase, !day && local >= leave && local < gather, rest, visit, harp)
    if (trip) trip.active = !!visit
    visit?.install(home.group, 2, rest.arrive-2)
    // The evening's pieces fall between the last return and the first departure.
    if (harp?.evening) installEvening(home.group, harp.evening, Math.max(rest.arrive, daylight), rest.leave, verse)
  }
  sync()
  return { rest, sync,
    /** The ice harp, last of all: nothing planned before it moves (#1437). */
    *addHarp(work: Omit<HarpWork, 'group' | 'reverse' | 'approach' | 'paths' | 'waits'>, seconds: number) {
      const paths: HarpWork['paths'] = trails.flatMap(({ i, back, forage }) =>
        [{ i, path: back.path, trodden: true }, ...(forage ? [{ i, path: forage.path }] : [])])
      if (trip) paths.push(...trip.lanes)
      harp = yield* harpSteps({ ...work, group: home.group, reverse, paths, approach: i => entrance(work.site, i).approach,
        waits: new Map(trails.flatMap(({ i, wait }) => wait && !trip?.includes(i) ? [[i, wait] as const] : [])) })
      if (!harp) return
      verse = seconds
      reserveHarp(home.group, harp)
      lastDay = NaN
      sync()
      return harp
    }, *connect(site: YetiGathering, meadow: Meadow, hall: Hall) {
    const group = home.group, camp = group.stops.length - 1
    trip = yield* hallTripSteps(group, site, hall, meadow, size, i => entrance(site, i).approach, reverse, camp + 1, camp, trails)
    if (trip) {
      // The last stop always means home, including when the day is shortened.
      group.stops.splice(camp, 0, { ...hall.hearth, activity: 'rest' })
      lastDay = NaN
      sync()
    }
    return trip
  } }
}

/** When the file cannot reach the fire, keep each walker in its own part
 * of the circle. By day they take turns rising to watch a neighbour or
 * play in the snow. The ordinary steps turn them back for the evening. */
export function localRound(home: ResidentHome, site: YetiGathering, size: number) {
  const { group } = home
  group.grid = campGrid(group, site)
  group.stops = (['look', 'graze', 'rest'] as const).map(activity => ({ ...site.hearth, activity }))
  return campClock(home, size, (day, daylight, phase, frozenDay, rest, trip) => {
    if (trip) daylight = Math.max(daylight, trip.outward + trip.inward + 34)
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
      const back = turnOnSpot(member.spec, x, z, dx, dz, hx, hz, group.stops.length - 1)!
      const rounds = Math.min(12, Math.max(1, Math.floor(awake / 70)))
      const span = awake / rounds
      for (let n = 0; n < rounds; n++) {
        const start = span * (n + .1 + .35 * ((member.seed >>> 0) % 101) / 100)
        legs.push(shifted(out, start), shifted(back, start + span * .32))
      }
    })
  })
}

/** Each walk along `path` with the walk back that follows it. */
function pairsAt(legs: readonly CreatureLeg[], path: CreaturePath) {
  return legs.flatMap((leg, i) => leg.path === path && legs[i + 1] ? [[leg, legs[i + 1]]] : [])
}

/** Give each transfer sole use of the entrance, including the turn to
 * sit. All decisions land on the room clock. creaturePose interpolates
 * each leg analytically, so there is no frame history to replay on join. */
export function campRound(home: ResidentHome, site: YetiGathering, size: number, report?: (reason: string) => void,
  meadow: Meadow = { plants: [], ground: () => 0, seed: site.seed }, allowPartial = false) {
  const job = campRoundSteps(home, site, size, report, meadow, allowPartial)
  for (;;) {
    const step = job.next()
    if (step.done) return step.value
  }
}

/** Let the sliced world loader pause between proposed bends. */
export function* campRoundSteps(home: ResidentHome, site: YetiGathering, size: number, report?: (reason: string) => void,
  meadow: Meadow = { plants: [], ground: () => 0, seed: site.seed }, allowPartial = false) {
  const { group } = home
  const planned = yield* walks(group, site, size, meadow, allowPartial, report)
  if (!planned) return
  const { routes, grid } = planned
  const cycle = group.cycle, phase = group.phase
  group.grid = grid
  group.stops.push({ x: site.hearth.x, z: site.hearth.z, activity: 'rest' })
  const tick = (time: number) => Math.ceil(time * 60) / 60
  const turnTime = (leg?: CreatureLeg) => leg ? span(leg) + .1 : 0
  const slot = ({ back, face }: typeof routes[number]) =>
    tick(span(back) + Math.max(turnTime(back.turn), turnTime(face)) + 2.2)
  return campClock(home, size, (day, daylight, offset, frozenDay, rest, trip, ice) => {
    // Use twilight on shorter days, sharing the extra time evenly between
    // dawn and dusk. Keep a third of the day for rest even on long detours.
    const file = trip ? routes.filter(r => !trip.includes(r.i)) : routes
    const need = Math.max(trip ? 34 + trip.outward + trip.inward : 0,
      file.reduce((sum, route) => sum + 2 * slot(route), 24 + (trip ? trip.shared.leave + trip.shared.arrive : 0)))
    const extra = Math.max(0, Math.min(day * 2 / 3, need) - daylight)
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
    const hours = { from: 0, until: 0 }
    let join: (() => void) | undefined
    let left = 2 + (trip?.shared.leave ?? 0)
    let right = Math.floor(daylight * 60) / 60 - 2 - (trip?.shared.arrive ?? 0)
    // Reverse order on departure. On a short day the deeper seats stay
    // occupied instead of shortening the turns or making anyone run.
    for (let k = file.length - 1; k >= 0; k--) {
      const { i, back, into, face, forage } = file[k]
      const duration = slot(file[k])
      if (!frozenDay && right - left < 2 * duration + 10) break
      const member = group.members[i], { spec } = member
      let legs: CreatureLeg[] = []
      const add = (leg: CreatureLeg, start: number, previous: CreatureLeg) => {
        const before = end(previous.path)
        const turn = turnOnSpot(spec, before.x, before.z, before.hx, before.hz,
          leg.path.hx[0], leg.path.hz[0], leg.to)
        if (turn) turn.start = start - turnTime(turn)
        legs.push({ ...leg, start, turn, to: leg === into ? group.stops.length - 1 : leg.to })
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
      if (i === DAY_PLAYER) { hours.from = from; hours.until = until }
      const harp = i === DAY_PLAYER ? ice?.day : undefined
      const far = Math.max(forage ? span(forage) : 0, harp ? Math.max(span(harp.out), span(harp.back)) : 0)
      if (far && until - from > 2 * far + 28 + spec.lag) {
        const homeward = forage && legOn(reverse(forage.path), forage.gait, spec.scale, forage.speed, site.stop)
        const visits = Math.max(1, Math.floor((until - from) / (150 + spec.lag * 2)))
        const period = (until - from) / visits
        const pause = 8 + spec.lag / 2
        // One errand in three is a tune on the ice harp, and the only one is.
        const errand = (j: number) => harp && (!forage || visits === 1 || j % 3 === 1) ? harp : { out: forage!, back: homeward! }
        for (let j = 0; j < visits; j++) {
          const { out: go, back: come } = errand(j)
          const out = tick(from + period * j + pause)
          add(go, out, legs.at(-1) ?? errand(visits - 1).back)
          add(come, tick(from + period * (j + 1) - pause - span(come)), go)
        }
      }
      if (!frozenDay) {
        add(into, right, legs.at(-1)!)
        if (face) legs.push({ ...shifted(face, right + span(into) + .1), to: group.stops.length - 1 })
      } else if (!legs.length) Object.assign(member, end(back.path))
      member.legs = legs
      if (i === ice?.listener?.index) join = () => {
        // Those of its own errands that this one would cut into are left out. The turns between legs follow from the order.
        const { out, back: home } = ice.listener!, first = Math.max(from, hours.from), last = Math.min(until, hours.until)
        const errands = legs.filter(leg => leg.path !== back.path && leg.path !== into.path && !leg.still)
        const pairs = errands.flatMap((go, j) => j % 2 ? [] : [[go, errands[j + 1]]])
        for (const [go, come] of pairsAt(group.members[DAY_PLAYER].legs, ice.day!.out.path)) {
          const mine = [shifted(out, tick(go.start + span(go) + 4 - span(out))), shifted(home, tick((come.turn ?? come).start + 5))]
          const begins = mine[0].start - 5, ends = mine[1].start + span(mine[1]) + 5
          if (begins < first || ends > last) continue
          for (let j = pairs.length; j--;) if (pairs[j][0].start - 5 < ends && pairs[j][1].start + span(pairs[j][1]) + 5 > begins) pairs.splice(j, 1)
          pairs.push(mine)
        }
        const middle = pairs.sort((a, b) => a[0].start - b[0].start).flat(), ending = legs.at(-1)!
        const rest = legs.filter(leg => leg.path === into.path || (leg.still && leg === ending))
        const leaving = legs.filter(leg => leg.path === back.path)
        legs = leaving
        for (const leg of middle) add({ ...leg, turn: undefined }, leg.start, legs.at(-1) ?? middle.at(-1)!)
        for (const leg of rest) if (leg.still) legs.push(leg); else add(into, leg.start, legs.at(-1)!)
        member.legs = legs
      }
    }
    join?.()
    if (left === 2 && !trip) rest.arrive = 0
  }, routes)
}
