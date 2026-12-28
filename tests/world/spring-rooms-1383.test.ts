/**
 * The large caves stay out of the rock behind a spring where a cave was stamped once (#1383).
 *
 * The bug this catches: the large caves are placed in turn, each clear of those that stand. Once the stamped spring
 * caves were gone, the next one moved into the free room, and hills that saved worlds know sank by up to 190 m.
 */
import { expect, it } from 'vitest'
import { wrapDelta } from '../../shared/wrap'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { generateTerrain } from '../../src/world/terrain/generate'

it.each([['alpine', 373048], ['alpine', 3], ['alpine', 7], ['badlands', 5]] as const)('keeps the large caves of %s %i out of its springs\' rooms', (planet, seed) => {
  const data = generateTerrain(seed, settingsForRecipe(planetById(planet)!))
  const rooms = data.springRooms ?? [], caves = data.caverns ?? []
  expect(rooms.length, 'a spring with a room').toBeGreaterThan(0)
  expect(caves.length, 'large caves').toBeGreaterThan(0)
  for (const room of rooms) for (const cave of caves) {
    const apart = Math.hypot(wrapDelta(cave.centreX, room.centreX, data.size), wrapDelta(cave.centreZ, room.centreZ, data.size))
    expect(apart, `${cave.kind} at ${cave.centreX.toFixed(0)}, ${cave.centreZ.toFixed(0)}`).toBeGreaterThan(cave.clearRadius + room.clearRadius)
  }
}, 30_000)
