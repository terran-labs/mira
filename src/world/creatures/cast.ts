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
import { drain, type SliceStep } from '../../core/sliced'
import { forestOccupancy } from '../terrain/forest'
import type { TerrainData } from '../terrain/generate'
import { CANON_CAST_FEATURES, isFeaturePermitted, resolveBiomeContext } from '../biomeCanon'
import { ALPINE_BIG_CAST, type createAlpineBig } from './alpineBig'
import { ARES_CAST } from './aresFauna'
import { Arrival } from './arrival'
import { BIGFOOT_CAST } from './bigfootAlpine'
import { DRYLANDS_CAST } from './drylandFauna'
import { LIZARDS } from './drylandFauna/lizards'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import { ICE_FAMILY } from './iceFauna'
import type { Whereabouts } from './meet'
import type { CreatureGroup } from './plan'
import { MIRE_CAST } from './mireFauna'
import { manateeSteps } from './mireFauna/manatees'
import { CHIME_CAST } from './obsidianFauna/chimeSite'
import { FIRE_GLASS_BIRDS } from './obsidianFauna/fireBirds'
import { TROPIC_SEA_FAMILY } from './seaFauna'
import { ALPINE_SKY_FAMILY } from './skyFauna/alpineSky'
import { TROPIC_SHORE_BIRDS } from './tropicBirds'
import { VOLCANIC_CAST } from './volcanicFauna'
import { gardenerSteps, type Gardeners } from './waft/garden'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'
import { MOUNTAIN_GOATS_CAST, type MountainGoatsHandle } from './worldFauna/goats'

export interface CastMember {
  update(seconds: number): void
  dispose(): void
  /** Where one of its animals is at room time `t`, for a family a `?meet=` link can open beside (meet.ts). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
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
  ALPINE_FAUNA_RECIPE, MOUNTAIN_GOATS_CAST, GLACIAL_RESIDENTS_RECIPE, ICE_FAMILY, VOLCANIC_CAST, DRYLANDS_CAST, LIZARDS, MIRE_CAST,
  CHIME_CAST, FIRE_GLASS_BIRDS,
  WAFT,
  MANATEES,
  TROPIC_SEA_FAMILY, TROPIC_SHORE_BIRDS,
  ALPINE_SKY_FAMILY,
  ALPINE_BIG_CAST, BIGFOOT_CAST,
  ARES_CAST,
]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  readonly elk?: ReturnType<typeof createAlpineBig>
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  /** Alpine's mountain goats when they are mounted (#820): their bands wear the trails on the hillside. */
  readonly goats?: MountainGoatsHandle
  /** The first view, and which family lives in it (#863), for tools and tests. */
  readonly arrival: Arrival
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

/** The world as the families after the Yeti and the bears are given it: the ground those two live on, camp and all, is taken. */
export function besideResidents(ctx: WorldFaunaContext, { plans }: GlacialResidentsHandle): WorldFaunaContext {
  const homes = [plans.yeti, ...plans.bears], { size } = ctx.data
  return {
    ...ctx,
    clear: (x, z, r) => (ctx.clear?.(x, z, r) ?? true)
      && !homes.some(home => home && Math.hypot(wrapDelta(x, home.x, size), wrapDelta(z, home.z, size)) < home.spec.home.radius + r),
  }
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

/**
 * Mount every family that suits the world. One family failing to build must not cost the world
 * its other animals, so a throw is logged and that family is skipped.
 *
 * One of them lives in sight of the start (arrival.ts). Those that could are built first, the largest
 * animal leading, since it is the one seen best from there. The rest follow in mount order. The Yeti and the
 * bears come before them all: whoever else lives in Glacial is told what ground is theirs.
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): CastHandle | undefined {
  return drain(castSteps(ctx, cast))
}

/** `createCast`, a piece at a time (#866). Closed early, it takes back the families it had mounted. */
export function* castSteps(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): Generator<SliceStep, CastHandle | undefined> {
  const suited = cast.filter(family => familyPermitted(family, ctx.data))
  if (!suited.length) return undefined
  const arrival = ctx.arrival ?? new Arrival(ctx.data, ctx.sampler, ctx.clear, ctx.plants)
  let here: WorldFaunaContext = { ...ctx, arrival }
  const mounted = new Map<CastFamily, CastMember>()
  let alpine: WorldFaunaHandle | undefined, elk: CastHandle['elk'], glacial: GlacialResidentsHandle | undefined, goats: MountainGoatsHandle | undefined, whole = false
  const turn = (family: CastFamily) => family === GLACIAL_RESIDENTS_RECIPE ? 1e9 : family.arrival ?? 0
  try {
    for (const family of suited.slice().sort((a, b) => turn(b) - turn(a))) {
      yield
      try {
        // Let each family reserve its whole walking ground, including detours.
        let habitat = here
        if (family === ALPINE_BIG_CAST || family === BIGFOOT_CAST) {
          const taken = alpine ? [...alpine.creatures.groups, ...alpine.smallCreatures.groups] : []
          if (elk) taken.push(...elk.valley.plan.groups)
          habitat = { ...here, clear: besideValley(here, taken) }
        }
        // The tortoises chose their bank first. The glass flock must not land on their walk.
        const made = family === FIRE_GLASS_BIRDS
          ? FIRE_GLASS_BIRDS.create(habitat, mounted.get(VOLCANIC_CAST))
          : family === MANATEES
            ? manateeSteps(habitat, mounted.get(WAFT) as Gardeners | undefined)
            : family.create(habitat)
        const member = Symbol.iterator in made ? yield* made : made
        mounted.set(family, member)
        if (family === ALPINE_BIG_CAST) elk = member as CastHandle['elk']
        if (family === ALPINE_FAUNA_RECIPE) alpine = member as WorldFaunaHandle
        if (family === MOUNTAIN_GOATS_CAST) goats = member as MountainGoatsHandle
        if (family === GLACIAL_RESIDENTS_RECIPE) here = besideResidents(here, glacial = member as GlacialResidentsHandle)
      } catch (error) {
        console.error(`[cast] ${family.id} failed to mount`, error)
      }
    }
    whole = true
  } finally {
    if (!whole) for (const member of mounted.values()) member.dispose()
  }
  const living = suited.filter(family => mounted.has(family)), ids = living.map(family => family.id), members = living.map(family => mounted.get(family)!)
  if (!members.length) return undefined
  return {
    ids, alpine, elk, glacial, goats, arrival,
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
