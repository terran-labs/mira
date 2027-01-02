/**
 * Collision-free daily public planet seeds and names across all biomes and overflow slots (#2063, #2065).
 *
 * Keeps full compatibility with `dailyPublicPlanet(recipe, nowMs, slot)`: on days with no collision
 * (99.8%+ of UTC days), every primary biome gets the exact base `(seed, nameSeed)`. When two biomes
 * on the same UTC day would share a generated name or core word, or when an overflow slot (`#2`, `#3`,
 * ...) would repeat an earlier slot's seed, name, or core word, this module deterministically steps
 * the colliding seed so every visible lobby planet and every successive overflow world has a distinct,
 * readable generated planet name.
 */
import { worldName, worldNameCore } from '../src/world/worldName'
import { WORLD_IDS } from './recipes'
import { dailyHash, dailyPublicPlanet, utcDayKey } from './publicWorldIdentity'

const OVERFLOW_COLLISION_WINDOW = 32
const MAX_STEP_ATTEMPTS = 64

function stepNameSeed(recipe: string, dayKey: string, slot: number, attempt: number): number {
  const tag = slot > 1 ? `${recipe}:${dayKey}#${slot}:alt${attempt}` : `${recipe}:${dayKey}:alt${attempt}`
  return 1 + (dailyHash(`mira.public.daily.name:${tag}`) % 999999998)
}

function stepTerrainSeed(recipe: string, dayKey: string, slot: number, attempt: number): number {
  return 1 + (dailyHash(`mira.public.daily.seed:${recipe}:${dayKey}#${slot}:alt${attempt}`) % 999998)
}

interface PrimaryDayCache {
  dayKey: string
  byRecipe: Map<string, { seed: number; nameSeed: number; name: string; core: string }>
  usedNames: Set<string>
  usedCores: Set<string>
}

let primaryCache: PrimaryDayCache | null = null

function resolvePrimaryDay(nowMs: number): PrimaryDayCache {
  const dayKey = utcDayKey(nowMs)
  if (primaryCache?.dayKey === dayKey) return primaryCache
  const byRecipe = new Map<string, { seed: number; nameSeed: number; name: string; core: string }>()
  const usedNames = new Set<string>()
  const usedCores = new Set<string>()
  for (const recipe of WORLD_IDS) {
    const base = dailyPublicPlanet(recipe, nowMs, 1)
    let nameSeed = base.nameSeed
    let name = worldName(nameSeed, base.seed)
    let core = worldNameCore(name)
    for (let attempt = 1; attempt <= MAX_STEP_ATTEMPTS && (usedNames.has(name) || usedCores.has(core)); attempt++) {
      nameSeed = stepNameSeed(recipe, dayKey, 1, attempt)
      name = worldName(nameSeed, base.seed)
      core = worldNameCore(name)
    }
    usedNames.add(name)
    usedCores.add(core)
    byRecipe.set(recipe, { seed: base.seed, nameSeed, name, core })
  }
  primaryCache = { dayKey, byRecipe, usedNames, usedCores }
  return primaryCache
}

/**
 * Deterministic 24-hour UTC planet identity for `recipe` and overflow `slot` (`1` = primary public
 * world, `2..1024` = successive overflow worlds as the biome fills up).
 *
 * Guarantees:
 * - Zero duplicate full names or core words across the 8 primary lobby biomes on any UTC day.
 * - Zero duplicate seeds, full names, or core words between slot 1 and successive overflow slots
 *   `#2..#32` (and between consecutive overflow slots within a 32-slot window) on any UTC day.
 */
export function dailyPublicPlanetFor(recipe: string, nowMs = Date.now(), slot = 1): { seed: number; nameSeed: number } {
  const id = recipe.trim().toLowerCase()
  const day = resolvePrimaryDay(nowMs)
  const primary = day.byRecipe.get(id)
  if (!Number.isInteger(slot) || slot <= 1) {
    if (primary) return { seed: primary.seed, nameSeed: primary.nameSeed }
    // Merged/legacy recipe: stay distinct from the 8 active lobby biomes on this UTC day.
    const base = dailyPublicPlanet(id, nowMs, 1)
    let nameSeed = base.nameSeed
    let name = worldName(nameSeed, base.seed)
    let core = worldNameCore(name)
    for (let attempt = 1; attempt <= MAX_STEP_ATTEMPTS && (day.usedNames.has(name) || day.usedCores.has(core)); attempt++) {
      nameSeed = stepNameSeed(id, day.dayKey, 1, attempt)
      name = worldName(nameSeed, base.seed)
      core = worldNameCore(name)
    }
    return { seed: base.seed, nameSeed }
  }

  const usedSeeds = new Set<number>()
  const usedNames = new Set<string>()
  const usedCores = new Set<string>()
  const slot1 = primary ?? {
    ...dailyPublicPlanetFor(id, nowMs, 1),
    name: '',
    core: '',
  }
  const slot1Name = slot1.name || worldName(slot1.nameSeed, slot1.seed)
  usedSeeds.add(slot1.seed)
  usedNames.add(slot1Name)
  usedCores.add(slot1.core || worldNameCore(slot1Name))

  // Resolve prior slots in a bounded sliding window so every scrollable list of overflow rooms stays distinct.
  const firstSlot = Math.max(2, slot - OVERFLOW_COLLISION_WINDOW + 1)
  let current = dailyPublicPlanet(id, nowMs, slot)
  for (let s = firstSlot; s <= slot; s++) {
    const base = s === slot ? current : dailyPublicPlanet(id, nowMs, s)
    let seed = base.seed
    for (let attempt = 1; attempt <= MAX_STEP_ATTEMPTS && usedSeeds.has(seed); attempt++) {
      seed = stepTerrainSeed(id, day.dayKey, s, attempt)
    }
    let nameSeed = base.nameSeed
    let name = worldName(nameSeed, seed)
    let core = worldNameCore(name)
    for (let attempt = 1; attempt <= MAX_STEP_ATTEMPTS && (usedNames.has(name) || usedCores.has(core)); attempt++) {
      nameSeed = stepNameSeed(id, day.dayKey, s, attempt)
      name = worldName(nameSeed, seed)
      core = worldNameCore(name)
    }
    usedSeeds.add(seed)
    usedNames.add(name)
    usedCores.add(core)
    if (s === slot) current = { seed, nameSeed }
  }
  return current
}

/** Convenience: today's generated planet name for `recipe` and `slot` (default primary slot 1). */
export function dailyPublicPlanetName(recipe: string, nowMs = Date.now(), slot = 1): string {
  const { seed, nameSeed } = dailyPublicPlanetFor(recipe, nowMs, slot)
  return worldName(nameSeed, seed)
}
