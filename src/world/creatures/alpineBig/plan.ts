import { drain, type SliceStep } from '../../../core/sliced'
import { hash2 } from '../../terrain/noise'
import { forestOccupancy } from '../../terrain/forest'
import { buildGrid, legOn, turnOnSpot, type CreatureLeg, type CreatureMember, type CreaturePath, type CreaturePlan,
  type GaitSpec, type SpeciesSpec } from '../plan'
import { MULE_DEER } from '../worldFauna/species'
import { bearLegs, bearScale, elkLegs, elkScale } from './models'
import { at, circle, cubLane, lane, meadowStart, valleySteps, type Grove, type Point, type Site, type Habitat, type ValleySites } from './habitat'
import { RIDE } from './ride'

const bear: SpeciesSpec = {
  ...MULE_DEER, legs: bearLegs, radius: 1.24, shore: undefined,
  walk: { ...MULE_DEER.walk, duty: .72, stride: .61, speed: .76, lift: .074 },
}
const wapiti: SpeciesSpec = {
  ...MULE_DEER, legs: elkLegs, radius: 1.74, shore: undefined,
  walk: { ...MULE_DEER.walk, duty: .68, stride: 1.02, speed: 1.17, lift: .1 },
}
// The heavier bull carries the hoof low for longer between the same prints.
const bull = { ...wapiti, walk: { ...wapiti.walk, duty: .60, lift: .075 } }
const trot: GaitSpec = { ...MULE_DEER.fast, duty: .55 }

// Provide the deer planner with equally spaced samples of the chosen trail.
// legOn times the strides and ramps, turnOnSpot supplies the planted turns.
function trail(points: Point[]): CreaturePath {
  const arc = [0]
  for (let i = 1; i < points.length; i++) {
    const dx = points[i].x - points[i - 1].x, dz = points[i].z - points[i - 1].z
    arc.push(arc[i - 1] + Math.sqrt(dx * dx + dz * dz))
  }
  const length = arc[arc.length - 1], n = Math.ceil(length / .08) + 1, ds = length / (n - 1)
  const x = new Float64Array(n), z = new Float64Array(n), hx = new Float64Array(n), hz = new Float64Array(n)
  for (let i = 0, k = 1; i < n; i++) {
    while (k < points.length - 1 && i * ds > arc[k]) k++
    const f = (i * ds - arc[k - 1]) / (arc[k] - arc[k - 1])
    x[i] = points[k - 1].x + f * (points[k].x - points[k - 1].x)
    z[i] = points[k - 1].z + f * (points[k].z - points[k - 1].z)
  }
  for (let i = 0; i < n; i++) {
    const a = Math.max(0, i - 1), b = Math.min(n - 1, i + 1)
    const dx = x[b] - x[a], dz = z[b] - z[a], inv = 1 / Math.sqrt(dx * dx + dz * dz)
    hx[i] = dx * inv
    hz[i] = dz * inv
  }
  return { n, ds, length, x, z, hx, hz, u: new Float64Array(n) }
}

function itinerary(seed: number, species: SpeciesSpec, scale: number, start: Point) {
  const spec = { species, scale, lag: 0, side: 0 }
  const legs: CreatureLeg[] = []
  function travel(points: Point[], time: number, speed: number, to: number, gait = species.walk, backwards = false) {
    const path = trail(points)
    if (backwards) for (let i = 0; i < path.n; i++) {
      path.hx[i] *= -1
      path.hz[i] *= -1
    }
    const leg = legOn(path, gait, scale, speed, to)
    leg.start = time
    legs.push(leg)
    return time + leg.pre + leg.move + leg.post
  }
  function finish(repeatLap = false): CreatureMember {
    // The meadow clock can replay the first leg without a trip to the lake.
    // Step off the circle's tangent onto the heading we came home on.
    if (repeatLap) {
      const lap = legs[0], p = lap.path, home = legs[legs.length - 1].path
      const turn = turnOnSpot(spec, start.x, start.z, p.hx[p.n - 1], p.hz[p.n - 1],
        home.hx[home.n - 1], home.hz[home.n - 1], lap.to)
      if (turn) {
        turn.start = lap.start + lap.pre + lap.move + lap.post
        legs.splice(1, 0, turn)
      }
    }
    for (let i = 0; i < legs.length; i++) {
      const leg = legs[i], p = leg.path, prev = legs[(i + legs.length - 1) % legs.length], a = prev.path
      leg.turn = turnOnSpot(spec, p.x[0], p.z[0], a.hx[a.n - 1], a.hz[a.n - 1], p.hx[0], p.hz[0], prev.to)
      if (leg.turn) {
        const turn = leg.turn
        turn.start = leg.start - turn.pre - turn.move - turn.post - .1
      }
    }
    return { spec, legs, ...start, hx: legs[0].path.hx[0], hz: legs[0].path.hz[0], seed }
  }
  return { travel, finish }
}

export const bearKinds = ['adult', 'cub', 'cub'] as const
export const elkKinds = ['bull', 'cow', 'calf', 'calf'] as const

function family(site: Grove, seed: number) {
  const members = bearKinds.map((kind, i) => {
    const side = i === 1 ? -1 : 1
    const home = i ? at(site, site.play, side * cubLane.together) : at(site, 0)
    const end = i ? at(site, 8, side * 1.22) : at(site, 10)
    const route = itinerary(hash2(i, 31, seed), bear, bearScale[kind], home)
    if (i) {
      // Play nose to nose in the clearing, then part to let her walk between them.
      const apart = at(site, site.play, side * cubLane.apart)
      route.travel([home, apart], 28, .52, 0)
      route.travel([apart, end], 36 + i, .67, 1)
      // Round behind her, to where he hops up from. He comes down in the same prints (ride.ts), turns and goes back.
      const round = [end, ...Array.from({ length: 9 }, (_, k) => { const p = circle(k / 32); return at(site, 8.6 - .6 * p.x, side * .6 * (1 - p.z)) }), at(site, 10 - RIDE.from)]
      const there = route.travel(round, 54 + (i - 1) * 23, .5, 2)
      route.travel(round.reverse(), there + RIDE.waits + RIDE.takes + 4, .55, 1)
      route.travel([end, apart], 105 + i, .64, 0)
      route.travel([apart, home], 123, .5, 0)
    } else {
      // Walk out as soon as she drops back onto all four paws after the rub.
      route.travel([home, end], 20, .46, 1)
      // Turn a body length short of the tree. Back in the last few steps
      // so the muzzle never swings through the trunk.
      const approach = at(site, 1.35)
      route.travel([end, approach], 118, .77, 0)
      route.travel([approach, home], 137, .38, 0, bear.walk, true)
    }
    return route.finish()
  })
  return { id: 8631, members, cycle: 139, phase: hash2(2, 31, seed) % 139,
    stops: [at(site, 0), at(site, 10), at(site, 10)].map(p => ({ ...p, activity: 'rest' as const })) }
}

function herd(site: Site & { shore: number[]; browse: boolean }, seed: number) {
  const members = elkKinds.map((kind, i) => {
    const side = i % 2 ? 1 : -1
    const start = meadowStart[i], end = site.shore[i]
    const home = at(site, start, lane(i, start, end))
    const route = itinerary(hash2(i, 32, seed), kind === 'bull' ? bull : wapiti, elkScale[kind], home)
    if (kind === 'calf') {
      const lap = Array.from({ length: 129 }, (_, k) => {
        const p = circle(k / 64)
        return at(site, 19 + side * 2.25 * p.x, side * 2.25 * p.z)
      })
      route.travel(lap, 9, 2.33, 0, trot)
    }
    // Funnel into single file on the way down, fan out at the water so
    // every muzzle has a place. The outside pair drink first and leave last.
    const path = Array.from({ length: 81 }, (_, k) => {
      const x = start + (end - start) * k / 80
      return at(site, x, lane(i, x, end))
    })
    route.travel(path, 45 + i * 3.6, 1.12, 1)
    route.travel(path.reverse(), 108 - i * 3.6, 1.12, 0)
    return route.finish(kind === 'calf')
  })
  return { id: 8632, members, cycle: 144, phase: 0,
    stops: [{ ...at(site, 16), activity: 'graze' as const }, { ...at(site, 0), activity: site.browse ? 'graze' as const : 'drink' as const }] }
}

export const planValley = (ctx: Habitat, includeBears = false): ValleyPlan => drain(planValleySteps(ctx, includeBears))

export interface ValleyPlan { sites: ValleySites; plan: CreaturePlan; bears: number; elk: number }

/** `planValley`, a piece at a time (#1580). */
export function* planValleySteps(ctx: Habitat, includeBears = false): Generator<SliceStep, ValleyPlan> {
  const sites = yield* valleySteps(ctx, includeBears), seed = ctx.data.seed
  yield
  const plan: CreaturePlan = { groups: [] }
  const bears = sites.bears ? plan.groups.push(family(sites.bears, seed)) - 1 : -1
  const elk = sites.elk ? plan.groups.push(herd(sites.elk, seed)) - 1 : -1
  if (sites.elk) {
    const forest = forestOccupancy(ctx.data)
    const group = plan.groups[elk]
    group.aside = { pace: wapiti.walk.speed, maxSeconds: 40 }
    // The same ground is reserved for a detour and kept off Bigfoot's map.
    group.grid = buildGrid({
      seed, water: sites.elk.water, ground: (x, z) => ctx.sampler.heightAt(x, z),
      clear: (x, z, r) => !forest.overlaps(x, z, r) && (ctx.clear?.(x, z, r) ?? true),
    }, { home: { ...at(sites.elk, 12), radius: 22 }, cell: 1, maxSlope: .38 })
  }
  return { sites, plan, bears, elk }
}
