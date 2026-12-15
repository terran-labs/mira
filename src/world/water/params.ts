/**
 * Water sliders. Enabled for normal entry; players and saved rooms can explicitly turn
 * individual features off. Planet recipes retain ownership of water versus lava.
 */
import { defineParam, params } from '../../../shared/params'
import { WAVE_MAX_HEIGHT } from '../../../shared/water/waves'

const P = { group: 'Water', scope: 'world' as const }

/** The classic water look and its switch were removed on 30 November 2026 (owner: "We're going with the new water"). */
/**
 * Metres of water after which a tenth of the light from the bed survives (Beer-Lambert, along
 * the refracted sight line). 15 since #77 (was 10): a metre of water keeps about four fifths, so
 * the bed shows through the shallows and the colour builds over a few metres. Murky worlds set
 * their own (the Mire, planets.ts).
 */
export const waterClarity = defineParam({
  ...P, id: 'water.clarity', label: 'Water clarity (m)', default: 15, min: 1, max: 50, step: 1,
})
/**
 * How much light the water body itself sends back, as a share of the planet's water colours
 * (palettes.ts seaShallow and seaDeep, which stay its hue). Real water returns a few percent of
 * the light falling on it; the rest is absorbed or reaches the bed. At 1 the water was lit as a
 * paint in those colours: by day a milky sheet over the bed, and at night, with the moon on it
 * and the eye adapted to the dark, a saturated cyan brighter than anything else in view (#77).
 * The sky's reflection, the foam and the bed seen through are not scaled.
 */
export const waterScatter = defineParam({
  ...P, id: 'water.scatter', label: 'Water body brightness', default: 0.2, min: 0, max: 1, step: 0.01,
})
/**
 * The shoreline (surface.ts, sea and still water). Over the last `water.shoreFade` metres of
 * depth the whole surface, its reflection included, fades to nothing on a smooth ramp, so the
 * bed shows through clear water and the line where the water plane meets the ground is never
 * drawn. 2 m since #77 (was 0.6 m, which read as an opaque plane meeting the sand). Foam lies in a
 * soft broken band centred `water.shoreFoamOffset` metres out from the water's edge rather than on
 * it, `water.shoreFoamWidth` metres wide.
 */
export const waterShoreFade = defineParam({
  ...P, id: 'water.shoreFade', label: 'Shore fade depth (m)', default: 2, min: 0, max: 5, step: 0.05,
})
export const waterShoreFoamOffset = defineParam({
  ...P, id: 'water.shoreFoamOffset', label: 'Shore foam distance out (m)', default: 1.6, min: 0, max: 8, step: 0.05,
})
export const waterShoreFoamWidth = defineParam({
  ...P, id: 'water.shoreFoamWidth', label: 'Shore foam width (m)', default: 2, min: 0.1, max: 8, step: 0.05,
})
export const waterShoreFoam = defineParam({
  ...P, id: 'water.shoreFoam', label: 'Shore foam strength', default: 0.6, min: 0, max: 1.5, step: 0.05,
})
/** Short wind waves that tilt the light: how rough the surface reads. Lighting only. */
export const waterChop = defineParam({
  ...P, id: 'water.chop', label: 'Surface chop', default: 1, min: 0, max: 3, step: 0.05,
})
/**
 * The finest ripples (under about 1.5 m), on top of the chop: where they show at all is set by the
 * gusts, the camera's distance and the pixel footprint. Lighting only.
 */
export const waterRipple = defineParam({
  ...P, id: 'water.ripple', label: 'Fine ripples', default: 2, min: 0, max: 3, step: 0.05,
})
/**
 * Sun glitter: how much of the fine detail stays a sharp facet that can flash the sun. The rest is
 * folded into the surface's roughness (a soft sheen). 0 a satin sea, 1 (the default) every facet
 * sharp: a low sun draws a column of glints from the horizon to the camera.
 */
export const waterGlitter = defineParam({
  ...P, id: 'water.glitter', label: 'Sun glitter', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * Calm and rough patches: large slow areas (about 150 m) where the wind's chop and ripples
 * drop away or gather. 0 an even sea, 1 the default patchiness.
 */
export const waterGusts = defineParam({
  ...P, id: 'water.gusts', label: 'Calm and rough patches', default: 1, min: 0, max: 1, step: 0.05,
})
/**
 * The detail layer on the sea and still water: chop, fine ripples and the patches. Owned by
 * the quality level (off at Minimal and Low, which keep the swell and its sheen). Switching it
 * builds nothing: the shader branches on it.
 */
export const waterDetail = defineParam({
  id: 'water.detail', label: 'Water surface detail', group: 'Water', scope: 'client', default: true,
})
/** How strongly the water mirrors the sky. 1 is a true mirror at grazing angles. */
export const waterReflection = defineParam({
  ...P, id: 'water.reflection', label: 'Sky reflection', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * How much the eye is helped to read the swell: scales the visual-only ripples near the camera
 * (never above 0.15 m at 1) and the light and foam that pick out crests. The physical wave
 * height is water.waveHeight; this never moves anything afloat.
 */
export const waterWaveVisual = defineParam({
  ...P, id: 'water.waveVisual', label: 'Wave visibility', default: 1, min: 0, max: 2, step: 0.05,
})
/** Crest to trough height of the biggest possible swell, metres. */
export const waterWaveHeight = defineParam({
  ...P, id: 'water.waveHeight', label: 'Wave height (m)', default: 2.4, min: 0, max: WAVE_MAX_HEIGHT, step: 0.05,
})
/** Dominant wavelength, metres. Speed follows from it (deep water dispersion). */
export const waterWaveLength = defineParam({
  ...P, id: 'water.waveLength', label: 'Wavelength (m)', default: 36, min: 12, max: 240, step: 1,
})
/** Waves follow the wind sliders' direction; this turns them relative to it, radians. */
export const waterWaveTurn = defineParam({
  ...P, id: 'water.waveTurn', label: 'Wave direction vs wind', default: 0, min: -Math.PI, max: Math.PI, step: 0.01,
})
/**
 * The sea is frozen solid: ground, not liquid (`LiquidBody.frozen` in liquidWaves.ts). The
 * planet that sets it supplies the ice surface's collider.
 */
export const waterSeaFrozen = defineParam<boolean>({ ...P, id: 'world.seaFrozen', label: 'Frozen sea', default: false })
/** Fastest a river may run, m/s. Manning's formula sets the speed below this. */
export const waterRiverMaxSpeed = defineParam({
  ...P, id: 'water.riverMaxSpeed', label: 'River speed cap (m/s)', default: 6, min: 0, max: 15, step: 0.1,
})
/** Breaks up regular ocean wave tiling when viewed from high altitude (0 off, 1 default). */
export const waterAltitudeBreakup = defineParam({
  ...P, id: 'water.altitudeBreakup', label: 'High-altitude wave breakup', default: 1, min: 0, max: 2, step: 0.05,
})
/** Surface contribution at normal incidence. The water column attenuates the scene separately. */
export const waterUnderWindowOpacity = defineParam({
  ...P, id: 'water.underWindowOpacity', label: 'Upward window opacity', default: 0.06, min: 0, max: 0.9, step: 0.01,
})
/**
 * The critical angle of Snell's window, measured from each point's own wave normal (#734): 48.6
 * degrees is water to air, asin(1 / 1.333). The refractive index the window uses follows it.
 */
export const waterUnderTirAngle = defineParam({
  ...P, id: 'water.underTirAngle', label: 'Underwater window angle (deg)', default: 48.6, min: 40, max: 82, step: 0.1,
})
/** Least spread of the window's edge (deg): the slope variance and the screen widen it further (#734). */
export const waterUnderWindowSoftness = defineParam({
  ...P, id: 'water.underWindowSoftness', label: 'Window edge least softness (deg)', default: 0.5, min: 0.05, max: 12, step: 0.05,
})
/** Strength of the sun's glint through each wave facet, seen from under water (#734); 0 turns it off. */
export const waterUnderSunGlint = defineParam({
  ...P, id: 'water.underSunGlint', label: 'Sun glint through the window', default: 1, min: 0, max: 3, step: 0.05,
})
export const waterUnderDistortion = defineParam({
  ...P, id: 'water.underDistortion', label: 'Upward refraction strength', default: 0.55, min: 0, max: 2, step: 0.05,
})

/**
 * `?water=1` in the page address turns on everything the Water Lab built, for previews:
 * a water sea, rivers that ford roads and reach the sea, waves, sinking, the underwater camera, ripples and spray. Set as local
 * slider changes, so a host shares them with the room as any slider change would.
 */
export function applyWaterQuery(search: string = typeof location === 'undefined' ? '' : location.search): void {
  if (new URLSearchParams(search).get('water') !== '1') return
  for (const [id, value] of Object.entries({
    'world.seaKind': 1, 'terrain.fords': 1, 'water.sinking': true, 'water.underwater': true, 'water.ripples': true, 'water.spray': true,
  })) params.set(id, value, 'local')
}

export const waterNightLight = defineParam({
  ...P, id: 'water.nightLight', label: 'Underwater night ambient', default: 0.025, min: 0, max: 0.3, step: 0.005,
})
export const waterShaftGain = defineParam({
  ...P, id: 'water.shaftGain', label: 'Underwater sun shafts', default: 3.5, min: 0, max: 8, step: 0.1,
})
export const waterCausticDepth = defineParam({
  ...P, id: 'water.causticDepth', label: 'Depth for full beach caustics (m)', default: 2.2, min: 0.6, max: 12, step: 0.1,
})
/**
 * A vehicle's headlights on the water's surface (headlightGlint.ts): the strength of the glints
 * they raise on wave crests. They never light the surface as a patch (the owner, 4 December
 * 2026, #277). 0 no trace of a lamp on the water, 1 a true mirror's glints.
 */
export const waterHeadlightGlint = defineParam({
  ...P, id: 'water.headlightGlint', label: 'Headlight glints on water', default: 1, min: 0, max: 2, step: 0.05,
})
/** Stretched low-sun specular shimmer column on water surfaces (client quality-gated). */
export const waterSunPath = defineParam({
  id: 'water.sunPath', label: 'Sun path glitter', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/** Shallow seabed cobbles, swaying seagrass meadows, alien kelp forests, exotic seaweeds, and schooling fish (client quality-gated). */
export const waterSeabedLife = defineParam({
  id: 'water.seabedLife', label: 'Seabed kelp, seaweeds, and fish', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 0.05,
})
/** Brightness of the veins and droplets of kelp, seaweed, plumes, sea mushrooms, grass tips and fish (client uniform). */
export const waterKelpGlow = defineParam({
  id: 'water.kelpGlow', label: 'Alien kelp and seaweed glow', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * How much undersea light moves: mushrooms breathing, polyps opening, ripples running a coral
 * colony, pulses climbing a kelp vein. 0 holds every glow steady (client uniform).
 */
export const waterBioPulse = defineParam({
  id: 'water.bioPulse', label: 'Bioluminescence motion', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/** Nighttime bioluminescent bloom boost visible after dusk and underwater at night (client uniform). */
export const waterNightGlow = defineParam({
  id: 'water.nightGlow', label: 'Night underwater bloom', group: 'Water', scope: 'client', default: 1.25, min: 0, max: 2.5, step: 0.05,
})
/**
 * Light stirred up by a vehicle moving under water: the life it passes flares and the flare
 * lingers along its path. 0 turns it off; a parked vehicle stirs nothing (client).
 */
export const waterBioWake = defineParam({
  id: 'water.bioWake', label: 'Glow stirred by vehicles', group: 'Water', scope: 'client', default: 1, min: 0, max: 2, step: 0.05,
})
/**
 * Keep the sea out of the player's cockpit: the water's surface is not drawn inside the tub and
 * canopy of the vehicle being driven (vehicleCutout.ts, issue 424). 0 draws it through, as
 * before. On in the beta for the owner to judge (client uniform, nothing rebuilt).
 */
export const waterVehicleCutout = defineParam<number>({
  id: 'water.vehicleCutout', label: 'Keep water out of the cockpit (preview)', group: 'Water', scope: 'client', default: 1, min: 0, max: 1, step: 1,
})
export { waterSurfBreaks, waterSurfHeight } from '../../../shared/water/surfParams'
