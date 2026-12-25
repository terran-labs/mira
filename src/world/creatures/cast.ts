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
import type { TerrainData } from '../terrain/generate'
import { GLACIAL_RESIDENTS_RECIPE, type GlacialResidentsHandle } from './glacialFauna'
import { ALPINE_FAUNA_RECIPE, type WorldFaunaContext, type WorldFaunaHandle } from './worldFauna'
import { ICE_FAMILY } from './iceFauna'
import type { Whereabouts } from './meet'

export interface CastMember {
  update(seconds: number): void
  dispose(): void
  /** Where one of its animals is at room time `t`, for a family a `?meet=` link can open beside (meet.ts). */
  whereabouts?(animal: string, t: number): Whereabouts | undefined
}

export interface CastFamily {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  create(ctx: WorldFaunaContext): CastMember
}

/** Every family, in mount order. A new family adds its import above and one entry here. The ice animals come after the Yeti
 * and the bears, whose homes they keep off. */
export const CAST: readonly CastFamily[] = [ALPINE_FAUNA_RECIPE, GLACIAL_RESIDENTS_RECIPE, ICE_FAMILY]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  /** Glacial's Yeti family and polar bears when they are mounted (#1012), for tools. */
  readonly glacial?: GlacialResidentsHandle
  whereabouts(animal: string, t: number): Whereabouts | undefined
}

/** True when any family suits this world. */
export function hasCast(data: Pick<TerrainData, 'settings'>, cast: readonly CastFamily[] = CAST): boolean {
  for (let i = 0; i < cast.length; i++) if (cast[i].matches(data)) return true
  return false
}

/** The world as the families after the Yeti and the bears are given it: the ground those two live on, camp and all, is taken. */
function besideResidents(ctx: WorldFaunaContext, { plans }: GlacialResidentsHandle): WorldFaunaContext {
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
 */
export function createCast(ctx: WorldFaunaContext, cast: readonly CastFamily[] = CAST): CastHandle | undefined {
  const members: CastMember[] = []
  const ids: string[] = []
  let alpine: WorldFaunaHandle | undefined, glacial: GlacialResidentsHandle | undefined, here = ctx
  for (let i = 0; i < cast.length; i++) {
    const family = cast[i]
    if (!family.matches(ctx.data)) continue
    try {
      const member = family.create(here)
      members.push(member)
      ids.push(family.id)
      if (family === ALPINE_FAUNA_RECIPE) alpine = member as WorldFaunaHandle
      if (family === GLACIAL_RESIDENTS_RECIPE) here = besideResidents(ctx, glacial = member as GlacialResidentsHandle)
    } catch (error) {
      console.error(`[cast] ${family.id} failed to mount`, error)
    }
  }
  if (!members.length) return undefined
  return {
    ids, alpine, glacial,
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
