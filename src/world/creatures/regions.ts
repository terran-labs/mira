/**
 * Where the cast's region-bound families may live (#1093), asked in one place.
 *
 * Obsidian and the Badlands are no longer worlds of their own: Obsidian is the obsidian country
 * of the Fire world, and the Badlands are a region of Mars. A world saved or linked with either
 * old look still opens as it did. A family that belongs to a region asks here, never a look
 * number, so the day the world list moves a region, one edit here moves its animals with it.
 *
 * Each body mirrors a helper of the merged-worlds change (fix/1093-merged-worlds):
 * `obsidianCountry(look, x, z, size)` in terrain/regionalGeology.ts and `worldIdForLook(look)` in
 * shared/recipes.ts. When that change is in, each body becomes the one call it names.
 */
import { RECIPE_IDS } from '../../../shared/recipes'
import { kalraithObsidianZone } from '../terrain/regionalGeology'

const FIRE = RECIPE_IDS.indexOf('volcanic')
const OBSIDIAN = RECIPE_IDS.indexOf('obsidian')
const MARS = RECIPE_IDS.indexOf('ares')
const BADLANDS = RECIPE_IDS.indexOf('badlands')

const lookOf = (look: number): number => Math.round(look)

/**
 * How much of obsidian country a place is, 0 to 1: everywhere on a world with the old Obsidian
 * look, the black glass veins and plateaus on Fire, nowhere else. `obsidianCountry`.
 */
export function obsidianCountryAt(look: number, x: number, z: number, size: number): number {
  const l = lookOf(look)
  if (l === OBSIDIAN) return 1
  return l === FIRE ? kalraithObsidianZone(x, z, size) : 0
}

/**
 * Black glass underfoot: the share of obsidian country above which the ground is glass. The
 * wheels call the same ground glass (terrain/surface.ts), so an animal of the glass and a tyre
 * agree on where the glass begins.
 */
export const GLASS_GROUND = .55

/** True where every place is obsidian country: a world saved or linked as the old Obsidian. */
export function allObsidianCountry(look: number): boolean {
  return lookOf(look) === OBSIDIAN
}

/** Fire, or a world saved or linked as the old Obsidian: `worldIdForLook(look) === 'volcanic'`. */
export function isFireWorld(look: number): boolean {
  const l = lookOf(look)
  return l === FIRE || l === OBSIDIAN
}

/** Mars, or a world saved or linked as the old Badlands: `worldIdForLook(look) === 'ares'`. */
export function isMarsWorld(look: number): boolean {
  const l = lookOf(look)
  return l === MARS || l === BADLANDS
}

/** The Mars world's own ground, not a world saved or linked as the old Badlands. */
export function isMarsGround(look: number): boolean {
  return lookOf(look) === MARS
}

/** True on a world saved or linked as the old Badlands: `badlandsCountry(look) === 1`. */
export function isOldBadlands(look: number): boolean {
  return lookOf(look) === BADLANDS
}
