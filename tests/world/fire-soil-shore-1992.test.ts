import { expect, it } from 'vitest'
import { fireSoilGrid } from '../../src/world/terrain/fireSoil'
import type { TerrainData } from '../../src/world/terrain/generate'
import type { LavaPool } from '../../src/world/terrain/lava'

type Basin = LavaPool & { liquid?: 'water' | 'lava' }
const lake: Basin = { x: 0, z: 0, radius: 16, surface: -4, liquid: 'water' }

// Flat, fertile land below the old sea, with a shallow inlet across the middle.
function shore(pools: Basin[], landlocked = true, bytes?: number) {
  const row = 17, heights = new Float32Array(row * row).fill(-3)
  heights[8 * row + 8] = -5
  heights[8 * row + 9] = -4
  heights[8 * row + 10] = -3.8
  const data = {
    size: 64, cell: 4, resolution: row, heights,
    fireSoil: bytes === undefined ? new Float32Array(heights.length).fill(1) : new Uint8Array(heights.length).fill(bytes),
    settings: { kind: 0, look: 0, dry: 0, landlocked: Number(landlocked) },
    lava: { pools, rivers: [], lake: null },
  } as unknown as TerrainData
  return fireSoilGrid(data)
}

it('preserves pale soil margins and submerged rock when the deposit travels as bytes', () => {
  const field = shore([lake], true, 102)
  expect(field.at(0, 0)).toBe(0)
  expect(field.at(20, 0)).toBeCloseTo(102 / 255, 2)
  expect(field.corner(16, 8)).toBe(field.corner(0, 8))
  expect(shore([lake], true, 255).at(8, 0)).toBe(shore([lake]).at(8, 0))
})

it('keeps dry land inside the lake bounds and leaves the wet inlet bare', () => {
  const { at } = shore([lake])
  expect(at(0, 0)).toBe(0)
  expect(at(4, 0)).toBe(0)
  expect(at(8, 0)).toBeGreaterThan(0)
  expect(at(8, 0)).toBeLessThan(at(12, 0))
  expect(at(12, 0)).toBe(at(20, 0))
  expect(at(20, 0)).toBe(1)
  expect(shore([lake], false).at(20, 0)).toBe(0)
})

it('uses the highest water surface across the tile seam in either order', () => {
  const high = { ...lake, x: 28, surface: -2 }
  const low = { ...lake, x: -28 }
  for (const pools of [[high, low], [low, high]]) {
    const { at, corner } = shore(pools)
    expect(at(-28, 0)).toBe(0)
    expect(corner(0, 8)).toBe(0)
    expect(corner(16, 8)).toBe(0)
    expect(at(-20, 0)).toBe(1)
  }
})

it('keeps the hot bank setback even where a freshwater disc overlaps it', () => {
  for (const liquid of ['lava', undefined] as const) {
    const hot = { ...lake, liquid, radius: 10 }
    for (const pools of [[lake, hot], [hot, lake]]) {
      const { at } = shore(pools)
      expect(at(8, 0)).toBe(0)
      expect(at(12, 0)).toBe(0)
      expect(at(16, 0)).toBe(1)
    }
  }
})
