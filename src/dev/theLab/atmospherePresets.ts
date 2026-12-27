/**
 * Per-planet Atmospheric Studies presets, camera vantages, and parameter snapshot/restore
 * for The Forge / Solar Lab (#686). Pure data and registry helpers with zero renderer imports.
 */
import { params, type ParamValue } from '../../../shared/params'
import { RECIPE_IDS, type RecipeId } from '../../../shared/recipes'
import { CLOUD_STRATA, type CloudStrata } from '../../fx/post/cloudLook'
import { PLANETS, planetById, recipeKeys, type PlanetRecipe } from '../../world/planetRecipes'
import { DEFAULT_DAYLIGHT, type RGB } from '../../world/sky/skyMath'

export const DEFAULT_ATMOSPHERE_PLANET: RecipeId = 'obsidian'

export const ATMOSPHERE_CAMERA_IDS = ['ground', 'flight', 'ridge', 'orbit'] as const
export type AtmosphereCameraId = (typeof ATMOSPHERE_CAMERA_IDS)[number]

export interface AtmosphereCameraSpec {
  id: AtmosphereCameraId
  label: string
  hint: string
}

export const ATMOSPHERE_CAMERAS: readonly AtmosphereCameraSpec[] = [
  { id: 'ground', label: 'Ground Horizon', hint: 'Eye-level shore and horizon vista' },
  { id: 'flight', label: 'Low Flight', hint: 'Mid-air glide across terrain haze and cloud deck' },
  { id: 'ridge', label: 'High Ridge', hint: 'Elevated caldera overlook across sea and sky layers' },
  { id: 'orbit', label: 'Orbital Night-Limb', hint: 'High 700 m orbital rim framing the planetary glow' },
]

const { sunrise, sunset } = DEFAULT_DAYLIGHT
export const ATMOSPHERE_HOUR_PRESETS = [
  { id: 'dawn', label: 'Dawn', hour: sunrise - .25 },
  { id: 'midday', label: 'Midday', hour: 13.0 },
  { id: 'sunset', label: 'Sunset', hour: sunset - .6 },
  { id: 'night', label: 'Deep Night', hour: 0.5 },
] as const

export interface CloudTintPair {
  lit: RGB
  shade: RGB
}

export interface AtmosphereStylePreset {
  id: string
  name: string
  rationale: string
  /** Three hex preview chips: [sky, cloud, nightLimb]. */
  swatch: readonly [string, string, string]
  /** Suggested local solar hour that best highlights the study (user can still scrub freely). */
  suggestedHour: number
  /** Suggested vantage on first preview. */
  suggestedCamera?: AtmosphereCameraId
  /** Registered parameter overrides relative to the planet's shipped recipe. */
  params: Record<string, number>
  /** Live two-tone cloud tint override (linear RGB) previewed on the sky cloud layer. */
  cloudTint: CloudTintPair
}

/** Parameter IDs controlled by Atmospheric Studies (and snapshotted/restored on lab exit). */
export const ATMOSPHERE_STUDY_PARAM_IDS = [
  'sky.rayleighR',
  'sky.rayleighG',
  'sky.rayleighB',
  'sky.rayleigh',
  'sky.turbidity',
  'sky.mieCoefficient',
  'sky.mieDirectionalG',
  'sky.nightBrightness',
  'sky.blueSunset',
  'sky.aurora',
  'sky.nightGlow',
  'sky.nightGlowHue',
  'sky.nightGlowPlanetshine',
  'sky.orbitGlow',
  'sky.planetaryAtmo',
  'sky.orbitalTerminator',
  'sky.atmoHeight',
  'sky.atmoDensity',
  'weather.cloudCoverage',
  'weather.fogDensity',
  'weather.hazeDensity',
  'weather.hazeHeight',
  'weather.hazeTintR',
  'weather.hazeTintG',
  'weather.hazeTintB',
  'weather.hazeTintAmount',
  'weather.aerialRayleigh',
  'weather.aerialMie',
  'weather.aerialScattering',
  'weather.auroraFrequency',
  'world.atmosphere',
  'world.curve',
] as const

export type AtmosphereParamSnapshot = Record<string, ParamValue>

/** Normalize planet query aliases (e.g. kalraith -> volcanic, karaith -> obsidian, mire -> swamp, mars -> ares). */
export function normalizeAtmospherePlanet(raw: string | null | undefined): RecipeId | undefined {
  if (!raw) return undefined
  const key = raw.trim().toLowerCase()
  if (key === 'kalraith' || key === 'volfana') return 'volcanic'
  if (key === 'karaith' || key === 'calwraith') return 'obsidian'
  if (key === 'mire') return 'swamp'
  if (key === 'mars') return 'ares'
  return (RECIPE_IDS as readonly string[]).includes(key) ? (key as RecipeId) : undefined
}

/** Display labels aligned with #690 (Kalraith merges Volfana + Karaith; legacy obsidian remains available). */
export function atmospherePlanetLabels(recipe: PlanetRecipe): { pill: string; option: string; banner: string } {
  if (recipe.id === 'volcanic') {
    return { pill: 'Kalraith', option: 'Kalraith (Volcanic + Obsidian)', banner: 'Kalraith · Volcanic & Obsidian' }
  }
  if (recipe.id === 'obsidian') {
    return { pill: 'Karaith (Legacy)', option: 'Karaith (Legacy Obsidian)', banner: 'Karaith · Legacy Obsidian' }
  }
  return { pill: recipe.label, option: recipe.label, banner: recipe.label }
}

function recipeCloudTint(recipe: PlanetRecipe): CloudTintPair {
  const look = Number(recipe.values['terrain.look'] ?? 2)
  const strata: Readonly<CloudStrata> = CLOUD_STRATA[look] ?? CLOUD_STRATA[2]
  return {
    lit: [strata.tint[0], strata.tint[1], strata.tint[2]],
    shade: [strata.shadowTint[0], strata.shadowTint[1], strata.shadowTint[2]],
  }
}

function recipeBaselineNumbers(recipe: PlanetRecipe): Record<string, number> {
  const out: Record<string, number> = {}
  const air = Number(recipe.values['world.atmosphere'] ?? 1)
  for (const id of ATMOSPHERE_STUDY_PARAM_IDS) {
    const raw = recipe.values[id]
    if (typeof raw === 'number' && Number.isFinite(raw)) out[id] = raw
  }
  out['world.atmosphere'] ??= air
  out['sky.nightGlow'] = air > 0 ? 0.5 : 0
  out['sky.nightGlowHue'] = -1
  out['sky.nightGlowPlanetshine'] = air > 0 ? 1 : 0
  out['sky.orbitGlow'] = 1
  return out
}

function makeBaseline(
  recipe: PlanetRecipe,
  rationale: string,
  swatch: readonly [string, string, string],
  suggestedHour: number,
  suggestedCamera: AtmosphereCameraId = 'flight',
): AtmosphereStylePreset {
  return {
    id: 'baseline',
    name: 'Current Baseline',
    rationale,
    swatch,
    suggestedHour,
    suggestedCamera,
    params: recipeBaselineNumbers(recipe),
    cloudTint: recipeCloudTint(recipe),
  }
}

function buildStudies(): Record<RecipeId, readonly AtmosphereStylePreset[]> {
  const byId = (id: RecipeId) => planetById(id) ?? PLANETS[0]

  const obsidian = byId('obsidian')
  const volcanic = byId('volcanic')
  const desert = byId('desert')
  const alpine = byId('alpine')
  const archipelago = byId('archipelago')
  const ice = byId('ice')
  const badlands = byId('badlands')
  const swamp = byId('swamp')
  const ares = byId('ares')
  const moon = byId('moon')

  return {
    obsidian: [
      makeBaseline(
        obsidian,
        'Shipped Karaith look with muted dark slate sky, ember clouds, and restrained ash haze.',
        ['#3a3c4a', '#db6133', '#27b87a'],
        sunrise - .25,
        'orbit',
      ),
      {
        id: 'jade-ember',
        name: 'Jade Limb and Smoked Ember',
        rationale: 'Spotlights the cool emerald night rim against warm amber twilight and crisp volcanic air.',
        swatch: ['#6e2b24', '#f57a38', '#22d488'],
        suggestedHour: sunrise - .25,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 26, 'sky.rayleighG': 11, 'sky.rayleighB': 16, 'sky.rayleigh': 1.25,
          'sky.turbidity': 3.8, 'sky.mieCoefficient': 0.011, 'sky.mieDirectionalG': 0.8,
          'sky.nightBrightness': 1.25, 'sky.aurora': 1.35,
          'sky.nightGlow': 1.3, 'sky.nightGlowHue': 152, 'sky.nightGlowPlanetshine': 1.2, 'sky.orbitGlow': 1.05,
          'weather.cloudCoverage': 0.26, 'weather.fogDensity': 0.00018,
          'weather.hazeDensity': 0.00072, 'weather.hazeHeight': 18,
          'weather.hazeTintR': 0.56, 'weather.hazeTintG': 0.32, 'weather.hazeTintB': 0.24, 'weather.hazeTintAmount': 0.48,
          'weather.aerialRayleigh': 0.14, 'weather.aerialMie': 0.18, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.96, 0.48, 0.22], shade: [0.16, 0.12, 0.14] },
      },
      {
        id: 'amethyst-caldera',
        name: 'Amethyst Caldera',
        rationale: 'Deep obsidian-violet sky harmonized with lava orange instead of pale washed haze.',
        swatch: ['#4c2875', '#f06b57', '#26c9a5'],
        suggestedHour: sunset - 1.2,
        suggestedCamera: 'ridge',
        params: {
          'sky.rayleighR': 18, 'sky.rayleighG': 5.5, 'sky.rayleighB': 36, 'sky.rayleigh': 1.35,
          'sky.turbidity': 2.8, 'sky.mieCoefficient': 0.009, 'sky.mieDirectionalG': 0.82,
          'sky.nightBrightness': 1.35, 'sky.aurora': 1.25,
          'sky.nightGlow': 0.95, 'sky.nightGlowHue': 165, 'sky.nightGlowPlanetshine': 1.1, 'sky.orbitGlow': 1.0,
          'weather.cloudCoverage': 0.3, 'weather.fogDensity': 0.0002,
          'weather.hazeDensity': 0.00088, 'weather.hazeHeight': 20,
          'weather.hazeTintR': 0.44, 'weather.hazeTintG': 0.26, 'weather.hazeTintB': 0.48, 'weather.hazeTintAmount': 0.48,
          'weather.aerialRayleigh': 0.18, 'weather.aerialMie': 0.16, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.94, 0.42, 0.34], shade: [0.22, 0.10, 0.28] },
      },
      {
        id: 'copper-ash',
        name: 'Copper Ash Sunset',
        rationale: 'Burnt copper and sienna sky with smoked ember clouds and razor-sharp basalt spires.',
        swatch: ['#9c4a26', '#ff8a33', '#38c77b'],
        suggestedHour: sunset - .8,
        suggestedCamera: 'ground',
        params: {
          'sky.rayleighR': 32, 'sky.rayleighG': 13.5, 'sky.rayleighB': 9, 'sky.rayleigh': 1.2,
          'sky.turbidity': 4.6, 'sky.mieCoefficient': 0.013, 'sky.mieDirectionalG': 0.78,
          'sky.nightBrightness': 1.15, 'sky.aurora': 0.9,
          'sky.nightGlow': 0.9, 'sky.nightGlowHue': 145, 'sky.nightGlowPlanetshine': 1.0, 'sky.orbitGlow': 1.0,
          'weather.cloudCoverage': 0.28, 'weather.fogDensity': 0.00018,
          'weather.hazeDensity': 0.0008, 'weather.hazeHeight': 24,
          'weather.hazeTintR': 0.68, 'weather.hazeTintG': 0.34, 'weather.hazeTintB': 0.20, 'weather.hazeTintAmount': 0.55,
          'weather.aerialRayleigh': 0.15, 'weather.aerialMie': 0.2, 'world.atmosphere': 1.12,
        },
        cloudTint: { lit: [1.0, 0.54, 0.20], shade: [0.26, 0.11, 0.09] },
      },
      {
        id: 'aurora-viridian',
        name: 'Aurora Viridian',
        rationale: 'Luminous deep teal-green vault and emerald night rim cutting against glowing lava.',
        swatch: ['#156b5e', '#94f0b8', '#20e88c'],
        suggestedHour: sunrise - .1,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 6, 'sky.rayleighG': 26, 'sky.rayleighB': 24, 'sky.rayleigh': 1.3,
          'sky.turbidity': 2.6, 'sky.mieCoefficient': 0.007, 'sky.mieDirectionalG': 0.79,
          'sky.nightBrightness': 1.45, 'sky.aurora': 1.75,
          'sky.nightGlow': 1.4, 'sky.nightGlowHue': 148, 'sky.nightGlowPlanetshine': 1.35, 'sky.orbitGlow': 1.1,
          'weather.cloudCoverage': 0.24, 'weather.fogDensity': 0.00018,
          'weather.hazeDensity': 0.00085, 'weather.hazeHeight': 22,
          'weather.hazeTintR': 0.24, 'weather.hazeTintG': 0.52, 'weather.hazeTintB': 0.46, 'weather.hazeTintAmount': 0.46,
          'weather.aerialRayleigh': 0.16, 'weather.aerialMie': 0.15, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.58, 0.94, 0.72], shade: [0.10, 0.24, 0.26] },
      },
    ],

    volcanic: [
      makeBaseline(
        volcanic,
        'Shipped Kalraith look pairing Martian rust plains and dark obsidian glass fields with warm volcanic skies.',
        ['#8e5c42', '#d67029', '#38c77b'],
        16.5,
        'orbit',
      ),
      {
        id: 'jade-obsidian-ember',
        name: 'Jade Limb and Smoked Ember',
        rationale: 'Emerald night rim paired with smoked amber twilight over Kalraith obsidian glass fields and Martian rust.',
        swatch: ['#6e2b24', '#f57a38', '#22d488'],
        suggestedHour: sunrise - .25,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 26, 'sky.rayleighG': 11, 'sky.rayleighB': 16, 'sky.rayleigh': 1.25,
          'sky.turbidity': 3.8, 'sky.mieCoefficient': 0.011, 'sky.mieDirectionalG': 0.8,
          'sky.nightBrightness': 1.25, 'sky.aurora': 1.35,
          'sky.nightGlow': 1.3, 'sky.nightGlowHue': 152, 'sky.nightGlowPlanetshine': 1.2, 'sky.orbitGlow': 1.05,
          'weather.cloudCoverage': 0.26, 'weather.fogDensity': 0.00018,
          'weather.hazeDensity': 0.00072, 'weather.hazeHeight': 18,
          'weather.hazeTintR': 0.56, 'weather.hazeTintG': 0.32, 'weather.hazeTintB': 0.24, 'weather.hazeTintAmount': 0.48,
          'weather.aerialRayleigh': 0.14, 'weather.aerialMie': 0.18, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.96, 0.48, 0.22], shade: [0.16, 0.12, 0.14] },
      },
      {
        id: 'obsidian-amethyst',
        name: 'Obsidian Amethyst Rim',
        rationale: 'Deep violet-slate sky balancing dark Kalraith glass ridges and lava orange with a teal night limb.',
        swatch: ['#4c2875', '#f06b57', '#26c9a5'],
        suggestedHour: sunset - 1.1,
        suggestedCamera: 'ridge',
        params: {
          'sky.rayleighR': 18, 'sky.rayleighG': 5.5, 'sky.rayleighB': 36, 'sky.rayleigh': 1.35,
          'sky.turbidity': 2.8, 'sky.mieCoefficient': 0.009, 'sky.mieDirectionalG': 0.82,
          'sky.nightBrightness': 1.35, 'sky.aurora': 1.25,
          'sky.nightGlow': 1.05, 'sky.nightGlowHue': 164, 'sky.nightGlowPlanetshine': 1.15, 'sky.orbitGlow': 1.0,
          'weather.cloudCoverage': 0.3, 'weather.fogDensity': 0.0002,
          'weather.hazeDensity': 0.00088, 'weather.hazeHeight': 20,
          'weather.hazeTintR': 0.44, 'weather.hazeTintG': 0.26, 'weather.hazeTintB': 0.48, 'weather.hazeTintAmount': 0.48,
          'weather.aerialRayleigh': 0.18, 'weather.aerialMie': 0.16, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.94, 0.42, 0.34], shade: [0.22, 0.10, 0.28] },
      },
      {
        id: 'brimstone-caldera',
        name: 'Brimstone Caldera',
        rationale: 'Bold sulfur-gold atmosphere with glowing ochre cloud tops over dark soot bellies.',
        swatch: ['#b88328', '#f5b338', '#4fd672'],
        suggestedHour: 15.8,
        params: {
          'sky.rayleighR': 28, 'sky.rayleighG': 21, 'sky.rayleighB': 4.5, 'sky.rayleigh': 1.35,
          'sky.turbidity': 7.0, 'sky.mieCoefficient': 0.015, 'sky.mieDirectionalG': 0.78,
          'sky.nightGlow': 0.85, 'sky.nightGlowHue': 125,
          'weather.cloudCoverage': 0.34, 'weather.hazeDensity': 0.0022, 'weather.hazeHeight': 44,
          'weather.hazeTintR': 0.86, 'weather.hazeTintG': 0.66, 'weather.hazeTintB': 0.30, 'weather.hazeTintAmount': 0.52,
          'weather.aerialRayleigh': 0.42, 'weather.aerialMie': 0.85, 'world.atmosphere': 1.15,
        },
        cloudTint: { lit: [0.98, 0.70, 0.22], shade: [0.20, 0.15, 0.10] },
      },
      {
        id: 'cinder-clarity',
        name: 'Cinder Clarity',
        rationale: 'Dry basalt air with minimal haze so far spires and caldera rims stay stark.',
        swatch: ['#594b4d', '#d95b45', '#34c496'],
        suggestedHour: 13.5,
        params: {
          'sky.rayleighR': 16, 'sky.rayleighG': 11, 'sky.rayleighB': 13, 'sky.rayleigh': 0.95,
          'sky.turbidity': 2.5, 'sky.mieCoefficient': 0.005, 'sky.mieDirectionalG': 0.74,
          'sky.nightGlow': 0.75, 'sky.nightGlowHue': 158,
          'weather.cloudCoverage': 0.18, 'weather.fogDensity': 0.00012,
          'weather.hazeDensity': 0.0009, 'weather.hazeHeight': 26,
          'weather.hazeTintR': 0.58, 'weather.hazeTintG': 0.48, 'weather.hazeTintB': 0.46, 'weather.hazeTintAmount': 0.3,
          'weather.aerialRayleigh': 0.22, 'weather.aerialMie': 0.32, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.88, 0.38, 0.28], shade: [0.18, 0.14, 0.16] },
      },
      {
        id: 'magma-twilight',
        name: 'Magma Twilight',
        rationale: 'Dramatic blood-copper sunset vault with ember-lit cloud undersides and warm limb glow.',
        swatch: ['#8c2f1c', '#ff622e', '#e88b3a'],
        suggestedHour: sunset - .4,
        params: {
          'sky.rayleighR': 34, 'sky.rayleighG': 11, 'sky.rayleighB': 7, 'sky.rayleigh': 1.25,
          'sky.turbidity': 5.2, 'sky.mieCoefficient': 0.014, 'sky.mieDirectionalG': 0.84,
          'sky.nightGlow': 1.1, 'sky.nightGlowHue': 26,
          'weather.cloudCoverage': 0.38, 'weather.hazeDensity': 0.0021, 'weather.hazeHeight': 38,
          'weather.hazeTintR': 0.84, 'weather.hazeTintG': 0.38, 'weather.hazeTintB': 0.22, 'weather.hazeTintAmount': 0.58,
          'weather.aerialRayleigh': 0.36, 'weather.aerialMie': 0.78, 'world.atmosphere': 1.1,
        },
        cloudTint: { lit: [1.0, 0.42, 0.18], shade: [0.34, 0.10, 0.10] },
      },
    ],

    desert: [
      makeBaseline(
        desert,
        'Shipped golden-dune sky with apricot-ochre clouds and low warm desert dust.',
        ['#5b8bc9', '#faa347', '#32c78a'],
        14.5,
      ),
      {
        id: 'saffron-mirage',
        name: 'Saffron Mirage',
        rationale: 'Bold cobalt zenith playing hard against saturated saffron clouds and amber horizon dust.',
        swatch: ['#2d5fc2', '#ffae3d', '#2cd99b'],
        suggestedHour: 16.2,
        params: {
          'sky.rayleighR': 9, 'sky.rayleighG': 14, 'sky.rayleighB': 36, 'sky.rayleigh': 1.25,
          'sky.turbidity': 3.2, 'sky.mieCoefficient': 0.007, 'sky.mieDirectionalG': 0.82,
          'sky.nightGlow': 0.9, 'sky.nightGlowHue': 162,
          'weather.cloudCoverage': 0.26, 'weather.hazeDensity': 0.0019, 'weather.hazeHeight': 32,
          'weather.hazeTintR': 1.0, 'weather.hazeTintG': 0.76, 'weather.hazeTintB': 0.42, 'weather.hazeTintAmount': 0.56,
          'weather.aerialRayleigh': 0.52, 'weather.aerialMie': 0.95, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [1.0, 0.68, 0.24], shade: [0.58, 0.24, 0.14] },
      },
      {
        id: 'high-noon-quartz',
        name: 'High Noon Quartz',
        rationale: 'Crisp bone-dry desert air with delicate champagne cirrus and sharp sandstone mesas.',
        swatch: ['#4d88cf', '#f5e1c4', '#40cfa4'],
        suggestedHour: 12.5,
        params: {
          'sky.rayleighR': 5.8, 'sky.rayleighG': 13.6, 'sky.rayleighB': 31, 'sky.rayleigh': 1.0,
          'sky.turbidity': 1.8, 'sky.mieCoefficient': 0.003, 'sky.mieDirectionalG': 0.76,
          'sky.nightGlow': 0.6, 'sky.nightGlowHue': -1,
          'weather.cloudCoverage': 0.14, 'weather.fogDensity': 0.0001,
          'weather.hazeDensity': 0.0008, 'weather.hazeHeight': 24,
          'weather.hazeTintR': 0.96, 'weather.hazeTintG': 0.86, 'weather.hazeTintB': 0.72, 'weather.hazeTintAmount': 0.28,
          'weather.aerialRayleigh': 0.35, 'weather.aerialMie': 0.4, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.98, 0.88, 0.74], shade: [0.54, 0.48, 0.44] },
      },
      {
        id: 'copper-sirocco',
        name: 'Copper Sirocco',
        rationale: 'Thick golden-ochre dust twilight casting warm bronze light across every dune ridge.',
        swatch: ['#b87d4b', '#e68443', '#d49a4a'],
        suggestedHour: sunset - .7,
        params: {
          'sky.rayleighR': 24, 'sky.rayleighG': 16, 'sky.rayleighB': 11, 'sky.rayleigh': 1.05,
          'sky.turbidity': 8.5, 'sky.mieCoefficient': 0.018, 'sky.mieDirectionalG': 0.84,
          'sky.nightGlow': 0.85, 'sky.nightGlowHue': 36,
          'weather.cloudCoverage': 0.32, 'weather.hazeDensity': 0.0032, 'weather.hazeHeight': 65,
          'weather.hazeTintR': 1.0, 'weather.hazeTintG': 0.72, 'weather.hazeTintB': 0.40, 'weather.hazeTintAmount': 0.68,
          'weather.aerialRayleigh': 0.35, 'weather.aerialMie': 1.35, 'world.atmosphere': 1.1,
        },
        cloudTint: { lit: [0.96, 0.56, 0.28], shade: [0.46, 0.22, 0.12] },
      },
    ],

    alpine: [
      makeBaseline(
        alpine,
        'Shipped alpine sky with slate-cobalt cloud shadows, peach peaks, and cool valley mist.',
        ['#3f7ad6', '#f5ccb0', '#2cc78c'],
        14.0,
      ),
      {
        id: 'glacier-cobalt',
        name: 'Glacier Cobalt',
        rationale: 'Deep high-altitude cobalt vault with luminous rose-gold cloud crowns and vivid aurora.',
        swatch: ['#1c4db8', '#f5c0a8', '#22e098'],
        suggestedHour: 15.2,
        params: {
          'sky.rayleighR': 4.2, 'sky.rayleighG': 11.5, 'sky.rayleighB': 38, 'sky.rayleigh': 1.3,
          'sky.turbidity': 1.6, 'sky.mieCoefficient': 0.004, 'sky.mieDirectionalG': 0.8,
          'sky.aurora': 1.5, 'sky.nightGlow': 1.1, 'sky.nightGlowHue': 156,
          'weather.cloudCoverage': 0.44, 'weather.hazeDensity': 0.0024, 'weather.hazeHeight': 32,
          'weather.hazeTintR': 0.74, 'weather.hazeTintG': 0.84, 'weather.hazeTintB': 1.0, 'weather.hazeTintAmount': 0.38,
          'weather.aerialRayleigh': 0.55, 'weather.aerialMie': 0.75, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [1.0, 0.78, 0.68], shade: [0.18, 0.32, 0.82] },
      },
      {
        id: 'crystal-ridge',
        name: 'Crystal Ridge',
        rationale: 'Thin mountain air with crisp ivory clouds so snow peaks and pine valleys pop cleanly.',
        swatch: ['#4d88e0', '#edf2fa', '#38d1a8'],
        suggestedHour: 11.5,
        params: {
          'sky.rayleighR': 5.4, 'sky.rayleighG': 13.0, 'sky.rayleighB': 32, 'sky.rayleigh': 1.05,
          'sky.turbidity': 1.2, 'sky.mieCoefficient': 0.0025, 'sky.mieDirectionalG': 0.76,
          'sky.aurora': 1.05, 'sky.nightGlow': 0.65, 'sky.nightGlowHue': -1,
          'weather.cloudCoverage': 0.28, 'weather.fogDensity': 0.00014,
          'weather.hazeDensity': 0.001, 'weather.hazeHeight': 20,
          'weather.hazeTintR': 0.86, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 1.0, 'weather.hazeTintAmount': 0.24,
          'weather.aerialRayleigh': 0.32, 'weather.aerialMie': 0.45, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.96, 0.95, 0.94], shade: [0.34, 0.48, 0.76] },
      },
      {
        id: 'alpenglow-dusk',
        name: 'Alpenglow Dusk',
        rationale: 'Dramatic violet-amber mountain sunset turning cumulus peaks warm coral over indigo valleys.',
        swatch: ['#52488f', '#ff8c73', '#2fd4b5'],
        suggestedHour: sunset - .4,
        params: {
          'sky.rayleighR': 11, 'sky.rayleighG': 11, 'sky.rayleighB': 32, 'sky.rayleigh': 1.15,
          'sky.turbidity': 3.4, 'sky.mieCoefficient': 0.009, 'sky.mieDirectionalG': 0.84,
          'sky.aurora': 1.35, 'sky.nightGlow': 1.0, 'sky.nightGlowHue': 168,
          'weather.cloudCoverage': 0.48, 'weather.hazeDensity': 0.0028, 'weather.hazeHeight': 34,
          'weather.hazeTintR': 0.88, 'weather.hazeTintG': 0.70, 'weather.hazeTintB': 0.88, 'weather.hazeTintAmount': 0.44,
          'weather.aerialRayleigh': 0.48, 'weather.aerialMie': 0.9, 'world.atmosphere': 1.05,
        },
        cloudTint: { lit: [1.0, 0.60, 0.48], shade: [0.22, 0.24, 0.56] },
      },
    ],

    archipelago: [
      makeBaseline(
        archipelago,
        'Shipped tropical island sky with warm pearl-peach clouds, cerulean bellies, and sea mist.',
        ['#3c88d6', '#ffd6a8', '#2ac99e'],
        13.5,
      ),
      {
        id: 'lagoon-cerulean',
        name: 'Lagoon Cerulean',
        rationale: 'Vivid turquoise-zenith ocean sky with mango-coral cloud tops and deep teal shadows.',
        swatch: ['#1e8eb8', '#ffad70', '#20e0b6'],
        suggestedHour: 15.0,
        params: {
          'sky.rayleighR': 4.5, 'sky.rayleighG': 18, 'sky.rayleighB': 36, 'sky.rayleigh': 1.2,
          'sky.turbidity': 2.2, 'sky.mieCoefficient': 0.0055, 'sky.mieDirectionalG': 0.8,
          'sky.nightGlow': 0.95, 'sky.nightGlowHue': 170,
          'weather.cloudCoverage': 0.42, 'weather.hazeDensity': 0.0021, 'weather.hazeHeight': 26,
          'weather.hazeTintR': 0.70, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 0.96, 'weather.hazeTintAmount': 0.36,
          'weather.aerialRayleigh': 0.46, 'weather.aerialMie': 0.8, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [1.0, 0.72, 0.48], shade: [0.12, 0.52, 0.76] },
      },
      {
        id: 'tradewind-crisp',
        name: 'Tradewind Crisp',
        rationale: 'Clean maritime air with light sea haze so distant atolls and lagoons stay clear.',
        swatch: ['#3f86db', '#faebd9', '#38d1a8'],
        suggestedHour: 11.5,
        params: {
          'sky.rayleighR': 5.6, 'sky.rayleighG': 14.0, 'sky.rayleighB': 31, 'sky.rayleigh': 1.0,
          'sky.turbidity': 1.4, 'sky.mieCoefficient': 0.003, 'sky.mieDirectionalG': 0.78,
          'sky.nightGlow': 0.55, 'sky.nightGlowHue': -1,
          'weather.cloudCoverage': 0.24, 'weather.fogDensity': 0.0001,
          'weather.hazeDensity': 0.0009, 'weather.hazeHeight': 18,
          'weather.hazeTintR': 0.82, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 0.98, 'weather.hazeTintAmount': 0.22,
          'weather.aerialRayleigh': 0.35, 'weather.aerialMie': 0.45, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.98, 0.92, 0.84], shade: [0.24, 0.52, 0.82] },
      },
      {
        id: 'coral-monsoon',
        name: 'Coral Monsoon',
        rationale: 'Dramatic tropical sunset deck with rose-gold cumulus crowns over bruised indigo bases.',
        swatch: ['#694c8f', '#ff8c78', '#2ed6c6'],
        suggestedHour: sunset - .2,
        params: {
          'sky.rayleighR': 15, 'sky.rayleighG': 12, 'sky.rayleighB': 30, 'sky.rayleigh': 1.15,
          'sky.turbidity': 4.5, 'sky.mieCoefficient': 0.011, 'sky.mieDirectionalG': 0.83,
          'sky.nightGlow': 1.05, 'sky.nightGlowHue': 178,
          'weather.cloudCoverage': 0.58, 'weather.hazeDensity': 0.0026, 'weather.hazeHeight': 32,
          'weather.hazeTintR': 0.90, 'weather.hazeTintG': 0.68, 'weather.hazeTintB': 0.78, 'weather.hazeTintAmount': 0.44,
          'weather.aerialRayleigh': 0.45, 'weather.aerialMie': 0.95, 'world.atmosphere': 1.08,
        },
        cloudTint: { lit: [1.0, 0.58, 0.48], shade: [0.20, 0.24, 0.54] },
      },
    ],

    ice: [
      makeBaseline(
        ice,
        'Shipped glacial winter haze with cerulean-sapphire cloud decks and low sun.',
        ['#699bd1', '#a3e0ff', '#2cd99b'],
        16.0,
      ),
      {
        id: 'boreal-prism',
        name: 'Boreal Prism',
        rationale: 'Deep arctic teal-indigo sky with bright auroras, aqua clouds, and emerald night rim.',
        swatch: ['#1f599e', '#8cf2ff', '#1ee898'],
        suggestedHour: sunset - .8,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 4.5, 'sky.rayleighG': 17, 'sky.rayleighB': 40, 'sky.rayleigh': 1.35,
          'sky.turbidity': 3.0, 'sky.mieCoefficient': 0.007, 'sky.mieDirectionalG': 0.82,
          'sky.aurora': 1.9, 'sky.nightGlow': 1.3, 'sky.nightGlowHue': 155, 'sky.nightGlowPlanetshine': 1.4,
          'weather.cloudCoverage': 0.3, 'weather.hazeDensity': 0.0014, 'weather.hazeHeight': 36,
          'weather.hazeTintR': 0.64, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 1.0, 'weather.hazeTintAmount': 0.48,
          'weather.aerialRayleigh': 0.52, 'weather.aerialMie': 0.78, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.58, 0.94, 1.0], shade: [0.12, 0.42, 0.88] },
      },
      {
        id: 'diamond-dust',
        name: 'Diamond Dust',
        rationale: 'Razor-sharp sub-zero clarity with frosted silver clouds and zero murky sea fog.',
        swatch: ['#4f8cd6', '#e0f0fa', '#4ad9c2'],
        suggestedHour: 13.0,
        params: {
          'sky.rayleighR': 5.8, 'sky.rayleighG': 14.0, 'sky.rayleighB': 35, 'sky.rayleigh': 1.0,
          'sky.turbidity': 2.0, 'sky.mieCoefficient': 0.004, 'sky.mieDirectionalG': 0.78,
          'sky.aurora': 1.45, 'sky.nightGlow': 0.7, 'sky.nightGlowHue': 185,
          'weather.cloudCoverage': 0.18, 'weather.fogDensity': 0.0001,
          'weather.hazeDensity': 0.0007, 'weather.hazeHeight': 25,
          'weather.hazeTintR': 0.82, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 1.0, 'weather.hazeTintAmount': 0.3,
          'weather.aerialRayleigh': 0.32, 'weather.aerialMie': 0.45, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.88, 0.95, 1.0], shade: [0.30, 0.54, 0.86] },
      },
      {
        id: 'polar-amber',
        name: 'Polar Amber',
        rationale: 'Low polar golden twilight skimming across ice plains with honey-rimmed sapphire clouds.',
        swatch: ['#757396', '#ffcf8f', '#52cfba'],
        suggestedHour: sunset - 1.2,
        params: {
          'sky.rayleighR': 13, 'sky.rayleighG': 14, 'sky.rayleighB': 28, 'sky.rayleigh': 1.1,
          'sky.turbidity': 6.4, 'sky.mieCoefficient': 0.015, 'sky.mieDirectionalG': 0.85,
          'sky.aurora': 1.5, 'sky.nightGlow': 0.95, 'sky.nightGlowHue': 170,
          'weather.cloudCoverage': 0.32, 'weather.hazeDensity': 0.0018, 'weather.hazeHeight': 44,
          'weather.hazeTintR': 0.95, 'weather.hazeTintG': 0.78, 'weather.hazeTintB': 0.62, 'weather.hazeTintAmount': 0.52,
          'weather.aerialRayleigh': 0.44, 'weather.aerialMie': 1.05, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [1.0, 0.82, 0.58], shade: [0.18, 0.36, 0.76] },
      },
    ],

    badlands: [
      makeBaseline(
        badlands,
        'Shipped ochre badlands sky with terracotta-sienna anvil clouds and canyon dust.',
        ['#a86d42', '#f07047', '#3ac784'],
        15.5,
      ),
      {
        id: 'canyon-vermilion',
        name: 'Canyon Vermilion',
        rationale: 'Rich crimson-ochre sky with glowing vermilion storm anvils and deep burgundy shadows.',
        swatch: ['#b04927', '#ff743d', '#4fd47a'],
        suggestedHour: 16.2,
        params: {
          'sky.rayleighR': 32, 'sky.rayleighG': 14, 'sky.rayleighB': 6, 'sky.rayleigh': 1.25,
          'sky.turbidity': 5.0, 'sky.mieCoefficient': 0.013, 'sky.mieDirectionalG': 0.79,
          'sky.nightGlow': 0.9, 'sky.nightGlowHue': 142,
          'weather.cloudCoverage': 0.36, 'weather.hazeDensity': 0.0022, 'weather.hazeHeight': 48,
          'weather.hazeTintR': 1.0, 'weather.hazeTintG': 0.56, 'weather.hazeTintB': 0.32, 'weather.hazeTintAmount': 0.56,
          'weather.aerialRayleigh': 0.45, 'weather.aerialMie': 0.95, 'world.atmosphere': 1.05,
        },
        cloudTint: { lit: [1.0, 0.46, 0.24], shade: [0.36, 0.11, 0.14] },
      },
      {
        id: 'red-rock-clear',
        name: 'Red Rock Clear',
        rationale: 'High-desert clarity with muted steel-blue upper sky so red sandstone buttes read sharply.',
        swatch: ['#697896', '#f2bd94', '#40cfa4'],
        suggestedHour: 13.0,
        params: {
          'sky.rayleighR': 16, 'sky.rayleighG': 15, 'sky.rayleighB': 22, 'sky.rayleigh': 0.95,
          'sky.turbidity': 2.2, 'sky.mieCoefficient': 0.004, 'sky.mieDirectionalG': 0.75,
          'sky.nightGlow': 0.65, 'sky.nightGlowHue': -1,
          'weather.cloudCoverage': 0.18, 'weather.fogDensity': 0.00012,
          'weather.hazeDensity': 0.0008, 'weather.hazeHeight': 28,
          'weather.hazeTintR': 0.92, 'weather.hazeTintG': 0.72, 'weather.hazeTintB': 0.56, 'weather.hazeTintAmount': 0.32,
          'weather.aerialRayleigh': 0.3, 'weather.aerialMie': 0.45, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.95, 0.74, 0.58], shade: [0.38, 0.24, 0.24] },
      },
      {
        id: 'mesa-indigo',
        name: 'Mesa Indigo',
        rationale: 'Dramatic desert-dusk plum and copper sky with warm amber limb glow over canyon shadows.',
        swatch: ['#6e3f78', '#f58262', '#eba044'],
        suggestedHour: sunset - .5,
        params: {
          'sky.rayleighR': 22, 'sky.rayleighG': 10, 'sky.rayleighB': 26, 'sky.rayleigh': 1.15,
          'sky.turbidity': 4.2, 'sky.mieCoefficient': 0.01, 'sky.mieDirectionalG': 0.82,
          'sky.nightGlow': 1.0, 'sky.nightGlowHue': 38,
          'weather.cloudCoverage': 0.34, 'weather.hazeDensity': 0.0021, 'weather.hazeHeight': 42,
          'weather.hazeTintR': 0.88, 'weather.hazeTintG': 0.52, 'weather.hazeTintB': 0.52, 'weather.hazeTintAmount': 0.5,
          'weather.aerialRayleigh': 0.42, 'weather.aerialMie': 0.88, 'world.atmosphere': 1.0,
        },
        cloudTint: { lit: [0.96, 0.52, 0.38], shade: [0.28, 0.16, 0.34] },
      },
    ],

    swamp: [
      makeBaseline(
        swamp,
        'Shipped Mire green atmosphere with chartreuse-jade clouds and humid low wetland mist.',
        ['#3c8c4a', '#8fc73d', '#2ae078'],
        Number(swamp.values['sun.timeOfDay']),
      ),
      {
        id: 'bioluminescent-jade',
        name: 'Bioluminescent Jade',
        rationale: 'Deeper emerald-teal vault with vivid lime-jade cloud rims and a bright jade night limb.',
        swatch: ['#167856', '#72eb78', '#1ef085'],
        suggestedHour: 16.4,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 5.5, 'sky.rayleighG': 34, 'sky.rayleighB': 18, 'sky.rayleigh': 1.4,
          'sky.turbidity': 3.6, 'sky.mieCoefficient': 0.007, 'sky.mieDirectionalG': 0.81,
          'sky.aurora': 1.45, 'sky.nightGlow': 1.35, 'sky.nightGlowHue': 142,
          'weather.cloudCoverage': 0.62, 'weather.fogDensity': 0.00052,
          'weather.hazeDensity': 0.00085, 'weather.hazeHeight': 28,
          'weather.hazeTintR': 0.42, 'weather.hazeTintG': 0.92, 'weather.hazeTintB': 0.58, 'weather.hazeTintAmount': 0.56,
          'weather.aerialRayleigh': 0.22, 'weather.aerialMie': 0.82, 'world.atmosphere': 1.55,
        },
        cloudTint: { lit: [0.46, 0.92, 0.48], shade: [0.08, 0.32, 0.26] },
      },
      {
        id: 'cypress-clear',
        name: 'Cypress Clear',
        rationale: 'Crisp wetland air dialing back fog so reed plateaus and distant mesas stay distinct.',
        swatch: ['#3f8564', '#b8cf6b', '#3ad48a'],
        suggestedHour: 13.0,
        params: {
          'sky.rayleighR': 8, 'sky.rayleighG': 24, 'sky.rayleighB': 16, 'sky.rayleigh': 1.0,
          'sky.turbidity': 2.4, 'sky.mieCoefficient': 0.004, 'sky.mieDirectionalG': 0.76,
          'sky.aurora': 0.8, 'sky.nightGlow': 0.7, 'sky.nightGlowHue': 148,
          'weather.cloudCoverage': 0.42, 'weather.fogDensity': 0.00025,
          'weather.hazeDensity': 0.00045, 'weather.hazeHeight': 22,
          'weather.hazeTintR': 0.62, 'weather.hazeTintG': 0.82, 'weather.hazeTintB': 0.58, 'weather.hazeTintAmount': 0.36,
          'weather.aerialRayleigh': 0.14, 'weather.aerialMie': 0.45, 'world.atmosphere': 1.25,
        },
        cloudTint: { lit: [0.74, 0.84, 0.44], shade: [0.16, 0.36, 0.26] },
      },
      {
        id: 'bog-magenta',
        name: 'Bog Magenta',
        rationale: 'Alien magenta-amber wetland twilight pairing warm orchid cloud tops with dark olive mist.',
        swatch: ['#7d596b', '#eb96b5', '#b85ae0'],
        suggestedHour: sunset - .6,
        params: {
          'sky.rayleighR': 20, 'sky.rayleighG': 24, 'sky.rayleighB': 15, 'sky.rayleigh': 1.25,
          'sky.turbidity': 5.4, 'sky.mieCoefficient': 0.011, 'sky.mieDirectionalG': 0.82,
          'sky.aurora': 1.2, 'sky.nightGlow': 1.1, 'sky.nightGlowHue': 295,
          'weather.cloudCoverage': 0.65, 'weather.fogDensity': 0.00056,
          'weather.hazeDensity': 0.001, 'weather.hazeHeight': 32,
          'weather.hazeTintR': 0.85, 'weather.hazeTintG': 0.62, 'weather.hazeTintB': 0.72, 'weather.hazeTintAmount': 0.54,
          'weather.aerialRayleigh': 0.22, 'weather.aerialMie': 0.95, 'world.atmosphere': 1.6,
        },
        cloudTint: { lit: [0.92, 0.60, 0.70], shade: [0.24, 0.26, 0.16] },
      },
    ],

    ares: [
      makeBaseline(
        ares,
        'Shipped Mars rust-butterscotch air with blue sunsets, fine ochre dust, and delicate cirrus wisps.',
        ['#b87344', '#f58557', '#4cc4e6'],
        15.5,
      ),
      {
        id: 'cerulean-dusk',
        name: 'Cerulean Dusk',
        rationale: 'Showcases the cold ice-blue Martian sunset halo against deep rust dust and sapphire night rim.',
        swatch: ['#a65e38', '#99d4f5', '#42b8f5'],
        suggestedHour: sunset - .5,
        suggestedCamera: 'ground',
        params: {
          'sky.rayleighR': 30, 'sky.rayleighG': 16, 'sky.rayleighB': 5, 'sky.rayleigh': 1.05,
          'sky.turbidity': 8.2, 'sky.mieCoefficient': 0.017, 'sky.mieDirectionalG': 0.82,
          'sky.blueSunset': 1, 'sky.nightGlow': 0.9, 'sky.nightGlowHue': 205,
          'weather.cloudCoverage': 0.08, 'weather.hazeDensity': 0.0032, 'weather.hazeHeight': 65,
          'weather.hazeTintR': 1.0, 'weather.hazeTintG': 0.64, 'weather.hazeTintB': 0.40, 'weather.hazeTintAmount': 0.58,
          'weather.aerialRayleigh': 0.14, 'weather.aerialMie': 1.2, 'world.atmosphere': 0.38,
        },
        cloudTint: { lit: [0.68, 0.84, 0.96], shade: [0.40, 0.28, 0.24] },
      },
      {
        id: 'tharsis-crisp',
        name: 'Tharsis Crisp',
        rationale: 'Clear thin Martian atmosphere keeping distant shield volcano rims and rift canyons razor-clean.',
        swatch: ['#9e6b4a', '#f2a885', '#52c4cc'],
        suggestedHour: 13.5,
        params: {
          'sky.rayleighR': 22, 'sky.rayleighG': 14, 'sky.rayleighB': 7, 'sky.rayleigh': 0.78,
          'sky.turbidity': 3.5, 'sky.mieCoefficient': 0.007, 'sky.mieDirectionalG': 0.76,
          'sky.blueSunset': 1, 'sky.nightGlow': 0.65, 'sky.nightGlowHue': 190,
          'weather.cloudCoverage': 0.04, 'weather.fogDensity': 0.0001,
          'weather.hazeDensity': 0.0014, 'weather.hazeHeight': 42,
          'weather.hazeTintR': 0.96, 'weather.hazeTintG': 0.70, 'weather.hazeTintB': 0.50, 'weather.hazeTintAmount': 0.45,
          'weather.aerialRayleigh': 0.1, 'weather.aerialMie': 0.65, 'world.atmosphere': 0.28,
        },
        cloudTint: { lit: [0.95, 0.66, 0.52], shade: [0.46, 0.26, 0.20] },
      },
      {
        id: 'ochre-dust-veil',
        name: 'Ochre Dust Veil',
        rationale: 'Dramatic global dust-haze study wrapping craters and mesas in glowing terracotta light.',
        swatch: ['#cc753b', '#ff9452', '#e08e4a'],
        suggestedHour: 16.4,
        params: {
          'sky.rayleighR': 34, 'sky.rayleighG': 18, 'sky.rayleighB': 5.5, 'sky.rayleigh': 1.15,
          'sky.turbidity': 11, 'sky.mieCoefficient': 0.024, 'sky.mieDirectionalG': 0.84,
          'sky.blueSunset': 0.6, 'sky.nightGlow': 0.8, 'sky.nightGlowHue': 30,
          'weather.cloudCoverage': 0.12, 'weather.hazeDensity': 0.0044, 'weather.hazeHeight': 95,
          'weather.hazeTintR': 1.0, 'weather.hazeTintG': 0.62, 'weather.hazeTintB': 0.34, 'weather.hazeTintAmount': 0.72,
          'weather.aerialRayleigh': 0.18, 'weather.aerialMie': 1.6, 'world.atmosphere': 0.48,
        },
        cloudTint: { lit: [1.0, 0.58, 0.32], shade: [0.54, 0.24, 0.14] },
      },
    ],

    moon: [
      makeBaseline(
        moon,
        'Shipped hard vacuum with pitch-black sky, crisp stars, zero haze, and zero clouds.',
        ['#0d1017', '#636873', '#222836'],
        15.2,
        'orbit',
      ),
      {
        id: 'exosphere-trace',
        name: 'Exosphere Trace',
        rationale: 'Faint ionized jade exosphere rim visible from orbit while keeping pitch-black sky overhead.',
        swatch: ['#101820', '#70998d', '#24d990'],
        suggestedHour: sunrise - .25,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 4.5, 'sky.rayleighG': 14, 'sky.rayleighB': 22, 'sky.rayleigh': 0.08,
          'sky.turbidity': 0, 'sky.mieCoefficient': 0, 'sky.mieDirectionalG': 0.8,
          'sky.nightBrightness': 3.0, 'sky.aurora': 0,
          'sky.nightGlow': 0.85, 'sky.nightGlowHue': 160, 'sky.nightGlowPlanetshine': 1.2, 'sky.orbitGlow': 1.0,
          'weather.cloudCoverage': 0, 'weather.fogDensity': 0,
          'weather.hazeDensity': 0, 'weather.hazeHeight': 70,
          'weather.aerialRayleigh': 0, 'weather.aerialMie': 0, 'world.atmosphere': 0.12,
        },
        cloudTint: { lit: [0.85, 0.95, 0.92], shade: [0.35, 0.45, 0.45] },
      },
      {
        id: 'earthshine-horizon',
        name: 'Earthshine Horizon',
        rationale: 'Hard vacuum lifted by cold sapphire planetshine along the dark orbital terminator.',
        swatch: ['#101524', '#85a6cc', '#5aa6ff'],
        suggestedHour: 0.5,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 5.8, 'sky.rayleighG': 13.5, 'sky.rayleighB': 30, 'sky.rayleigh': 0.04,
          'sky.turbidity': 0, 'sky.mieCoefficient': 0, 'sky.mieDirectionalG': 0.8,
          'sky.nightBrightness': 3.5, 'sky.aurora': 0,
          'sky.nightGlow': 0.7, 'sky.nightGlowHue': 210, 'sky.nightGlowPlanetshine': 2.4, 'sky.orbitGlow': 1.0,
          'weather.cloudCoverage': 0, 'weather.fogDensity': 0,
          'weather.hazeDensity': 0, 'weather.hazeHeight': 70,
          'weather.aerialRayleigh': 0, 'weather.aerialMie': 0, 'world.atmosphere': 0.08,
        },
        cloudTint: { lit: [0.82, 0.90, 1.0], shade: [0.30, 0.40, 0.56] },
      },
      {
        id: 'ice-halo-trace',
        name: 'Ice Halo Trace',
        rationale: 'Ultra-thin teal-indigo terminator wisp hinting at transient outgassing over crater rims.',
        swatch: ['#122230', '#70c4cc', '#28e0d4'],
        suggestedHour: sunrise - .1,
        suggestedCamera: 'orbit',
        params: {
          'sky.rayleighR': 4, 'sky.rayleighG': 14, 'sky.rayleighB': 32, 'sky.rayleigh': 0.14,
          'sky.turbidity': 0.3, 'sky.mieCoefficient': 0.001, 'sky.mieDirectionalG': 0.82,
          'sky.nightBrightness': 3.0, 'sky.aurora': 0.2,
          'sky.nightGlow': 1.2, 'sky.nightGlowHue': 178, 'sky.nightGlowPlanetshine': 1.5, 'sky.orbitGlow': 1.1,
          'weather.cloudCoverage': 0, 'weather.fogDensity': 0,
          'weather.hazeDensity': 0, 'weather.hazeHeight': 70,
          'weather.aerialRayleigh': 0.04, 'weather.aerialMie': 0.04, 'world.atmosphere': 0.18,
        },
        cloudTint: { lit: [0.76, 0.96, 1.0], shade: [0.24, 0.44, 0.58] },
      },
    ],
  }
}

export const ATMOSPHERE_STUDIES: Readonly<Record<RecipeId, readonly AtmosphereStylePreset[]>> = buildStudies()

export function studiesForPlanet(planetId: string): readonly AtmosphereStylePreset[] {
  const id = normalizeAtmospherePlanet(planetId) ?? DEFAULT_ATMOSPHERE_PLANET
  return ATMOSPHERE_STUDIES[id]
}

export function findAtmosphereStyle(planetId: string, styleId: string | null | undefined): AtmosphereStylePreset {
  const list = studiesForPlanet(planetId)
  return list.find((s) => s.id === styleId) ?? list[0]
}

/** Snapshot every parameter Atmospheric Studies or planet selection can touch, so lab exit restores cleanly. */
export function snapshotAtmosphereParams(): AtmosphereParamSnapshot {
  const snap: AtmosphereParamSnapshot = {}
  const keys = new Set<string>([...recipeKeys, ...ATMOSPHERE_STUDY_PARAM_IDS, 'world.seed', 'world.nameSeed'])
  for (const id of keys) {
    const p = params.get(id)
    if (p) snap[id] = p.value
  }
  return snap
}

/** Restore a snapshot captured before entering Atmospheric Studies. */
export function restoreAtmosphereParams(snapshot: AtmosphereParamSnapshot): void {
  params.applySnapshot(snapshot, 'preset')
}

/**
 * Apply a planet recipe plus an Atmospheric Study preset to the live parameter registry.
 * Returns the applied preset (including its live cloudTint pair).
 */
export function applyAtmospherePreset(
  planetId: string,
  styleId: string | null | undefined,
  seed?: number,
): AtmosphereStylePreset {
  const id = normalizeAtmospherePlanet(planetId) ?? DEFAULT_ATMOSPHERE_PLANET
  const recipe = planetById(id) ?? PLANETS[0]
  const style = findAtmosphereStyle(id, styleId)
  const values: Record<string, ParamValue> = {}
  for (const k of recipeKeys) {
    const def = params.get(k)?.def
    if (def) values[k] = def.default as ParamValue
  }
  Object.assign(values, recipe.values)
  Object.assign(values, style.params)
  values['sky.planetaryAtmo'] = 1
  values['sky.orbitalTerminator'] = 1
  values['weather.aerialScattering'] = 1
  const auroraAmt = Number(values['sky.aurora'] ?? 0)
  values['weather.auroraFrequency'] = auroraAmt > 0.05 ? 1 : 0
  if (seed !== undefined && Number.isFinite(seed)) values['world.seed'] = Math.max(1, Math.min(999998, Math.round(seed)))
  params.applySnapshot(values, 'preset')
  return style
}

/** Format the current Atmospheric Study tuning as clean copyable text for issues or notes. */
export function formatAtmospherePresetCopy(info: {
  planetId: RecipeId
  planetLabel: string
  styleName: string
  camera: AtmosphereCameraId
  hour: number
  seed: number
  cloudTint: CloudTintPair
}): string {
  const round = (n: number, places = 4) => Number(n.toFixed(places))
  const readNum = (id: string) => {
    const v = params.get(id)?.value
    return typeof v === 'number' && Number.isFinite(v) ? round(v) : undefined
  }
  const exported: Record<string, number> = {}
  for (const id of ATMOSPHERE_STUDY_PARAM_IDS) {
    if (
      id === 'sky.planetaryAtmo' ||
      id === 'sky.orbitalTerminator' ||
      id === 'weather.aerialScattering' ||
      id === 'weather.auroraFrequency' ||
      id === 'world.curve'
    ) continue
    const v = readNum(id)
    if (v !== undefined) exported[id] = v
  }
  const payload = {
    planet: info.planetId,
    label: info.planetLabel,
    style: info.styleName,
    camera: info.camera,
    hour: round(info.hour, 2),
    seed: info.seed,
    cloudTint: {
      lit: info.cloudTint.lit.map((c) => round(c, 3)),
      shade: info.cloudTint.shade.map((c) => round(c, 3)),
    },
    params: exported,
  }
  return `Atmospheric Study (${info.planetLabel} / ${info.styleName}, ${info.camera}, ${round(info.hour, 2)}h)\n${JSON.stringify(payload, null, 2)}`
}
