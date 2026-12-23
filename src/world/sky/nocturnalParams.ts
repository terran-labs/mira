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

/**
 * Chance that a night brings a meteor shower, before each world's own leaning (nocturnalEvents.ts,
 * SHOWER_LEANING).
 */
export const skyNightMeteorChance = defineParam({
  id: 'sky.nightMeteorChance',
  label: 'Meteor shower nights',
  group,
  scope: w,
  default: 0.25,
  min: 0,
  max: 1,
  step: 0.05,
})

/**
 * Chance that a night stages an aurora of its own, beyond those the world's weather brings
 * (weather.auroraFrequency). 0: most dark nights pass without one (owner, 5 December 2026, #317).
 */
export const skyNightAuroraChance = defineParam({
  id: 'sky.nightAuroraChance',
  label: 'Extra aurora nights',
  group,
  scope: w,
  default: 0,
  min: 0,
  max: 1,
  step: 0.05,
})

/** How much brighter an aurora already in the sky grows at the height of Act 2. */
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
  default: 3,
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
