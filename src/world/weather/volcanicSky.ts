import { params, volcanicSkyRegime, volcanicSkySeed, volcanicStormRate, worldSeed } from '../../../shared/params'

export type VolcanicSky = 0 | 1 | 2 | 3 | 4

function hash(seed: number): number {
  const n = Math.imul(seed ^ (seed >>> 16), 0x45d9f3b)
  return (n ^ (n >>> 16)) >>> 0
}

/** Zero is the ordinary sky graph. Fire keeps its red scattering under ash or storm. */
export function volcanicSky(look = Number(params.get('terrain.look')?.value), seed = worldSeed.value,
  choice = volcanicSkyRegime.value): VolcanicSky {
  if (look !== 0 && look !== 5) return 0
  if (choice >= 1 && choice <= 4 && Number.isInteger(choice)) return choice as VolcanicSky
  const roll = hash(seed)
  return (look === 0 ? 3 + (roll & 1) : 1 + (roll & 3)) as VolcanicSky
}

/**
 * The seed a sky's shapes are drawn from: its own when one is set, else the world's. Which sky a world
 * has stays the world seed's choice (volcanicSky above), so a sky seed never changes an existing world's
 * regime, only where its plume billows, its ring lies and its ash is torn.
 */
export function skySeed(own = volcanicSkySeed.value, world = worldSeed.value): number {
  return own > 0 ? Math.floor(own) : world
}

/**
 * Room seconds. Jitter the onset inside each window and hold the same channel through the return stroke.
 * `rate` 1 is a stroke every 12 s; the window shortens with it and the stroke itself keeps its length.
 */
export function discharge(seconds: number, seed: number, rate = volcanicStormRate.value) {
  const t = Number.isFinite(seconds) ? seconds : 0
  // No faster than 2: the thunder arrives up to 2.1 s after the onset and must fall inside the same window.
  const window = 12 / Math.min(2, Math.max(0.25, Number.isFinite(rate) ? rate : 1))
  const cycle = Math.floor(t / window)
  const salt = hash(Math.imul(cycle, 17137) ^ seed)
  // The onset keeps a second of quiet before it and the return stroke's tail after it.
  const age = t - cycle * window - window / 12 - (salt % 6000) / 12000 * window
  const pulse = (a: number, fall: number) => a < 0 ? 0 : Math.min(1, a * 90) * Math.exp(-a * fall)
  const flash = pulse(age, 6) + pulse(age - 0.19, 13) * 0.56
  return { cycle, age, flash, channel: (salt >>> 16) / 65536 }
}

type Rgb = { r: number, g: number, b: number }
type Vec4 = { set(x: number, y: number, z: number, w: number): unknown }
export interface VolcanicLightOut { key: Vec4, fill: Vec4, bounce: Vec4 }
/**
 * The exposure the first version's glow colours were chosen at: dusk over the obsidian country. A vent
 * gives its own light, so the eye's adaptation dims it by day and lifts it at night around this point.
 * Read from the first version at 18:27 on seed 47 (0.446; 0.323 at 13:00 and 2.286 at 23:30).
 */
export const GLOW_REFERENCE_EXPOSURE = 0.45
const finite = (v: number) => Number.isFinite(v) ? Math.max(0, v) : 0

/**
 * What lights the sky's cloud, ash and plume this frame, from the lights the land is lit by: the key
 * (the sun, or the night's moon or starlight), the sky's fill and the ground's bounce, each as the
 * radiance of white cloud (a diffuse surface gives back 1 / pi of what falls on it). `inspect` 1 keeps
 * the light and drops the glow, 2 the reverse. Every output is finite and never negative.
 */
export function volcanicLight(out: VolcanicLightOut, key: Rgb, sky: Rgb, ground: Rgb, exposure: number,
  light: number, glow: number, density: number, inspect = 0): void {
  const lit = inspect === 2 ? 0 : finite(light) / Math.PI
  const share = Math.min(1.7, Math.max(0.3, finite(exposure) / GLOW_REFERENCE_EXPOSURE))
  out.key.set(finite(key.r) * lit, finite(key.g) * lit, finite(key.b) * lit, inspect === 1 ? 0 : finite(glow) * share)
  out.fill.set(finite(sky.r) * lit, finite(sky.g) * lit, finite(sky.b) * lit, Math.min(2, Math.max(0.25, finite(density) || 1)))
  out.bounce.set(finite(ground.r) * lit, finite(ground.g) * lit, finite(ground.b) * lit, inspect === 1 ? 1 : 0)
}

/** The first version's ring: its plane's normal, a little longer than a unit so the lanes keep their width. */
const RING_AXIS = [0.25, 0.84, 0.51] as const
/**
 * The ring's axis and lane phase. With no tilt and no sky seed it is the first version's ring exactly. The
 * tilt leans the plane further from or nearer to overhead; a sky seed turns it round the sky and shifts
 * its lanes.
 */
export function ringAxis(out: Vec4, tiltDegrees: number, ownSeed: number): void {
  const [x, y, z] = RING_AXIS
  const flat = Math.hypot(x, z), length = Math.hypot(x, y, z)
  const lean = Math.atan2(flat, y) + (Number.isFinite(tiltDegrees) ? tiltDegrees : 0) * Math.PI / 180
  const roll = ownSeed > 0 ? hash(Math.floor(ownSeed)) : 0
  const turn = ownSeed > 0 ? (roll % 3600) / 3600 * Math.PI * 2 : 0
  const hx = x / flat, hz = z / flat, c = Math.cos(turn), s = Math.sin(turn)
  out.set(length * Math.sin(lean) * (hx * c - hz * s), length * Math.cos(lean), length * Math.sin(lean) * (hx * s + hz * c),
    ownSeed > 0 ? ((roll >>> 12) % 628) / 100 : 0)
}

/** Where a sky seed moves the caps' eddies and the ash's tears. Zero while the sky follows the world. */
export function seedShift(ownSeed: number): number {
  return ownSeed > 0 ? (hash(Math.floor(ownSeed) ^ 0x9e3779b9) % 4000) / 100 : 0
}

const clamp01 = (v: number) => (Number.isFinite(v) ? Math.min(1, Math.max(0, v)) : 0)
const smooth = (lo: number, hi: number, x: number) => {
  const t = clamp01((x - lo) / (hi - lo))
  return t * t * (3 - 2 * t)
}

/**
 * Shared Fire cosmic violet vault constants used identically on CPU (Environment.ts horizon fog and
 * sky.haze.mid) and GPU (AlienSkyMesh.ts sky dome) so far spires, land fog, and sky haze stay in
 * strict parity across noon, dusk, and storm (#1695).
 *
 * In clear weather the tints colour the scattered light's plain brightness, so a tint is the colour
 * drawn: a thin blue glow on the horizon under a near black dome (#1813). Storm ash keeps #1695's colours.
 */
export const FIRE_COSMIC_VAULT = {
  upperLo: -0.02,
  upperHi: 0.24,
  midLo: -0.02,
  midHi: 0.14,
  midFadeLo: 0.16,
  midFadeHi: 0.42,
  midStormDamp: 0.6,
  daySunLo: -0.32,
  daySunHi: 0.06,
  dayBase: 0.24,
  dayScale: 0.76,
  hTintClear: [0.09, 0.28, 1.05] as readonly [number, number, number],
  hTintStorm: [0.135, 0.048, 0.118] as readonly [number, number, number],
  zTintClear: [0.006, 0.004, 0.013] as readonly [number, number, number],
  zTintStorm: [0.072, 0.030, 0.088] as readonly [number, number, number],
  midTint: [0, 0, 0] as readonly [number, number, number],
  rimColor: [0.03, 0.10, 0.44] as readonly [number, number, number],
  rimBase: 0.5,
  rimDusk: 0.72,
  rimStorm: 0,
  rimStormDamp: 0.98,
  rimDecay: -9,
  rimLo: -0.22,
  rimHi: 0.02,
  spaceColor: [0.002, 0.001, 0.006] as readonly [number, number, number],
  spaceStormDamp: 0.65,
  /** The violet galactic clouds (sky/fireGalaxy.ts): strength, its share at night when the eye opens five times wider, and the heights it fades in over. */
  nebula: 0.8,
  nebulaNight: 0.45,
  nebulaLo: 0.10,
  nebulaHi: 0.50,
  /** Pattern scale and warp, where gas begins, and how much dust takes out of it. */
  nebulaScale: 1.7,
  nebulaWarp: 0.2,
  nebulaLow: 0.42,
  nebulaDust: 0.7,
  nebulaViolet: [0.34, 0.10, 0.56] as readonly [number, number, number],
  nebulaBlue: [0.07, 0.10, 0.48] as readonly [number, number, number],
  nebulaCore: [0.80, 0.55, 1.00] as readonly [number, number, number],
  /** What the dark dome leaves of the sun's wide glow. */
  sunClear: [0.10, 0.11, 0.17] as readonly [number, number, number],
  /** Clear midday: the share of sunlight the thin ash sheet keeps, and the colour and strength of the rays through it. */
  ashSun: 0.05,
  rayClear: [0.0225, 0.0275, 0.05] as readonly [number, number, number],
  /** Day stars: the heights they fade in over, their brightness beside other worlds', and the day Milky Way. */
  starLo: 0.08,
  starHi: 0.26,
  starBoost: 1.82,
  bandDay: 0.2,
  /** The day stars' share of a night's, the most the day Milky Way is raised, the sky brightness over which they go, and the vapour's tint on them. */
  starDay: 0.86,
  bandMost: 4.2,
  starSky: 0.020,
  starSkySpan: 0.26,
  starTint: [1.18, 0.72, 1.48] as readonly [number, number, number],
  /** What the dark dome leaves of the night's and the twilight's own light. */
  nightTint: [0.84, 0.56, 1.12] as readonly [number, number, number],
} as const

/**
 * Clear-weather Fire hemisphere sky fill boost keeping shaded ground near ~50% of pre-#1695
 * shade luminance at midday and afternoon (#1080 readable shade) while leaving dusk, night,
 * sky dome, exposure, direct sun, and every non-Fire world untouched (#1695).
 */
export function fireClearFillBoost(look: number, sunY: number): number {
  if (Math.round(look) !== 0) return 1
  return 1 + 2.75 * smooth(0.16, 0.76, Number.isFinite(sunY) ? sunY : 0)
}

/**
 * Smooth low-sun horizon fill damper for Fire (#1695). Preetham's low-turbidity violet recipe
 * drives an un-vaulted horizon glow above what FIRE_COSMIC_VAULT draws; damping only the low-sun
 * horizon hemisphere fill below sunY = 0.30 (17.5 deg) keeps Fire's dusk handover monotonic within
 * #659's strict exposure limits while leaving 12:00, 13:52, 17:21 (sunY = 0.331), exposure, sky
 * dome, and every non-Fire world bit-for-bit untouched.
 */
export function fireLowSunFillScale(look: number, sunY: number): number {
  if (Math.round(look) !== 0) return 1
  const y = Number.isFinite(sunY) ? sunY : 0
  return 1 - 0.42 * (1 - smooth(0.08, 0.30, y))
}

/**
 * Exact luminance share that FIRE_COSMIC_VAULT keeps at the horizon for a given storm intensity (0..1),
 * used to dim Fire's aerialPerspective in-scattering by the same factor the vault takes from the sky (#1695).
 */
export function fireVaultHorizonShare(stormAmt: number): number {
  const s = clamp01(stormAmt)
  const V = FIRE_COSMIC_VAULT
  const r = V.hTintClear[0] + (V.hTintStorm[0] - V.hTintClear[0]) * s
  const g = V.hTintClear[1] + (V.hTintStorm[1] - V.hTintClear[1]) * s
  const b = V.hTintClear[2] + (V.hTintStorm[2] - V.hTintClear[2]) * s
  return 0.2126 * r + 0.7152 * g + 0.0722 * b
}

/**
 * Pure CPU counterpart of AlienSkyMesh.ts's Fire cosmic vault tint (#1695).
 * When cosmic.x <= 0.001 or ventWeight <= 0, copies `rgb` verbatim to `out` (zero effect on non-Fire worlds).
 */
export function applyFireCosmicVault(
  rgb: readonly [number, number, number],
  dirY: number,
  cosmic: { readonly x: number; readonly y: number; readonly z: number },
  sunY: number,
  ventWeight: number,
  out: [number, number, number],
): [number, number, number] {
  const cx = clamp01(cosmic.x)
  const vw = clamp01(ventWeight)
  const cAmt = cx * vw
  if (cAmt <= 0.001) {
    out[0] = rgb[0]; out[1] = rgb[1]; out[2] = rgb[2]
    return out
  }
  const V = FIRE_COSMIC_VAULT
  const cUpper = smooth(V.upperLo, V.upperHi, dirY)
  const cMid = smooth(V.midLo, V.midHi, dirY) * (1 - smooth(V.midFadeLo, V.midFadeHi, dirY))
  const cStorm = clamp01(cosmic.y)
  const cDusk = clamp01(cosmic.z)
  const dayOrDusk = smooth(V.daySunLo, V.daySunHi, sunY) * V.dayScale + V.dayBase
  const midWeight = cMid * (1 - cStorm * V.midStormDamp)
  const rimWeight = (V.rimBase + cDusk * V.rimDusk + cStorm * V.rimStorm)
    * (1 - cStorm * V.rimStormDamp)
    * dayOrDusk
    * Math.exp(Math.max(dirY, 0) * V.rimDecay)
    * smooth(V.rimLo, V.rimHi, dirY)
  const spaceWeight = cUpper * (1 - cStorm * V.spaceStormDamp)
  const lum = 0.2126 * rgb[0] + 0.7152 * rgb[1] + 0.0722 * rgb[2]
  for (let i = 0; i < 3; i++) {
    const hT = V.hTintClear[i] + (V.hTintStorm[i] - V.hTintClear[i]) * cStorm
    const zT = V.zTintClear[i] + (V.zTintStorm[i] - V.zTintClear[i]) * cStorm
    const cTint = hT + (zT - hT) * cUpper + V.midTint[i] * midWeight
    const cVault = (lum + (rgb[i] - lum) * cStorm) * cTint + V.rimColor[i] * rimWeight + V.spaceColor[i] * spaceWeight
    out[i] = rgb[i] + (cVault - rgb[i]) * cAmt
  }
  return out
}

/** What a Fire storm leaves of the sun on the ground. `storm`: `fireCosmicState`'s second number; `weight`: how much of Fire's sky is over the eye. */
export const fireStormSun = (storm: number, weight: number): number => storm > 0.001 ? 1 - 0.60 * storm * weight : 1

/** What the ash of Fire's weather leaves of its stars and its Milky Way. */
export const fireStarsClear = (storminess: number): number => 1 - smooth(0.22, 0.72, storminess)

/** How far ash has filled Fire's air, 0 to 1. Above 0 only past the everyday weather (RECOMMENDED_STORMINESS, 0.5), whose sky stays clear of haze (#1813). */
export const fireAshAir = (storminess: number): number => smooth(0.58, 0.9, Number.isFinite(storminess) ? storminess : 0)

/**
 * Fire cosmic plum-violet vault, storm supercell escalation, dusk/caldera rim boost, and daytime
 * star/nebula visibility lift (#1695). Strictly zero outside Fire (look !== 0) or in vacuum.
 */
export function fireCosmicState(out: Vec4, look: number, storminess: number, sunY: number, airVis: number): void {
  const air = clamp01(airVis)
  if (Math.round(look) !== 0 || air <= 0) {
    out.set(0, 0, 0, 0)
    return
  }
  const s = Number.isFinite(storminess) ? storminess : 0
  const y = Number.isFinite(sunY) ? sunY : 0.5
  const storm = smooth(0.22, 0.88, s)
  // Peak molten-gold/vermilion caldera rim strictly through twilight and low sun (zero midday/storm stripe).
  const twilightPeak = smooth(-0.22, 0.04, y) * (1 - smooth(0.14, 0.36, y))
  const duskRim = clamp01(twilightPeak)
  // Thin upper atmosphere keeps stars and cosmic nebulae visible in clear weather and hides them completely under storm ash.
  const starLift = air * (1 - smooth(0.16, 0.65, s))
  out.set(air, storm, duskRim, starLift)
}

/**
 * Deterministic volcanic dry lightning flash and channel across Fire and Obsidian (#1373, #1695).
 * On Obsidian only regime 3 (plume storm) fires as before. On Fire (look 0), regime 3 escalates with
 * weather.storminess and regime 4 also discharges during active volcanic storms (storminess > 0.35).
 */
export function fireStormCharge(
  regime: VolcanicSky, look: number, storminess: number, seconds: number, seed: number, rate = volcanicStormRate.value,
): { flash: number; channel: number } {
  const isFire = Math.round(look) === 0
  const storm = isFire ? smooth(0.22, 0.88, Number.isFinite(storminess) ? storminess : 0) : 0
  const active = regime === 3 || (isFire && regime === 4 && storm > 0.18)
  if (!active) return { flash: 0, channel: 0 }
  const effRate = (Number.isFinite(rate) ? rate : 1) * (1 + storm * 0.85)
  const pulse = discharge(seconds, seed, effRate)
  const gain = regime === 3 ? (isFire ? 0.75 + 0.65 * storm : 1) : storm * 1.35
  return { flash: pulse.flash * gain, channel: pulse.channel }
}

/**
 * Smooth full-cycle multipliers for Fire's volcanic ash/plume density, magma underglow, and crepuscular rays (#1695).
 * Strictly neutral (1, 1, 1) outside Fire (look !== 0).
 */
export function fireVolcanicDeckMultipliers(look: number, storminess: number, twilight: number): { density: number; glow: number; rays: number } {
  if (Math.round(look) !== 0) return { density: 1, glow: 1, rays: 1 }
  const storm = smooth(0.22, 0.88, Number.isFinite(storminess) ? storminess : 0)
  const tw = clamp01(twilight)
  return {
    density: 1 + 0.55 * storm,
    glow: 1.15 + 0.35 * tw + 0.60 * storm,
    rays: 1.05 * (1 - 0.65 * storm),
  }
}
