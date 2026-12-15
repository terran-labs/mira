/**
 * Sun Dog (parhelia / 22-degree ice halo) special-occurrence gate (#671).
 *
 * Keeps the cherished visual rendering of Sun Dogs untouched whenever they appear, while turning
 * them into a memorable, physically grounded atmospheric event rather than an always-on effect:
 *
 *  - Per-world atmospheric ice-crystal affinity (`SUNDOG_WORLD_AFFINITY`, indexed by
 *    `terrain.look`): cold diamond-dust and alpine worlds have the highest chance, temperate/dry
 *    worlds see them rarely on cirrus days, and hot volcanic / obsidian / airless worlds stay 0
 *    unless explicitly overridden.
 *  - Deterministic per-day weather windows seeded by `(worldSeed, look, day)` so every player in
 *    a room sees the same event, with smooth Hermite fade-in and fade-out inside the sunlit part
 *    of the day (zero step popping across day boundaries).
 *  - Natural low-to-mid sun elevation affinity (`sunDogElevationWeight`), rising cleanly past
 *    sunrise, peaking across ~4 to 25 degrees, and fading smoothly before high noon.
 *  - Controlled live by `weather.sunDogFrequency` (0 off, 0.5 natural rarity, 1 always active on
 *    any world with air for players and cinematography scouts).
 *
 * Pure numbers and no renderer imports, mirroring `aurora.ts` and `auroraConfluence.ts`.
 */
import { auroraNoise } from './auroraNoise'

const clamp01 = (x: number): number => (x > 0 ? (x < 1 ? x : 1) : 0)
const finite = (x: number, fallback: number): number => (Number.isFinite(x) ? x : fallback)
function smooth(a: number, b: number, x: number): number {
  const t = clamp01((x - a) / (b - a))
  return t * t * (3 - 2 * t)
}

/** Default value of `weather.sunDogFrequency`: natural per-world rarity. */
export const SUNDOG_DEFAULT_FREQUENCY = 0.5

/**
 * Per-world natural probability of a Sun Dog weather window on a given day at default
 * `weather.sunDogFrequency` (0.5). Indexed by `terrain.look` (`shared/recipes.ts RECIPE_IDS`):
 *   0 volcanic, 1 desert, 2 alpine, 3 archipelago, 4 ice,
 *   5 obsidian, 6 badlands, 7 moon, 8 swamp (Mire), 9 ares (Mars).
 */
export const SUNDOG_WORLD_AFFINITY: readonly number[] = [
  0.00, // 0 Volcanic: hot ash and magma plumes; absent unless forced (frequency = 1)
  0.10, // 1 Desert: dry warm air; rare high-altitude cirrus ice wisps
  0.36, // 2 Alpine: cold mountain peaks and crisp high air
  0.12, // 3 Archipelago: mild maritime air; occasional high trade-wind cirrus
  0.48, // 4 Ice moon: diamond-dust air; highest chance while still leaving clear days
  0.00, // 5 Obsidian: hot volcanic glass and dark ash smoke; absent unless forced
  0.08, // 6 Badlands: dry warm canyon air; rare high cirrus
  0.00, // 7 Moon: airless vacuum (also zeroed by air === 0)
  0.06, // 8 Mire (Swamp): warm humid lowlands; very rare high cirrus
  0.14, // 9 Mars (Ares IV): freezing thin air with faint high Martian ice wisps
]

/** Natural per-day Sun Dog affinity for a world `terrain.look` index (0 for unknown or ineligible). */
export function sunDogWorldAffinity(look: number): number {
  const idx = Number.isFinite(look) ? Math.round(look) : -1
  return SUNDOG_WORLD_AFFINITY[idx] ?? 0
}

/**
 * Effective per-day occurrence chance (0..1) for a world at a given `weather.sunDogFrequency`.
 * Worlds with zero natural affinity (Volcanic, Obsidian, Moon) remain 0 across the natural slider
 * range and only respond to explicit full-on override (`frequency` approaching 1).
 */
export function sunDogDayChance(look: number, frequency: number): number {
  const f = clamp01(finite(frequency, 0))
  if (f <= 0) return 0
  const affinity = sunDogWorldAffinity(look)
  if (affinity <= 0) return 0
  if (f <= SUNDOG_DEFAULT_FREQUENCY) return affinity * (f / SUNDOG_DEFAULT_FREQUENCY)
  return affinity + (1 - affinity) * ((f - SUNDOG_DEFAULT_FREQUENCY) / (1 - SUNDOG_DEFAULT_FREQUENCY))
}

/**
 * Natural low-to-mid solar elevation affinity for plate-crystal parhelia:
 * 0 below horizon (`sunY <= -0.01`), full 1 across ~4 to 25 degrees (`0.07..0.42`),
 * fading smoothly to 0 by ~46 degrees (`0.72`).
 */
export function sunDogElevationWeight(sunY: number): number {
  const y = finite(sunY, -1)
  return smooth(-0.01, 0.07, y) * (1 - smooth(0.42, 0.72, y))
}

/**
 * Minimum ice-crystal veil injected when the player or a scout explicitly forces Sun Dogs on
 * (`weather.sunDogFrequency` approaching 1), so worlds without snow or active volumetric cirrus
 * can still summon Sun Dogs on demand (airless worlds remain 0 via `air === 0`).
 */
export function sunDogForceFloor(frequency: number): number {
  return 0.75 * smooth(0.94, 1.0, clamp01(finite(frequency, 0)))
}

/**
 * Deterministic Sun Dog occurrence gate (0..1) at world day clock `days`, solar elevation `sunY`,
 * and live `frequency` (`weather.sunDogFrequency`).
 *
 * Active days open a smooth ice-crystal weather window strictly inside `[0.14, 0.86]` of the day
 * with Hermite fade-in and fade-out, guaranteeing zero step popping across day boundaries.
 */
export function sunDogOccurrence(
  look: number,
  seed: number,
  days: number,
  sunY: number,
  frequency: number,
): number {
  const freq = clamp01(finite(frequency, 0))
  if (freq <= 0) return 0
  const elev = sunDogElevationWeight(sunY)
  if (elev <= 0) return 0

  const forceBlend = smooth(0.94, 1.0, freq)
  const chance = sunDogDayChance(look, freq)

  let natural = 0
  if (chance > 0) {
    const d = finite(days, 0)
    const day = Math.floor(d)
    const u = d - day
    const salt = (Math.round(finite(seed, 0)) + Math.imul(Math.round(finite(look, 0)) + 17, 131)) | 0
    const key = day * 4
    const roll = auroraNoise(salt, key)
    const triggered = (1 - smooth(chance - 0.015, chance + 0.015, roll)) * smooth(0, 0.015, chance)
    if (triggered > 0) {
      const span = 0.30 + 0.30 * auroraNoise(salt, key + 1)
      const margin = 0.14
      const start = margin + (1 - 2 * margin - span) * auroraNoise(salt, key + 2)
      const phase = (u - start) / span
      if (phase > 0 && phase < 1) {
        const windowEnv = smooth(0, 0.22, phase) * (1 - smooth(0.78, 1, phase))
        const peak = 0.72 + 0.28 * auroraNoise(salt, key + 3)
        natural = triggered * windowEnv * peak
      }
    }
  }

  const gate = natural + (1 - natural) * forceBlend
  return gate * elev
}
