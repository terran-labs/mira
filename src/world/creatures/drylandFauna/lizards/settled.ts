/**
 * Where the lizards live and the paddle plants stand, in a world somebody may have shaped (#542).
 *
 * Both are looked for once, on the world as it was made (home.ts), so a hollow dug anywhere deals nobody a new place. A
 * court then stays for as long as its rock, its loop and its shore are as they were. Once they are not it goes whole,
 * rock, beds, slide and paths, to the next best bank of the made world whose ground nobody has touched, and comes home
 * when its own is put back. So no stroke searches the world, a new pond somewhere else moves nobody, and whoever joins
 * finds every court where the others have it. A slope that was dug is a slope nobody rides: the family stays home until it
 * is put back. Every plant is asked for itself whether the ground still takes it, like the rest of the Desert's
 * (madeGround.ts). A piece a player sets down counts as a stroke on the ground it covers.
 */
import { worldLavaAltitude } from '../../../../../shared/params'
import type { SliceStep } from '../../../../core/sliced'
import { lavaSurfaceAt } from '../../../terrain/lava'
import { carried, keepInView, keepPlants, type WaterIn } from '../../../terrain/madeGround'
import { ROAD_FLAT_HALF } from '../../../terrain/roadConstants'
import { pieceGap } from '../../../terrain/scatter'
import { allOf, asItWasMade, homeSteps, REACH, untouchedIn, type Grounds, type HomeRecipe } from '../../home'
import type { WorldFaunaContext } from '../../worldFauna'
import { along, paddleStands, type Fan, type Point, type Slide, type Stands } from './grove'
import { courtBanks, world, type Site } from './habitat'

/** What was found on the made world, which nothing a player does can change. */
export interface Laid extends Stands {
  sites: readonly Site[]
  /** The banks each family would move to, best first, by its number. The two begin at opposite ends. */
  spare: readonly (readonly Site[])[]
  /** What grows by such a bank and the slope there, planned the first time somebody needs it. */
  yards: Map<Site, Stands>
}

export interface Settled extends Stands {
  sites: Site[]
  /** The one family that rides. It keeps the habit when it moves, and the other never takes it up. */
  surf?: Site
  /** Seed the two families keep a common outing by, though one of them be gone or its slope dug away. */
  shared?: number
  /** Spare banks a family is to move to that have no yard planned yet (`yardSteps`). */
  bare: Site[]
}

const LAID: HomeRecipe<Laid> = {
  family: 'desert-lizards',
  *plan(ctx) {
    const { sites, spare } = yield* courtBanks(ctx)
    return {
      sites, ...yield* paddleStands(ctx, sites), yards: new Map(),
      spare: sites.map(({ slot, seed }) => (slot ? [...spare].reverse() : spare).map(site => ({ ...site, slot, seed }))),
    }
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

/** What a piece set down in the world has to be asked against: everything that stands, and what was laid and may come back. */
function inView({ data }: WorldFaunaContext, laid: Laid, { sites, fans, slides }: Pick<Settled, 'sites' | 'fans' | 'slides'>): void {
  // Taken away again, a piece may give them back a bank they would rather have than the one they moved to.
  const passed = laid.sites.flatMap((home, i) => {
    const banks = [home, ...laid.spare[i]], at = banks.findIndex(bank => sites.some(site => sameSpot(site, bank)))
    return at < 0 ? banks : banks.slice(0, at)
  })
  const grounds = [[laid.sites, laid.slides], [sites, slides], [passed, laid.slides]] as const
  keepInView(data, 'lizard courts', piece => grounds.some(([homes, rides]) => homes.some(site =>
    [...courtGround(site), ...approachGround(site), ...(rides.has(site) ? slideGround(site, rides.get(site)!) : [])]
      .some(([x, z, radius]) => pieceGap(piece, x, z, data.size) < piece.r + radius + REACH))))
  const plants = [...laid.fans, ...fans]
  keepPlants(data, 'paddle plants', plants, () => 1.6)
  keepPlants(data, 'paddle leaves', plants.map(fan => fan.landing), () => .85)
}

/** All of it as the ground of the moment carries it. The sites are this answer's own; plants that stand are the planned ones. */
export function settle(ctx: WorldFaunaContext, laid: Laid): Settled {
  const shaped = !!ctx.data.made, untouched = untouchedIn(ctx), stands = (ground: Grounds) => !shaped || allOf(ground, untouched)
  const homes = laid.sites.map((home, i) => ({ home, i, here: stands(courtGround(home)) ? home : undefined as Site | undefined }))
  for (const one of homes) {
    one.here ??= laid.spare[one.i].find(site => !homes.some(({ here }) => here && sameSpot(here, site)) && stands(courtGround(site)))
  }
  const lived = homes.flatMap(({ home, here }) => here ? [{ here, moved: here !== home, yard: here === home ? laid : laid.yards.get(here) }] : [])
  const left = homes.filter(({ home, here }) => here !== home).map(({ home }) => home), moved = lived.filter(one => one.moved && one.yard)
  const fans = [
    ...laid.fans.filter(fan => !left.some(home => near(home, fan, TENDED)) && !moved.some(({ here }) => near(here, fan, YARD))),
    ...moved.flatMap(({ yard }) => yard!.fans),
  ].filter(shaped ? takes(ctx) : () => true)
  const sites: Site[] = [], slides = new Map<Site, Slide>()
  for (const { here, yard } of lived) {
    if (!yard) continue
    const site = { ...here, approach: stands(approachGround(here)) ? here.approach : undefined }, slide = yard.slides.get(here)
    sites.push(site)
    if (slide?.plants.every(plant => fans.includes(plant)) && stands(slideGround(here, slide))) slides.set(site, slide)
  }
  inView(ctx, laid, { sites, fans, slides })
  const rider = laid.sites.find(site => laid.slides.has(site))
  return {
    sites, fans, slides, surf: rider && sites.find(site => site.slot === rider.slot && slides.has(site)),
    shared: laid.sites.length > 1 ? rider?.seed : undefined, bare: lived.flatMap(({ here, yard }) => yard ? [] : [here]),
  }
}

/** Plan what grows by the spare banks somebody is to move to. That is done once for each, on the made world like the rest. */
export function* yardSteps(ctx: WorldFaunaContext, laid: Laid, { bare }: Settled): Generator<SliceStep, void> {
  for (const site of bare) {
    const standing = laid.fans.filter(fan => !near(site, fan, YARD))
    const { fans, slides } = yield* paddleStands(asItWasMade(ctx), [site], { fans: standing, slides: new Map() })
    laid.yards.set(site, { fans: fans.filter(fan => !standing.includes(fan)), slides })
  }
}

/** Where they live when the family is made, however the ground was shaped before. */
export function* settled(ctx: WorldFaunaContext): Generator<SliceStep, { laid: Laid; plan: Settled }> {
  const laid = yield* laidSteps(ctx), plan = settle(ctx, laid)
  if (!plan.bare.length) return { laid, plan }
  yield* yardSteps(ctx, laid, plan)
  return { laid, plan: settle(ctx, laid) }
}
