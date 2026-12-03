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
