/**
 * #926 with #542: a brush stroke rebuilds the ground through the same steps as entering a world. The bug this catches:
 * the stroke counts as an entry and asks again for photographs that came too late for the visit, and the ground
 * changes in front of whoever is building.
 */
import { expect, it, vi } from 'vitest'
import { ProceduralTerrain } from '../../src/world/terrain/ProceduralTerrain'

it('asks for the ground\'s photographs when a world is entered, never for a brush stroke', () => {
  const steps = (ProceduralTerrain.prototype as unknown as { rebuildSteps(token: number): Generator }).rebuildSteps
  const asked = (token: number, reshapeToken: number) => {
    const beginEntry = vi.fn()
    // Up to the first wait, for the worker's heights: by then the files have been asked for or never are.
    steps.call({ building: token, reshapeToken, seed: 7, prepared: new Map(), preparing: new Map(), prepare: async () => {}, beginEntry }, token).next()
    return beginEntry.mock.calls.length
  }
  expect(asked(3, -1), 'a world is entered').toBe(1)
  expect(asked(4, 4), 'a stroke').toBe(0)
})
