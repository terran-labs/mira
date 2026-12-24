import { expect, it } from 'vitest'
import { choicesOf } from '../../src/ui/inspector/Inspector'
import { terrainLook } from '../../src/world/terrain/settings'
import { PLANETS } from '../../src/world/planets'
import { BIOME_CHOICE_NAMES, BIOME_NAMES, RECIPE_IDS } from '../../shared/recipes'

// Bug caught: renaming "look" to "biome" must not change what is stored, or saved worlds,
// links and older clients would load the wrong planet.
it('shows the biome as named choices while keeping its id and stored numbers', () => {
  expect(terrainLook.def.id).toBe('terrain.look')
  const choices = choicesOf(terrainLook.def)
  expect(choices?.name).toBe('Biome')
  expect(choices?.options.map(o => o.value)).toEqual([...RECIPE_IDS.keys()])
  // One distinct name per biome, taken from the shared list: a merged world's look is a region (#1093).
  expect(choices?.options.map(o => o.label)).toEqual([...BIOME_CHOICE_NAMES])
  expect(new Set(BIOME_CHOICE_NAMES).size).toBe(RECIPE_IDS.length)
  expect(BIOME_NAMES.length).toBe(RECIPE_IDS.length)
  // Each recipe still names its biome by the same number, in recipe order.
  expect(PLANETS.map(p => p.values['terrain.look'])).toEqual([...RECIPE_IDS.keys()])
  // The stored numbers of the first nine never move: a saved room or a link still loads its own planet.
  expect(RECIPE_IDS.slice(0, 9)).toEqual(['volcanic', 'desert', 'alpine', 'archipelago', 'ice', 'obsidian', 'badlands', 'moon', 'swamp'])
  expect(terrainLook.def.label).not.toMatch(/look/i)
})
