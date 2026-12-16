import { exactPublicBase } from './publicRooms'

const PUBLIC_RECIPE_RE = /^public-([a-z0-9]+)$/

/** The recipe of a public room's internal name, or null. */
export function publicRecipeOf(room: string | null | undefined): string | null {
  if (!room) return null
  const address = room.trim().toLowerCase()
  const m = PUBLIC_RECIPE_RE.exec(exactPublicBase(address) ?? address)
  return m ? m[1] : null
}

/** FNV-1a, 32 bits. */
function hash(text: string): number {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0 }
  return h >>> 0
}
/** The public world's terrain seed for `recipe`: within randomSeed's range (1 to 999998). */
export const canonicalSeed = (recipe: string): number => 1 + (hash(`mira.public.seed:${recipe}`) % 999998)
/** The public world's name seed for `recipe`: within randomNameSeed's range (1 to 999999998). */
export const canonicalNameSeed = (recipe: string): number => 1 + (hash(`mira.public.name:${recipe}`) % 999999998)
