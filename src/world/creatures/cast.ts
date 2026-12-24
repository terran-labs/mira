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
import { ALPINE_BIG_CAST } from './alpineBig'
import { ARES_CAST } from './aresFauna'
import { LifeBudget, setWorldLifeBudget, worldLifeBudget } from './lifeBudget'
import { params } from '../../../shared/params'
import { worldVehicles } from '../people'

/**
 * The most times a shadow caster is drawn again in a frame at a shadow level (`gfx.shadowQuality`):
 * one per sun cascade. Level n compiles at most n + 1 cascades (`SUN_SHADOW_LEVELS` in
 * world/Environment.ts; phones compile fewer, and at night none are drawn), so this never
 * undercounts. Held against that table by tests/world/life-budget-886.test.ts.
 */
export function lifeShadowPasses(shadowLevel: number): number {
  return shadowLevel >= 1 && Number.isFinite(shadowLevel) ? Math.round(shadowLevel) + 1 : 0
}

export interface CastMember {
  update(seconds: number): void
  dispose(): void
}

export interface CastFamily {
  readonly id: string
  matches(data: Pick<TerrainData, 'settings'>): boolean
  create(ctx: WorldFaunaContext): CastMember
}

/** Every family, in mount order. A new family adds its import above and one entry here. */
export const CAST: readonly CastFamily[] = [
  ALPINE_FAUNA_RECIPE, ALPINE_SKY_FAMILY, TROPIC_SEA_FAMILY, DESERT_SEA_FAMILY, MIRE_SEA_FAMILY, BADLANDS_SEA_FAMILY,
  ICE_FAMILY, VOLCANIC_CAST, OBSIDIAN_CAST, DRYLANDS_CAST, MIRE_CAST, ALPINE_BIG_CAST, ARES_CAST,
]

export interface CastHandle extends CastMember {
  /** The mounted families' ids, in mount order, for tools and tests. */
  readonly ids: readonly string[]
  /** The Alpine valley family's handle when it is mounted (its plans, for tools and the lab). */
  readonly alpine?: WorldFaunaHandle
  /** The world's shared life budget (issue #886), for tools and tests. It acts only while `life.budget` is on. */
  readonly budget: LifeBudget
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
  let alpine: WorldFaunaHandle | undefined
  // One budget per world. It is the world's budget from before the first family is built, so every
  // batch a family makes inside `create` enrols with it, with no change to the family.
  const budget = new LifeBudget()
  const before = worldLifeBudget()
  setWorldLifeBudget(budget)
  for (let i = 0; i < cast.length; i++) {
    const family = cast[i]
    if (!family.matches(ctx.data)) continue
    try {
      const member = family.create(ctx)
      members.push(member)
      ids.push(family.id)
      if (family === ALPINE_FAUNA_RECIPE) alpine = member as WorldFaunaHandle
    } catch (error) {
      console.error(`[cast] ${family.id} failed to mount`, error)
    }
  }
  if (!members.length) { setWorldLifeBudget(before); return undefined }
  const camera = ctx.game.camera
  return {
    ids, alpine, budget,
    update(seconds) {
      if (!budget.active) { for (let i = 0; i < members.length; i++) members[i].update(seconds); return }
      // Every family asks while it updates; then the budget answers once, before the frame is drawn.
      budget.eye = camera.position
      // The ring follows every hull this screen simulates, not the camera alone.
      budget.hulls = worldVehicles()
      budget.wrap = ctx.data.size
      // The sun's cascades at this shadow level: each one draws every shadow caster again.
      budget.shadowPasses = lifeShadowPasses(Number(params.get('gfx.shadowQuality')?.value ?? 0))
      for (let i = 0; i < members.length; i++) members[i].update(seconds)
      budget.resolve(camera)
    },
    dispose() {
      for (let i = 0; i < members.length; i++) members[i].dispose()
      if (worldLifeBudget() === budget) setWorldLifeBudget(undefined)
    },
  }
}
