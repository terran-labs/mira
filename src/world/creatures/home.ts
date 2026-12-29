/**
 * Where a family of animals lives in a world somebody has shaped (#542).
 *
 * A home is the best place in the whole world, or in the first view of it (arrival.ts). Chosen on the ground
 * as it stands, a hollow dug on one hillside could make another place the best, and the family would be gone
 * from where a player had just met it. So it lives where it lived when the world was made, which nothing a
 * player does can change, for as long as its own ground is as it was. Only a stroke, a road, a pond, a tree or a
 * piece on that ground sends it looking again, on the world as it now is. Everybody who opens the world finds it in
 * the same place, whatever order the strokes were made in.
 */
import { worldLavaAltitude } from '../../../shared/params'
import { wrapCoord } from '../../../shared/wrap'
import { drain, finished, type SliceStep } from '../../core/sliced'
import { faunaGround } from '../terrain/faunaGround'
import { forestOccupancy } from '../terrain/forest'
import type { TerrainData } from '../terrain/generate'
import { GroundTiles, NotingSampler, pieceTouches, sameValue } from '../terrain/groundTiles'
import { lavaSurfaceAt } from '../terrain/lava'
import { keepInView, madeGround, roadCame } from '../terrain/madeGround'
import { ROAD_FLAT_HALF } from '../terrain/roadConstants'
import { pieceGap } from '../terrain/scatter'
import { seaFrozen } from '../terrain/seaIce'
import { planAhead, planned } from './ahead'
import { Arrival } from './arrival'
import type { WorldFaunaContext } from './worldFauna'

/** Whether nothing on a disc has changed since the world was made. */
export type Untouched = (x: number, z: number, radius: number) => boolean

export interface HomeRecipe<T> {
  readonly family: string
  /** A plan that takes long is made in pieces (#866). */
  plan(ctx: WorldFaunaContext): T | undefined | Generator<SliceStep, T | undefined>
  /** Whether all the ground, and every plant, that a home chosen on the made world needs is still there. */
  stands(home: T, untouched: Untouched, now: WorldFaunaContext): boolean
}

export interface Home<T> {
  readonly plan: T | undefined
  /** False once its ground changed and it was planned on the world as it now is. */
  readonly asMade: boolean
  /** All the ground a home that is not as made was looked for on: a piece anywhere on it could make another the best. */
  readonly asked?: GroundTiles
}

interface Kept { for: unknown; plan: unknown; taken: Arrival['taken'] }
const kept = new WeakMap<TerrainData, Map<string, Kept>>()

/** Metres between two looks at a home's ground: no sample of the height field is missed. */
const LOOK = 2
/** How far outside a disc a piece still counts as standing on it, metres: `untouchedIn` looks a step past the rim, and a step round each look. */
export const REACH = 2 * LOOK
/** How near a new road may come to the ground a family uses, metres from the middle of the road. */
const ROAD = ROAD_FLAT_HALF + 4

/** The world a family is given, as it was made: the same one while nobody has shaped it. */
export function asItWasMade(ctx: WorldFaunaContext): WorldFaunaContext {
  const ground = madeGround(ctx.sampler), made = ground.data
  if (ground === ctx.sampler) return ctx
  const clear = ctx.asMade?.clear ?? madeClear(made)
  return { ...ctx, ...faunaGround(ground, worldLavaAltitude.value), ...ctx.asMade, data: made, sampler: ground, clear, bare: ctx.asMade?.bare ?? (ctx.bare && clear) }
}

/** What was planted when the world was made, in plain values. The callbacks beside them are new ones at every stroke, and had the
 * whole marsh searched again for each family that lives in it: 260 ms in one frame on a phone, measured on 28 December 2026. */
const laidOut = ({ plants, grove }: NonNullable<WorldFaunaContext['asMade']> = {}) =>
  plants ?? (grove && { grottos: grove.grottos, plants: grove.plants, lobes: grove.lobes })

/** The home the world was made with, or nothing where its ground has changed. `mount`: for a family about to be built from `ctx`. */
function* madeHome<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>, mount: boolean): Generator<SliceStep, Home<T> | undefined> {
  const { sampler } = ctx, ground = madeGround(sampler), made = ground.data, own = ground === sampler
  let homes = kept.get(made)
  if (!homes) kept.set(made, homes = new Map())
  const wants = [worldLavaAltitude.value, seaFrozen(), !!ctx.arrival, laidOut(ctx.asMade), ctx.beside]
  let home = homes.get(recipe.family)
  if ((own && mount) || !home || !sameValue(home.for, wants)) {
    const world = asItWasMade(ctx), arrival = own && mount ? ctx.arrival : ctx.arrival && new Arrival(made, ground, world.clear)
    const plan = yield* finished(recipe.plan({ ...world, arrival }))
    homes.set(recipe.family, home = { for: wants, plan, taken: arrival?.taken })
  }
  const plan = home.plan as T | undefined
  if (!own && plan && !recipe.stands(plan, untouchedIn(ctx), ctx)) return undefined
  if (mount && ctx.arrival) ctx.arrival.taken = home.taken
  return { plan, asMade: true }
}

/** A piece set down on a home has the world made again (BuildHost.standsIn), and the family finds another. One that has moved looks
 * again for any piece where it looked before, since whoever comes later looks there with that piece in place. */
function inView<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>, { plan, asMade, asked }: Home<T>): void {
  keepInView(ctx.data, recipe.family, !asMade && asked ? piece => pieceTouches(asked, piece) : plan && (piece =>
    !recipe.stands(plan, (x, z, radius) => pieceGap(piece, x, z, ctx.data.size) >= piece.r + radius + REACH, ctx)))
}

export const homeOf = <T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>): Home<T> => drain(homeSteps(ctx, recipe))
/** `homeOf`, in the pieces its recipe plans in (#866), or as `homeAhead` found it. */
export const homeSteps = <T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>): Generator<SliceStep, Home<T>> =>
  planned(ctx, `home ${recipe.family}`, () => findHome(ctx, recipe))
/** For `CastFamily.ahead`: the home, for a family whose making asks `homeSteps` for it with the context it is given. */
export const homeAhead = <T>(recipe: HomeRecipe<T>) => (ctx: WorldFaunaContext): Generator<SliceStep, void> =>
  planAhead(ctx, `home ${recipe.family}`, () => findHome(ctx, recipe))

function* findHome<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>): Generator<SliceStep, Home<T>> {
  const { sampler } = ctx, look = function* (): Generator<SliceStep, Home<T>> {
    return (yield* madeHome(ctx, recipe, true)) ?? { plan: yield* finished(recipe.plan(ctx)), asMade: false }
  }
  const { made, asked } = sampler instanceof NotingSampler ? yield* sampler.during(look, true) : { made: yield* look(), asked: undefined }
  const home = made.asMade ? made : { ...made, asked }
  inView(ctx, recipe, home)
  return home
}

/** The original survey, including sites that cannot be used right now. The caller checks each site separately. */
export function* laidHomes<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>) {
  return (yield* homeSteps({ ...ctx, arrival: undefined }, { ...recipe, stands: () => true })).plan
}

/** Where a family lives, for another that keeps clear of it: nothing is mounted, and nobody's place in the first view is taken. */
export function* livesAtSteps<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>): Generator<SliceStep, T | undefined> {
  const home = yield* madeHome(ctx, recipe, false)
  return home ? home.plan : yield* finished(recipe.plan(ctx))
}

/** True when a reshape leaves a family living as it does; undefined when only the ground its plan read can tell. */
export function staysHome<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>, living: Home<T>): true | undefined {
  inView(ctx, recipe, living)
  const now = living.asMade ? drain(madeHome(ctx, recipe, false)) : undefined
  return (now && sameValue(living.plan, now.plan)) || undefined
}

/** Discs of the ground a home stands on: x, z and radius, metres. */
export type Grounds = readonly (readonly [x: number, z: number, radius: number])[]

/** `HomeRecipe.stands` for a home that is its discs and nothing more. */
export const allOf = (grounds: Grounds, untouched: Untouched): boolean => grounds.every(([x, z, radius]) => untouched(x, z, radius))

/**
 * Whether a family keeps its home through a stroke, for one that looks for it in play, long after it was mounted: what its
 * search read was not noted (groundTiles.ts), so it is asked for the `grounds` it stands on. One that has moved is asked for all the
 * ground it was looked for on: whoever comes later looks there again.
 */
export function keepsHome<T>(ctx: WorldFaunaContext, recipe: HomeRecipe<T>, home: Home<T>, grounds: Grounds, untouched: (asked: GroundTiles) => boolean): boolean {
  const under = home.asMade ? new GroundTiles(ctx.data.size) : home.asked ?? new GroundTiles(ctx.data.size)
  for (const [x, z, radius] of grounds) under.cover(x, z, radius)
  if (!untouched(under)) return !!staysHome(ctx, recipe, home)
  inView(ctx, recipe, home)
  return true
}

/** Forest fallback for contexts without scenery. Alpine supplies the original rocks and lodges through asMade.clear. */
const madeClear = (made: TerrainData) => {
  const forest = forestOccupancy(made)
  return (x: number, z: number, radius: number): boolean => !forest.overlaps(x, z, radius)
}

/** `Untouched` on the world as it now is. */
export function untouchedIn({ data, sampler, clear, asMade }: WorldFaunaContext): Untouched {
  const ground = madeGround(sampler), made = ground.data, before = asMade?.clear ?? madeClear(made)
  return (x, z, radius) => {
    const n = Math.ceil(radius / LOOK)
    for (let j = -n; j <= n; j++) for (let i = -n; i <= n; i++) {
      if (Math.hypot(i, j) * LOOK > radius + LOOK) continue
      const px = wrapCoord(x + i * LOOK, data.size), pz = wrapCoord(z + j * LOOK, data.size)
      if (sampler.heightAt(px, pz) !== ground.heightAt(px, pz) || roadCame(sampler, px, pz, ROAD)) return false
      if (lavaSurfaceAt(data.lava, px, pz, -Infinity) !== lavaSurfaceAt(made.lava, px, pz, -Infinity)) return false
      if (clear && !clear(px, pz, LOOK) && before(px, pz, LOOK)) return false
    }
    return true
  }
}
