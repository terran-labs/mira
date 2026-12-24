/**
 * Land animals (issue #762): how much of them this screen draws. Client-scoped: where an
 * animal is and what it does never depends on these, so every player still sees the same
 * animal in the same place; only whether this screen draws it, and how finely.
 *
 * No renderer imports here.
 */
import { defineParam } from './params'

const C = { group: 'World: Animals', scope: 'client' as const }
const W = { group: 'World: Animals', scope: 'world' as const }

/** Scales every animal's draw distance (set by the quality level, `PRESET_TABLE`). 0 draws none. */
export const faunaRange = defineParam<number>({
  ...C, id: 'fauna.range', label: 'Animal draw distance (scale)', default: 1, min: 0, max: 1.5, step: 0.05,
})
/** Close-range extras such as the shade under each planted hoof. 0 off, 1 on (set by the quality level). */
export const faunaDetail = defineParam<number>({
  ...C, id: 'fauna.detail', label: 'Animal close detail', default: 1, min: 0, max: 1, step: 1,
})
/** Soft shade on the ground under each animal that stands on it (creatures/groundShade.ts). 0 off. */
export const faunaShade = defineParam<number>({
  ...C, id: 'fauna.shade', label: 'Shade under animals (strength)', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * Automatic planetary Zorb force field protecting animals without a natural defensive escape
 * (deer, cottontails, chipmunk, bank beaver, and any swimmer caught on the surface before it can
 * dive). Deflects fast vehicles comically and absorbs shots while leaving slow approaches unbounced.
 */
export const faunaShield = defineParam<number>({
  ...W, id: 'fauna.shield', label: 'Planetary wildlife shields', default: 1, min: 0, max: 1, step: 1,
})
/** Strength multiplier for the comical Zorb rebound off a protected animal's force field. */
export const faunaShieldBounce = defineParam<number>({
  ...W, id: 'fauna.shieldBounce', label: 'Wildlife shield bounce', default: 1, min: 0.4, max: 2, step: 0.05,
})
