/**
 * Named sky presets. Plain objects keyed by parameter id, so they can be saved, sent over
 * the network or typed into the console. No renderer imports.
 */
import { DEFAULT_DAYLIGHT } from './skyMath'
import { params, type ParamSource, type ParamValue } from '../../../shared/params'

export interface SkyPreset {
  'sky.rayleighR': number
  'sky.rayleighG': number
  'sky.rayleighB': number
  'sky.rayleigh': number
  'sky.turbidity': number
  'sky.mieCoefficient': number
  'sky.mieDirectionalG': number
  'sky.nightBrightness': number
  'sky.blueSunset': number
  [id: string]: ParamValue
}

export const SKY_PRESETS = {
  /** Butterscotch dust sky: red scattering, so the sunset turns blue. Matches the defaults. */
  'Mars day': {
    'sky.rayleighR': 24, 'sky.rayleighG': 15, 'sky.rayleighB': 5.5, 'sky.rayleigh': 1,
    'sky.turbidity': 6, 'sky.mieCoefficient': 0.012, 'sky.mieDirectionalG': 0.75,
    'sky.nightBrightness': 1, 'sky.blueSunset': 0, 'weather.cloudCoverage': 0.15, 'weather.fogDensity': 0.0002,
    'sun.timeOfDay': 16.5,
  },
  /** Preetham's Earth wavelengths. */
  'Earthlike': {
    'sky.rayleighR': 5.8045, 'sky.rayleighG': 13.5629, 'sky.rayleighB': 30.2659, 'sky.rayleigh': 1,
    'sky.turbidity': 2, 'sky.mieCoefficient': 0.005, 'sky.mieDirectionalG': 0.8,
    'sky.nightBrightness': 1, 'sky.blueSunset': 0, 'weather.cloudCoverage': 0.4, 'weather.fogDensity': 0.0002,
    'sun.timeOfDay': 11,
  },
  /** Deep emerald-teal scattering with luminous jade-mist breaks: the Mire's Bioluminescent Spore-Veil sky (#1321). */
  'Mire green': {
    'sky.rayleighR': 2.6, 'sky.rayleighG': 22.0, 'sky.rayleighB': 20.5, 'sky.rayleigh': 0.86,
    'sky.turbidity': 2.3, 'sky.mieCoefficient': 0.0046, 'sky.mieDirectionalG': 0.82,
    'sky.nightBrightness': 1.45, 'sky.blueSunset': 0, 'weather.cloudCoverage': 0.56, 'weather.fogDensity': 0.00044,
    'sun.timeOfDay': DEFAULT_DAYLIGHT.sunrise + .6,
  },
  /** Red and blue scattering with little green, low sun. */
  'Violet dusk': {
    'sky.rayleighR': 20, 'sky.rayleighG': 6, 'sky.rayleighB': 34, 'sky.rayleigh': 1,
    'sky.turbidity': 3, 'sky.mieCoefficient': 0.008, 'sky.mieDirectionalG': 0.85,
    'sky.nightBrightness': 2, 'sky.blueSunset': 0, 'weather.cloudCoverage': 0.3, 'weather.fogDensity': 0.00025,
    'sun.timeOfDay': 17.4,
  },
  /** Pale winter scattering with low hazy golden-blue sunlight. */
  'Glacial haze': {
    'sky.rayleighR': 6.0, 'sky.rayleighG': 13.8, 'sky.rayleighB': 33.0, 'sky.rayleigh': 1.05,
    'sky.turbidity': 5.2, 'sky.mieCoefficient': 0.011, 'sky.mieDirectionalG': 0.84,
    'sky.nightBrightness': 1.4, 'sky.blueSunset': 0, 'weather.cloudCoverage': 0.25, 'weather.fogDensity': 0.00024,
    'sun.timeOfDay': 15.8,
  },
  /**
   * Mars sky (issue 449, #485): thin air full of fine rust dust with zero puffy cumulus clouds.
   * Butterscotch by day, from red scattering and a strong forward haze, and an ice-blue glow round
   * the low sun, which sky.blueSunset keeps cold.
   */
  'Mars blue': {
    'sky.rayleighR': 26, 'sky.rayleighG': 15.5, 'sky.rayleighB': 6, 'sky.rayleigh': 0.85,
    'sky.turbidity': 7, 'sky.mieCoefficient': 0.014, 'sky.mieDirectionalG': 0.78,
    'sky.nightBrightness': 1.6, 'sky.blueSunset': 1, 'weather.cloudCoverage': 0, 'weather.fogDensity': 0.00018,
    'sun.timeOfDay': 15.5,
  },
} satisfies Record<string, SkyPreset>

export type SkyPresetName = keyof typeof SKY_PRESETS
export const SKY_PRESET_NAMES = Object.keys(SKY_PRESETS) as SkyPresetName[]

/**
 * Apply a preset through the registry, so sliders, listeners and the network all see it.
 * Defaults to 'local' so the change propagates as if the player dragged each slider.
 */
export function applySkyPreset(name: SkyPresetName, source: ParamSource = 'local'): void {
  params.applySnapshot(SKY_PRESETS[name], source)
}
