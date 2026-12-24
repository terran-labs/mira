/**
 * Weather sliders. All world scope: wind changes physics, so every client in a room must
 * hold the same values.
 *
 * `weather.storminess` is the master control, calm (0) to gale (1). It scales the wind speed
 * and the gustiness below, which stay available for people who want to tune them apart.
 * Air itself is Terrain Lab's `world.atmosphere` (0 vacuum to 1, set by each planet recipe),
 * read through `atmosphereValue`: 0 turns off wind, its sound and fog together.
 */
import { defineParam, params } from '../../../shared/params'

const w = 'world' as const
const group = 'Weather'

/**
 * Storminess at which the wind speed slider is the summit's mean wind exactly. Above it the
 * wind is stronger, below it calmer, linearly: a gale at 1 is twice the slider.
 */
export const STORMINESS_REFERENCE = 0.5

/**
 * The default: clearly felt near the summit and in a zorb ball, while road-level driving is
 * unchanged (tests/weather/climb.test.ts and steering.test.ts hold it to that). On by default
 * by the owner's wish, relayed by the Foreman on 14 November.
 */
export const RECOMMENDED_STORMINESS = 0.5

export const storminess = defineParam({
  id: 'weather.storminess', label: 'Storminess (calm to gale)', group, scope: w,
  default: RECOMMENDED_STORMINESS, min: 0, max: 1, step: 0.01,
})

/** Mean wind at the summit, m/s, at the reference storminess. */
export const windSpeed = defineParam({
  id: 'weather.windSpeed', label: 'Summit wind (m/s)', group, scope: w,
  default: 16, min: 0, max: 40, step: 0.5,
})

/** 0 steady, 1 very gusty. Scaled up a little by storminess. */
export const gustiness = defineParam({
  id: 'weather.gustiness', label: 'Gustiness', group, scope: w,
  default: 0.5, min: 0, max: 1, step: 0.01,
})

/** Degrees added to the seed's prevailing direction, which also drifts slowly by itself. */
export const windDirection = defineParam({
  id: 'weather.windDirection', label: 'Wind direction (degrees)', group, scope: w,
  default: 0, min: 0, max: 360, step: 1,
})

/** Brightness and moonlit scattering of clouds at night (0 off, 1 default, 2 strong). */
export const nightClouds = defineParam({
  id: 'post.nightClouds', label: 'Night cloud glow', group, scope: w,
  default: 1, min: 0, max: 2, step: 0.05,
})

/** Terrain-driven windward cloud build-up and downwind rain-shadow clearing (0 off, 1 default, 1.5 strong). */
export const weatherOrographic = defineParam({
  id: 'weather.orographic', label: 'Orographic clouds and rain shadows', group, scope: w,
  default: 1, min: 0, max: 1.5, step: 0.05,
})

/**
 * One weather for every player and every graphics level (#954, weatherState.ts): the weather map is one
 * size whatever the level draws, a change in play is built a slice a frame, and cloud drifts on the
 * room's clock. 0 is the weather as it was.
 */
export const weatherShared = defineParam<number>({
  id: 'weather.shared', label: 'One weather for every player and level (preview)', group, scope: w,
  default: 0, min: 0, max: 1, step: 1,
})
let sharedInPlay = weatherShared.value > 0
/**
 * weather.shared as the world in play has it. Shaders are built for the one or the other (weatherStateNodes.ts
 * sharedTurn), and the setting itself moves the moment anyone in the room switches it. This follows only where a
 * build is out of sight: as a world is made, and behind the settings veil (Environment.ts). Whatever answers to
 * the setting reads this, so that shaders, drift and map all change together, and no build key reads the setting.
 */
export const sharedWeather = (): boolean => sharedInPlay
export function adoptSharedWeather(): void { sharedInPlay = weatherShared.value > 0 }

/**
 * The land's weather follows this world's own wind (#954): cloud builds on the slopes that face it, the
 * lee dries, streets and a volcano's plume run down it, and a hollow open to it holds less fog. 0 keeps
 * the old set, always toward +x.
 */
export const weatherWindTerrain = defineParam<number>({
  id: 'weather.windTerrain', label: 'Mountain weather follows the wind (preview)', group, scope: w,
  default: 0, min: 0, max: 1, step: 1,
})

/**
 * Weather systems travel (#954, movingWeather.ts): lows, fronts and storm cells go downwind at this many
 * metres a second on the room's clock, over mountains that keep their own cloud. 0 they stand still, as they did.
 */
export const weatherSystemSpeed = defineParam<number>({
  id: 'weather.systemSpeed', label: 'Weather systems travel (m/s, preview)', group, scope: w,
  default: 0, min: 0, max: 8, step: 0.25,
})
/** While systems travel: seconds for the ground to take up most of the rain that falls on it, and to dry of it. */
export const weatherWetting = defineParam<number>({
  id: 'weather.wetting', label: 'Ground wets in (s, preview)', group, scope: w,
  default: 45, min: 5, max: 600, step: 5,
})
export const weatherDrying = defineParam<number>({
  id: 'weather.drying', label: 'Ground dries in (s, preview)', group, scope: w,
  default: 240, min: 10, max: 1200, step: 10,
})

/** Duration in seconds of each deterministic atmospheric aurora window. */
export const AURORA_CYCLE_SECONDS = 240
/** Duration in seconds of each deterministic night comet window. */
export const COMET_CYCLE_SECONDS = 180

/**
 * How often polar auroras appear during night skies (0 off, ~0.06 rare treat, 1 always active).
 * Driven from Weather params so most nights keep a quiet starfield while diagnostics can force it.
 */
export { auroraFrequency, sunDogFrequency } from '../../../shared/previewParams'

/**
 * How often a rare comet drifts across the night sky (0 off, ~0.04 rare treat, 1 always active).
 */
export const cometFrequency = defineParam({
  id: 'weather.cometFrequency', label: 'Comet rarity (0 off, 0.04 rare, 1 always)', group, scope: w,
  default: 0.04, min: 0, max: 1, step: 0.01,
})

/** Brightness multiplier for the procedural comet coma and tail (0 off, 1 default, 2 bright). */
export const cometStrength = defineParam({
  id: 'weather.cometStrength', label: 'Comet brightness', group, scope: w,
  default: 1, min: 0, max: 2, step: 0.05,
})

export const thermals = defineParam({
  id: 'weather.thermals', label: 'Thermal strength', group, scope: w,
  default: 1, min: 0, max: 2, step: 0.05,
})
export const thermalLift = defineParam({
  id: 'weather.thermalLift', label: 'Thermal lift', group, scope: w,
  default: 1, min: 0, max: 2, step: 0.05,
})

const fract = (x: number): number => x - Math.floor(x)
const smoothstep = (edge0: number, edge1: number, x: number): number => {
  const t = Math.max(0, Math.min(1, (x - edge0) / Math.max(1e-6, edge1 - edge0)))
  return t * t * (3 - 2 * t)
}

/**
 * Evaluates a rare atmospheric slot gate + fade envelope for a given elapsed clock and frequency.
 * Mirrors the AlienSkyMesh TSL gate so unit tests can assert rare activation counts and forcing.
 */
export function rareSkyEnvelope(
  timeSeconds: number,
  cycleSeconds: number,
  frequency: number,
  saltA: number,
  saltB: number,
): number {
  const freq = Math.max(0, Math.min(1, frequency))
  if (freq <= 0) return 0
  const cycle = timeSeconds / Math.max(1, cycleSeconds)
  const slot = Math.floor(cycle)
  const u = fract(cycle)
  const hash = fract(Math.sin(slot * saltA + saltB) * 43758.5453)
  const forceBlend = smoothstep(0.96, 1.0, freq)
  const triggered = Math.max(1 - smoothstep(freq - 0.01, freq + 0.01, hash), forceBlend) * smoothstep(0, 0.015, freq)
  const slotEnv = smoothstep(0, 0.18, u) * (1 - smoothstep(0.82, 1, u))
  return triggered * Math.max(slotEnv, forceBlend)
}

/** Shooting-star randomization ranges (two staggered lanes, slower smoother average). */
export const METEOR_LANES = [
  { period: 7.2, phaseOffset: 0 },
  { period: 10.3, phaseOffset: 3.15 },
] as const

export interface MeteorSample {
  durationSeconds: number
  arcRadians: number
  angularSpeed: number
  tailLength: number
  sizeScale: number
  activeChance: boolean
}

/** Deterministic per-slot meteor characteristics matching the shader randomization bounds. */
export function sampleMeteorProfile(slot: number, lane: number): MeteorSample {
  const laneCfg = METEOR_LANES[lane % METEOR_LANES.length]!
  const h1 = fract(Math.sin(slot * 127.1 + lane * 311.7 + 7.3) * 43758.5453)
  const h2 = fract(Math.sin((slot + 19) * 269.5 + lane * 183.3 + 11.1) * 43758.5453)
  const h3 = fract(Math.sin((slot + 43) * 419.2 + lane * 97.1 + 19.7) * 43758.5453)
  const h4 = fract(Math.sin((slot + 67) * 173.9 + lane * 241.3 + 29.3) * 43758.5453)
  const span = 0.18 + 0.26 * h1
  const durationSeconds = span * laneCfg.period
  const arcRadians = 0.14 + 0.28 * h2
  const sizeScale = 0.55 + 1.05 * (h3 * h3)
  const tailLength = (0.036 + 0.084 * h4) * sizeScale
  return {
    durationSeconds,
    arcRadians,
    angularSpeed: arcRadians / durationSeconds,
    tailLength,
    sizeScale,
    activeChance: h2 > 0.81,
  }
}

/** Maximum atmosphere density multiplier supported by `world.atmosphere`. */
export const MAX_ATMOSPHERE = 3

/**
 * The planet's air, 0 vacuum to MAX_ATMOSPHERE dense (1 Earthlike). Terrain Lab
 * registers `world.atmosphere`; until that is on trunk this reads as 1, Earthlike.
 */
export function atmosphereValue(): number {
  const v = params.get('world.atmosphere')?.value
  return typeof v === 'number' ? v : 1
}
