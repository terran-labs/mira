import { expect, it, vi } from 'vitest'

// The worker that makes a world loads nothing that draws. The check for an open landing read the planet's bend from a
// setting only the page registers, took it for 0 in the worker, and one seed made two worlds (#1119): Glacial 2024 had
// its base in one place for a player whose worker made the ground and 34 m away for one whose page did.
it('makes the same ground in the worker as on the page, and faces an arrival the same way on it', async () => {
  await import('../../src/core/clientDefaults')
  const { params } = await import('../../shared/params')
  const { settingsForRecipe } = await import('../../src/world/planetMap')
  const { planetById } = await import('../../src/world/planetRecipes')
  const { generateTerrain } = await import('../../src/world/terrain/generate')
  const asked = vi.spyOn(params, 'get')
  const make = (planet: string) => generateTerrain(2024, settingsForRecipe(planetById(planet)!))
  const worker = { ice: make('ice'), volcanic: make('volcanic') }
  make('alpine')
  expect([...new Set(asked.mock.calls.filter((_, i) => !asked.mock.results[i].value).map(([id]) => id))], 'settings the ground needs, not registered in the worker').toEqual([])
  asked.mockRestore()

  await import('../../src/world/terrain/ProceduralTerrain')
  // A player's own sliders, off their defaults: the ground may not follow them.
  for (const [id, value] of [['world.curve', 0], ['arrival.wallAngle', 3], ['world.lavaAltitude', 5]] as const) params.set(id, value)
  const { HeightSampler } = await import('../../src/world/terrain/sampler')
  const { materializationPointOf } = await import('../../src/world/terrain/spawn')
  for (const planet of ['ice', 'volcanic'] as const) {
    const page = make(planet), made = worker[planet]
    expect(page.spaceBases?.map(({ x, z }) => [x, z]), `${planet}: the base`).toEqual(made.spaceBases?.map(({ x, z }) => [x, z]))
    expect(page.heights.every((h, i) => h === made.heights[i]), `${planet}: every height the same`).toBe(true)
    expect(materializationPointOf(new HeightSampler(page)), `${planet}: where you arrive and the way you face`).toEqual(materializationPointOf(new HeightSampler(made)))
  }
}, 60_000)
