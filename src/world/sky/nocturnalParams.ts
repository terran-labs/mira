/**
 * World-scoped nocturnal event and pre-dawn mist parameters (#808 Phase 3).
 * Kept free of rendering imports so the room server (via dayParams.ts) validates and syncs
 * them identically on beta and production (#680).
 */
import { defineParam } from '../../../shared/params'

const w = 'world' as const
const group = 'Sky'

/** Master toggle for staged nocturnal acts (dusk settle, deep-night feature, pre-dawn mist). */
export const skyNocturnalEvents = defineParam({
  id: 'sky.nocturnalEvents',
  label: 'Staged nocturnal events',
  group,
  scope: w,
  default: true,
})

/** Per-night probability [0..1] that an atmosphere-bearing world stages a headline event in Act 2. */
export const skyNightEventChance = defineParam({
  id: 'sky.nightEventChance',
  label: 'Nocturnal event odds',
  group,
  scope: w,
  default: 0.65,
  min: 0,
  max: 1,
  step: 0.05,
})

/** Base share [0..1] of event nights assigned to a meteor shower vs an aurora bloom. */
export const skyNightMeteorShare = defineParam({
  id: 'sky.nightMeteorShare',
  label: 'Nocturnal meteor share',
  group,
  scope: w,
  default: 0.35,
  min: 0,
  max: 1,
  step: 0.05,
})

/** Peak Act 2 aurora brightness multiplier during an Aurora Surge night. */
export const skyNightAuroraSurge = defineParam({
  id: 'sky.nightAuroraSurge',
  label: 'Aurora surge multiplier',
  group,
  scope: w,
  default: 1.55,
  min: 1,
  max: 3,
  step: 0.05,
})

/**
 * How many times more often shooting stars appear at the peak of a Meteor Shower night
 * (skyMath.ts, meteorSlotChance). Each one keeps its ordinary faint, fading look (#199).
 */
export const skyNightMeteorBurst = defineParam({
  id: 'sky.nightMeteorBurst',
  label: 'Meteor shower rate',
  group,
  scope: w,
  default: 4,
  min: 1,
  max: 5,
  step: 0.1,
})

/** Peak Act 3 pre-dawn valley mist and haze thickening boost (scaled by atmosphere; 0 on vacuum worlds). */
export const skyNightPredawnMist = defineParam({
  id: 'sky.nightPredawnMist',
  label: 'Pre-dawn mist boost',
  group,
  scope: w,
  default: 0.35,
  min: 0,
  max: 1.2,
  step: 0.05,
})
