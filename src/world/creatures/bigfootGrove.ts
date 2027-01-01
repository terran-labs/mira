/** The same shade map puts ferns under the redwoods and keeps Bigfoot among them. */
import { BIGFOOT_ASIDE_SECONDS, GOAT_ASIDE_WALK, toQuarters } from '../../../shared/creatureEvents'
import { wrapDelta } from '../../../shared/wrap'
import { cyclePhaseFromSolarHour, effectiveDayLength } from '../sky/dayCycle'
import { dailyLightAt, hourWhere } from '../sky/hourWhere'
import { cloudCoverage, sunDayEpoch, sunNightShare, sunTimeOfDay } from '../sky/skyParams'
import { groveShade, SPECIES, TREE_STRIDE } from '../terrain/forest'
import { freshwaterLakesOf } from '../terrain/forestLayout'
import { FOOT_SINK, stemCircle } from '../terrain/forestWood'
import { hash2 } from '../terrain/noise'
import { SceneryCatalog } from '../terrain/sceneryCatalog'
import { buildSolidObstacleGrid } from '../terrain/solidObstacleGrid'
import { bigfootSpecies } from './bigfoot'
import { buildGridSteps, legOn, prepareReturns, sideTrip, turnOnSpot,
  type CreatureGroup, type CreatureLeg, type CreatureStop, type CreatureWorld } from './plan'
import type { WorldFaunaContext } from './worldFauna'

type Point = { x: number; z: number }
export type Giant = Point & { radius: number; bark: number; base: number; scale: number; hash: number }
export const hidingDepth = (tree: Giant) => tree.radius + 1.85
const span = (leg: CreatureLeg) => leg.pre + leg.move + leg.post
const gap = (a: Point, b: Point) => Math.hypot(a.x - b.x, a.z - b.z)
const mod = (x: number, n: number) => ((x % n) + n) % n

/** Rank before finding paths. A landing can rule out all twelve sites
 * without building a single navigation grid. Keep the same survey for play. */
export function* redwoodSurvey(data: WorldFaunaContext['data'], ground: CreatureWorld) {
  const shade = groveShade(data)
  if (!shade) return
  const { size, trees } = data
  const lakes = freshwaterLakesOf(data)
  const giants: Giant[] = []
  for (let i = 0; i < trees.length; i += TREE_STRIDE) {
    if (trees[i+4] !== SPECIES.redwood) continue
    const slot = data.treeOriginalSlots?.[i/TREE_STRIDE] ?? i/TREE_STRIDE
    const hash = hash2(slot, 7, data.seed), scale = trees[i+3]
    const stem = stemCircle(SPECIES.redwood, scale, hash, true)
    giants.push({ x: trees[i], z: trees[i+2], radius: SceneryCatalog.redwood.foot.radius * stem.girth,
      bark: stem.radius, base: trees[i+1] - FOOT_SINK[SPECIES.redwood]*scale, scale, hash })
  }
  if (!giants.length) return
  yield
  const solids = buildSolidObstacleGrid(data, true)
  let blocked = false
  function hit() { blocked = true }
  function clear(x: number, z: number, r: number) {
    blocked = false
    solids.forEachNear(x, z, r + .42, hit)
    return !blocked && (ground.clear?.(x, z, r) ?? true)
  }
  const world: CreatureWorld = { ...ground, clear, clearPath(path, r) {
    for (let i = 0; i < path.n; i += 3) if (!clear(path.x[i], path.z[i], r + .05)) return false
    return clear(path.x[path.n-1], path.z[path.n-1], r)
  } }
  // Prefer a sheltered stand within walking distance of fresh water. A lake's
  // bounding circle ranks sites only. A drink needs actual water beside it.
  const candidates: (Point & { score: number })[] = []
  for (const tree of giants) {
    yield
    for (let j = 0; j < 8; j++) {
      const x = tree.x + 6 * Math.cos(j*Math.PI/4), z = tree.z + 6 * Math.sin(j*Math.PI/4)
      const cover = shade.at(x, z)
      if (cover < .65 || !clear(x, z, 2)) continue
      let shore = size
      for (const lake of lakes) shore = Math.min(shore,
        Math.max(0, Math.hypot(wrapDelta(x,lake.x,size), wrapDelta(z,lake.z,size)) - lake.radius))
      candidates.push({ x, z, score: shore + (1-cover)*65 })
    }
  }
  candidates.sort((a,b) => a.score - b.score)
  const tried: Point[] = []
  for (const home of candidates) {
    // Bound grid construction on broken ground. The caller can still try the forest edge.
    if (tried.length >= 12) break
    if (!tried.some(p => gap(p, home) < 9)) tried.push(home)
  }
  return { shade, size, lakes, giants, world, clear, tried }
}

export type RedwoodSurvey = ReturnType<typeof redwoodSurvey> extends Generator<unknown, infer T> ? T : never

export function* redwoodWalk(data: WorldFaunaContext['data'], ground: CreatureWorld, seed: number, survey?: RedwoodSurvey) {
  const ranked = survey ?? (yield* redwoodSurvey(data, ground))
  if (!ranked) return
  const { shade, size, lakes, giants, world, clear, tried } = ranked
  const species = bigfootSpecies(), gait = species.walk
  const spec = { species, scale: 1, side: 0, lag: 0 }
  for (const [index, home] of tried.entries()) {
    const { x, z } = home
    const redwoods = giants.map(t => ({ ...t, x: x + wrapDelta(x,t.x,size), z: z + wrapDelta(z,t.z,size) }))
      .filter(t => gap(t, home) < 100)
    redwoods.sort((a,b) => gap(home,a)-gap(home,b))
    const nearest = redwoods[0]
    if (!nearest) continue
    const stops: CreatureStop[] = [{ x, z, activity: 'rest' }]
    const legs: CreatureLeg[] = []
    const member = { x, z, hx: 1, hz: 0, spec, seed, legs }
    const group: CreatureGroup = { id: 1099, stops, members: [member], cycle: 0, phase: 0,
      aside: { pace: gait.speed, maxSeconds: BIGFOOT_ASIDE_SECONDS } }
    // Leave an extra half-step around roots for the rounded corners of a detour.
    group.grid = yield* buildGridSteps({ ...world, clear: (x,z,r) => clear(x,z,r+.55) }, { home: { x,z,radius: 84 }, cell: 1, maxSlope: .34 })
    const { n, clearance, corner, cell } = group.grid
    const sites: Record<CreatureStop['activity'], (Point & { score: number })[]> = { rest: [], graze: [], drink: [], look: [] }
    const height = world.ground(x,z)
    for (let k = 0; k < clearance.length; k++) {
      if (k % 256 === 0) yield
      if (clearance[k] < 1) continue
      const px = corner[0] + (k%n+.5)*cell, pz = corner[1] + (Math.floor(k/n)+.5)*cell
      const d = Math.hypot(px-x,pz-z)
      if (d < 9 || d > 68) continue
      const cover = shade.at(px,pz), y = world.ground(px,pz)
      const add = (kind: CreatureStop['activity'], score: number) => sites[kind].push({ x:px, z:pz, score })
      if (cover > .72 && d < 25 && redwoods.some(tree => Math.hypot(tree.x-px,tree.z-pz)<8))
        add('rest', Math.abs(16-d) - 5*cover)
      if (cover > .18) continue
      if (clearance[k] > 3 && d > 16) {
        add('graze', d + Math.abs(y-height))
        if (y > height + 2) add('look', height-y + d*.075)
      }
      for (const lake of lakes) {
        if (y < lake.elevation + .15 || y > lake.elevation + 1.4) continue
        const dx = wrapDelta(px,lake.x,size), dz = wrapDelta(pz,lake.z,size), dist = Math.hypot(dx,dz)
        if (dist < 4 || dist > lake.radius + 4) continue
        if (world.ground(px+4*dx/dist,pz+4*dz/dist) < lake.elevation && dist-4 < lake.radius)
          add('drink', d + 5*(y-lake.elevation))
      }
    }

    // Both directions must be walkable. A stop on the wrong bank, across a
    // road or up a cliff doesn't earn a place on the timetable.
    function* route(activity: CreatureStop['activity']) {
      const ranked = sites[activity].sort((a,b) => a.score-b.score)
      const checked: Point[] = []
      for (const p of ranked) {
        if (checked.some(q => gap(p,q) < 4)) continue
        if (checked.length >= 16) break
        checked.push(p)
        yield
        const d = gap(home,p), dx = (p.x-x)/d, dz = (p.z-z)/d
        const there = sideTrip(group,0,x,z,dx,dz,p.x,p.z,d*1.7)
        if (!there) continue
        yield
        const back = sideTrip(group,0,p.x,p.z,-dx,-dz,x,z,d*1.7)
        if (!back) continue
        if (activity === 'rest' && [there,back].some(path =>
          path.x.some((v,i) => shade!.at(v,path.z[i]) < .5))) continue
        stops.push({ x:p.x, z:p.z, activity })
        return [legOn(there,gait,1,gait.speed,stops.length-1),legOn(back,gait,1,gait.speed,0)] as const
      }
    }
    const patrol = yield* route('rest')
    if (!patrol) continue
    // A good resting spot has a way around the nearest giant from the
    // approach facing the most bark. Check the return as well as the gap.
    const back = patrol[1].path, last = back.n-1
    const dx = (nearest.x-x)/gap(home,nearest), dz = (nearest.z-z)/gap(home,nearest)
    let cover = false
    for (const sign of [1,-1]) {
      yield
      const tx = toQuarters(nearest.x+hidingDepth(nearest)*dx-sign*nearest.bark*dz)/4
      const tz = toQuarters(nearest.z+hidingDepth(nearest)*dz+sign*nearest.bark*dx)/4
      if (Math.hypot(tx-x,tz-z) > GOAT_ASIDE_WALK) continue
      const out = sideTrip(group,0,x,z,back.hx[last],back.hz[last],tx,tz,30)
      if (out && sideTrip(group,0,tx,tz,out.hx[out.n-1],out.hz[out.n-1],x,z,30)) {
        cover = true
        break
      }
    }
    if (!cover && index + 1 < 6) continue
    const trips: { pair: readonly [CreatureLeg, CreatureLeg]; hour: number | 'dusk' }[] = []
    for (const kind of ['graze','drink','look'] as const) {
      const pair = yield* route(kind)
      if (pair) trips.push({ pair, hour: kind === 'drink' ? 'dusk' : kind === 'look' ? 22 : 13 })
    }
    if (!trips.length) trips.push({ pair: patrol, hour: 13 })
    // Give each outing its own day. Reserve enough complete solar days for
    // both walks and the stop to occupy at most 15% even on a fast clock.
    const minimum = Math.max(420, ...trips.map(({ pair }) => (span(pair[0])+span(pair[1])+24)/.15))
    // The day at his hollow is written into the timetable and the stops (bigfootDay.ts). The walk is kept for his next
    // making (home.ts), so each making gets its own copy of both.
    const lay = (from: CreatureGroup) => {
      const legs: CreatureLeg[] = [], stops = from.stops.map(stop => ({ ...stop })), member = { ...from.members[0], legs }
      const group: CreatureGroup = { ...from, stops, members: [member] }
      let priorDay = NaN, priorHour = NaN, priorSunset = NaN, priorShare = NaN, priorSky = false
      const sync = () => {
        const day = effectiveDayLength(), epoch = sunDayEpoch.value, anchor = sunTimeOfDay.value
        const local = hourWhere(x,size,epoch), offset = local-anchor
        const clearSky = cloudCoverage.value < .72
        const { sunrise, sunset } = dailyLightAt(home, size)
        const changed = priorSunset !== sunset || priorDay !== day || priorHour !== local || priorShare !== sunNightShare.value || clearSky !== priorSky
        if (changed) {
          priorSunset = sunset
          priorDay = day
          priorHour = local
          priorShare = sunNightShare.value
          priorSky = clearSky
          // When the sun is pinned, keep walking, but only make trips that
          // suit that hour. Even at night, no stargazing under cloud cover.
          const schedule = trips.filter(({ pair }) => {
            const kind = stops[pair[0].to].activity
            if (kind === 'look') return clearSky && (day || local >= sunset + 1 || local < sunrise - 1)
            if (day) return true
            if (kind === 'drink') return Math.abs(local-sunrise) < 2 || Math.abs(local-sunset) < 2
            return local > sunrise + 1 && local < sunset - 1
          })
          if (!schedule.length) schedule.push({ pair: patrol, hour: 13 })
          const period = day ? Math.ceil(minimum/day)*day : minimum
          group.cycle = period*schedule.length
          const centre = cyclePhaseFromSolarHour(sunset - 1 - offset)
          const arrivals = schedule.map(({hour},i) => i*period + (day
            ? (centre + mod(cyclePhaseFromSolarHour((hour === 'dusk' ? sunset - .2 : hour) - offset)-centre+.5,1)-.5)*day : period/3))
          legs.length = 0
          for (const [i,{pair:[out,back]}] of schedule.entries()) {
            const arrival = arrivals[i]
            legs.push({ ...out, start: arrival-span(out) }, { ...back, start: arrival+18 })
            // Fill the time until the next outing with short walks between
            // fern beds. Share the sampled paths, including on very long days.
            const next = (arrivals[i+1] ?? arrivals[0]+group.cycle)
            const leave = next-span(schedule[(i+1)%schedule.length].pair[0])
            const homeAgain = arrival+18+span(back)
            const free = leave-homeAgain
            const pathTime = span(patrol[0])+span(patrol[1])
            const rounds = Math.floor(free/(pathTime+125))
            for (let j=0; j<rounds; j++) {
              const start = homeAgain + j*free/rounds + (free/rounds-pathTime)*.3
              legs.push({ ...patrol[0], start }, { ...patrol[1], start:start+span(patrol[0])+52 })
            }
          }
          for (const [i,leg] of legs.entries()) {
            const prev = legs[mod(i-1,legs.length)], a = prev.path, b = leg.path
            leg.turn = turnOnSpot(spec,b.x[0],b.z[0],a.hx[a.n-1],a.hz[a.n-1],b.hx[0],b.hz[0],prev.to)
            leg.start = mod(leg.start,group.cycle)
            if (leg.turn) leg.turn.start = mod(leg.start-span(leg.turn)-.1,group.cycle)
          }
        }
        group.phase = cyclePhaseFromSolarHour(anchor)*day - epoch%group.cycle
      }
      sync()
      return { group, plan: { groups: [group] }, member, sync }
    }
    const first = lay(group)
    yield* prepareReturns(first.group,0)
    // Furnish the grove clear of every outing, even on days when the
    // weather keeps the stargazing walk off the timetable.
    const paths = [...new Set([...patrol, ...trips.flatMap(t => t.pair)].map(l => l.path))]
    return { redwoods, paths, ...first, world, line: { x,z }, visitHour: () => 15, again: () => lay({ ...first.group, stops, members: [first.member] }) }
  }
}
