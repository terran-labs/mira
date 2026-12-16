import type { RecipeId } from './recipes'

export const PUBLIC_PLANET_NAME_MAX_SLOT = 4096

// These syllable positions are part of public room identity. Keep their spelling and
// order intact so old invites still lead to the same named planet.
const OPEN = [
  'Vey', 'Mor', 'Tal', 'Ryn', 'Vel', 'Nor', 'Lun', 'Ser',
  'Val', 'Kor', 'Mer', 'Dyr', 'Sol', 'Zel', 'Tav', 'Lan',
  'Kes', 'Tir', 'Nyr', 'Vyr', 'Lor', 'Kel', 'Sar', 'Zor',
  'Dav', 'Mal', 'Zyn', 'Ter', 'Ril', 'Dal', 'Vos', 'Lyr',
] as const
const MIDDLE = [
  'ar', 'el', 'ir', 'or', 'un', 'av', 'en', 'iv',
  'ol', 'ur', 'al', 'er', 'in', 'ov', 'ul', 'as',
  'es', 'is', 'os', 'us', 'an', 'ev', 'il', 'on',
  'ad', 'ed', 'id', 'od', 'uv', 'az', 'ez', 'iz',
] as const

// Each recipe owns four unique endings. All preceding syllables have fixed widths.
const RECIPE_NAMES = {
  volcanic: { code: 'VO', phase: 0, ends: ['ath', 'eth', 'ox', 'an'] },
  desert: { code: 'DE', phase: 331, ends: ['az', 'esh', 'aun', 'ad'] },
  alpine: { code: 'AL', phase: 1057, ends: ['orn', 'and', 'est', 'ar'] },
  archipelago: { code: 'AC', phase: 1724, ends: ['ea', 'oa', 'une', 'ain'] },
  ice: { code: 'IC', phase: 2229, ends: ['isk', 'yr', 'ael', 'eis'] },
  obsidian: { code: 'OB', phase: 2693, ends: ['yx', 'ax', 'ix', 'usk'] },
  badlands: { code: 'BA', phase: 3119, ends: ['ask', 'ok', 'ark', 'ond'] },
  moon: { code: 'MO', phase: 3553, ends: ['ion', 'eus', 'ium', 'is'] },
  swamp: { code: 'SW', phase: 3811, ends: ['osh', 'uth', 'am', 'em'] },
  ares: { code: 'AR', phase: 4051, ends: ['or', 'oth', 'os', 'as'] },
} as const satisfies Record<RecipeId, { code: string; phase: number; ends: readonly [string, string, string, string] }>

const OBJECTIONABLE = /anal|anus|arse|ass|cunt|damn|dick|dildo|dyke|fag|fuck|nazi|piss|poop|porn|rape|scum|shit|slut|turd|twat/i

/** Display name and search code for an additional public planet. Room IDs still route joins. */
export function publicPlanetIdentity(recipeId: string, slot: number): { name: string; code: string } | null {
  if (!Number.isInteger(slot) || slot < 2 || slot > PUBLIC_PLANET_NAME_MAX_SLOT) return null
  if (!Object.hasOwn(RECIPE_NAMES, recipeId)) return null
  const recipe = RECIPE_NAMES[recipeId as RecipeId]

  // Odd stride permutes the 12-bit space, spreading adjacent room slots across the bank.
  const index = ((slot - 2) * 1759 + 733 + recipe.phase) & 4095
  const open = OPEN[index & 31]
  const middle = MIDDLE[(index >>> 5) & 31]
  const end = recipe.ends[index >>> 10]
  const candidate = open + middle + end

  // The forbidden matches only occur across syllable boundaries. The inserted vowels
  // break those matches and put alternate names in a separate length range.
  const name = OBJECTIONABLE.test(candidate) ? open + 'y' + middle + 'y' + end : candidate
  return { name, code: recipe.code + slot.toString(36).toUpperCase() }
}
