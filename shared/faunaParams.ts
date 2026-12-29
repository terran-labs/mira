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
 * Glacial's residents (#1012): one Yeti family and the polar bears of the shore. Whether they live
 * here, which of three looks each wears and how long they stay at a place are the world's, the same
 * for every player in it. How close one must be for its full coat is this screen's.
 */
export const residentsOn = defineParam<number>({
  ...W, id: 'fauna.residents', label: 'Glacial Yeti family and polar bears', default: 1, min: 0, max: 1, step: 1, deferred: true,
})
/** Which of the three Yeti looks the family wears, until the owner chooses one. */
export const yetiLook = defineParam<number>({
  ...W, id: 'fauna.yetiLook', label: 'Yeti look (0 snow, 1 glacier grey, 2 honey)', default: 0, min: 0, max: 2, step: 1, deferred: true,
})
/** Which of the three polar bear looks the bears wear, until the owner chooses one. */
export const bearLook = defineParam<number>({
  ...W, id: 'fauna.bearLook', label: 'Polar bear look (0 ivory, 1 round, 2 lean)', default: 0, min: 0, max: 2, step: 1, deferred: true,
})
/**
 * The triangle budget a Yeti is built at within its full-coat range, until the owner chooses from
 * the comparison (#1012): 0 inside the 12,000 limit, 1 a middle build, 2 the hero ceiling of 35,000.
 */
export const yetiDetail = defineParam<number>({
  ...W, id: 'fauna.yetiDetail', label: 'Yeti detail (0 lean, 1 middle, 2 hero)', default: 1, min: 0, max: 2, step: 1, deferred: true,
})
/** How broad each lock of a Yeti's hair is, against the modelled width: narrower reads as hair, broader covers more skin. */
export const yetiLockWidth = defineParam<number>({
  ...W, id: 'fauna.yetiLockWidth', label: 'Yeti hair lock width (scale)', default: 1, min: 0.4, max: 1.6, step: 0.05, deferred: true,
})
/** Scales how long the family and the bears stay at each place before they walk on. */
export const residentLinger = defineParam<number>({
  ...W, id: 'fauna.residentLinger', label: 'Yeti and bear pause (scale)', default: 1, min: 0.3, max: 3, step: 0.1, deferred: true,
})
/** Inside this many metres a resident wears its full coat (set by the quality level, `PRESET_TABLE`). 0 never. */
export const residentNear = defineParam<number>({
  ...C, id: 'fauna.residentNear', label: 'Yeti and bear full coat within (m)', default: 16, min: 0, max: 60, step: 1,
})
/** Beyond this many metres a resident is drawn in its plain distant form (set by the quality level). */
export const residentMid = defineParam<number>({
  ...C, id: 'fauna.residentMid', label: 'Yeti and bear plain form beyond (m)', default: 55, min: 5, max: 200, step: 1,
})
/**
 * Keystone species global holiday celebration cycle (#1264):
 *  -1 = off (quiet day, zero holiday clothing or props)
 *   0 = auto (real-world global multicultural holiday calendar; identical default on beta and production)
 *   1..14 = explicit holiday preview (1 winter-solstice, 2 kwanzaa, 3 lunar-new-year, 4 holi,
 *           5 nowruz, 6 eid-al-fitr, 7 eid-al-adha, 8 vesak, 9 midsummer, 10 obon,
 *           11 mid-autumn, 12 diwali, 13 dia-de-los-muertos, 14 hanukkah)
 */
export const CELEBRATION_PARAM_MAX = 14
export const faunaCelebration = defineParam<number>({
  ...W, id: 'fauna.celebration', label: 'Keystone celebrations (-1 off, 0 auto, 1-14 holiday)',
  default: 0, min: -1, max: CELEBRATION_PARAM_MAX, step: 1, deferred: true,
})

/** Nose to tail fork. Younger whales take their proportions from the adult. */
export const tropicWhaleLength = defineParam<number>({
  ...W, id: 'water.tropicWhaleLength', label: 'Tropic whale adult length (m)', default: 28, min: 16, max: 44, step: 0.5,
})
export const tropicWhaleGlow = defineParam<number>({
  ...C, id: 'water.tropicWhaleGlow', label: 'Tropic whale night light', default: 1, min: 0, max: 3, step: 0.05,
})
export const tropicWhaleGlowBreath = defineParam<number>({
  ...C, id: 'water.tropicWhaleGlowBreath', label: 'Tropic whale light pulse depth', default: 0.3, min: 0, max: 0.6, step: 0.05,
})

/**
 * Mountain goats (#820) on Alpine's steep granite. What they do is the same for every player in a
 * world, so it is the world's; how many goats of a band are drawn is this screen's.
 */
export const goatBands = defineParam<number>({
  ...W, id: 'fauna.goatBands', label: 'Mountain goat bands', default: 6, min: 0, max: GOAT_BANDS_MAX, step: 1, deferred: true,
})
/** The same low, worn rib at every graphics level. Dimensions in metres, timing in seconds. */
export const goatMineral = {
  halfLength: 1.32, halfWidth: .82, rise: .17, hollow: .033, lowLip: .072, runnelWidth: .21, runnelFall: .075, vein: .055,
  saltTint: [1.55, 1.17, .76], saltCentre: [1.36, 1.28, 1.16], topShade: .51, weathering: .73,
  drySoil: [.84, .76, .85], bareEdge: .24, turfBlend: .35, hoofReach: .085,
  cliffChroma: .76, mobileCliffChroma: .58,
  jointDepth: .066, shoulder: .066, wornRadius: .175,
  soilWidth: .265, soilWear: .85, threadWear: .5,
  turn: 2.35, hesitate: .48, approach: 1.04, bob: .076, lick: .055, reach: .76, setback: .34,
} as const

/** Share of a band's longer moves made at a bound rather than a walk. */
export const goatScurry = defineParam<number>({
  ...W, id: 'fauna.goatScurry', label: 'Mountain goat scurrying', default: 0.65, min: 0, max: 1, step: 0.05, deferred: true,
})
/** Scales how long a band stands at each ledge before it moves on. */
export const goatLinger = defineParam<number>({
  ...W, id: 'fauna.goatLinger', label: 'Mountain goat pause (scale)', default: 1, min: 0.4, max: 3, step: 0.1, deferred: true,
})
/**
 * How many seconds before a vehicle would drive over a goat its field begins to lift it. The less there are, the
 * faster it goes up; with many, it hangs in the air well before anybody is there.
 */
export const goatAhead = defineParam<number>({
  ...W, id: 'fauna.goatAhead', label: 'Mountain goats are lifted ahead by (s)', default: 1.6, min: 0.8, max: 4, step: 0.1,
})
/** Scales how briskly a goat that stood still for a vehicle walks back into its round. On foot none goes faster than 2 m/s, whatever this says. */
export const goatPace = defineParam<number>({
  ...W, id: 'fauna.goatPace', label: 'Mountain goats walk back at (scale)', default: 1, min: 0.5, max: 1.4, step: 0.05, deferred: true,
})
/** A vehicle slower than this is as good as parked, and nobody waits for it, m/s. */
export const goatHeed = defineParam<number>({
  ...W, id: 'fauna.goatHeed', label: 'Mountain goats wait for vehicles above (m/s)', default: 0.5, min: 0.2, max: 5, step: 0.1,
})
/** Goats of each band this screen draws (set by the quality level, `PRESET_TABLE`). */
export const goatsDrawn = defineParam<number>({
  ...C, id: 'fauna.goatsDrawn', label: 'Mountain goats drawn per band', default: GOATS_PER_BAND, min: 0, max: GOATS_PER_BAND, step: 1,
})
