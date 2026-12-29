import type { RecipeId } from './recipes'
import { createdPublicRoom, exactPublicBase, publicSlot } from './publicRooms'
import { canonicalNameSeed } from './publicWorldIdentity'

export const PUBLIC_PLANET_NAME_MAX_SLOT = 4096

// Bank order and recipe phases determine published names. Keep them stable once shipped.
const FIRST_ONSET = 'BDFGHKLMNPRSTVWZ'
const FIRST_VOWEL = 'aeio'
const FIRST_CODA = 'nr'
const RESERVED_CODA = 'lm'
const SECOND_ONSET = 'bdfkstvz'
const SECOND_VOWEL = 'aeou'

// All names have two closed syllables. Each recipe owns a distinct final sound.
const RECIPE_NAMES = {
  volcanic: { code: 'VO', phase: 0, coda: 'k' },
  desert: { code: 'DE', phase: 331, coda: 's' },
  alpine: { code: 'AL', phase: 1057, coda: 'r' },
  archipelago: { code: 'AC', phase: 1724, coda: 'n' },
  ice: { code: 'IC', phase: 2229, coda: 'l' },
  obsidian: { code: 'OB', phase: 2693, coda: 't' },
  badlands: { code: 'BA', phase: 3119, coda: 'd' },
  moon: { code: 'MO', phase: 3553, coda: 'm' },
  swamp: { code: 'SW', phase: 3811, coda: 'th' },
  ares: { code: 'AR', phase: 4051, coda: 'z' },
} as const satisfies Record<RecipeId, { code: string; phase: number; coda: string }>

const OBJECTIONABLE = /anal|anus|arse|ass|barf|cunt|damn|dick|dildo|dorsal|dyke|fag|fuck|nazi|piss|poop|porn|rape|scum|sex|shit|slut|turd|twat/i

/** Display name and search code for an additional public planet. Room IDs still route joins. */
export function publicPlanetIdentity(recipeId: string, slot: number): { name: string; code: string } | null {
  if (!Number.isInteger(slot) || slot < 2 || slot > PUBLIC_PLANET_NAME_MAX_SLOT) return null
  if (!Object.hasOwn(RECIPE_NAMES, recipeId)) return null
  const recipe = RECIPE_NAMES[recipeId as RecipeId]

  // The odd stride permutes all 4,096 combinations of the two syllables.
  const index = ((slot - 2) * 1759 + 733 + recipe.phase) & 4095
  const start = FIRST_ONSET[index & 15] + FIRST_VOWEL[(index >>> 4) & 3]
  const codaIndex = (index >>> 6) & 1
  const second = SECOND_ONSET[(index >>> 7) & 7] + SECOND_VOWEL[index >>> 10] + recipe.coda
  const candidate = start + FIRST_CODA[codaIndex] + second

  // Each candidate has a unique alternate with a reserved first-syllable coda.
  // Both banks use the same syllable shape and the complete output is audited in tests.
  const name = OBJECTIONABLE.test(candidate) ? start + RESERVED_CODA[codaIndex] + second : candidate
  return { name, code: recipe.code + slot.toString(36).toUpperCase() }
}

/**
 * The own name of the extra public planet `room` is (#747), while the world in it is still that planet:
 * extra planets share the first one's seeds, so its name setting alone would call them all by the first
 * one's name (#1447). Null for the first planet and for every other kind of room.
 */
export function extraPlanetName(room: string | null | undefined, recipeId: string, nameSeed: number): string | null {
  const base = room && !createdPublicRoom(room) ? exactPublicBase(room) : null
  if (!base || base !== `public-${recipeId}` || nameSeed !== canonicalNameSeed(recipeId)) return null
  const slot = publicSlot(room!.slice(base.length + 1))
  return slot ? publicPlanetIdentity(recipeId, slot)?.name ?? null : null
}
