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
 */
import type { TerrainData } from '../../terrain/generate'
import { mountSeaFamily, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaStage } from './family'
import { isTropicSea, planTropicSea, type TropicSeaPlan } from './world'
import { greatWhales } from './whales'

export type TropicSeaPart = (stage: SeaStage, plan: TropicSeaPlan) => SeaCast<TropicSeaPlan>

/** Every group of animals in the Tropic sea, in the order they are sculpted. */
export const TROPIC_SEA: readonly TropicSeaPart[] = [greatWhales]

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

export function createTropicSea(ctx: SeaFamilyContext, parts: readonly TropicSeaPart[] = TROPIC_SEA): SeaFamilyHandle<TropicSeaPlan> {
  return mountSeaFamily(ctx, 'Tropic sea fauna', planTropicSea, (stage, plan) => together(parts.map(part => part(stage, plan))))
}

/** For the cast list (`creatures/cast.ts`). A sea nobody lives in yet mounts nothing and costs nothing. */
export const TROPIC_SEA_FAMILY = {
  id: 'tropic-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => TROPIC_SEA.length > 0 && isTropicSea(data),
  create: (ctx: SeaFamilyContext): SeaFamilyHandle<TropicSeaPlan> => createTropicSea(ctx),
} as const
