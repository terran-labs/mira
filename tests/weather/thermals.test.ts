import { expect, it } from 'vitest'
import type { Terrain } from '../../src/world/Terrain'
import { addThermalWind, buildThermals } from '../../src/world/weather/thermals'

it('keeps the same updraft on either side of the world seam', () => {
  const terrain = { size: 500, wrapSize: 500, heightAt: () => 0,
    vents: () => [{ x: 248, y: 0, z: 0, size: 3 }] } as unknown as Terrain
  const columns = buildThermals(terrain, 42)
  expect(buildThermals(terrain, 42)).toEqual(columns)
  function sample(x: number, y: number) {
    const out = { x: 0, y: 0, z: 0 }
    addThermalWind(columns, terrain.size, { x, y, z: 0 }, 1, out)
    return out
  }
  expect(sample(-249, 35)).toEqual(sample(251, 35))
  expect(sample(-249, 35).y).toBeGreaterThan(0)
  expect(sample(248, 0).y).toBe(0)
  expect(sample(248, columns[0]!.height).y).toBe(0)
})

// Issue 184: columns rooted on a deep sea bed drew their strands through the water, where
// they swept across a submerged camera as giant pale bands, and lifted vehicles under water.
it('starts a thermal at the liquid surface, never on a sunken bed', () => {
  const level = 0
  // A sea floor of steep ridges 40 to 80 m down, and one vent on it.
  const heightAt = (x: number, z: number) => -60 + 20 * Math.sin(x * 0.03) * Math.cos(z * 0.03)
  const terrain = { size: 2000, wrapSize: 2000, heightAt, liquidLevelAt: () => level,
    vents: () => [{ x: 10, y: heightAt(10, 10), z: 10, size: 4 }] } as unknown as Terrain
  const columns = buildThermals(terrain, 4)
  expect(columns.length).toBeGreaterThan(1)
  for (const c of columns) {
    expect(c.y).toBe(level)
    const below = { x: 0, y: 0, z: 0 }, above = { x: 0, y: 0, z: 0 }
    addThermalWind(columns, terrain.size, { x: c.x, y: level - 5, z: c.z }, 1, below)
    addThermalWind(columns, terrain.size, { x: c.x, y: level + c.height / 2, z: c.z }, 1, above)
    expect(below).toEqual({ x: 0, y: 0, z: 0 })
    expect(above.y).toBeGreaterThan(0)
  }
})

it('leaves a thermal over dry ground on the ground', () => {
  const terrain = { size: 500, wrapSize: 500, heightAt: () => 30, liquidLevelAt: () => 0,
    vents: () => [{ x: 0, y: 30, z: 0, size: 3 }] } as unknown as Terrain
  expect(buildThermals(terrain, 4)[0]!.y).toBe(30)
})
