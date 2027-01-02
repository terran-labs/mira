import { expect, it } from 'vitest'
import { fireSoilGrid } from '../../src/world/terrain/fireSoil'
import type { TerrainData } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { permitsRoot } from '../../src/world/terrain/surface'

const row = 17
const key = (x: number, z: number) => z * row + x
function land() {
  const heights = new Float32Array(row * row).fill(20)
  const roadDist = new Float32Array(heights.length).fill(64)
  const fireSoil = new Uint8Array(heights.length).fill(255)
  const fireCountry = { faces: [] as number[] }
  const pools: { x: number; z: number; surface: number; radius: number; liquid: string }[] = []
  const data = { size: 64, resolution: row, cell: 4, settings: { kind: 0, look: 0, dry: 0, caves: true },
    caves: [] as { x: number; z: number; clearRadius: number }[],
    layout: { spawns: [] as { x: number; z: number }[] },
    lava: { pools, rivers: [] }, heights, roadDist, fireSoil, fireCountry }
  const terrain = data as unknown as TerrainData
  return { ...data, terrain, grid: () => fireSoilGrid(terrain) }
}

it('joins a small pocket across the seam but leaves a glass channel connected along triangle edges', () => {
  for (const reverse of [true, false]) {
    const { fireSoil, grid } = land()
    fireSoil[key(0, 8)] = fireSoil[key(15, 8)] = 0
    for (let i = 0; i < 4; i++) fireSoil[key(4 + i, 7 - i)] = 0
    const { corner } = grid()
    const order = [0, 1, 2, 3]
    for (const i of reverse ? order.reverse() : order) expect(corner(4 + i, 7 - i)).toBe(0)
    expect(corner(15, 8)).toBe(1)
    expect(corner(16, 8)).toBe(1)
    expect(corner(0, 8)).toBe(1)
  }
})

it('keeps exposed bank deposits on marked steep faces without covering wet ground or roads', () => {
  const { heights, roadDist, fireCountry, fireSoil, lava, terrain, grid } = land()
  for (let z = 0; z < row; z++) {
    heights[key(9, z)] += 16
    fireSoil[key(8, z)] = 170
  }
  fireCountry.faces.push(key(8, 6), key(8, 8), key(8, 10))
  roadDist[key(8, 10)] = 0
  lava.pools.push({ x: 0, z: 0, surface: 20, radius: 1, liquid: 'water' })
  const { corner } = grid()
  expect(corner(8, 6)).toBeCloseTo(170 / 255, 2)
  expect(permitsRoot(new HeightSampler(terrain), 0, -8)).toBe(false)
  expect(corner(8, 8)).toBe(0)
  expect(corner(8, 10)).toBe(0)
  expect(corner(8, 3)).toBe(0)
})

it('leaves isolated road, lava and low sea exclusions bare in solid soil', () => {
  const { heights, roadDist, lava, grid } = land()
  heights[key(4, 4)] = 0
  roadDist[key(12, 12)] = 0
  lava.pools.push({ x: 0, z: 0, surface: 25, radius: 1, liquid: 'lava' })
  const { corner } = grid()
  expect(corner(4, 4)).toBe(0)
  expect(corner(12, 12)).toBe(0)
  expect(corner(8, 8)).toBe(0)
})

it('keeps glass exposed at a welded cave and an arrival pad', () => {
  const { caves, layout, fireCountry, grid } = land()
  caves.push({ x: -16, z: 0, clearRadius: 1 })
  layout.spawns.push({ x: 16, z: 0 })
  fireCountry.faces.push(key(4, 8), key(12, 8))
  expect(grid().at(-16, 0)).toBe(0)
  expect(grid().at(16, 0)).toBe(0)
})
