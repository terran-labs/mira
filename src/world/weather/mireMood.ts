/**
 * Procedural Mire atmosphere and cloud mood study presets (#1321).
 *
 * Strictly scoped to Mire (`terrain.look === 8`). When `weather.mireMood === 0` (the default
 * baseline) or on any non-Mire world, every lookup returns `null` so all other planets and the
 * baseline render identically to `de9bce0af`.
 *
 * Zero bitmaps, zero extra texture samplers: every effect is driven by existing sky/weather
 * sliders plus lightweight uniform curves in `cloudStrata.ts`, `paintedDeck.ts`, `AlienSkyMesh.ts`,
 * `fog.ts`, `looks.ts`, and `Spindrift.ts`.
 */
import { defineParam, params, type ParamValue } from '../../../shared/params'
import type { CloudStrata } from '../../fx/post/cloudLook'
import type { Look } from '../../fx/post/looks'

/** `terrain.look` index of Mire (`swamp`). */
export const MIRE_LOOK = 8

export type MireMoodId = 0 | 1 | 2 | 3

export const mireMood = defineParam({
  id: 'weather.mireMood',
  label: 'Mire atmosphere study: 0 baseline, 1 Bayou Storm-Cathedral, 2 Bioluminescent Spore-Veil, 3 Primordial Sulphur-Fen',
  group: 'Weather',
  scope: 'world',
  default: 0,
  min: 0,
  max: 3,
  step: 1,
})

export interface MireCloudMorph {
  /** Vertical noise compression (> 1 flattens puffy cumulus into stratified sheets). */
  flatten: number
  /** Height-dependent horizontal wind shear and wave tearing across the cloud deck. */
  shear: number
  /** Horizontal anisotropic stretch ratio across the horizon (> 1 draws layered shelves). */
  stretch: number
  /** Layered horizontal shelf count carved through the 3D deck (0 off). */
  strataBands: number
  /** Multiplier on cloud base altitude (< 1 lowers the ceiling for an enveloping swamp canopy). */
  baseScale: number
  /** Pulls weather-map cloud kind toward flat stratus sheets (0 unchanged, 1 pure stratus). */
  sheetForce: number
  /** Deepens brooding cloud-belly self-shadowing (0 baseline, up to 1 strong storm contrast). */
  bellyContrast: number
  /** Caps horizon-haze washout on distant clouds (1 baseline, lower keeps dark bellies crisp). */
  hazeKeep: number
  /** Linear RGB accent tint for backlit thin cloud breaks and low horizon rifts. */
  riftTint: readonly [number, number, number]
  /** Strength of the thin-edge / horizon-rift glow accent. */
  riftStrength: number
}

export interface MireMarshMist {
  /** Extinction per metre at sea level inside the rolling marsh mist band. */
  density: number
  /** Scale height (m) of the low ground-hugging mist blanket. */
  height: number
  /** Distance (m) before marsh mist begins so the immediate foreground stays crisp. */
  start: number
  /** Distance (m) where the onset ramp reaches full strength. */
  ramp: number
  /** Maximum opacity cap so ridges and trees stay legible silhouettes. */
  maxOpacity: number
  /** Altitude above sea (m) where mist starts clearing toward ridge tops. */
  bandLow: number
  /** Altitude above sea (m) where mist reaches its upper ridge floor. */
  bandHigh: number
  /** Share of mist retained over tall ridge tops (0..1). */
  ridgeKeep: number
  /** Mood hue multiplier for the marsh mist colour (linear RGB). */
  tint: readonly [number, number, number]
  /** Blend between sky-derived horizon mist (0) and mood-tinted marsh mist (1). */
  tintWeight: number
  /** Subtle luminous floor at dusk and night (especially for bioluminescent vapour). */
  nightGlow: number
  /** Multiplier on lit fog-bank colour so terrain-coupled banks match the mood palette. */
  bankTint: readonly [number, number, number]
}

export interface MireSpores {
  enabled: boolean
  countDesktop: number
  countPhone: number
}

export interface MireMoodSpec {
  id: 1 | 2 | 3
  key: 'option-a' | 'option-b' | 'option-c'
  name: string
  /** Shared sky, haze, fog-bank, and aerial-perspective slider overrides for this mood. */
  params: Readonly<Record<string, ParamValue>>
  /** Cloud strata and two-tone lit/shadow reflectance override for `terrain.look === 8`. */
  strata: Readonly<CloudStrata>
  /** Procedural cloud stratification, wind-shear, and rift-lighting uniforms. */
  cloudMorph: Readonly<MireCloudMorph>
  /** Zero-sampler analytic rolling marsh mist and fog-bank tinting. */
  marshMist: Readonly<MireMarshMist>
  /** Display-space colour grade override for Mire. */
  look: Readonly<Look>
  /** Sparse drifting swamp spore-motes (reusing #1291's zero-raymarch instanced mote renderer). */
  spores: Readonly<MireSpores>
}

/** Exact baseline `de9bce0af` Mire sky and weather values so toggling back to mood 0 restores baseline cleanly. */
export const MIRE_BASELINE_PARAMS: Readonly<Record<string, ParamValue>> = Object.freeze({
  'sky.rayleighR': 8,
  'sky.rayleighG': 30,
  'sky.rayleighB': 11,
  'sky.rayleigh': 1.2,
  'sky.turbidity': 4,
  'sky.mieCoefficient': 0.006,
  'sky.mieDirectionalG': 0.8,
  'sky.nightBrightness': 1.5,
  'weather.cloudCoverage': 0.7,
  'weather.fogDensity': 0.00067,
  'weather.fogBanks': 0.12,
  'weather.fogBankHeight': 15,
  'weather.fogCoast': 1,
  'weather.fogValley': 1,
  'weather.fogAllDay': 0.25,
  'weather.hazeDensity': 0.00095,
  'weather.hazeHeight': 30,
  'weather.hazeTintR': 0.7,
  'weather.hazeTintG': 0.9,
  'weather.hazeTintB': 0.5,
  'weather.hazeTintAmount': 0.5,
  'weather.aerialRayleigh': 0.18,
  'weather.aerialMie': 0.9,
  'world.atmosphere': 1.65,
})

const OPTION_A: MireMoodSpec = Object.freeze({
  id: 1,
  key: 'option-a',
  name: 'Bayou Storm-Cathedral',
  params: Object.freeze({
    // Deep brooding slate-indigo-teal storm sky with pale celadon breaks (never washed-out khaki).
    'sky.rayleighR': 4.8,
    'sky.rayleighG': 16.5,
    'sky.rayleighB': 22.5,
    'sky.rayleigh': 0.88,
    'sky.turbidity': 2.6,
    'sky.mieCoefficient': 0.0052,
    'sky.mieDirectionalG': 0.84,
    'sky.nightBrightness': 1.35,
    'weather.cloudCoverage': 0.62,
    'weather.fogDensity': 0.00042,
    'weather.fogBanks': 0.48,
    'weather.fogBankHeight': 19,
    'weather.fogCoast': 1.15,
    'weather.fogValley': 1.55,
    'weather.fogAllDay': 0.62,
    'weather.hazeDensity': 0.00062,
    'weather.hazeHeight': 20,
    'weather.hazeTintR': 0.44,
    'weather.hazeTintG': 0.68,
    'weather.hazeTintB': 0.68,
    'weather.hazeTintAmount': 0.62,
    'weather.aerialRayleigh': 0.24,
    'weather.aerialMie': 0.72,
    'world.atmosphere': 1.45,
  }),
  strata: Object.freeze({
    cumulus: 1.08,
    billow: 0.14,
    anvil: 0.24,
    mid: 0.9,
    lens: 0.2,
    cirrus: 0.25,
    ash: 0.28,
    tint: [0.64, 0.92, 0.82] as [number, number, number],
    shadowTint: [0.04, 0.10, 0.17] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 2.35,
    shear: 0.34,
    stretch: 1.48,
    strataBands: 2.5,
    baseScale: 0.92,
    sheetForce: 0.42,
    bellyContrast: 0.96,
    hazeKeep: 0.24,
    riftTint: [0.68, 1.0, 0.88] as const,
    riftStrength: 0.68,
  }),
  marshMist: Object.freeze({
    density: 0.0040,
    height: 19,
    start: 70,
    ramp: 195,
    maxOpacity: 0.56,
    bandLow: 11,
    bandHigh: 36,
    ridgeKeep: 0.08,
    tint: [0.54, 0.80, 0.80] as const,
    tintWeight: 0.74,
    nightGlow: 0.018,
    bankTint: [0.64, 0.82, 0.82] as const,
  }),
  look: Object.freeze({
    gain: [0.92, 0.99, 1.04] as [number, number, number],
    lift: [-0.012, -0.002, 0.006] as [number, number, number],
    contrast: 0.42,
    saturation: 1.16,
  }),
  spores: Object.freeze({ enabled: false, countDesktop: 0, countPhone: 0 }),
})

const OPTION_B: MireMoodSpec = Object.freeze({
  id: 2,
  key: 'option-b',
  name: 'Bioluminescent Spore-Veil',
  params: Object.freeze({
    // Deep cavern emerald-teal sky with luminous jade mist breaks (echoing #1003 glow-worm cavern outdoors).
    'sky.rayleighR': 2.6,
    'sky.rayleighG': 22.0,
    'sky.rayleighB': 20.5,
    'sky.rayleigh': 0.86,
    'sky.turbidity': 2.3,
    'sky.mieCoefficient': 0.0046,
    'sky.mieDirectionalG': 0.82,
    'sky.nightBrightness': 1.45,
    'weather.cloudCoverage': 0.56,
    'weather.fogDensity': 0.00044,
    'weather.fogBanks': 0.44,
    'weather.fogBankHeight': 18,
    'weather.fogCoast': 1.1,
    'weather.fogValley': 1.5,
    'weather.fogAllDay': 0.58,
    'weather.hazeDensity': 0.00058,
    'weather.hazeHeight': 21,
    'weather.hazeTintR': 0.16,
    'weather.hazeTintG': 0.76,
    'weather.hazeTintB': 0.62,
    'weather.hazeTintAmount': 0.72,
    'weather.aerialRayleigh': 0.22,
    'weather.aerialMie': 0.68,
    'world.atmosphere': 1.42,
  }),
  strata: Object.freeze({
    cumulus: 1.0,
    billow: 0.12,
    anvil: 0.08,
    mid: 0.95,
    lens: 0.35,
    cirrus: 0.6,
    ash: 0.08,
    tint: [0.42, 0.98, 0.78] as [number, number, number],
    shadowTint: [0.025, 0.17, 0.18] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 2.85,
    shear: 0.42,
    stretch: 1.65,
    strataBands: 3.1,
    baseScale: 0.95,
    sheetForce: 0.46,
    bellyContrast: 0.86,
    hazeKeep: 0.28,
    riftTint: [0.32, 1.0, 0.80] as const,
    riftStrength: 0.72,
  }),
  marshMist: Object.freeze({
    density: 0.0042,
    height: 20,
    start: 66,
    ramp: 190,
    maxOpacity: 0.54,
    bandLow: 11,
    bandHigh: 38,
    ridgeKeep: 0.10,
    tint: [0.16, 0.88, 0.68] as const,
    tintWeight: 0.82,
    nightGlow: 0.038,
    bankTint: [0.42, 0.88, 0.76] as const,
  }),
  look: Object.freeze({
    gain: [0.88, 1.03, 1.01] as [number, number, number],
    lift: [-0.014, 0.004, 0.005] as [number, number, number],
    contrast: 0.38,
    saturation: 1.24,
  }),
  spores: Object.freeze({ enabled: true, countDesktop: 220, countPhone: 120 }),
})

const OPTION_C: MireMoodSpec = Object.freeze({
  id: 3,
  key: 'option-c',
  name: 'Primordial Sulphur-Fen',
  params: Object.freeze({
    // Heavy gothic slate-olive sky with smoldering pale amber-gold/chartreuse horizon rifts.
    'sky.rayleighR': 13.5,
    'sky.rayleighG': 19.0,
    'sky.rayleighB': 5.2,
    'sky.rayleigh': 0.92,
    'sky.turbidity': 3.6,
    'sky.mieCoefficient': 0.0074,
    'sky.mieDirectionalG': 0.85,
    'sky.nightBrightness': 1.25,
    'weather.cloudCoverage': 0.64,
    'weather.fogDensity': 0.00046,
    'weather.fogBanks': 0.52,
    'weather.fogBankHeight': 17,
    'weather.fogCoast': 1.2,
    'weather.fogValley': 1.6,
    'weather.fogAllDay': 0.66,
    'weather.hazeDensity': 0.00068,
    'weather.hazeHeight': 18,
    'weather.hazeTintR': 0.82,
    'weather.hazeTintG': 0.76,
    'weather.hazeTintB': 0.28,
    'weather.hazeTintAmount': 0.68,
    'weather.aerialRayleigh': 0.21,
    'weather.aerialMie': 0.82,
    'world.atmosphere': 1.48,
  }),
  strata: Object.freeze({
    cumulus: 1.12,
    billow: 0.16,
    anvil: 0.28,
    mid: 0.85,
    lens: 0.15,
    cirrus: 0.2,
    ash: 0.38,
    tint: [1.06, 0.88, 0.28] as [number, number, number],
    shadowTint: [0.06, 0.085, 0.04] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 2.2,
    shear: 0.30,
    stretch: 1.40,
    strataBands: 2.2,
    baseScale: 0.88,
    sheetForce: 0.38,
    bellyContrast: 1.0,
    hazeKeep: 0.22,
    riftTint: [1.18, 0.90, 0.24] as const,
    riftStrength: 0.86,
  }),
  marshMist: Object.freeze({
    density: 0.0044,
    height: 18,
    start: 68,
    ramp: 188,
    maxOpacity: 0.58,
    bandLow: 10,
    bandHigh: 34,
    ridgeKeep: 0.07,
    tint: [0.88, 0.78, 0.28] as const,
    tintWeight: 0.78,
    nightGlow: 0.020,
    bankTint: [0.86, 0.80, 0.44] as const,
  }),
  look: Object.freeze({
    gain: [1.03, 0.99, 0.84] as [number, number, number],
    lift: [-0.014, -0.006, -0.012] as [number, number, number],
    contrast: 0.46,
    saturation: 1.22,
  }),
  spores: Object.freeze({ enabled: false, countDesktop: 0, countPhone: 0 }),
})

export const MIRE_MOOD_SPECS: Readonly<Record<1 | 2 | 3, MireMoodSpec>> = Object.freeze({
  1: OPTION_A,
  2: OPTION_B,
  3: OPTION_C,
})

let cachedLookParam = params.get('terrain.look')

function resolveLook(look?: unknown): number {
  if (look !== undefined && look !== null) return Math.round(Number(look))
  if (!cachedLookParam) cachedLookParam = params.get('terrain.look')
  return Math.round(Number(cachedLookParam?.value ?? -1))
}

/** Active Mire mood study id (0 baseline, 1..3 study options). Strictly 0 on all non-Mire worlds. */
export function activeMireMood(look?: unknown): MireMoodId {
  if (resolveLook(look) !== MIRE_LOOK) return 0
  const v = Math.round(mireMood.value)
  return v === 1 || v === 2 || v === 3 ? v : 0
}

/** Active Mire mood spec, or null on baseline / any non-Mire planet. */
export function mireMoodSpec(look?: unknown): MireMoodSpec | null {
  const id = activeMireMood(look)
  return id === 0 ? null : MIRE_MOOD_SPECS[id]
}

/** Apply the sky/weather/haze/fog sliders for a Mire mood (0 restores baseline Mire sliders). */
export function applyMireMoodParams(mood: MireMoodId): void {
  const values = mood === 0 ? MIRE_BASELINE_PARAMS : MIRE_MOOD_SPECS[mood].params
  for (const [id, value] of Object.entries(values)) params.set(id, value)
}

// Keep sky/weather/fog sliders in lockstep whenever weather.mireMood is switched while on Mire.
params.onChange((id, value) => {
  if (id !== mireMood.def.id) return
  if (resolveLook() !== MIRE_LOOK) return
  const v = Math.round(Number(value))
  const mood: MireMoodId = v === 1 || v === 2 || v === 3 ? v : 0
  applyMireMoodParams(mood)
})
