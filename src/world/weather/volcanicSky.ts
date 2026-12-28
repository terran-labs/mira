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
