import { expect, it } from 'vitest'
import { FLORA, type Ground, type Plant } from '../../src/world/terrain/flora'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { MAX_COVER_ROWS, MAX_PLANT_HEIGHT, layerShapes, plantTop } from '../../src/world/terrain/groundcover'

// Even the most favourable seed roll must respect a wet root, a bare patch
// and both ends of a launch across the tile seam.
it('keeps low Fire cover on dry soil and out of launch paths', () => {
  const resolution = 65, cell = 4, size = (resolution - 1) * cell
  const heights = new Float32Array(resolution ** 2).fill(12)
  const fireSoil = new Uint8Array(heights.length).fill(255)
  const centre = 32 * resolution + 32
  heights[centre] = 10
  for (let z = -3; z <= 3; z++) fireSoil.fill(0, centre + z * resolution + 8, centre + z * resolution + 15)
  const corridor = { x: 116, z: 0, dirX: 1, dirZ: 0, width: 10, gap: 24, run: 36, end: 60, speed: 19 }
  const data = {
    resolution, cell, size, heights, fireSoil,
    settings: { kind: 0, look: 0, dry: 0, landlocked: 1 },
    lava: { pools: [{ x: 0, z: 0, radius: 20, surface: 11, liquid: 'water' }], rivers: [], lake: null },
    fireCountry: { corridors: [corridor], faces: [], caps: [], rises: [], sinks: [], basins: [], streams: [] },
  } as unknown as TerrainData
  const sampler = new HeightSampler(data)
  const layers = FLORA[0].layers(0, false, sampler)
  const floor = layers.filter(layer => layer.undergrowth)
  // Each mesh can occupy two runs of the merged draw. Count every
  // detail level, even those hidden by the current preset.
  const shapes = layers.filter(l => !l.motes).flatMap(layerShapes)
  const count = shapes.reduce((n, s) => n + 1 + Number(!!s.far) + Number(!!s.close), 0)
  expect(count * 2).toBeLessThanOrEqual(MAX_COVER_ROWS)
  expect(floor.length).toBeGreaterThan(0)
  for (const layer of floor) {
    const tops = layerShapes(layer).map(({ geometry, close, far }) =>
      Math.max(plantTop(geometry), close ? plantTop(close) : 0, far ? plantTop(far) : 0))
    const grow = (x: number) => {
      const plant = { scale: 0 } as Plant
      layer.grow({ x, z: 0, y: sampler.heightAt(x, 0) } as Ground, 0, plant)
      if (plant.scale > 0) expect(plant.scale * tops[plant.shape]).toBeLessThanOrEqual(MAX_PLANT_HEIGHT)
      return plant.scale
    }
    expect(grow(-40)).toBeGreaterThan(0)
    expect(grow(0)).toBe(0)
    expect(grow(44)).toBe(0)
    expect(grow(84)).toBe(0)
    expect(grow(-104)).toBe(0)
    expect(grow(-104 + size)).toBe(0)
  }
})
