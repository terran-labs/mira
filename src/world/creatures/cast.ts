/**
 * The cast: every family of animals a world can hold (issue #863).
 *
 * A family is a small recipe: an id, a test for whether a world suits it, and a `create` that
 * returns something to update each frame and dispose on world change. The Alpine valley animals
 * (`worldFauna`) are one family. A world mounts every family that matches it, so the sky, the sea
 * and the ground can each be peopled by a module of its own with no shared edits beyond one
 * import and one entry in `CAST` below.
 *
 * Families draw and animate only. Where each animal is comes from the world seed and the room
 * clock inside the family, the same for every player.
 */
import { wrapDelta } from '../../../shared/wrap'
import { drain, finished, type SliceStep } from '../../core/sliced'
import { acquireZorbShieldShared, releaseZorbShieldShared } from '../../vehicles/zorb'
import type { TerrainData } from '../terrain/generate'
import { NotingSampler, sameValue, type GroundTiles } from '../terrain/groundTiles'
import { Arrival } from './arrival'
import { DRYLANDS_CAST } from './drylandFauna'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import { ICE_FAMILY } from './iceFauna'
import type { Keepsakes } from './keepsakes'
import type { Whereabouts } from './meet'
import { MIRE_CAST } from './mireFauna'
import { CHIME_CAST } from './obsidianFauna/chimeSite'
import { TROPIC_SEA_FAMILY } from './seaFauna'
import { VOLCANIC_CAST } from './volcanicFauna'
import { gardenerSteps } from './waft/garden'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'

export interface CastMember {
  update(seconds: number): void
  dispose(): void
  /** Where one of its animals is at room time `t`, for a family a `?meet=` link can open beside (meet.ts). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
  /**
   * After somebody shaped the world: true when it lives on as it does, false when it cannot, undefined when only the ground it
   * planned from can tell (home.ts). `spared` answers that, for a family that would rather plan again than be made again, and
   * `untouched` the same of any part of that ground, for one whose plan has parts that can be kept.
   */
  stays?(ctx: WorldFaunaContext, spared: () => boolean, untouched: (asked: GroundTiles) => boolean): boolean | undefined
  /** Plan again on the world as it now is, for a family whose bodies fit any plan. One without this is made again when it cannot stay. */
  reseat?(ctx: WorldFaunaContext): void
}

/** A family that is mounted, and the ground its plan asked about, where that was noted (groundTiles.ts). */
interface Living {
  readonly family: CastFamily
  readonly member: CastMember
  asked?: GroundTiles
}

export interface CastFamily {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  /** A family that takes long is made in pieces (#866). Closed early, it takes back what it had made. */
  create(ctx: WorldFaunaContext): CastMember | Generator<SliceStep, CastMember>
  /** For a family that can live in sight of the start (arrival.ts): the length or height of its largest animal, metres. */
  readonly arrival?: number
}

/** Every family, in mount order. A new family adds its import above and one entry here. The ice animals come after the Yeti
 * and the bears, whose homes they keep off. */
export const CAST: readonly CastFamily[] = [
  ALPINE_FAUNA_RECIPE, GLACIAL_RESIDENTS_RECIPE, ICE_FAMILY, VOLCANIC_CAST, DRYLANDS_CAST, MIRE_CAST,
  CHIME_CAST,
  { id: 'waft', matches: MIRE_CAST.matches, create: gardenerSteps },
  TROPIC_SEA_FAMILY,
]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  /** The first view, and which family lives in it (#863), for tools and tests. */
  readonly arrival: Arrival
  /** The families, for `reshapeCast`. */
  readonly living: readonly Living[]
  whereabouts(animal: string, t: number): Whereabouts | undefined
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (cast[i].matches(data)) return true
  return false
}

/** The world as the families after the Yeti and the bears are given it: the ground those two live on, camp and all, is taken. */
export function besideResidents(ctx: WorldFaunaContext, { plans }: GlacialResidentsHandle): WorldFaunaContext {
  const homes = [plans.yeti, ...plans.bears], { size } = ctx.data
  return {
    ...ctx,
    clear: (x, z, r) => (ctx.clear?.(x, z, r) ?? true)
      && !homes.some(home => home && Math.hypot(wrapDelta(x, home.x, size), wrapDelta(z, home.z, size)) < home.spec.home.radius + r),
  }
}

/**
 * Mount every family that suits the world. One family failing to build must not cost the world
 * its other animals, so a throw is logged and that family is skipped.
 *
 * One of them lives in sight of the start (arrival.ts). Those that could are built first, the largest
 * animal leading, since it is the one seen best from there. The rest follow in mount order. The Yeti and the
 * bears come before them all: whoever else lives in Glacial is told what ground is theirs.
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST, keep?: Keepsakes): CastHandle | undefined {
  return drain(castSteps(ctx, cast, keep))
}

/** `createCast`, a piece at a time (#866). Closed early, it takes back the families it had mounted. */
export function* castSteps(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST, keep?: Keepsakes): Generator<SliceStep, CastHandle | undefined> {
  const suited = cast.filter(family => family.matches(ctx.data))
  return yield* mount(ctx, suited, keep, new Map(), new Map(), () => false)
}

/** The ground each resident of Glacial lives on: the ice animals keep off it. */
const residentsHomes = (glacial: GlacialResidentsHandle | undefined) =>
  glacial && [glacial.plans.yeti, ...glacial.plans.bears].map(home => home && [home.x, home.z, home.spec.home.radius])

/**
 * The same cast on a world somebody has shaped (#542). Whoever still has their home as it was lives on, and nothing of
 * theirs is touched. The others plan again where they stand if they can, or are made again out of what they left (keepsakes.ts).
 * `spared`: whether all the ground a plan asked about, and what stands on it, is as it was.
 */
export function reshapeCast(old: CastHandle, ctx: WorldFaunaContext, spared: (asked: GroundTiles) => boolean, keep?: Keepsakes): CastHandle | undefined {
  const moved = new Set<Living>(), ground = noted(ctx), looked = new Map<CastFamily, GroundTiles>(), world = { ...ctx, arrival: old.arrival }
  // All of them are asked: each may keep the world it is shown. One that planned again to answer read other ground than before.
  for (const one of old.living) {
    const { family, member } = one, now = ground?.ask(), here = () => !!one.asked && spared(one.asked)
    const stays = member.stays?.(world, here, spared) ?? here()
    if (!stays) moved.add(one)
    if (now && !now.empty) {
      looked.set(family, now)
      one.asked?.add(now)
    }
  }
  ground?.settle()
  if (!moved.size) return old
  // Those who are made again share the first view out between them, in the order they were mounted: one goes, all go.
  const again = [...moved].some(({ member }) => !member.reseat), here = new Map<CastFamily, Living>()
  // Every animal's shield is drawn with one material, which goes with the last of them. Hold it while there may be none.
  acquireZorbShieldShared()
  for (const one of old.living) {
    if (again && !one.member.reseat) one.member.dispose()
    else here.set(one.family, one)
  }
  const homes = residentsHomes(old.glacial), suited = old.living.map(one => one.family)
  try {
    // All of it at once: nobody is to see the world without them.
    return drain(mount(again ? ctx : world, suited, keep, here, looked, (one, glacial) => moved.has(one) || !sameValue(homes, residentsHomes(glacial))))
  } finally { releaseZorbShieldShared() }
}

const noted = ({ sampler }: WorldFaunaContext) => sampler instanceof NotingSampler ? sampler : undefined

/**
 * Mount `suited`, all but those `here` already. `looked`: ground that was asked about before a family is made, and that its plan
 * hangs on too. `unsettled`: whether one that is here has to plan again.
 */
function* mount(ctx: WorldFaunaContext, suited: readonly CastFamily[], keep: Keepsakes | undefined, here: ReadonlyMap<CastFamily, Living>,
  looked: ReadonlyMap<CastFamily, GroundTiles>, unsettled: (one: Living, glacial: GlacialResidentsHandle | undefined) => boolean): Generator<SliceStep, CastHandle | undefined> {
  if (!suited.length) return undefined
  const mounted = new Map<CastFamily, Living>(), ground = noted(ctx), first = ground?.ask()
  const arrival = ctx.arrival ?? new Arrival(ctx.data, ctx.sampler, ctx.clear)
  let world: WorldFaunaContext = { ...ctx, arrival }
  let alpine: WorldFaunaHandle | undefined, glacial: GlacialResidentsHandle | undefined, whole = false
  const turn = (family: CastFamily) => family === GLACIAL_RESIDENTS_RECIPE ? 1e9 : family.arrival ?? 0
  try {
    for (const family of suited.slice().sort((a, b) => turn(b) - turn(a))) {
      yield
      let one = here.get(family)
      try {
        if (!one) {
          const asked = ground?.ask(), before = looked.get(family), make = () => family.create(world)
          one = { family, asked, member: yield* keep ? keep.makeSteps(family.id, make) : finished(make()) }
          if (first) asked?.add(first)
          if (before) asked?.add(before)
        } else if (one.member.reseat && unsettled(one, glacial)) {
          one.asked = ground?.ask()
          one.member.reseat(world)
        }
        mounted.set(family, one)
        if (family === ALPINE_FAUNA_RECIPE) alpine = one.member as WorldFaunaHandle
        if (family === GLACIAL_RESIDENTS_RECIPE) world = besideResidents(world, glacial = one.member as GlacialResidentsHandle)
      } catch (error) {
        console.error(`[cast] ${family.id} failed to mount`, error)
        one?.member.dispose()
      }
    }
    whole = true
  } finally {
    if (!whole) for (const { member } of mounted.values()) member.dispose()
  }
  ground?.settle()
  const living = suited.flatMap(family => mounted.get(family) ?? []), ids = living.map(one => one.family.id), members = living.map(one => one.member)
  if (!members.length) return undefined
  return {
    ids, alpine, glacial, arrival, living,
    update(seconds) { for (let i = 0; i < members.length; i++) members[i].update(seconds) },
    dispose() { for (let i = 0; i < members.length; i++) members[i].dispose() },
    whereabouts(animal, t) {
      for (const member of members) {
        const at = member.whereabouts?.(animal, t)
        if (at) return at
      }
      return undefined
    },
  }
}
