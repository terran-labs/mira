/**
 * Land animals (issue #762): how much of them this screen draws. Client-scoped: where an
 * animal is and what it does never depends on these, so every player still sees the same
 * animal in the same place; only whether this screen draws it, and how finely.
 *
 * No renderer imports here.
 */
import { defineParam } from './params'
import { GOAT_BANDS_MAX, GOATS_PER_BAND } from './creatureEvents'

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
 * Mountain goats (#820) on Alpine's steep granite. What they do is the same for every player in a
 * world, so it is the world's; how many goats of a band are drawn is this screen's.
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
 * A goat in a vehicle's way steps off its line at a walk, this many seconds before the vehicle would reach
 * it. Late on purpose: one that sets off while the vehicle is still well away looks as if it is fleeing.
 */
export const goatAhead = defineParam<number>({
  ...W, id: 'fauna.goatAhead', label: 'Mountain goats make way ahead by (s)', default: 2.4, min: 1, max: 5, step: 0.1,
})
/** Scales how briskly a goat steps aside and walks back. On foot none goes faster than 2 m/s, whatever this says. */
export const goatPace = defineParam<number>({
  ...W, id: 'fauna.goatPace', label: 'Mountain goats make way at a pace of (scale)', default: 1, min: 0.5, max: 1.4, step: 0.05, deferred: true,
})
/** A vehicle slower than this is as good as parked, and nobody moves for it, m/s. */
export const goatHeed = defineParam<number>({
  ...W, id: 'fauna.goatHeed', label: 'Mountain goats make way above (m/s)', default: 0.5, min: 0.2, max: 5, step: 0.1,
})
/** Goats of each band this screen draws (set by the quality level, `PRESET_TABLE`). */
export const goatsDrawn = defineParam<number>({
  ...C, id: 'fauna.goatsDrawn', label: 'Mountain goats drawn per band', default: GOATS_PER_BAND, min: 0, max: GOATS_PER_BAND, step: 1,
})
