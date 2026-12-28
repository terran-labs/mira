/**
 * Where the lizards live and the paddle plants stand, in a world somebody may have shaped (#542).
 *
 * Both are looked for once, on the world as it was made (home.ts), so a hollow dug anywhere deals nobody a new place. A
 * court then stays for as long as its rock, its loop and its shore are as they were. Once they are not it goes whole,
 * rock, beds, slide and paths, and looks for another bank on the world as it now is. A slope that was dug is a slope
 * nobody rides: the family stays home until it is put back. A piece a player sets down on any of it counts as a stroke. Every plant is asked for itself whether the ground still
 * takes it, like the rest of the Desert's (madeGround.ts).
 */
import { worldLavaAltitude } from '../../../../../shared/params'
import type { SliceStep } from '../../../../core/sliced'
import type { TerrainData } from '../../../terrain/generate'
import { sameValue } from '../../../terrain/groundTiles'
import { lavaSurfaceAt } from '../../../terrain/lava'
import { carried, keepInView, keepPlants, type WaterIn } from '../../../terrain/madeGround'
import { ROAD_FLAT_HALF } from '../../../terrain/roadConstants'
import { pieceGap } from '../../../terrain/scatter'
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

/** What a piece set down in the world has to be asked against: everything that stands, and what was laid and may come back. */
function inView({ data }: WorldFaunaContext, laid: Laid, { sites, fans, slides }: Pick<Settled, 'sites' | 'fans' | 'slides'>): void {
  const grounds = [[laid.sites, laid.slides], [sites, slides]] as const
  keepInView(data, 'lizard courts', piece => grounds.some(([homes, rides]) => homes.some(site =>
    [...courtGround(site), ...approachGround(site), ...(rides.has(site) ? slideGround(site, rides.get(site)!) : [])]
      .some(([x, z, radius]) => pieceGap(piece, x, z, data.size) < piece.r + radius))))
  const plants = [...laid.fans, ...fans]
  keepPlants(data, 'paddle plants', plants, () => 1.6)
  keepPlants(data, 'paddle leaves', plants.map(fan => fan.landing), () => .85)
}

/** All of it as the ground of the moment carries it. The sites are this answer's own; plants that stand are the laid ones. */
export function* settleSteps(ctx: WorldFaunaContext, laid: Laid): Generator<SliceStep, Settled> {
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
    const moved: Site[] = []
    for (const place of yield* territories(ctx)) {
      if (moved.length < gone.length && !sites.some(home => near(home, place, COURTS_APART))) {
        const { slot, seed } = gone[moved.length]
        moved.push({ ...place, slot, seed })
      }
    }
    fans = fans.filter(fan => !gone.some(home => near(home, fan, TENDED)) && !moved.some(home => near(home, fan, YARD)))
    const planted = yield* paddleStands(ctx, moved, { fans, slides })
    fans = planted.fans
    for (const [site, slide] of planted.slides) slides.set(site, slide)
    sites.push(...moved)
    sites.sort((a, b) => (a.slot ?? 0) - (b.slot ?? 0))
  }
  inView(ctx, laid, { sites, fans, slides })
  const rider = laid.sites.find(site => laid.slides.has(site))
  return {
    sites, fans, slides, surf: rider && sites.find(site => site.slot === rider.slot && slides.has(site)),
    shared: laid.sites.length > 1 ? rider?.seed : undefined,
  }
}

/** The homes and what the families do there are the same: a family that lives by one plan can live on by the other. */
export function sameHomes(a: Settled, b: Settled): boolean {
  // The way up to a court is only looked at when somebody asks for it.
  const homes = ({ sites, slides, surf, shared }: Settled) => [shared, ...sites.map(site => [{ ...site, approach: undefined }, slides.get(site), site === surf])]
  return sameValue(homes(a), homes(b))
}

/** What a family found out when it was asked whether it stays, for the one that is made next when it does not. */
const answers = new WeakMap<TerrainData, { laid: Laid; plan: Settled }>()
export const answered = (data: TerrainData, laid: Laid, plan: Settled): void => { answers.set(data, { laid, plan }) }
export function* settled(ctx: WorldFaunaContext): Generator<SliceStep, { laid: Laid; plan: Settled }> {
  const known = answers.get(ctx.data)
  answers.delete(ctx.data)
  if (known) return known
  const laid = yield* laidSteps(ctx)
  return { laid, plan: yield* settleSteps(ctx, laid) }
}
