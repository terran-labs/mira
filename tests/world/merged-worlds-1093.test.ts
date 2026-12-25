/**
 * Merged worlds stay merged in everything a player reads (#1093).
 *
 * The bug it catches: Obsidian was merged into the Fire world (#690) and the Badlands into Mars
 * (#746), but the name tables still offered both as worlds of their own. A retired link's Enter
 * button, a saved world's row, a link preview, the biome card and public search all said
 * "Obsidian" or "Badlands", and a survey of the worlds counted them as two more planets.
 *
 * It reads the merge map and never a count, so merging or adding a world needs no edit here.
 */
import { describe, expect, it } from 'vitest'
import { RoomRegistry } from '../../server/registry'
import { foldPublicSearch } from '../../shared/publicSearch'
import {
  BIOME_CHOICE_NAMES, BIOME_NAMES, MERGED_WORLDS, RECIPE_IDS, WORLD_IDS, WORLD_NAMES,
  biomeName, cleanRecipeId, isMergedWorld, recipeIdForLook, worldIdOf, type MergedId,
} from '../../shared/recipes'
import { planetCardById } from '../../src/world/planetFacts'
import { PLANETS, lobbyOrbitPlanets, planetById } from '../../src/world/planetRecipes'

const merged = Object.keys(MERGED_WORLDS) as MergedId[]
const worldNames = new Set(WORLD_IDS.map(id => WORLD_NAMES[id]))
/** The words a merged world was once called: its id, which is also its old name in lower case. */
const names = (text: string) => text.toLowerCase().split(/[^a-z]+/)

describe('merged worlds (#1093)', () => {
  it('no player-facing name table offers a world that is merged away', () => {
    const tables: Record<string, readonly string[]> = {
      'BIOME_NAMES': BIOME_NAMES,
      'biomeName by look': RECIPE_IDS.map((_, look) => biomeName(look)!),
      'recipe labels': PLANETS.map(planet => planet.label),
      'biome card names': PLANETS.map(planet => planetCardById(planet.id)!.name),
      'lobby destinations': lobbyOrbitPlanets().map(planet => planet.label),
    }
    for (const [table, entries] of Object.entries(tables)) {
      for (const entry of entries) expect(worldNames, `${table} offers "${entry}"`).toContain(entry)
    }
    // A control that chooses between looks may name a merged look only as a region of its world.
    for (const [look, choice] of BIOME_CHOICE_NAMES.entries()) {
      expect(choice.startsWith(WORLD_NAMES[worldIdOf(RECIPE_IDS[look])]), `choice "${choice}"`).toBe(true)
    }
    for (const planet of lobbyOrbitPlanets()) expect(isMergedWorld(planet.id), planet.id).toBe(false)
  })

  it('a merged world reads as the world it joined, and its own text says whose region it is', () => {
    for (const id of merged) {
      const into = MERGED_WORLDS[id].into
      expect(isMergedWorld(into), `${id} merges into a world`).toBe(false)
      expect(planetById(id)!.label).toBe(planetById(into)!.label)
      const card = planetCardById(id)!
      expect(card.name).toBe(WORLD_NAMES[into])
      expect(card.history, `${id} lore names its world`).toContain(WORLD_NAMES[into])
    }
  })

  it('the old ids still open the ground they were made on', () => {
    for (const id of merged) {
      expect(cleanRecipeId(id)).toBe(id)
      const look = planetById(id)!.values['terrain.look']
      expect(recipeIdForLook(look)).toBe(id)
      expect(look).not.toBe(planetById(MERGED_WORLDS[id].into)!.values['terrain.look'])
    }
  })

  it('public search does not offer an empty merged world, by its old name or its new one', () => {
    const registry = new RoomRegistry()
    const queries = [...merged, ...WORLD_IDS.map(id => WORLD_NAMES[id])].map(foldPublicSearch)
    for (const query of queries) {
      for (const hit of registry.searchPublicWorlds(query, 1000, 16)) {
        expect(isMergedWorld(hit.room.recipeId), `"${query}" offers ${hit.room.room}`).toBe(false)
        expect(names(hit.label).some(word => isMergedWorld(word)), hit.label).toBe(false)
      }
    }
  })
})
