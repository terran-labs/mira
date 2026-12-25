/**
 * The Tropic sea's animals (issues #863, #1065, #1089), mounted as one family.
 *
 * Each group of animals is a part: a builder that sculpts them, and a cast that moves them
 * (`SeaCast`, family.ts). A part sculpts into the stage's own batch, whose two materials every
 * animal there shares, or keeps a batch of its own where it needs a skin of its own, and then
 * yields its warm-up meshes from `meshes()`. All parts read one plan and one clock, stand at
 * the same moment, and are hidden, warmed and put away together.
 *
 * To add animals: a file of their own beside this one, and one entry in `TROPIC_SEA`.
 * A part must do with fewer homes than it was sculpted for, or none (`SeaCast.update`).
 */
import type { TerrainData } from '../../terrain/generate'
import { mountSeaFamily, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaStage } from './family'
import { isTropicSea, planTropicSea, type TropicSeaPlan } from './world'
import { reef } from './reef'
import { greatWhales } from './whales'

export type TropicSeaPart = (stage: SeaStage, plan: TropicSeaPlan) => SeaCast<TropicSeaPlan>

/** Every group of animals in the Tropic sea, in the order they are sculpted. */
export const TROPIC_SEA: readonly TropicSeaPart[] = [reef, greatWhales]

/** Several parts as one cast. */
function together(parts: readonly SeaCast<TropicSeaPlan>[]): SeaCast<TropicSeaPlan> {
  return {
    built() { for (const part of parts) part.built?.() },
    update(frame, plan) { for (const part of parts) part.update(frame, plan) },
    hide() { for (const part of parts) part.hide() },
    visit(visit) { for (const part of parts) part.visit?.(visit) },
    whereabouts(animal, t, plan) {
      for (const part of parts) {
        const at = part.whereabouts?.(animal, t, plan)
        if (at) return at
      }
      return undefined
    },
    *meshes() { for (const part of parts) if (part.meshes) yield* part.meshes() },
    dispose() { for (const part of parts) part.dispose() },
  }
}

/** A part that cannot be built must not cost the sea its other animals: it is said in the console, and the sea is mounted anew without it. */
export function createTropicSea(ctx: SeaFamilyContext, parts: readonly TropicSeaPart[] = TROPIC_SEA): SeaFamilyHandle<TropicSeaPlan> {
  let failed: TropicSeaPart | undefined
  try {
    return mountSeaFamily(ctx, 'Tropic sea fauna', planTropicSea, (stage, plan) => {
      const built: SeaCast<TropicSeaPlan>[] = []
      for (const part of parts) {
        try { built.push(part(stage, plan)) } catch (error) {
          failed = part
          for (const other of built) other.dispose()
          throw error
        }
      }
      return together(built)
    })
  } catch (error) {
    if (!failed || parts.length < 2) throw error
    console.error(`[cast] tropic-sea: ${failed.name || 'one part'} failed to mount`, error)
    return createTropicSea(ctx, parts.filter(part => part !== failed))
  }
}

/** For the cast list (`creatures/cast.ts`). A sea nobody lives in yet mounts nothing and costs nothing. */
export const TROPIC_SEA_FAMILY = {
  id: 'tropic-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => TROPIC_SEA.length > 0 && isTropicSea(data),
  create: (ctx: SeaFamilyContext): SeaFamilyHandle<TropicSeaPlan> => createTropicSea(ctx),
} as const
