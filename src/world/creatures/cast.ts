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
import { forestOccupancy } from '../terrain/forest'
import type { TerrainData } from '../terrain/generate'
import { NotingSampler, sameValue, type GroundTiles } from '../terrain/groundTiles'
import { CANON_CAST_FEATURES, isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { ALPINE_BIG_CAST, type createAlpineBig } from './alpineBig'
import { ARES_CAST } from './aresFauna'
import { keepInView } from '../terrain/madeGround'
import { Arrival } from './arrival'
import { BIGFOOT_CAST } from './bigfootAlpine'
import { DRYLANDS_CAST } from './drylandFauna'
import { FLAMINGOS } from './drylandFauna/flamingos'
import { LIZARDS } from './drylandFauna/lizards'
import { GOLDEN_TROUT } from './goldenTrout'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import { ICE_FAMILY } from './iceFauna'
import type { Keepsakes } from './keepsakes'
import type { Whereabouts } from './meet'
import type { CreatureGroup } from './plan'
import { MIRE_CAST } from './mireFauna'
import { manateeSteps } from './mireFauna/manatees'
import { MONK_SEALS, type MonkFamily } from './monkSeals'
import type { SeaFamilyHandle } from './seaFauna/family'
import type { TropicSeaPlan } from './seaFauna/world'
import { lilySteps } from './mireFauna/waterLife'
import { CHIME_CAST } from './obsidianFauna/chimeSite'
import { FIRE_GLASS_BIRDS } from './obsidianFauna/fireBirds'
import { TROPIC_SEA_FAMILY } from './seaFauna'
import { ALPINE_SKY_FAMILY } from './skyFauna/alpineSky'
import { TROPIC_SHORE_BIRDS } from './tropicBirds'
import { VOLCANIC_CAST } from './volcanicFauna'
import { gardenerSteps, type Gardeners } from './waft/garden'
import { crossesWay, type Way } from './ways'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'
import { MOUNTAIN_GOATS_CAST, type MountainGoatsHandle } from './worldFauna/goats'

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
  /** The ground its animals walk and rest on as they live now, for a player who builds on it (ways.ts). A family with a home rule (home.ts) needs none. */
  ways?(): Iterable<Way>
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

const WAFT = { id: 'waft', matches: MIRE_CAST.matches, create: gardenerSteps }
const MANATEES = { id: 'manatees', matches: MIRE_CAST.matches, create: manateeSteps }

/** Every family, in mount order. A new family adds its import above and one entry here. The ice animals come after the Yeti
 * and the bears, whose homes they keep off. */
export const CAST: readonly CastFamily[] = [
  ALPINE_FAUNA_RECIPE, MOUNTAIN_GOATS_CAST, GLACIAL_RESIDENTS_RECIPE, ICE_FAMILY, VOLCANIC_CAST, DRYLANDS_CAST, LIZARDS, FLAMINGOS, MIRE_CAST,
  CHIME_CAST, FIRE_GLASS_BIRDS,
  WAFT,
  MANATEES,
  { id: 'mire-water-life', matches: MIRE_CAST.matches, create: lilySteps },
  TROPIC_SEA_FAMILY, MONK_SEALS, TROPIC_SHORE_BIRDS,
  ALPINE_SKY_FAMILY,
  ALPINE_BIG_CAST, BIGFOOT_CAST, GOLDEN_TROUT,
  ARES_CAST,
]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  readonly elk?: ReturnType<typeof createAlpineBig>
  readonly forest?: ReturnType<typeof import('./bigfootAlpine').createForestWalker>
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  /** Alpine's mountain goats when they are mounted (#820): their bands wear the trails on the hillside. */
  readonly goats?: MountainGoatsHandle
  /** The first view, and which family lives in it (#863), for tools and tests. */
  readonly arrival: Arrival
  /** The families, for `reshapeCast`. */
  readonly living: readonly Living[]
  whereabouts(animal: string, t: number): Whereabouts | undefined
}

/** Check both Biome Canon permission and the family's own habitat predicate (#1296). */
function familyPermitted(family: CastFamily, data: Pick<TerrainData, 'settings'>): boolean {
  const feature = CANON_CAST_FEATURES[family.id]
  if (feature && !isFeaturePermitted(resolveBiomeContext({ settings: data.settings }), feature)) return false
  return family.matches(data)
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (familyPermitted(cast[i], data)) return true
  return false
}

/** A late arrival also surveys the original terrain. Reserve the neighbours' ground in both searches. */
function reserve(ctx: WorldFaunaContext, free: NonNullable<WorldFaunaContext['clear']>): WorldFaunaContext {
  const { clear, asMade, data: { made } } = ctx
  const before = asMade?.clear
  return {
    ...ctx,
    clear: (x, z, r) => (clear?.(x, z, r) ?? true) && free(x, z, r),
    asMade: made ? {
      ...asMade,
      clear: (x, z, r) => free(x, z, r) && (before?.(x, z, r) ?? !forestOccupancy(made).overlaps(x, z, r)),
    } : asMade,
  }
}

/** The world as the families after the Yeti and the bears are given it: the ground those two live on, camp and all, is taken. */
export function besideResidents(ctx: WorldFaunaContext, { plans }: GlacialResidentsHandle): WorldFaunaContext {
  const homes = [plans.yeti, ...plans.bears], { size } = ctx.data
  return reserve(ctx, (x, z, r) => !homes.some(home => home &&
    Math.hypot(wrapDelta(x, home.x, size), wrapDelta(z, home.z, size)) < home.spec.home.radius + r))
}

/** Keep the forest walk, including detours, outside the valley animals' walking
 * grounds. Their visits use the same grids. Current poses depend on arrival time. */
export function besideValley(ctx: Pick<WorldFaunaContext, 'data' | 'clear'>, groups: CreatureGroup[]): NonNullable<WorldFaunaContext['clear']> {
  const { data } = ctx
  const clear = ctx.clear ?? ((x, z, r) => !forestOccupancy(data).overlaps(x, z, r))
  const homes = groups.flatMap(({ grid, members }) => {
    // Include the reach of a lowered muzzle beyond the body centre.
    const reach = (m: typeof members[number]) => Math.max(1.15, m.spec.species.radius) * m.spec.scale
    // A fixed itinerary without a search grid still owns its whole walk.
    // In particular the bears' den is ten metres beyond the rubbing tree.
    if (!grid) return members.map(m => {
      let radius = 0
      for (const { path } of m.legs) for (let k = 0; k < path.n; k++) {
        radius = Math.max(radius, Math.hypot(path.x[k] - m.x, path.z[k] - m.z))
      }
      return { x: m.x, z: m.z, radius: radius + reach(m) }
    })
    const half = grid.n * grid.cell / 2
    return [{ x: grid.corner[0] + half, z: grid.corner[1] + half, radius: half + Math.max(...members.map(reach)) }]
  })
  return (x, z, r) => clear(x, z, r) && !homes.some(h =>
    Math.hypot(wrapDelta(x, h.x, data.size), wrapDelta(z, h.z, data.size)) < h.radius + r)
}

/** The world as one family is given it: each keeps off the whole walking ground, detours too, of those mounted before it. */
function besideTheValley(world: WorldFaunaContext, family: CastFamily, alpine: WorldFaunaHandle | undefined, elk: CastHandle['elk'], seals?: MonkFamily): WorldFaunaContext {
  // The birds keep this context for their next beach search, even when stays returns true.
  if (family === TROPIC_SHORE_BIRDS && seals) return reserve(world, seals.clear)
  if (family !== ALPINE_BIG_CAST && family !== BIGFOOT_CAST) return world
  const taken = alpine ? [...alpine.creatures.groups, ...alpine.smallCreatures.groups] : []
  if (elk && family === BIGFOOT_CAST) taken.push(...elk.valley.plan.groups)
  const { data, asMade } = world
  return {
    ...world, clear: besideValley(world, taken),
    asMade: asMade && { ...asMade, clear: besideValley({ data: data.made ?? data, clear: asMade.clear }, taken) },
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
  const suited = cast.filter(family => familyPermitted(family, ctx.data))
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
  const seals = old.living.find(one => one.family === MONK_SEALS)?.member as MonkFamily | undefined
  // All of them are asked: each may keep the world it is shown. One that planned again to answer read other ground than before.
  for (const one of old.living) {
    const { family, member } = one, now = ground?.ask(), here = () => !!one.asked && spared(one.asked)
    const current = family === ICE_FAMILY && old.glacial ? besideResidents(world, old.glacial) : world
    const stays = member.stays?.(besideTheValley(current, family, old.alpine, old.elk, seals), here, spared) ?? here()
    if (!stays) moved.add(one)
    if (now && !now.empty) {
      looked.set(family, now)
      one.asked?.add(now)
    }
  }
  ground?.settle()
  if (!moved.size) {
    keepWays(old.living, ctx.data)
    return old
  }
  // Those who are made again share the first view out between them, in the order they were mounted: one goes, all go.
  const again = [...moved].some(({ member }) => !member.reseat), here = new Map<CastFamily, Living>()
  // Every animal's shield is drawn with one material, which goes with the last of them. Hold it while there may be none.
  acquireZorbShieldShared()
  // The seals borrow the reef's coat and turtle plan. Release them first if the reef will be replaced.
  const replaceReef = again && old.living.some(one => one.family === TROPIC_SEA_FAMILY && !one.member.reseat)
  for (const one of [...old.living].reverse()) {
    if ((again && !one.member.reseat) || (replaceReef && one.family === MONK_SEALS)) one.member.dispose()
    else here.set(one.family, one)
  }
  const homes = residentsHomes(old.glacial), suited = old.living.map(one => one.family)
  try {
    // All of it at once: nobody is to see the world without them.
    return drain(mount(again ? ctx : world, suited, keep, here, looked, (one, glacial) => moved.has(one) || !sameValue(homes, residentsHomes(glacial))))
  } finally { releaseZorbShieldShared() }
}

/** A piece set down where somebody walks has the world made again, and they plan round it. */
function keepWays(living: readonly Living[], data: TerrainData): void {
  for (const { family, member } of living) if (member.ways) keepInView(data, `${family.id} ways`, piece => crossesWay(piece, member.ways!(), data.size))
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
  const arrival = ctx.arrival ?? new Arrival(ctx.data, ctx.sampler, ctx.clear, ctx.plants)
  let world: WorldFaunaContext = { ...ctx, arrival }
  let alpine: WorldFaunaHandle | undefined, elk: CastHandle['elk'], glacial: GlacialResidentsHandle | undefined, whole = false
  const habitatOf = (family: CastFamily) =>
    besideTheValley(world, family, alpine, elk, mounted.get(MONK_SEALS)?.member as MonkFamily | undefined)
  const made = (family: CastFamily) => {
    const habitat = habitatOf(family)
    // The tortoises chose their bank first. The glass flock must not land on their walk.
    if (family === FIRE_GLASS_BIRDS) return FIRE_GLASS_BIRDS.create(habitat, mounted.get(VOLCANIC_CAST)?.member)
    if (family === MANATEES) return manateeSteps(habitat, mounted.get(WAFT)?.member as Gardeners | undefined)
    if (family === MONK_SEALS) return MONK_SEALS.create(habitat, mounted.get(TROPIC_SEA_FAMILY)?.member as SeaFamilyHandle<TropicSeaPlan> | undefined)
    return family.create(habitat)
  }
  const turn = (family: CastFamily) => family === GLACIAL_RESIDENTS_RECIPE ? 1e9 : family.arrival ?? 0
  try {
    for (const family of suited.slice().sort((a, b) => turn(b) - turn(a))) {
      yield
      let one = here.get(family)
      try {
        if (!one) {
          const asked = ground?.ask(), before = looked.get(family), make = () => made(family)
          one = { family, asked, member: yield* keep ? keep.makeSteps(family.id, make) : finished(make()) }
          if (first) asked?.add(first)
          if (before) asked?.add(before)
        } else if (one.member.reseat && unsettled(one, glacial)) {
          one.asked = ground?.ask()
          one.member.reseat(habitatOf(family))
        }
        mounted.set(family, one)
        if (family === ALPINE_BIG_CAST) elk = one.member as CastHandle['elk']
        if (family === ALPINE_FAUNA_RECIPE) alpine = one.member as WorldFaunaHandle
        if (family === GLACIAL_RESIDENTS_RECIPE) world = besideResidents(world, glacial = one.member as GlacialResidentsHandle)
      } catch (error) {
        console.error(`[cast] ${family.id} failed to mount`, error)
        one?.member.dispose()
      }
    }
    whole = true
  } finally {
    if (!whole) for (const { member } of [...mounted.values()].reverse()) member.dispose()
  }
  ground?.settle()
  const living = suited.flatMap(family => mounted.get(family) ?? []), ids = living.map(one => one.family.id), members = living.map(one => one.member)
  if (!members.length) return undefined
  keepWays(living, ctx.data)
  return {
    ids, alpine, elk, glacial, goats: mounted.get(MOUNTAIN_GOATS_CAST)?.member as CastHandle['goats'], arrival, living, forest: mounted.get(BIGFOOT_CAST)?.member as CastHandle['forest'],
    update(seconds) { for (let i = 0; i < members.length; i++) members[i].update(seconds) },
    dispose() { for (let i = members.length - 1; i >= 0; i--) members[i].dispose() },
    whereabouts(animal, t) {
      for (const member of members) {
        const at = member.whereabouts?.(animal, t)
        if (at) return at
      }
      return undefined
    },
  }
}
