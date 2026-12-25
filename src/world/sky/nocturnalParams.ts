/**
 * World-scoped nocturnal event parameters (#808 Phase 3).
 * Kept free of rendering imports so the room server (via dayParams.ts) validates and syncs
 * them identically on beta and production (#680).
 */
import { defineParam } from '../../../shared/params'

const w = 'world' as const
const group = 'Sky'

/** Master toggle for staged nocturnal acts (dusk settle, deep-night feature). */
export const skyNocturnalEvents = defineParam({
  id: 'sky.nocturnalEvents',
  label: 'Staged nocturnal events',
  group,
  scope: w,
  default: true,
})

/**
 * Chance that a night brings a meteor shower, before each world's own leaning (nocturnalEvents.ts,
 * showerLeaning).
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
 * Chance that a night stages a large aurora of its own, beyond those the world's weather brings
 * (weather.auroraFrequency). About one night in ten (owner, 24 December 2026, #808), so most dark
 * nights still pass without one (#317).
 */
export const skyNightAuroraChance = defineParam({
  id: 'sky.nightAuroraChance',
  label: 'Extra aurora nights',
  group,
  scope: w,
  default: 0.1,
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
 * How busy a Meteor Shower night gets at its height; 1 is an ordinary night. Above 1 the shower's own
 * lanes open as well (skyMath.ts, meteorLaneChance): at 4, about five meteors a minute in view with
 * the camera tipped a little up, against one every two or three minutes on an ordinary night. The
 * owner asked for busier showers and unchanged other nights (24 December 2026, #808); the rate is our
 * default. Each one keeps its ordinary faint, fading look (#199).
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
