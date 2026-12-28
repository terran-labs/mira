import { glacialFissure } from '../../flora/glacialFissure'
import { glacialFieldPhases } from '../../terrain/glacialFields'
import type { yetiHallAccess } from '../../yetiCamp/cave/access'
import { legDistance, legOn, turnOnSpot, type CreatureGroup, type CreatureLeg, type CreaturePath } from '../plan'
import { coatRadius } from './yetiCrowd'
import { misses, track, type Meadow } from './yetiForage'
import type { YetiGathering } from './yetiLife'
import { YETI_MAX_SLOPE } from './yetiSpecies'

export type Hall = NonNullable<ReturnType<typeof yetiHallAccess>>
type Point = { x: number; z: number }
const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const turnTime = (leg?: CreatureLeg) => leg ? span(leg) + .1 : 0
const distance = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
const tick = (s: number) => Math.ceil(s * 60) / 60

// The front row leaves first and returns last. No other walker uses
// the camp entrance while they are crossing the meadow.
const visitors = [8, 9, 7]

function journey(group: CreatureGroup, site: YetiGathering, hall: Hall, slot: number, path: CreaturePath,
  reverse: (path: CreaturePath) => CreaturePath, camp: number, village: number) {
  const i = visitors[slot], home = site.seats[i], seat = hall.seats[slot]
  const { spec } = group.members[i], { scale, species } = spec
  const leg = (p: CreaturePath, to: number) => legOn(p, species.walk, scale, Math.min(.84, species.walk.speed*scale), to)
  const out = leg(path, village), back = leg(reverse(path), camp)
  const k = path.n-1
  out.turn = turnOnSpot(spec, home.x, home.z, home.hx, home.hz, path.hx[0], path.hz[0], camp)
  const sit = turnOnSpot(spec, seat.x, seat.z, path.hx[k], path.hz[k], seat.hx, seat.hz, village)
  back.turn = turnOnSpot(spec, seat.x, seat.z, seat.hx, seat.hz, -path.hx[k], -path.hz[k], village)
  const face = turnOnSpot(spec, home.x, home.z, -path.hx[0], -path.hz[0], home.hx, home.hz, camp)
  return { i, out, back, sit, face }
}

type Journey = ReturnType<typeof journey>

// Check a proposed start against the preceding walkers, including the
// stationary ends. Rounding to a sample costs at most half a sample per
// walker. Between probes neither moves faster than its own cruise speed.
function follows(a: CreatureLeg, b: CreatureLeg, gap: number) {
  const step = .1
  const pad = gap + (a.path.ds + b.path.ds + (a.speed + b.speed)*step)/2
  const sample = (l: CreatureLeg, t: number) => Math.min(l.path.n-1, Math.round(legDistance(l, t-l.start-l.pre)/l.path.ds))
  for (let t = Math.min(a.start, b.start); t < Math.max(a.start+span(a), b.start+span(b))+step; t += step) {
    const j = sample(a, t), k = sample(b, t)
    if ((a.path.x[j]-b.path.x[k])**2 + (a.path.z[j]-b.path.z[k])**2 < pad*pad) return false
  }
  return true
}

function* fileSteps(walkers: Journey[], direction: 'out' | 'back') {
  const prior: Journey[] = []
  let end = 0
  for (const w of walkers) {
    const leg = w[direction], face = direction === 'out' ? w.sit : w.face
    // Leave time to turn and clear the camp entrance before the next
    // start. Once outside they can share the same lane in single file.
    let start = prior.length ? prior.at(-1)![direction].start + 9 : 0
    for (;;) {
      yield
      leg.start = tick(start + turnTime(leg.turn))
      if (prior.every(p => follows(p[direction], leg, coatRadius(p.i)+coatRadius(w.i)))) break
      if (start >= end) return
      start = Math.min(end, start + 6)
    }
    if (leg.turn) leg.turn.start = start
    const arrival = leg.start + span(leg)
    if (face) face.start = arrival + .1
    end = Math.max(end, tick(arrival + turnTime(face) + 2.2))
    prior.push(w)
  }
  return end
}

export type HallTrip = NonNullable<ReturnType<typeof timetable>>

// Meadow walkers can leave as soon as the last visitor clears their
// routes. The one second probes cover the whole second on either side,
// including the distance to the nearest sample on the visitor's path.
export type Trail = { i: number; back: CreatureLeg; forage?: CreatureLeg }
function* sharedSteps(journeys: Journey[], trails: Trail[], inward: number) {
  let leave = 0, arrive = 0
  const meadow = trails.filter(t => !visitors.includes(t.i))
  for (const { i, out, back } of journeys) {
    const p = out.path
    for (let t = Math.ceil(out.move); t >= 0; t--) {
      if (t % 8 === 0) yield
      const k = Math.min(p.n-1, Math.round(legDistance(out, t) / p.ds))
      const at = { x: p.x[k], z: p.z[k] }
      const shared = meadow.some(other => {
        const r = coatRadius(i) + coatRadius(other.i) + out.speed + p.ds
        return !misses(other.back.path, at, r) || other.forage && !misses(other.forage.path, at, r)
      })
      if (!shared) continue
      leave = Math.max(leave, out.start + out.pre + t + 1)
      arrive = Math.max(arrive, inward - (back.start + back.pre + back.move - t - 1))
      break
    }
  }
  return { leave: tick(leave), arrive: tick(arrive) }
}

function timetable(journeys: Journey[], outward: number, inward: number, shared: {leave:number;arrive:number}) {
  return {
    outward, inward, shared, active: false,
    /** The three ways to the cave, for whatever has to stay off them. */
    lanes: journeys.map(({ i, out }) => ({ i, path: out.path })),
    includes: (index: number) => visitors.includes(index),
    // Park even late arrivals clear of the return route. The normal
    // spawn query looks only one minute ahead. Give it both edges of
    // the lane outside camp, covering the whole bank up to the sill.
    reserveBank(way: Point[], hall: Hall, hearth: Point) {
      for (const { out: { path: p }, i } of journeys) {
        for (let k = 0; k < p.n; k += 20) {
          const x = p.x[k], z = p.z[k]
          if (hall.inside(x, z)) break
          if ((x-hearth.x)**2 + (z-hearth.z)**2 < 8**2) continue
          const r = coatRadius(i)
          way.push({ x: x + r*p.hz[k], z: z - r*p.hx[k] }, { x: x - r*p.hz[k], z: z + r*p.hx[k] })
        }
      }
    },
    install(group: CreatureGroup, dawn: number, dusk: number) {
      for (const { i, out, back, sit, face } of journeys) {
        const legs: CreatureLeg[] = []
        const add = (leg: CreatureLeg, offset: number) => {
          const turn = leg.turn && { ...leg.turn, start: leg.turn.start + offset }
          legs.push({ ...leg, turn, start: leg.start + offset })
        }
        add(out, dawn)
        if (sit) add(sit, dawn)
        add(back, dusk-inward)
        if (face) add(face, dusk-inward)
        group.members[i].legs = legs
      }
    },
  }
}

// Keep the bend outside the tents. The last part of the bank and the
// enclosed route are supplied by the same survey that placed the houses.
function* approaches(site: YetiGathering, start: Point[], hall: Hall) {
  const { hearth: h, approach: a } = site
  const across = (p: Point) => (p.x-h.x)*a.z - (p.z-h.z)*a.x
  const along = (p: Point) => (p.x-h.x)*a.x + (p.z-h.z)*a.z
  const point = (u: number, v: number) => ({ x: h.x + u*a.z + v*a.x, z: h.z + v*a.z - u*a.x })
  const { lane, sillIndex } = hall
  const preferred = Math.sign(across(hall.sill)) || 1
  for (const side of [preferred, -preferred]) {
    const entry = start.slice(0, -1)
    if (side !== Math.sign(across(start[0]))) {
      entry.pop()
      entry.push(point(-side*2, 7.6), point(side*2, 7.6))
    }
    entry.push(point(side*4.55, 8.55))
    for (const [r, lead] of [[13,0], [15,0], [12,0], [17,0], [13,6], [16,8], [12,10]]) {
      let k = 0
      while (k < sillIndex-4 && distance(lane[k],h) < r+3) k++
      const foot = { x: lane[k].x + lead*(lane[k].x-lane[k+1].x), z: lane[k].z + lead*(lane[k].z-lane[k+1].z) }
      let angle = Math.atan2(side*across(foot), along(foot))
      if (angle < 0) angle += 2*Math.PI
      const turn = Math.max(.82, angle - Math.acos(Math.min(1, r / distance(foot, h))))
      const chain = entry.slice()
      const count = Math.ceil((turn-.74)/.45)
      for (let j = 0; j <= count; j++) {
        const theta = .74 + (turn-.74)*j/count
        chain.push(point(side*r*Math.sin(theta), r*Math.cos(theta)))
      }
      if (lead) chain.push(foot)
      yield [...chain, lane[k], ...lane.slice(k+4)]
    }
  }
}

// Keep the surveyed centreline, rounding the last turn into the seat.
// The approach and seat run are sampled a metre apart. A midpoint on
// either side of this corner would force a turn in a single step.
function intoSeat(lane: Point[], seat: Hall['seats'][number]) {
  const path = [...lane, ...seat.path.slice(1)]
  let k = path.length - 2
  while (k && distance(path[k-1],path[k]) + distance(path[k],seat) < distance(path[k-1],seat) + .001) k--
  let j = k - 1
  while (j && distance(path[j],path[k]) < 3.5) j--
  return [...path.slice(0,j + 1),path[k],seat]
}

export function* hallTripSteps(group: CreatureGroup, site: YetiGathering, hall: Hall, meadow: Meadow, size: number,
  approach: (i: number) => Point[], reverse: (p: CreaturePath) => CreaturePath, camp: number, village: number, trails: Trail[]) {
  if (hall.seats.length < visitors.length || hall.sillIndex < 1) return
  const { hearth: h, approach: a } = site
  const phases = glacialFieldPhases(meadow.seed)
  const reach = distance(hall.sill, h) + 35
  const plants = meadow.plants.filter(p => distance(h,p) < reach + p.reach)
  const foot = hall.lane[0]
  const dx = hall.sill.x - foot.x, dz = hall.sill.z - foot.z
  const length = Math.hypot(dx,dz)
  if (!length) return
  const lamps = [-1,1].map(s => ({ x: h.x + s*4.98*a.z + 5.94*a.x, z: h.z - s*4.98*a.x + 5.94*a.z }))
  const journeys: Journey[] = []
  for (const [slot, i] of visitors.entries()) {
    const radius = coatRadius(i), { spec } = group.members[i]
    const seat = hall.seats[slot]
    if (radius > hall.halfWidth || 2.9 * spec.scale > hall.headroom) return
    let best: CreaturePath | undefined
    let cost = Infinity
    for (const arc of approaches(site, approach(i), hall)) {
      yield
      const p = track(intoSeat(arc, seat), () => false, () => true, h, .52)
      if (!p) continue
      yield
      if (!misses(p, site.parking, 3.3 + spec.species.radius*spec.scale) ||
        !misses(p, h, 1.99 + radius) || lamps.some(l => !misses(p,l,radius+.34)) ||
        site.seats.some((s,j) => j !== i && !visitors.includes(j) && !misses(p, s, radius+coatRadius(j)))) continue
      // Check every segment against the full leaf spread.
      if (plants.some(q => !misses(p, q, q.reach+radius))) continue
      let ok = true, lastY = 0, cracks = 0
      for (let k = 0; k < p.n; k++) {
        if (!(k % 64)) yield
        const x = p.x[k], z = p.z[k], y = hall.floorAt(x,z)
        const along = (x-h.x)*a.x+(z-h.z)*a.z, across = (x-h.x)*a.z-(z-h.z)*a.x
        // Keep the fan of possible starts in meetCampApproach empty.
        const inside = hall.inside(x,z)
        if (!inside && along >= 26 && Math.abs(across) <= along / Math.sqrt(3) + 6) {
          ok = false; break
        }
        // The graded bank blends into the snow on each side and at its foot.
        const run = ((x-foot.x)*dx + (z-foot.z)*dz)/length
        const side = ((x-foot.x)*dz - (z-foot.z)*dx)/length
        const bank = run > -8 && Math.abs(side) < 10
        if (!Number.isFinite(y) || (k > 0 && Math.abs(y-lastY) > YETI_MAX_SLOPE*p.ds) ||
          !hall.clear(x,z,radius + .05)) {
          ok = false; break
        }
        if (!inside && !bank && glacialFissure(x,z,size,phases)) cracks++
        lastY = y
      }
      if (ok && cracks < cost) {
        best = p
        cost = cracks
        if (!cost) break
      }
    }
    if (!best) return
    yield
    journeys.push(journey(group, site, hall, slot, best, reverse, camp, village))
  }
  const out = yield* fileSteps(journeys, 'out')
  if (!out) return
  const back = yield* fileSteps(journeys.slice().reverse(), 'back')
  if (back) return timetable(journeys, out, back, yield* sharedSteps(journeys, trails, back))
}
