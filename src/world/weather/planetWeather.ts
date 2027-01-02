/**
 * Each planet's weather character: haze density at sea level, how high it reaches, and its
 * tint. Planet recipes spread these into their `values` (src/world/planets.ts), so they
 * travel as ordinary shared sliders. No renderer imports.
 *
 * Every world with air gets plainly visible height fog; an airless world gets none (and,
 * through atmosphereValue, no wind or wind sound either). Densities are chosen so the main
 * volcano stays visible from every spawn pad: tests/weather/fog.test.ts checks it on each
 * world that is generated on this branch.
 */
import type { ParamValue } from '../../../shared/params'

/** Keep each sky's optical depth at the new flight defaults. Rift needs thin
 * dust for blue sunsets, Mire and Obsidian have heavier haze, and the Moon
 * has no visible air. Slider changes still scale the sky down to vacuum. */
export function skyDensity(look: unknown, density: number): number {
  switch (look) {
    case 5: return Math.min(3, density * 1.12)
    case 7: return 0
    case 8: return Math.min(3, density * 1.42)
    case 9: return density * 0.32
    default: return density
  }
}

function haze(density: number, height: number, tint: [number, number, number], amount: number): Record<string, ParamValue> {
  return {
    'weather.hazeDensity': density, 'weather.hazeHeight': height,
    'weather.hazeTintR': tint[0], 'weather.hazeTintG': tint[1], 'weather.hazeTintB': tint[2],
    'weather.hazeTintAmount': amount,
  }
}

/**
 * Fog banks (fogMap.ts): strength, bank height (m), coastal and valley weights, and the share
 * that stays all day. Conservative: the dawn coast and the valleys at night are the show.
 */
function banks(strength: number, height: number, coast: number, valley: number, allDay = 0): Record<string, ParamValue> {
  return { 'weather.fogBanks': strength, 'weather.fogBankHeight': height, 'weather.fogCoast': coast, 'weather.fogValley': valley, 'weather.fogAllDay': allDay }
}

/**
 * Aerial perspective (sky/aerialPerspective.ts, issue 427): the share of the sky's own Rayleigh
 * air and Mie haze that stands between the camera and the land. Every planet states both, so a
 * change of planet never keeps the last one's. Lower where the sky's own colour is so strong
 * that its full share hid the volcano from a spawn pad (tests/weather/aerial-perspective.test.ts).
 */
function air(rayleigh = 0.5, mie = 0.9): Record<string, ParamValue> {
  return { 'weather.aerialRayleigh': rayleigh, 'weather.aerialMie': mie }
}

export const PLANET_WEATHER: Record<string, Record<string, ParamValue>> = {
  /** Thin, crystal-clear volcanic air under a near black, starry dome: a blue horizon glow, low cool haze, and zero wet fog banks over lava (#683, #1695, #1813). */
  volcanic: {
    ...haze(0.00068, 36, [0.22, 0.44, 0.85], 0.38), ...banks(0, 25, 0, 0), ...air(0.24, 0.28),
    'sky.rayleighR': 12.5, 'sky.rayleighG': 7.8, 'sky.rayleighB': 33.0, 'sky.rayleigh': 0.62,
    'sky.turbidity': 1.6, 'sky.mieCoefficient': 0.0036, 'sky.mieDirectionalG': 0.86,
    'sky.nightBrightness': 1.5, 'sky.blueSunset': 0, 'sky.aurora': 0.95, 'sky.meteors': 1.15,
    'sky.stars': 3, 'sky.starSize': 2.2,
    // The violet overhead keeps under half its colour in shade, as Alpine's blue does: whole, it turned black glass lilac.
    'sky.fillSaturation': 0.45,
    'weather.cloudCoverage': 0.18, 'weather.fogDensity': 0.00009,
  },
  /** Warm dust, low and thick over the dunes. */
  desert: { ...haze(0.0022, 35, [1, 0.8, 0.55], 0.45), ...banks(0.15, 20, 1, 0.4), ...air() },
  /** Cool valley mist that the peak rises out of. */
  alpine: { ...haze(0.003, 30, [0.84, 0.9, 1], 0.3), ...banks(0.13, 25, 0.6, 0.9), ...air() },
  /** Sea mist hugging the water between the islands, rolling in at dawn. */
  archipelago: { ...haze(0.0024, 26, [0.8, 0.9, 0.95], 0.25), ...banks(0.2, 30, 1, 0.5), ...air() },
  /** Pale winter crystal haze; sea smoke over the frozen sea. */
  ice: { ...haze(0.0015, 42, [0.78, 0.9, 1], 0.45), ...banks(0.44, 20, 1, 1), ...air() },
  /** Crisp dry ember-ash veil over black glass with zero wet coastal or valley banks over lava (#496, #666, #677, #683). */
  obsidian: { ...haze(0.00035, 55, [0.48, 0.36, 0.38], 0.45), ...banks(0, 18, 0, 0), ...air(0.14, 0.14) },
  /** Ochre dust. */
  badlands: { ...haze(0.002, 45, [1, 0.7, 0.45], 0.45), ...banks(0.15, 20, 0.5, 0.8), ...air() },
  /** The Mire's emerald-teal Bioluminescent Spore-Veil mist, low over the marshes and valleys all day (#1321). */
  swamp: { ...haze(0.00082, 20, [0.16, 0.76, 0.62], 0.72), ...banks(0.28, 18, 1.0, 1.15, 0.72), ...air(0.22, 0.68) },
  /**
   * Ares IV: fine ochre dust hung high in thin air, so far ground is rust, not blue. Hardly any fog:
   * a little frost mist in the canyons before dawn.
   */
  ares: { ...haze(0.0034, 60, [1, 0.68, 0.42], 0.55), ...banks(0.06, 18, 0, 1), ...air(0.12, 1.1) },
  /** No air: no haze. */
  moon: { ...haze(0, 70, [1, 1, 1], 0), ...banks(0, 25, 0, 0), ...air(0, 0) },
}

/** The weather values for a recipe id; an unknown planet gets the sliders' defaults. */
export function planetWeather(id: string): Record<string, ParamValue> {
  return PLANET_WEATHER[id] ?? {}
}
