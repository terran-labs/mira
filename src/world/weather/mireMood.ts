/**
 * Procedural Mire atmosphere and cloud mood study presets (#1321).
 *
 * Strictly scoped to Mire (`terrain.look === 8`). When `weather.mireMood === 0` (the default
 * baseline) or on any non-Mire world, every lookup returns `null` so all other planets and the
 * baseline render identically to `de9bce0af`.
 *
 * Zero bitmaps, zero extra texture samplers: every effect is driven by existing sky/weather
 * sliders plus lightweight uniform curves in `cloudStrata.ts`, `paintedDeck.ts`, `fog.ts`,
 * `looks.ts`, and `Spindrift.ts`.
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
  /** Horizontal anisotropic stretch ratio along the prevailing wind (> 1 draws torn ribbons). */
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
    'sky.rayleighR': 5.2,
    'sky.rayleighG': 18.5,
    'sky.rayleighB': 21.5,
    'sky.rayleigh': 1.35,
    'sky.turbidity': 4.8,
    'sky.mieCoefficient': 0.0085,
    'sky.mieDirectionalG': 0.84,
    'sky.nightBrightness': 1.35,
    'weather.cloudCoverage': 0.82,
    'weather.fogDensity': 0.00055,
    'weather.fogBanks': 1.45,
    'weather.fogBankHeight': 28,
    'weather.fogCoast': 1.4,
    'weather.fogValley': 1.6,
    'weather.fogAllDay': 0.85,
    'weather.hazeDensity': 0.00145,
    'weather.hazeHeight': 34,
    'weather.hazeTintR': 0.54,
    'weather.hazeTintG': 0.78,
    'weather.hazeTintB': 0.74,
    'weather.hazeTintAmount': 0.6,
    'weather.aerialRayleigh': 0.44,
    'weather.aerialMie': 1.05,
    'world.atmosphere': 1.65,
  }),
  strata: Object.freeze({
    cumulus: 1.15,
    billow: 0.14,
    anvil: 0.22,
    mid: 0.9,
    lens: 0.2,
    cirrus: 0.25,
    ash: 0.24,
    tint: [0.68, 0.94, 0.84] as [number, number, number],
    shadowTint: [0.055, 0.13, 0.19] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 3.1,
    shear: 0.88,
    stretch: 1.65,
    strataBands: 2.6,
    baseScale: 0.66,
    sheetForce: 0.84,
    bellyContrast: 0.9,
    hazeKeep: 0.42,
    riftTint: [0.64, 0.96, 0.86] as const,
    riftStrength: 0.52,
  }),
  marshMist: Object.freeze({
    density: 0.0031,
    height: 24,
    start: 48,
    ramp: 190,
    maxOpacity: 0.62,
    bandLow: 16,
    bandHigh: 56,
    ridgeKeep: 0.14,
    tint: [0.62, 0.84, 0.80] as const,
    tintWeight: 0.66,
    nightGlow: 0.016,
    bankTint: [0.76, 0.92, 0.90] as const,
  }),
  look: Object.freeze({
    gain: [0.94, 1.01, 1.04] as [number, number, number],
    lift: [-0.008, 0.002, 0.008] as [number, number, number],
    contrast: 0.34,
    saturation: 1.12,
  }),
  spores: Object.freeze({ enabled: false, countDesktop: 0, countPhone: 0 }),
})

const OPTION_B: MireMoodSpec = Object.freeze({
  id: 2,
  key: 'option-b',
  name: 'Bioluminescent Spore-Veil',
  params: Object.freeze({
    'sky.rayleighR': 3.4,
    'sky.rayleighG': 24.5,
    'sky.rayleighB': 23.0,
    'sky.rayleigh': 1.32,
    'sky.turbidity': 3.5,
    'sky.mieCoefficient': 0.0072,
    'sky.mieDirectionalG': 0.82,
    'sky.nightBrightness': 1.45,
    'weather.cloudCoverage': 0.74,
    'weather.fogDensity': 0.00058,
    'weather.fogBanks': 1.35,
    'weather.fogBankHeight': 26,
    'weather.fogCoast': 1.35,
    'weather.fogValley': 1.55,
    'weather.fogAllDay': 0.8,
    'weather.hazeDensity': 0.00135,
    'weather.hazeHeight': 38,
    'weather.hazeTintR': 0.24,
    'weather.hazeTintG': 0.84,
    'weather.hazeTintB': 0.68,
    'weather.hazeTintAmount': 0.68,
    'weather.aerialRayleigh': 0.42,
    'weather.aerialMie': 0.95,
    'world.atmosphere': 1.65,
  }),
  strata: Object.freeze({
    cumulus: 1.04,
    billow: 0.12,
    anvil: 0.08,
    mid: 0.95,
    lens: 0.35,
    cirrus: 0.6,
    ash: 0.08,
    tint: [0.46, 0.98, 0.80] as [number, number, number],
    shadowTint: [0.035, 0.21, 0.22] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 3.85,
    shear: 1.08,
    stretch: 1.85,
    strataBands: 3.4,
    baseScale: 0.72,
    sheetForce: 0.88,
    bellyContrast: 0.74,
    hazeKeep: 0.46,
    riftTint: [0.32, 0.98, 0.78] as const,
    riftStrength: 0.6,
  }),
  marshMist: Object.freeze({
    density: 0.0032,
    height: 26,
    start: 44,
    ramp: 185,
    maxOpacity: 0.6,
    bandLow: 15,
    bandHigh: 60,
    ridgeKeep: 0.16,
    tint: [0.22, 0.88, 0.72] as const,
    tintWeight: 0.76,
    nightGlow: 0.034,
    bankTint: [0.58, 0.96, 0.86] as const,
  }),
  look: Object.freeze({
    gain: [0.9, 1.04, 1.02] as [number, number, number],
    lift: [-0.01, 0.006, 0.008] as [number, number, number],
    contrast: 0.3,
    saturation: 1.18,
  }),
  spores: Object.freeze({ enabled: true, countDesktop: 220, countPhone: 120 }),
})

const OPTION_C: MireMoodSpec = Object.freeze({
  id: 3,
  key: 'option-c',
  name: 'Primordial Sulphur-Fen',
  params: Object.freeze({
    'sky.rayleighR': 14.0,
    'sky.rayleighG': 21.0,
    'sky.rayleighB': 6.5,
    'sky.rayleigh': 1.42,
    'sky.turbidity': 6.4,
    'sky.mieCoefficient': 0.0118,
    'sky.mieDirectionalG': 0.85,
    'sky.nightBrightness': 1.25,
    'weather.cloudCoverage': 0.86,
    'weather.fogDensity': 0.0006,
    'weather.fogBanks': 1.55,
    'weather.fogBankHeight': 24,
    'weather.fogCoast': 1.45,
    'weather.fogValley': 1.7,
    'weather.fogAllDay': 0.9,
    'weather.hazeDensity': 0.00155,
    'weather.hazeHeight': 30,
    'weather.hazeTintR': 0.86,
    'weather.hazeTintG': 0.82,
    'weather.hazeTintB': 0.34,
    'weather.hazeTintAmount': 0.66,
    'weather.aerialRayleigh': 0.38,
    'weather.aerialMie': 1.18,
    'world.atmosphere': 1.65,
  }),
  strata: Object.freeze({
    cumulus: 1.18,
    billow: 0.16,
    anvil: 0.28,
    mid: 0.85,
    lens: 0.15,
    cirrus: 0.2,
    ash: 0.34,
    tint: [1.04, 0.90, 0.32] as [number, number, number],
    shadowTint: [0.09, 0.12, 0.06] as [number, number, number],
  }),
  cloudMorph: Object.freeze({
    flatten: 2.75,
    shear: 0.68,
    stretch: 1.48,
    strataBands: 2.15,
    baseScale: 0.58,
    sheetForce: 0.82,
    bellyContrast: 0.96,
    hazeKeep: 0.38,
    riftTint: [1.08, 0.88, 0.28] as const,
    riftStrength: 0.72,
  }),
  marshMist: Object.freeze({
    density: 0.0034,
    height: 22,
    start: 42,
    ramp: 175,
    maxOpacity: 0.64,
    bandLow: 14,
    bandHigh: 50,
    ridgeKeep: 0.12,
    tint: [0.90, 0.84, 0.36] as const,
    tintWeight: 0.72,
    nightGlow: 0.018,
    bankTint: [0.96, 0.92, 0.62] as const,
  }),
  look: Object.freeze({
    gain: [1.03, 1.01, 0.88] as [number, number, number],
    lift: [-0.01, -0.004, -0.008] as [number, number, number],
    contrast: 0.38,
    saturation: 1.16,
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
  return id > 0 ? MIRE_MOOD_SPECS[id] : null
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
