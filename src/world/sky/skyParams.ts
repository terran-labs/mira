/**
 * Every sky, sun and weather constant, declared once. No renderer imports, so the server can
 * import this to validate values. Defaults are the 'Mars day' preset.
 *
 * The default hour and azimuth are the first thing a new player sees, so they are chosen
 * from spawn pad 0, which looks along +Z at the volcano: a late afternoon sun low on the
 * right and slightly behind the camera. That lights the near flank from the side, throws
 * long shadows across the road and keeps the sun's glare out of frame. With the azimuth at
 * 20 the same hour put the sun behind the volcano and the face toward the pad went dark.
 * The day runs by default, at a pace set by the planet's orbit (dayCycle.ts); a recipe's hour
 * is where each visit to that planet starts.
 */
import { defineParam } from '../../../shared/params'
import { atmosphereValue } from '../weather/params'
import { DEFAULT_LATITUDE, type SkyParams } from './skyMath'
import { MARS_DUSK_TINT, marsSkyActive } from './marsSky'
import { terrainLook } from '../terrain/settings'
import { skyMarsDusk, skyMarsRealism } from '../../../shared/previewParams'

const w = 'world' as const

// Sky ----------------------------------------------------------------------------------
export const skyRayleighR = defineParam({ id: 'sky.rayleighR', label: 'Scatter red', group: 'Sky', scope: w, default: 24, min: 0, max: 60, step: 0.1 })
export const skyRayleighG = defineParam({ id: 'sky.rayleighG', label: 'Scatter green', group: 'Sky', scope: w, default: 15, min: 0, max: 60, step: 0.1 })
export const skyRayleighB = defineParam({ id: 'sky.rayleighB', label: 'Scatter blue', group: 'Sky', scope: w, default: 5.5, min: 0, max: 60, step: 0.1 })
export const skyRayleigh = defineParam({ id: 'sky.rayleigh', label: 'Rayleigh strength', group: 'Sky', scope: w, default: 1, min: 0, max: 4, step: 0.01 })
export const skyTurbidity = defineParam({ id: 'sky.turbidity', label: 'Turbidity', group: 'Sky', scope: w, default: 6, min: 0, max: 20, step: 0.1 })
export const skyMieCoefficient = defineParam({ id: 'sky.mieCoefficient', label: 'Mie coefficient', group: 'Sky', scope: w, default: 0.012, min: 0, max: 0.1, step: 0.001 })
export const skyMieDirectionalG = defineParam({ id: 'sky.mieDirectionalG', label: 'Mie directional g', group: 'Sky', scope: w, default: 0.75, min: 0, max: 0.999, step: 0.001 })
export const skySunDisc = defineParam({ id: 'sky.sunDisc', label: 'Sun disc', group: 'Sky', scope: w, default: true })
export const skyExposure = defineParam({ id: 'sky.exposure', label: 'Exposure', group: 'Sky', scope: w, default: 0.3, min: 0.05, max: 3, step: 0.01 })
/** 0 fixed exposure, 1 strong eye adaptation, so dusk and night stay readable. */
export const skyAutoExposure = defineParam({ id: 'sky.autoExposure', label: 'Auto exposure', group: 'Sky', scope: w, default: 0.8, min: 0, max: 1, step: 0.01 })
/**
 * Blue sunsets (issue 449): 1 keeps the cold blue a dusty red-scattering sky gives the glow round a low sun
 * and the twilight, where 0, every other world, leans them warm (skyMath.ts glowTint, twilightTint). A world
 * setting: everyone in a room sees the same sunset.
 */
export const skyBlueSunset = defineParam({ id: 'sky.blueSunset', label: 'Blue sunsets (dusty air)', group: 'Sky', scope: w, default: 0, min: 0, max: 1, step: 0.05 })
export const skyNightBrightness = defineParam({ id: 'sky.nightBrightness', label: 'Night sky', group: 'Sky', scope: w, default: 1, min: 0, max: 5, step: 0.01 })
export const skyStars = defineParam({ id: 'sky.stars', label: 'Stars', group: 'Sky', scope: w, default: 1, min: 0, max: 3, step: 0.01 })
/** How far each star's light dips as it twinkles: 0 steady, 1 down to dark. A slow swell, never a flicker. */
export const skyStarTwinkle = defineParam({ id: 'sky.starTwinkle', label: 'Star twinkle', group: 'Sky', scope: w, default: 0.25, min: 0, max: 1, step: 0.01 })
/** The smallest a star is drawn across, in pixels. Below about 1.5 a turning camera makes stars strobe (issue #70). */
export const skyStarSize = defineParam({ id: 'sky.starSize', label: 'Star size (px)', group: 'Sky', scope: w, default: 1.8, min: 1, max: 4, step: 0.05 })
export const skyAurora = defineParam({ id: 'sky.aurora', label: 'Aurora curtains', group: 'Sky', scope: w, default: 0.75, min: 0, max: 2, step: 0.05 })
export const skyMeteors = defineParam({ id: 'sky.meteors', label: 'Falling stars', group: 'Sky', scope: w, default: 1, min: 0, max: 2, step: 0.05 })
/**
 * The planetary atmosphere (sky.planetaryAtmo, planetaryAtmo.ts). Height is where the air
 * ends above the ground, metres: a sixth of it is the height over which the air thins to a
 * third. Density scales the air's optical depth: 1 is the depth straight up that the
 * flat-world sky has, and more deepens the day sky and reddens a low sun.
 */
export const skyAtmoHeight = defineParam({ id: 'sky.atmoHeight', label: 'Atmosphere height (m)', group: 'Sky', scope: w, default: 720, min: 200, max: 3000, step: 10 })
export const skyAtmoDensity = defineParam({ id: 'sky.atmoDensity', label: 'Atmosphere density', group: 'Sky', scope: w, default: 1, min: 0.25, max: 6, step: 0.05 })
/** Steps each sky pixel takes through the air. Set per quality level (src/core/quality.ts). */
export const skyAtmoRaySteps = defineParam({ id: 'sky.atmoRaySteps', label: 'Atmosphere ray steps', group: 'Graphics', scope: 'client', default: 8, min: 2, max: 12, step: 1 })
/** Pre-march smooth planetary sky scattering into a 192x108 horizon-concentrated LUT (Hillaire 2020). 0 per-pixel, 1 LUT. */
export const skyViewLut = defineParam({ id: 'sky.viewLut', label: 'Sky-View LUT (192x108)', group: 'Graphics', scope: 'client', default: 0, min: 0, max: 1, step: 1 })
/**
 * The painted deck (issue 954, paintedDeck.ts): at the levels that do not march clouds, the dome paints
 * the march's own deck from the same weather map, shape noise, wind drift and light. 0 keeps the dome's
 * own noise clouds; 1 two taps lit flat; 2 the same with shaded bases and a silver rim; 3 three taps
 * with depth through the slab. A look the owner has not picked yet, so 0, the same on beta and production.
 */
export const skyPaintedDeck = defineParam<number>({ id: 'sky.paintedDeck', label: 'Painted cloud deck: 0 dome clouds, 1 flat, 2 shaded, 3 depth (preview)', group: 'Graphics', scope: 'client', default: 0, min: 0, max: 3, step: 1, deferred: true })
/** TRIAL: `skyMap=1` in the address the page was opened with, for a packed copy timed on a phone. The game may have rewritten its own by now. */
const openedWithMap = typeof performance !== 'undefined' && /[?&]skyMap=1(&|$)/.test(performance.getEntriesByType?.('navigation')[0]?.name ?? '')
/** TRIAL (issue 954, highCloudMap.ts): the clouds High marches, painted into a small map of the sky and read from it, at the levels that march none. */
export const skyCloudMap = defineParam({ id: 'sky.cloudMap', label: "High's clouds from a sky map (trial)", group: 'Graphics', scope: 'client', default: openedWithMap, deferred: true })
/** How soft the painted deck's cloud edges are, in the shape noise's own units: the march softens a long step the same way. */
export const skyPaintedDeckSoftness = defineParam({ id: 'sky.paintedDeckSoftness', label: 'Painted cloud deck edge softness', group: 'Graphics', scope: 'client', default: 0.1, min: 0, max: 0.3, step: 0.01 })
/**
 * Layers the aurora's shell is cut into (sky.ionosphereAurora, ionosphere.ts): a sky pixel
 * takes a step for each one its ray crosses, on a night with an aurora only. 0 draws the
 * dome's auroras instead. Set per quality level.
 */
/**
 * How much of a volcanic sky a level draws (#1373, src/world/sky/volcanicNodes.ts): the plume's march
 * steps. At 0 the plume is one flat layer with no 3D noise, the lightning has no forks, and the ring,
 * the caps and the ash drop their fine noise and shafts. Above 6 each sky adds its finest detail. A
 * uniform: a level change builds nothing. Set per quality level.
 */
export const skyVolcanicSteps = defineParam({ id: 'sky.volcanicSteps', label: 'Volcanic sky detail (0 flat, plume steps)', group: 'Graphics', scope: 'client', default: 8, min: 0, max: 12, step: 1 })
/** Inspect a volcanic sky: 1 shows the sun, moon and sky light alone on grey cloud, 2 the vent glow, embers and strokes alone. */
export const skyVolcanicInspect = defineParam({ id: 'sky.volcanicInspect', label: 'Volcanic sky inspect (0 off, 1 light only, 2 glow only)', group: 'Graphics', scope: 'client', default: 0, min: 0, max: 2, step: 1 })
export const skyIonoLayers = defineParam({ id: 'sky.ionoLayers', label: 'Ionosphere aurora layers (0 dome aurora)', group: 'Graphics', scope: 'client', default: 6, min: 0, max: 8, step: 1 })

// Sun ----------------------------------------------------------------------------------
/**
 * The hour at the room clock time `sun.dayEpoch`. The hour now runs on from it at the day's
 * pace, the same on every client: read it with `currentHour()` (dayCycle.ts), not from here.
 */
export const sunTimeOfDay = defineParam({ id: 'sun.timeOfDay', label: 'Planet time (UTC, h)', group: 'Sun', scope: w, default: 16.5, min: 0, max: 24, step: 0.01 })
// Day length, night share, and the day clock's anchor live in dayParams.ts, which the room server imports.
export { sunDayEpoch, sunDayLength, sunNightShare } from './dayParams'
export { sunSpatialScale } from '../../../shared/params'
/** Mid-latitude tilt (degrees): sets the world's base latitude (~50°N default for ~62/38 summer daylight, #1335). */
export const sunTilt = defineParam({ id: 'sun.tilt', label: 'Tilt (latitude, °)', group: 'Sun', scope: w, default: DEFAULT_LATITUDE, min: 0, max: 80, step: 0.5 })
export const sunAzimuth = defineParam({ id: 'sun.azimuth', label: 'Azimuth (°)', group: 'Sun', scope: w, default: 0, min: 0, max: 360, step: 1 })
export const sunIntensity = defineParam({ id: 'sun.intensity', label: 'Sunlight', group: 'Sun', scope: w, default: 12, min: 0, max: 20, step: 0.05 })
export const sunAmbient = defineParam({ id: 'sun.ambient', label: 'Sky ambient', group: 'Sun', scope: w, default: 0.6, min: 0, max: 4, step: 0.01 })
export const sunMoonIntensity = defineParam({ id: 'sun.moonIntensity', label: 'Moonlight', group: 'Sun', scope: w, default: 0.6, min: 0, max: 3, step: 0.01 })
export const sunStarlight = defineParam({ id: 'sun.starlight', label: 'Airless night fill', group: 'Sun', scope: w, default: 0.38, min: 0, max: 2, step: 0.01 })

// Weather ------------------------------------------------------------------------------
export const cloudCoverage = defineParam({ id: 'weather.cloudCoverage', label: 'Cloud coverage', group: 'Weather', scope: w, default: 0.15, min: 0, max: 1, step: 0.01 })
export const cloudDensity = defineParam({ id: 'weather.cloudDensity', label: 'Cloud density', group: 'Weather', scope: w, default: 0.4, min: 0, max: 1, step: 0.01 })
export const cloudScale = defineParam({ id: 'weather.cloudScale', label: 'Cloud scale', group: 'Weather', scope: w, default: 0.0002, min: 0.00002, max: 0.001, step: 0.00001 })
export const cloudSpeed = defineParam({ id: 'weather.cloudSpeed', label: 'Cloud speed', group: 'Weather', scope: w, default: 0.000008, min: 0, max: 0.0002, step: 0.000001 })
export const cloudElevation = defineParam({ id: 'weather.cloudElevation', label: 'Cloud elevation', group: 'Weather', scope: w, default: 0.5, min: 0, max: 1, step: 0.01 })
export const fogDensity = defineParam({ id: 'weather.fogDensity', label: 'Fog density', group: 'Weather', scope: w, default: 0.0002, min: 0, max: 0.005, step: 0.00001 })

// Client -------------------------------------------------------------------------------
const touch = typeof navigator !== 'undefined' && /iPhone|iPad|iPod|Android/i.test(navigator.userAgent)
/**
 * 0 no shadows, 1 two 1024 cascades, 2 three 2048 cascades, 3 four 2048 cascades.
 * Phones start at 1. Rebuilding the light recompiles materials, so it applies on release.
 */
export const shadowQuality = defineParam({
  id: 'gfx.shadowQuality', label: 'Shadow quality', group: 'Graphics', scope: 'client',
  default: touch ? 1 : 2, min: 0, max: 3, step: 1, deferred: true,
})
/**
 * How often far sun shadow cascades (cascade 2+) redraw: 0 Auto (every frame on desktop, every
 * second frame on mobile), or 1 to 4 frames. Cascade 1 near the vehicle always updates every frame.
 */
export const shadowFarCadence = defineParam({
  id: 'gfx.shadowFarCadence', label: 'Far shadow cascade cadence (0 Auto, 1 every frame)', group: 'Graphics', scope: 'client',
  default: 0, min: 0, max: 4, step: 1,
})
/** UI action: 1 to 4 applies a preset from presets.ts, 0 does nothing. Personal, never sent. */
export const skyPresetPicker = defineParam({
  id: 'sky.preset', label: 'Preset 1 Mars 2 Earth 3 Green 4 Violet 5 Glacial 6 Mars blue', group: 'Sky', scope: 'client',
  default: 0, min: 0, max: 6, step: 1, deferred: true,
})

const _sky: SkyParams = {
  rayleighColor: [0, 0, 0], rayleigh: 1, turbidity: 2, mieCoefficient: 0.005, mieDirectionalG: 0.8, nightBrightness: 1, atmosphere: 1,
}
/** Current scattering parameters as one object. Reuses storage, so copy if you keep it. */
export function currentSkyParams(): SkyParams {
  _sky.rayleighColor[0] = skyRayleighR.value
  _sky.rayleighColor[1] = skyRayleighG.value
  _sky.rayleighColor[2] = skyRayleighB.value
  _sky.rayleigh = skyRayleigh.value
  _sky.turbidity = skyTurbidity.value
  _sky.mieCoefficient = skyMieCoefficient.value
  _sky.mieDirectionalG = skyMieDirectionalG.value
  _sky.nightBrightness = skyNightBrightness.value
  _sky.atmosphere = Math.max(0, atmosphereValue())
  _sky.blueSunset = skyBlueSunset.value
  // The Martian dusk (sky.marsRealism, marsSky.ts): on Mars only, else absent and every tint is as shipped.
  if (marsSkyActive(terrainLook.value as number, skyMarsRealism.value)) {
    _sky.duskShare = skyMarsDusk.value
    _sky.duskTint = MARS_DUSK_TINT
  } else {
    _sky.duskShare = 0
    _sky.duskTint = undefined
  }
  return _sky
}

export const skyResumeSeconds = defineParam({ id: 'sky.resumeSeconds', label: 'Sky catch-up after pause (s)', group: 'Sky', scope: 'client', default: 1.2, min: 0.5, max: 4, step: 0.1 })

/** The sun seen from under water (#648): a soft patch in Snell's window, as a multiple of its shipped strength. 0 hides it. */
export const skyUnderwaterSun = defineParam({ id: 'sky.underwaterSun', label: 'Sun from under water', group: 'Sky', scope: 'client', default: 1, min: 0, max: 3, step: 0.05 })
