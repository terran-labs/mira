import { expect, it } from 'vitest'
import { choicesOf, leaveLook, leftLookOf, lookOffered } from '../../src/ui/inspector/Inspector'
import { terrainLook } from '../../src/world/terrain/settings'
import { PLANETS } from '../../src/world/planets'
import { BIOME_CHOICE_NAMES, BIOME_NAMES, RECIPE_IDS, isMergedWorld } from '../../shared/recipes'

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

// Bug caught: the Biome row offered "Obsidian" and "Badlands" on every world, so any host could
// turn a new world into one that was merged away (#1093, and the owner's answer on #1097 rests on it).
it('offers a merged world\'s look only to a world that already has it', () => {
  const choices = choicesOf(terrainLook.def)!
  expect(choices.offered).toBe(lookOffered)
  for (const [current, currentId] of RECIPE_IDS.entries()) {
    for (const [look, id] of RECIPE_IDS.entries()) {
      // A world always shows its own look, and every world is offered on every world.
      expect(lookOffered(look, current), `${id} on ${currentId}`).toBe(!isMergedWorld(id) || look === current)
    }
  }
})

// Bug caught: a host of an old world who tried another biome lost the button for its own look, and
// the reset beside it goes to Fire, so there was no way back.
it('keeps the way back to an old world\'s own look, on that world only', () => {
  const here = { seed: 42, nameSeed: 77 }
  for (const [old, id] of RECIPE_IDS.entries()) {
    let left = leaveLook({ look: old, ...here }, null)
    // Trying a second biome does not forget the first one left.
    left = leaveLook({ look: RECIPE_IDS.indexOf('desert'), ...here }, left)
    const offered = (open: typeof here) => lookOffered(old, RECIPE_IDS.indexOf('volcanic'), leftLookOf(left, open))
    expect(offered(here), id).toBe(true)
    expect(offered({ ...here, seed: 43 }), `${id} on another seed`).toBe(!isMergedWorld(id))
    expect(offered({ ...here, nameSeed: 78 }), `${id} on another world of the same seed`).toBe(!isMergedWorld(id))
  }
})
