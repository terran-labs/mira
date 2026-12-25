import { expect, it, vi } from 'vitest'

// The worker that makes a world loads nothing that draws. The check for an open landing read the planet's bend from a
// setting only the page registers, took it for 0 in the worker, and one seed made two worlds (#1119): Glacial 2024 had
// its base in one place for a player whose worker made the ground and 34 m away for one whose page did.
it('makes the same ground in the worker as on the page', async () => {
  await import('../../src/core/clientDefaults')
  const { params } = await import('../../shared/params')
  const { settingsForRecipe } = await import('../../src/world/planetMap')
  const { lobbyOrbitPlanets, planetById } = await import('../../src/world/planetRecipes')
  const { generateTerrain } = await import('../../src/world/terrain/generate')
  const asked = vi.spyOn(params, 'get')
  const make = () => generateTerrain(2024, settingsForRecipe(planetById('ice')!))
  const worker = make()
  for (const recipe of lobbyOrbitPlanets()) generateTerrain(7, settingsForRecipe(recipe))
  expect([...new Set(asked.mock.calls.filter((_, i) => !asked.mock.results[i].value).map(([id]) => id))], 'settings the ground needs, not registered in the worker').toEqual([])
  asked.mockRestore()

  await import('../../src/world/terrain/ProceduralTerrain')
  const page = make()
  expect(page.spaceBases?.map(({ x, z }) => [x, z])).toEqual(worker.spaceBases?.map(({ x, z }) => [x, z]))
  expect(page.heights.every((h, i) => h === worker.heights[i]), 'every height the same').toBe(true)
}, 30000)
