import { expect, it } from 'vitest'
import { bicubicElevation } from '../../src/world/terrain/bicubic'

it('preserves lattice heights and bounds interpolation across both periodic seams', () => {
  const resolution = 9
  const period = resolution - 1
  const heights = Float32Array.from({ length: resolution ** 2 }, (_, i) =>
    Math.sin(i % resolution % period) * Math.cos(Math.floor(i / resolution) % period))
  const at = (x: number, z: number) => bicubicElevation({ heights, resolution }, x, z)
  for (let z = 0; z < period; z++) {
    for (let x = 0; x < period; x++) {
      const i = z * resolution + x
      expect(at(x, z)).toBe(heights[i])
      const interior = at(x + 0.25, z + 0.75)
      expect(at(x + period + 0.25, z - period + 0.75)).toBe(interior)
      const corners = [heights[i], heights[i+1], heights[i+resolution], heights[i+resolution+1]]
      expect(interior).toBeGreaterThanOrEqual(Math.min(...corners))
      expect(interior).toBeLessThanOrEqual(Math.max(...corners))
    }
  }
})
