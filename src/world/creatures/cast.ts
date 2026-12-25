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
import type { TerrainData } from '../terrain/generate'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'
import type { GoatBands } from './worldFauna/goatHabitat'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import { YETI_CAMP_FAMILY } from '../yetiCamp'
import { ALPINE_SKY_FAMILY } from './skyFauna/alpineSky'
import { TROPIC_SEA_FAMILY } from './seaFauna'
import { ICE_FAMILY } from './iceFauna'
import { VOLCANIC_CAST } from './volcanicFauna'
import { OBSIDIAN_CAST } from './obsidianFauna'
import { DESERT_SEA_FAMILY } from './seaFauna/desert'
import { MIRE_SEA_FAMILY } from './seaFauna/mire'
import { BADLANDS_SEA_FAMILY } from './seaFauna/badlands'
import { DRYLANDS_CAST } from './drylandFauna'
import { MIRE_CAST } from './mireFauna'
import { createGardener } from './waft/garden'
import { ALPINE_BIG_CAST } from './alpineBig'
import { ARES_CAST } from './aresFauna'
import type { Whereabouts } from './meet'

export interface CastMember {
  update(seconds: number): void
  dispose(): void
  /**
   * Where one of this family's animals of that name is at room time `t`, from the plan the family
   * already follows (`meet.ts`). Undefined for a name the family does not hold, or when this
   * world has none of them. `nth` asks for another of its kind (0 is the first): a family that
   * has others answers for each and with undefined past the last; one that has not answers the same for all.
   */
  whereabouts?(animal: string, t: number, nth?: number): Whereabouts | undefined
}

export interface CastFamily {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  create(ctx: WorldFaunaContext, mounted?: { glacial?: GlacialResidentsHandle }): CastMember
}

/** Every family, in mount order. A new family adds its import above and one entry here. */
export const CAST: readonly CastFamily[] = [
  ALPINE_FAUNA_RECIPE,
  // Mount the family first so the hearth shares its gathering plan and paused room clock.
  GLACIAL_RESIDENTS_RECIPE, YETI_CAMP_FAMILY,
  ALPINE_SKY_FAMILY, TROPIC_SEA_FAMILY, DESERT_SEA_FAMILY, MIRE_SEA_FAMILY, BADLANDS_SEA_FAMILY,
  ICE_FAMILY, VOLCANIC_CAST, OBSIDIAN_CAST, DRYLANDS_CAST, MIRE_CAST, ALPINE_BIG_CAST, ARES_CAST,
  // The garden's own second value is a bell shape, not the families already mounted.
  { id: 'waft', matches: MIRE_CAST.matches, create: ctx => createGardener(ctx) },
]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  /** The mountain goats' bands (#820), where a world has them. */
  goats(): GoatBands | undefined
  /** Where one animal of that name is at room time `t`: the first mounted family that knows answers. `nth` asks for another of its kind. */
  whereabouts(animal: string, t: number, nth?: number): Whereabouts | undefined
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (cast[i].matches(data)) return true
  return false
}

/**
 * Mount every family that suits the world. One family failing to build must not cost the world
 * its other animals, so a throw is logged and that family is skipped.
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): CastHandle | undefined {
  const members: CastMember[] = []
  const ids: string[] = []
  let alpine: WorldFaunaHandle | undefined, glacial: GlacialResidentsHandle | undefined
  for (let i = 0; i < cast.length; i++) {
    const family = cast[i]
    if (!family.matches(ctx.data)) continue
    try {
      const member = family.create(ctx, { glacial })
      members.push(member)
      ids.push(family.id)
      if (family === ALPINE_FAUNA_RECIPE) alpine = member as WorldFaunaHandle
      if (family === GLACIAL_RESIDENTS_RECIPE) glacial = member as GlacialResidentsHandle
    } catch (error) {
      console.error(`[cast] ${family.id} failed to mount`, error)
    }
  }
  if (!members.length) return undefined
  return {
    ids, alpine, glacial,
    goats: () => alpine?.goats(),
    whereabouts(animal, t, nth = 0) {
      for (let i = 0; i < members.length; i++) {
        const at = members[i].whereabouts?.(animal, t, nth)
        if (at) return at
      }
      return undefined
    },
    update(seconds) { for (let i = 0; i < members.length; i++) members[i].update(seconds) },
    dispose() { for (let i = 0; i < members.length; i++) members[i].dispose() },
  }
}
