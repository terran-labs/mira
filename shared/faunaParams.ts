/**
 * Land animals (issue #762): how much of them this screen draws. Client-scoped: where an
 * animal is and what it does never depends on these, so every player still sees the same
 * animal in the same place; only whether this screen draws it, and how finely.
 *
 * No renderer imports here.
 */
import { defineParam } from './params'
import { ASIDE_NEAR, GOAT_BANDS_MAX, GOATS_PER_BAND } from './creatureEvents'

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
 * Mountain goats (#820) on Alpine's steep granite. The first three shape the plan every player in
 * a world shares, so they are the world's; how many goats of a band are drawn is this screen's.
 */
export const goatBands = defineParam<number>({
  ...W, id: 'fauna.goatBands', label: 'Mountain goat bands', default: 6, min: 0, max: GOAT_BANDS_MAX, step: 1, deferred: true,
})
/** Share of a band's longer moves made at a bound rather than a walk. */
export const goatScurry = defineParam<number>({
  ...W, id: 'fauna.goatScurry', label: 'Mountain goat scurrying', default: 0.65, min: 0, max: 1, step: 0.05, deferred: true,
})
/** Scales how long a band stands at each ledge before it moves on. */
export const goatLinger = defineParam<number>({
  ...W, id: 'fauna.goatLinger', label: 'Mountain goat pause (scale)', default: 1, min: 0.4, max: 3, step: 0.1, deferred: true,
})
/**
 * How near a moving vehicle comes before a goat skips aside, metres. At most 14: the room checks
 * a step aside against the vehicle that caused it (CREATURE_TRIP_LIMITS), and further is refused.
 */
export const goatAside = defineParam<number>({
  ...W, id: 'fauna.goatAside', label: 'Mountain goats make way at (m)', default: 12, min: ASIDE_NEAR, max: 14, step: 0.5,
})
/** Goats of each band this screen draws (set by the quality level, `PRESET_TABLE`). */
export const goatsDrawn = defineParam<number>({
  ...C, id: 'fauna.goatsDrawn', label: 'Mountain goats drawn per band', default: GOATS_PER_BAND, min: 0, max: GOATS_PER_BAND, step: 1,
})
