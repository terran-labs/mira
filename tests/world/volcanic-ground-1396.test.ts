import { expect, it } from 'vitest'
import { FIRE_HISTORY_COLORS } from '../../src/world/terrain/fireHistoryShading'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { permitsRoot } from '../../src/world/terrain/surface'
import { paletteFor } from '../../src/world/terrain/palettes'
import { KALRAITH_OBSIDIAN_COLORS, RIFT, ROOT_SOIL, volcanicSoilShare } from '../../src/world/terrain/regionalGeology'

it('keeps ash, glass, mineral seams and optional eruption deposits out of the purple sector', () => {
  const colors: number[] = Object.values(FIRE_HISTORY_COLORS)
  for (const look of [0, 5]) {
    const p = paletteFor(look)
    colors.push(p.groundDark, p.groundLight, p.rockDark, p.rockLight, p.darkRockA, p.darkRockB, p.shore, p.accent, p.seam)
  }
  const glass = KALRAITH_OBSIDIAN_COLORS
  colors.push(glass.groundDark, glass.groundLight, glass.rockDark, glass.rockLight, glass.facetEdge, glass.facetDeep)
  for (const c of colors) expect((c >> 8) & 255, c.toString(16)).toBeGreaterThanOrEqual(Math.min(c >> 16, c & 255))
})

it('keeps roots out of a shaded cliff foot even on a flat collision triangle', () => {
  const heights = new Float32Array(25).fill(10)
  // The triangle to the right of the origin is level. The column immediately
  // behind it rises steeply enough to turn the interpolated ground to glass.
  heights[11] = heights[16] = 24
  const data = { settings: { look: 0 }, cell: 1, size: 4, resolution: 5, heights, volcanic: new Float32Array(25) }
  const sampler = new HeightSampler(data as TerrainData)
  expect(sampler.normalAt(0.05, 0.05, { x: 0, y: 0, z: 0 }).y).toBe(1)
  expect(permitsRoot(sampler, 0.05, 0.05)).toBe(false)
  expect(permitsRoot(sampler, 4.05, 0.05)).toBe(false)
})

it('heats from red to amber without a pink midpoint', () => {
  // The shader only mixes these colours and multiplies by positive light levels.
  // Channel ordering survives both operations, including the rim and pulse.
  let last = 0
  for (const c of [RIFT.ember, RIFT.molten, RIFT.core]) {
    const red = c >> 16, green = (c >> 8) & 255, blue = c & 255
    expect(red).toBeGreaterThan(green)
    expect(green).toBeGreaterThan(blue)
    expect(green / red).toBeGreaterThan(last)
    last = green / red
  }
})

it('retains ash in low sheltered pockets but exposes ridges, high benches, flow tongues and scorched banks', () => {
  expect(volcanicSoilShare(10, 1, 0, 1)).toBe(1)
  expect(volcanicSoilShare(25, 1, 0, 0)).toBe(1)
  expect(volcanicSoilShare(25, 1, 0, 1)).toBe(0)
  expect(volcanicSoilShare(10, 0.7, 0, 0)).toBe(0)
  expect(volcanicSoilShare(80, 1, 0, 0)).toBe(0)
  expect(volcanicSoilShare(10, 1, 1, 0)).toBe(0)
  const talus = volcanicSoilShare(25, 0.95, 0, 0)
  expect(talus).toBeGreaterThan(0)
  expect(talus).toBeLessThan(ROOT_SOIL)
})
