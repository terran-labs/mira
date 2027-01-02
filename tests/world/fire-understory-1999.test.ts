import { expect, it } from 'vitest'
import { fireRoot, LAYER_SEED_STEP } from '../../src/world/terrain/fireFlora/drifts'
import { phash2 } from '../../src/world/terrain/noise'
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

it('keeps the same Fire roots across the seam and never puts a different plant in a crown centre', () => {
  const data = {
    size: 2048, fireCountry: { corridors: [] }, resolution: 513, cell: 4,
    heights: new Float32Array(513 * 513), fireSoil: new Uint8Array(513 * 513), settings: { kind: 0, look: 0 },
  } as unknown as TerrainData
  const layers = FLORA[0].layers(0, false, new HeightSampler(data)).filter(l => l.fireFloor)
  const radii = layers.map(layer => layerShapes(layer).map(({ geometry, close, far }) => {
    let radius = 0
    for (const form of [geometry, close, far]) {
      if (!form) continue
      const p = form.getAttribute('position')
      for (let i = 0; i < p.count; i++) radius = Math.max(radius, Math.hypot(p.getX(i), p.getZ(i)))
    }
    return radius
  }))
  const roots = (x: number, z: number, amount: number) => {
    const result: { x: number; z: number; species: number; radius: number }[] = []
    const kind = (_x: number, _z: number, h: number) => h % 5
    for (const small of [false, true]) {
      const n = small ? 5 : 1, seed = small ? 51 + LAYER_SEED_STEP : 51
      for (let u = 0; u < n; u++) for (let v = 0; v < n; v++) {
        const cx = x * n + u, cz = z * n + v
        const cells = data.size / 4 * n, h = phash2(cx, cz, seed, cells)
        const root = {} as Ground
        if (!fireRoot(cx, cz, seed, cells, h, amount, small, 1, kind, root)) continue
        const shape = root.fireShape!, species = small ? [0, 4, 3][shape] : shape
        result.push({ x: root.x, z: root.z, species, radius: radii[Number(small)][shape] * root.fireScale! })
      }
    }
    return result
  }
  const group = roots(-1, 0, 1)
  expect(group.length).toBeGreaterThan(0)
  const image = roots(511, -512, 1)
  expect(image.length).toBe(group.length)
  for (const [i, r] of image.entries()) {
    expect(r.x).toBeCloseTo(group[i].x + data.size, 8)
    expect(r.z).toBeCloseTo(group[i].z - data.size, 8)
    expect(r.species).toBe(group[i].species)
    expect(r.radius).toBe(group[i].radius)
  }
  const all = []
  for (let x = -4; x < 4; x++) for (let z = -4; z < 4; z++) {
    const full = roots(x, z, 1)
    expect(full).toEqual(expect.arrayContaining(roots(x, z, .19)))
    all.push(...full)
  }
  let closest = Infinity
  for (const [i, a] of all.entries()) for (let j = 0; j < i; j++) {
    const b = all[j]
    if (a.species === b.species) continue
    closest = Math.min(closest, Math.hypot(a.x - b.x, a.z - b.z) / (a.radius + b.radius))
  }
  expect(Number.isFinite(closest)).toBe(true)
  expect(closest).toBeGreaterThanOrEqual(.6)
})
