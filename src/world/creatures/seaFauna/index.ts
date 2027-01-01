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
import { drain, type SliceStep } from '../../../core/sliced'
import type { TerrainData } from '../../terrain/generate'
import { mountSeaFamily, type SeaCast, type SeaFamilyContext, type SeaFamilyHandle, type SeaStage } from './family'
import { isTropicSea, planTropicSeaSteps, type TropicSeaPlan } from './world'
import { reef } from './reef'
import { lagoon } from './lagoon'
import { greatWhales } from './whales'
import { whaleSharkMeet } from './whaleSharksMeet'

/** One that takes long to sculpt does it in pieces (#866). */
export type TropicSeaPart = (stage: SeaStage, plan: TropicSeaPlan) => SeaCast<TropicSeaPlan> | Generator<SliceStep, SeaCast<TropicSeaPlan>>

/** Every group of animals in the Tropic sea, in the order they are sculpted. */
export const TROPIC_SEA: readonly TropicSeaPart[] = [reef, greatWhales, lagoon, whaleSharkMeet]

/** The bones of the largest animal sculpted into the stage's own batch, an octopus. */
export const REEF_BONES = 44

/** Several parts as one cast. */
function together(parts: readonly SeaCast<TropicSeaPlan>[]): SeaCast<TropicSeaPlan> {
  return {
    coatSight: kind => Math.max(0, ...parts.map(part => part.coatSight?.(kind) ?? 0)),
    later: parts.flatMap(part => part.later ?? []),
    sceneryTriangles: i => parts.reduce((n, part) => n + (part.sceneryTriangles?.(i) ?? 0), 0),
    *built() {
      for (const part of parts) {
        const finishing = part.built?.()
        if (finishing) yield* finishing
      }
    },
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
    queueLateShaders(warm) { for (const part of parts) part.queueLateShaders?.(warm) },
    dispose() { for (const part of parts) part.dispose() },
  }
}

/** A part that cannot be built must not cost the sea its other animals: it is said in the console, and the sea is mounted anew without it. */
export function createTropicSea(ctx: SeaFamilyContext, parts: readonly TropicSeaPart[] = TROPIC_SEA): SeaFamilyHandle<TropicSeaPlan> {
  return drain(tropicSeaSteps(ctx, parts))
}

/** `createTropicSea`, a piece at a time (#866). */
function* tropicSeaSteps(ctx: SeaFamilyContext, parts: readonly TropicSeaPart[] = TROPIC_SEA): Generator<SliceStep, SeaFamilyHandle<TropicSeaPlan>> {
  let failed: TropicSeaPart | undefined
  try {
    return yield* mountSeaFamily(ctx, 'Tropic sea fauna', planTropicSeaSteps, function* (stage, plan) {
      const built: SeaCast<TropicSeaPlan>[] = []
      let whole = false
      try {
        for (const part of parts) {
          try {
            const made = part(stage, plan)
            built.push(Symbol.iterator in made ? yield* made : made)
          } catch (error) { failed = part; throw error }
        }
        whole = true
        return together(built)
      } finally {
        if (!whole) for (const other of built) other.dispose()
      }
    }, REEF_BONES)
  } catch (error) {
    if (!failed || parts.length < 2) throw error
    console.error(`[cast] tropic-sea: ${failed.name || 'one part'} failed to mount`, error)
    return yield* tropicSeaSteps(ctx, parts.filter(part => part !== failed))
  }
}

/** For the cast list (`creatures/cast.ts`). A sea nobody lives in yet mounts nothing and costs nothing. */
export const TROPIC_SEA_FAMILY = {
  id: 'tropic-sea',
  matches: (data: Pick<TerrainData, 'settings'>): boolean => TROPIC_SEA.length > 0 && isTropicSea(data),
  create: (ctx: SeaFamilyContext) => tropicSeaSteps(ctx),
} as const
