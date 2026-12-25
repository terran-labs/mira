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
import { drain, type SliceStep } from '../../core/sliced'
import type { TerrainData } from '../terrain/generate'
import { Arrival } from './arrival'
import { DRYLANDS_CAST } from './drylandFauna'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import type { Whereabouts } from './meet'
import { MIRE_CAST } from './mireFauna'
import { VOLCANIC_CAST } from './volcanicFauna'
import { gardenerSteps } from './waft/garden'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'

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

/** Every family, in mount order. A new family adds its import above and one entry here. */
export const CAST: readonly CastFamily[] = [
  ALPINE_FAUNA_RECIPE, GLACIAL_RESIDENTS_RECIPE, VOLCANIC_CAST, DRYLANDS_CAST, MIRE_CAST,
  { id: 'waft', matches: MIRE_CAST.matches, create: gardenerSteps },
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
  whereabouts(animal: string, t: number): Whereabouts | undefined
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (cast[i].matches(data)) return true
  return false
}

/**
 * Mount every family that suits the world. One family failing to build must not cost the world
 * its other animals, so a throw is logged and that family is skipped.
 *
 * One of them lives in sight of the start (arrival.ts). Those that could are built first, the largest
 * animal leading, since it is the one seen best from there. The rest follow in mount order.
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): CastHandle | undefined {
  return drain(castSteps(ctx, cast))
}

/** `createCast`, a piece at a time (#866). Closed early, it takes back the families it had mounted. */
export function* castSteps(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): Generator<SliceStep, CastHandle | undefined> {
  const suited = cast.filter(family => family.matches(ctx.data))
  if (!suited.length) return undefined
  const arrival = ctx.arrival ?? new Arrival(ctx.data, ctx.sampler, ctx.clear), here = { ...ctx, arrival }
  const mounted = new Map<CastFamily, CastMember>()
  let alpine: WorldFaunaHandle | undefined, glacial: GlacialResidentsHandle | undefined, whole = false
  try {
    for (const family of suited.slice().sort((a, b) => (b.arrival ?? 0) - (a.arrival ?? 0))) {
      yield
      try {
        const made = family.create(here), member = Symbol.iterator in made ? yield* made : made
        mounted.set(family, member)
        if (family === ALPINE_FAUNA_RECIPE) alpine = member as WorldFaunaHandle
        if (family === GLACIAL_RESIDENTS_RECIPE) glacial = member as GlacialResidentsHandle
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
    ids, alpine, glacial, arrival,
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
