/**
 * Mire Bioluminescent Spore-Veil atmosphere (#1321).
 *
 * Strictly scoped to Mire (`terrain.look === 8`). On every other planet, or when
 * `weather.mireSporeVeil` is toggled to 0, `mireSporeVeilActive()` returns false and
 * every cloud, mist, and air-mote path leaves other biomes untouched.
 *
 * 100% procedural, zero bitmaps, +0 extra texture samplers.
 */
import { defineParam, params } from '../../../shared/params'

/** `terrain.look` index of Mire (`swamp`). */
export const MIRE_LOOK = 8

/** Identical default on beta and production (#680). */
export const mireSporeVeil = defineParam({
  id: 'weather.mireSporeVeil',
  label: 'Mire bioluminescent spore-veil atmosphere',
  group: 'Weather',
  scope: 'world',
  default: 1,
  min: 0,
  max: 1,
  step: 1,
})

/** Procedural morphology, rolling marsh mist, and buoyant spore-mote parameters for Mire (#1321). */
export const MIRE_SPORE_VEIL = Object.freeze({
  cloudMorph: Object.freeze({
    /** Vertical noise compression flattening puffy cumulus into wispy layered vapour veils. */
    flatten: 2.85,
    /** Gentle wave tearing across horizontal cloud shelves. */
    shear: 0.42,
    /** Horizontal anisotropic stretch ratio across the horizon. */
    stretch: 1.65,
    /** Layered horizontal shelf count carved through the 3D deck. */
    strataBands: 3.1,
    /** Pulls weather-map cloud kind toward flat stratus veils. */
    sheetForce: 0.46,
    /** Deepens emerald-teal cloud-belly self-shadowing against pale jade breaks. */
    bellyContrast: 0.86,
    /** Caps horizon-haze washout on distant clouds so dark veils stay legible. */
    hazeKeep: 0.28,
    /** Linear RGB pale-jade accent for thin sunlit cloud breaks and low horizon rifts. */
    riftTint: [0.32, 1.0, 0.80] as readonly [number, number, number],
    /** Strength of the thin-edge / horizon-rift glow accent. */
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
    tint: [0.16, 0.88, 0.68] as readonly [number, number, number],
    tintWeight: 0.82,
    nightGlow: 0.038,
    bankTint: [0.42, 0.88, 0.76] as readonly [number, number, number],
  }),
  spores: Object.freeze({
    countDesktop: 220,
    countPhone: 120,
  }),
})

let cachedLookParam = params.get('terrain.look')

function resolveLook(look?: unknown): number {
  if (look !== undefined && look !== null) return Math.round(Number(look))
  if (!cachedLookParam) cachedLookParam = params.get('terrain.look')
  return Math.round(Number(cachedLookParam?.value ?? -1))
}

/** Select the graph by biome. The live veil switch can change without a rebuild. */
export function isMireWorld(): boolean {
  return resolveLook() === MIRE_LOOK
}

/** True strictly on Mire (`terrain.look === 8`) when `weather.mireSporeVeil` is enabled. */
export function mireSporeVeilActive(look?: unknown): boolean {
  return resolveLook(look) === MIRE_LOOK && mireSporeVeil.value > 0
}
