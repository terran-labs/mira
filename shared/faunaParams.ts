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

/**
 * One shared life budget (issue #886): every animal family reports what it would like to draw and
 * the budget hands out the three discrete detail levels so the nearest and most visible animals
 * get the most, whatever family they belong to (`src/world/creatures/lifeBudget.ts`).
 * Off by default, the same on beta and production: with it off every family decides alone, as before.
 */
export const lifeBudgetOn = defineParam<boolean>({
  ...C, id: 'life.budget', label: 'Shared animal detail budget', default: false,
})
/** Triangles all animals together may draw in the main view (set by the quality level, `PRESET_TABLE`). */
export const lifeBudgetTriangles = defineParam<number>({
  ...C, id: 'life.budgetTriangles', label: 'Animal budget: triangles', default: 250000, min: 2000, max: 4000000, step: 1000,
})
/** Draws all animals together may issue in the main view (set by the quality level, `PRESET_TABLE`). */
export const lifeBudgetDraws = defineParam<number>({
  ...C, id: 'life.budgetDraws', label: 'Animal budget: draws', default: 64, min: 2, max: 4096, step: 1,
})
/**
 * The budget's hold band. Detail is taken away when the animals' asks pass the budget, and given
 * back only once they fit inside this share of it, so an animal at the line does not flip levels.
 */
export const lifeBudgetSlack = defineParam<number>({
  ...C, id: 'life.budgetSlack', label: 'Animal budget: give-back share', default: 0.85, min: 0.5, max: 1, step: 0.01,
})
/** An animal nearer than this many of its own body radii always gets the level its family asked for. */
export const lifeKeepNear = defineParam<number>({
  ...C, id: 'life.keepNear', label: 'Animal budget: untouched within (body radii)', default: 30, min: 0, max: 120, step: 1,
})
/** And any animal nearer than this many metres, however small it is. */
export const lifeKeepNearMetres = defineParam<number>({
  ...C, id: 'life.keepNearMetres', label: 'Animal budget: untouched within (m)', default: 18, min: 0, max: 120, step: 1,
})
