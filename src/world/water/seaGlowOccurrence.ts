/**
 * Glowing wake (#958): which nights a living salt sea lights up where it is disturbed.
 *
 * The shape is `sunDogOccurrence`'s (src/world/sky/sunDogOccurrence.ts): a seeded roll from
 * `(worldSeed, look, night number)`, a per-world affinity by `terrain.look`, and one frequency
 * setting, `weather.seaGlowFrequency` (0 off, 0.5 natural rarity, 1 every night). Every player in
 * a room holds the same seed, look and day clock, so they get the same nights and the same
 * plankton patches, and nothing new crosses the wire.
 *
 * Two differences from the sun dog:
 *
 *  - The roll is per night, not per day. A day number flips at midnight, which would cut one
 *    night into two rolls; the night number here flips at noon, when the sea is dark anyway.
 *  - A world with no affinity stays dark at every frequency. Full frequency means every night on
 *    a sea that can glow, never a glow on lava, the Moon, a mountain lake or the Mire.
 *
 * Pure numbers and no renderer imports, so the room server, tools and tests can read it.
 */
import { auroraNoise } from '../sky/auroraNoise'

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0)
const finite = (x: number, fallback: number): number => (Number.isFinite(x) ? x : fallback)
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** The value of `weather.seaGlowFrequency` at which each world has its natural rarity. */
export const SEA_GLOW_NATURAL_FREQUENCY = 0.5

/**
 * Natural share of nights the sea glows at `weather.seaGlowFrequency` 0.5. Indexed by
 * `terrain.look` (`shared/recipes.ts RECIPE_IDS`). Only worlds with an open salt water sea are
 * above 0; the world's own settings are checked as well (`seaGlowWorld`), so a frozen or lava
 * sea on a look listed here stays dark.
 */
export const SEA_GLOW_WORLD_AFFINITY: readonly number[] = [
  0.0, // 0 Volcanic: a lava sea
  0.125, // 1 Desert: one last warm, shallow sea
  0.0, // 2 Alpine: a freshwater mountain lake
  0.25, // 3 Archipelago: warm turquoise shallows, the home of it
  0.0, // 4 Ice: the sea is frozen (open leads are #892)
  0.0, // 5 Obsidian: a lava sea
  0.125, // 6 Badlands: a warm remnant sea
  0.0, // 7 Moon: dry and airless
  0.0, // 8 Mire: its night water is olive, jade and amber with no blue (#402)
  0.0, // 9 Mars: small seas with no life in them
]

/** Natural share of glowing nights for a `terrain.look` index (0 for unknown or ineligible). */
export function seaGlowWorldAffinity(look: number): number {
  const idx = Number.isFinite(look) ? Math.round(look) : -1
  return SEA_GLOW_WORLD_AFFINITY[idx] ?? 0
}

/** Chance (0..1) that a given night glows on a world at a given `weather.seaGlowFrequency`. */
export function seaGlowNightChance(look: number, frequency: number): number {
  const f = clamp01(finite(frequency, 0))
  if (f <= 0) return 0
  const affinity = seaGlowWorldAffinity(look)
  if (affinity <= 0) return 0
  if (f <= SEA_GLOW_NATURAL_FREQUENCY) return affinity * (f / SEA_GLOW_NATURAL_FREQUENCY)
  return affinity + (1 - affinity) * ((f - SEA_GLOW_NATURAL_FREQUENCY) / (1 - SEA_GLOW_NATURAL_FREQUENCY))
}

/** Sine of the sun's height over which the glow comes up as daylight goes. */
export const SEA_GLOW_DUSK_FROM = 0.1, SEA_GLOW_DUSK_TO = -0.1

/** How much of the glow shows for a sun this high: 0 in daylight, rising through dusk, 1 once dark. */
export function seaGlowDarkness(sunY: number): number {
  return Number.isFinite(sunY) ? smooth(SEA_GLOW_DUSK_FROM, SEA_GLOW_DUSK_TO, sunY) : 0
}

/**
 * The night a moment on the day clock belongs to. `days` counts from midnight, so the night
 * number flips at noon: the evening of one day and the small hours of the next are one night.
 */
export function seaGlowNight(days: number): number {
  return Math.floor(finite(days, 0) + 0.5)
}

/** The integer that seeds everything about one world's nights. */
function saltOf(look: number, seed: number): number {
  return (Math.round(finite(seed, 0)) + Math.imul(Math.round(finite(look, 0)) + 29, 173)) | 0
}

/**
 * How strongly the sea glows now, 0..1: the night's seeded roll, the darkness of the sky and a
 * smooth window inside the night. The window closes before the night number flips at noon, so
 * nothing steps there even on a world where the sun stays down through noon.
 */
export function seaGlowOccurrence(
  look: number,
  seed: number,
  days: number,
  sunY: number,
  frequency: number,
): number {
  const chance = seaGlowNightChance(look, frequency)
  if (chance <= 0) return 0
  const dark = seaGlowDarkness(sunY)
  if (dark <= 0) return 0
  const d = finite(days, 0)
  const night = seaGlowNight(d)
  // 0 at the noon before, 0.5 at midnight, 1 at the noon after.
  const phase = d + 0.5 - night
  const windowEnv = smooth(0.04, 0.16, phase) * (1 - smooth(0.84, 0.96, phase))
  if (windowEnv <= 0) return 0
  const salt = saltOf(look, seed)
  const key = night * 4
  // A night either glows or it does not: the roll is fixed for the night, and a frequency slider
  // moving past it fades the night in over a narrow band instead of snapping.
  const triggered = (1 - smooth(chance - 0.015, chance + 0.015, auroraNoise(salt, key))) * smooth(0, 0.015, chance)
  if (triggered <= 0) return 0
  // Some nights are richer than others.
  const peak = 0.7 + 0.3 * auroraNoise(salt, key + 1)
  return clamp01(triggered * windowEnv * peak * dark)
}

/** Wavelengths of the plankton patches, metres: rich bays and thin ones a couple of hundred metres across. */
const PATCH_LENGTHS: readonly [number, number, number, number] = [210, 380, 240, 470]
/** The thinnest water still carries this share of the richest. */
export const SEA_GLOW_PATCH_FLOOR = 0.22

export interface SeaGlowPatches {
  /** Wave numbers (rad/m) of the two patch waves and of the two that bend them. */
  kx: number; kxWarp: number; kz: number; kzWarp: number
  /** The night's offsets, radians. */
  px: number; pz: number
}

/**
 * The patch field of one world on one night. On a wrapping world of `size` metres every wave fits
 * the tile a whole number of times, so the patches meet across the seam; `size` 0 is unbounded.
 */
export function seaGlowPatches(look: number, seed: number, night: number, size: number, out: SeaGlowPatches = { kx: 0, kxWarp: 0, kz: 0, kzWarp: 0, px: 0, pz: 0 }): SeaGlowPatches {
  const tile = Number.isFinite(size) && size > 0 ? size : 0
  const k = (length: number): number => tile > 0
    ? (Math.PI * 2 * Math.max(1, Math.round(tile / length))) / tile
    : (Math.PI * 2) / length
  out.kx = k(PATCH_LENGTHS[0]); out.kxWarp = k(PATCH_LENGTHS[1]); out.kz = k(PATCH_LENGTHS[2]); out.kzWarp = k(PATCH_LENGTHS[3])
  const salt = saltOf(look, seed)
  const key = Math.round(finite(night, 0)) * 4
  out.px = auroraNoise(salt, key + 2) * Math.PI * 2
  out.pz = auroraNoise(salt, key + 3) * Math.PI * 2
  return out
}

/**
 * How rich the plankton is at a place, SEA_GLOW_PATCH_FLOOR..1. The sea shaders work out the same
 * sum of waves (seaGlow.ts), so this is what a tool or test reads.
 */
export function seaGlowPatch(x: number, z: number, p: SeaGlowPatches): number {
  const a = Math.sin(x * p.kx + Math.sin(z * p.kzWarp + p.pz) * 1.6 + p.px)
  const b = Math.sin(z * p.kz - Math.sin(x * p.kxWarp + p.px) * 1.3 + p.pz)
  return SEA_GLOW_PATCH_FLOOR + (1 - SEA_GLOW_PATCH_FLOOR) * smooth(-0.45, 0.55, a * b)
}

export interface SeaGlowWorld {
  /** `world.seaKind`: 1 water, 0 lava. */
  seaKind: number
  /** `world.seaFrozen`. */
  frozen: boolean
  /** `terrain.dry` above 0: no sea at all. */
  dry: boolean
  /** Salt water with life in it (worldTraits.ts `hasMarineEcosystem`). */
  marine: boolean
  /** A clear mountain lake stands where the sea would be (worldTraits.ts `hasMountainLakeWater`). */
  mountainLake: boolean
}

/** Whether this world's sea can glow at all: open, salt, living water. Lava, ice, dust and lakes cannot. */
export function seaGlowWorld(w: SeaGlowWorld): boolean {
  return w.seaKind === 1 && !w.frozen && !w.dry && w.marine && !w.mountainLake
}
