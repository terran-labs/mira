/**
 * Stable recipe ids by terrain look. No renderer or global parameter imports. These are stored
 * ids, not the list of worlds: two of them are worlds merged into another. Read WORLD_IDS below
 * for the worlds.
 */
export const RECIPE_IDS = ['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp', 'ares'] as const
export type RecipeId = typeof RECIPE_IDS[number]
export function recipeIdForLook(look: unknown): RecipeId | null {
  return typeof look === 'number' && Number.isInteger(look) ? RECIPE_IDS[look] ?? null : null
}
export function cleanRecipeId(id: unknown): RecipeId | null {
  if (typeof id !== 'string') return null
  if (RECIPE_IDS.includes(id as RecipeId)) return id as RecipeId
  const lower = id.toLowerCase()
  // Kalraith merges Volfana (volcanic) and Karaith (obsidian) onto the unified volcanic world (#690).
  if (lower === 'kalraith') return 'volcanic'
  // Mars returned to the lobby as Rift (#1097); recipe id stays 'ares' so saves and links still open it.
  if (lower === 'mars' || lower === 'rift') return 'ares'
  return null
}
/**
 * Worlds that were merged into another world (#1093). Obsidian became the obsidian country of the
 * Fire world (#690) and the Badlands became a region of Mars (#746). Their ids and look numbers
 * above stay for good, so a saved world, a saved pose and a shared link made on either still open
 * the ground they were made on. What changed is what a player reads: a merged id carries the name
 * of the world it joined, and its own name survives only as a region of that world.
 * Merging another world is one line here. Every name table and the lobby follow from it.
 */
export const MERGED_WORLDS = {
  obsidian: { into: 'volcanic', region: 'obsidian country' },
  badlands: { into: 'ares', region: 'badlands' },
} as const satisfies Partial<Record<RecipeId, { into: RecipeId; region: string }>>
export type MergedId = keyof typeof MERGED_WORLDS
/** A recipe id that is a world in its own right. */
export type WorldId = Exclude<RecipeId, MergedId>
export const isMergedWorld = (id: string): id is MergedId => Object.hasOwn(MERGED_WORLDS, id)
/** The world a recipe id belongs to: itself, or the world it was merged into. */
export function worldIdOf(id: RecipeId): WorldId {
  return (isMergedWorld(id) ? MERGED_WORLDS[id].into : id) as WorldId
}
/**
 * The world a stored look belongs to, or null for a number that is no look. Ask this, never a
 * look number, when the question is "which world is this": `worldIdForLook(look) === 'ares'` is
 * true on Mars and on a world saved or linked as the old Badlands alike.
 */
export function worldIdForLook(look: unknown): WorldId | null {
  const id = recipeIdForLook(look)
  return id ? worldIdOf(id) : null
}
/**
 * The worlds. This is the list to read, count and loop over when the question is "which worlds
 * are there". RECIPE_IDS above is longer because it also keeps the ids of merged worlds alive.
 */
export const WORLD_IDS: readonly WorldId[] = RECIPE_IDS.filter((id): id is WorldId => !isMergedWorld(id))
/**
 * What players call each world. Owner's names: 'swamp', formerly "Methane swamp", is the Mire, a
 * warm wetland. 'ares' is Rift (formerly Mars, issue 449, #485, #1097): the cold barren rust
 * desert of a small, thin-aired world. Renaming here renames it everywhere; ids and stored numbers
 * never change.
 */
export const WORLD_NAMES: Readonly<Record<WorldId, string>> = {
  volcanic: 'Fire', desert: 'Desert', alpine: 'Alpine', archipelago: 'Tropic', ice: 'Glacial', moon: 'Moon', swamp: 'Mire', ares: 'Rift',
}
/**
 * The world's name for each biome (`terrain.look`), by its stored number. The one list for every
 * place a world is named: the lobby, cards, link previews, search, the About page. It is indexed
 * by the stored look, so its length and order never change. The looks of merged worlds (5 and 6)
 * read as the world they joined, so no entry names a world that is merged away.
 */
export const BIOME_NAMES: readonly string[] = RECIPE_IDS.map(id => WORLD_NAMES[worldIdOf(id)])
/**
 * One distinct name per look, for a control that chooses between looks (the Biome buttons, the
 * lab). A merged look reads as a region of its world: "Fire obsidian country", "Mars badlands".
 */
export const BIOME_CHOICE_NAMES: readonly string[] = RECIPE_IDS.map(id =>
  isMergedWorld(id) ? `${WORLD_NAMES[worldIdOf(id)]} ${MERGED_WORLDS[id].region}` : WORLD_NAMES[id as WorldId])
export function biomeName(look: unknown): string | null {
  return typeof look === 'number' && Number.isInteger(look) ? BIOME_NAMES[look] ?? null : null
}
