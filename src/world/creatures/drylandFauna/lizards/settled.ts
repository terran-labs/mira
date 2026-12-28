/**
 * Where the lizards live and the paddle plants stand, in a world somebody may have shaped (#542).
 *
 * Both are looked for once, on the world as it was made (home.ts), so a hollow dug anywhere deals nobody a new place. A
 * court then stays for as long as its rock, its loop and its shore are as they were. Once they are not it goes whole,
 * rock, beds, slide and paths, and another bank is looked for on the world as it now is. A slope that was dug is a slope
 * nobody rides: the family stays home until it is put back. Every plant is asked for itself whether the ground still
 * takes it, like the rest of the Desert's (madeGround.ts).
 */
import { worldLavaAltitude } from '../../../../../shared/params'
import type { SliceStep } from '../../../../core/sliced'
import { GroundTiles } from '../../../terrain/groundTiles'
import { lavaSurfaceAt } from '../../../terrain/lava'
import { carried, type WaterIn } from '../../../terrain/madeGround'
import { ROAD_FLAT_HALF } from '../../../terrain/roadConstants'
import { allOf, homeSteps, untouchedIn, type Grounds, type HomeRecipe } from '../../home'
import type { WorldFaunaContext } from '../../worldFauna'
import { along, paddleStands, type Fan, type Point, type Slide, type Stands } from './grove'
import { COURTS_APART, territories, world, type Site } from './habitat'

/** What was found on the made world, which nothing a player does can change. */
export interface Laid extends Stands { sites: readonly Site[] }

export interface Settled extends Stands {
  sites: Site[]
  /** The one family that rides. It keeps the habit when it moves, and the other never takes it up. */
  surf?: Site
  /** Seed the two families keep a common outing by, though one of them be gone or its slope dug away. */
  shared?: number
}

const LAID: HomeRecipe<Laid> = {
  family: 'desert-lizards',
  *plan(ctx) {
    const sites = yield* territories(ctx)
    return { sites, ...yield* paddleStands(ctx, sites) }
  },
  // Its parts are asked one at a time below.
  stands: () => true,
}
function* laidSteps(ctx: WorldFaunaContext): Generator<SliceStep, Laid> {
  // They live by their ponds, never in the first view, so nobody's place in that is asked for or given away.
  return (yield* homeSteps({ ...ctx, arrival: undefined }, LAID)).plan!
}

const centre: Point = { u: 0, v: 0 }
/** Metres from a court to the farthest plant its family tends, and how near another plant may stand to a court that moved. */
const TENDED = 20, YARD = 30

const spot = (site: Site, u: number, v: number, radius: number): Grounds[number] => { const { x, z } = world(site, u, v); return [x, z, radius] }

/** The rock, and the loop the family runs out over the water and back. */
const courtGround = (site: Site): Grounds => [spot(site, 0, 0, 5), ...[4, 11, 18].map(u => spot(site, u, 0, 6))]
/** The way a visitor drives up beside the ramp. */
const approachGround = (site: Site): Grounds => site.approach ? [0, 2, 4].map(i => spot(site, -1 - .8 * i, site.approach!.side * (6.7 + 1.75 * i), 3)) : []
/** The slope they ride, and the ways to it past the plants they cut. */
function slideGround(site: Site, { foot, uphill, length, harvest }: Slide): Grounds {
  const out: Grounds[number][] = []
  const way = (a: Point, b: Point, radius: number) => {
    const n = Math.ceil(Math.hypot(b.u - a.u, b.v - a.v) / radius)
    for (let k = 0; k <= n; k++) out.push(spot(site, a.u + (b.u - a.u) * k / n, a.v + (b.v - a.v) * k / n, radius))
  }
  way(foot, along(foot, uphill, length), 4.5)
  way(centre, foot, 4)
  for (const pick of harvest) { way(centre, pick, 2); way(pick, foot, 2.5) }
  return out
}

/** Whether the ground still takes a plant, and the place its leaf falls. */
function takes({ sampler }: WorldFaunaContext): (fan: Fan) => boolean {
  const water: WaterIn = (x, z, { lava }) => lavaSurfaceAt(lava, x, z, worldLavaAltitude.value)
  const holds = (x: number, z: number, radius: number) => carried(sampler, water, x, z, { radius, up: .78, dry: .09, road: ROAD_FLAT_HALF + 2, trees: 0 }) !== null
  return ({ x, z, landing }) => holds(x, z, 1.6) && holds(landing.x, landing.z, .85) &&
    Math.abs(sampler.heightAt(landing.x, landing.z) - sampler.heightAt(x, z)) <= .42
}

const near = (a: { x: number; z: number }, b: { x: number; z: number }, metres: number) => Math.hypot(a.x - b.x, a.z - b.z) < metres

export const sameSpot = (a: Site, b: Site): boolean => a.x === b.x && a.z === b.z
const moved = (laid: Laid, site: Site): boolean => !laid.sites.some(home => sameSpot(home, site))

/** Whether a plan is still short of a court the world was made with, so that another bank has to be looked for. */
export const lacks = (laid: Laid, { sites }: Settled): boolean => laid.sites.some(home => !sites.some(site => sameSpot(home, site)))

/** Of a plan in force, what had moved before and stands on ground a stroke has left alone. */
export function stillThere({ data }: WorldFaunaContext, laid: Laid, plan: Settled, untouched: (asked: GroundTiles) => boolean): Settled {
  const spared = (grounds: Grounds) => {
    const under = new GroundTiles(data.size)
    for (const [x, z, radius] of grounds) under.cover(x, z, radius)
    return untouched(under)
  }
  const sites = plan.sites.filter(site => moved(laid, site) && spared(courtGround(site)))
  const rides = sites.flatMap(site => { const slide = plan.slides.get(site); return slide && spared(slideGround(site, slide)) ? [[site, slide] as const] : [] })
  return { sites, slides: new Map(rides), fans: plan.fans.filter(fan => !laid.fans.includes(fan)) }
}

/**
 * All of it as the ground of the moment carries it. The sites are this answer's own; plants that stand are the laid ones.
 * `held`: what had moved before (`stillThere`), taken as it is. Without it every court that is gone is looked for, which
 * is the one part that takes long.
 */
export function* settleSteps(ctx: WorldFaunaContext, laid: Laid, held?: Settled): Generator<SliceStep, Settled> {
  const sites: Site[] = [], slides = new Map<Site, Slide>(), gone: Site[] = [], shaped = !!ctx.data.made
  const untouched = untouchedIn(ctx), stands = (ground: Grounds) => !shaped || allOf(ground, untouched)
  let fans = shaped ? laid.fans.filter(takes(ctx)) : [...laid.fans]
  for (const site of laid.sites) {
    if (!stands(courtGround(site))) { gone.push(site); continue }
    const here = { ...site, approach: stands(approachGround(site)) ? site.approach : undefined }, slide = laid.slides.get(site)
    sites.push(here)
    if (slide?.plants.every(plant => fans.includes(plant)) && stands(slideGround(site, slide))) slides.set(here, slide)
  }
  if (gone.length) {
    const found = held?.sites.filter(site => gone.some(home => home.slot === site.slot)) ?? []
    if (!held) for (const place of yield* territories(ctx)) {
      if (found.length < gone.length && !sites.some(home => near(home, place, COURTS_APART))) {
        const { slot, seed } = gone[found.length]
        found.push({ ...place, slot, seed })
      }
    }
    fans = fans.filter(fan => !gone.some(home => near(home, fan, TENDED)) && !found.some(home => near(home, fan, YARD)))
    const planted = held ? { fans: [...fans, ...held.fans.filter(takes(ctx))], slides: held.slides } : yield* paddleStands(ctx, found, { fans, slides })
    fans = planted.fans
    for (const [site, slide] of planted.slides) if (found.includes(site) && slide.plants.every(plant => fans.includes(plant))) slides.set(site, slide)
    sites.push(...found)
    sites.sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
  }
  const rider = laid.sites.find(site => laid.slides.has(site))
  return {
    sites, fans, slides, surf: rider && sites.find(site => site.slot === rider.slot && slides.has(site)),
    shared: laid.sites.length > 1 ? rider?.seed : undefined,
  }
}

/** Where they live when the family is made, however the ground was shaped before. */
export function* settled(ctx: WorldFaunaContext): Generator<SliceStep, { laid: Laid; plan: Settled }> {
  const laid = yield* laidSteps(ctx)
  return { laid, plan: yield* settleSteps(ctx, laid) }
}
