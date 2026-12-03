import { afterEach, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { addThermalWind, buildThermals } from '../../src/world/weather/thermals'
import { sharedTerrain } from '../world/sharedTerrain'

afterEach(() => { applyPlanet('volcanic', 1) })

it.each(['badlands', 'archipelago'] as const)('puts a rideable updraft over a filled spring on %s', planet => {
  applyPlanet(planet, 1)
  const data = sharedTerrain(1, currentTerrainSettings())
  const sampler = new HeightSampler(data)
  const terrain = { data, size: data.size, wrapSize: data.size, heightAt: (x: number, z: number) => sampler.heightAt(x, z) }
  const columns = buildThermals(terrain as Parameters<typeof buildThermals>[0] & typeof terrain, 1)
  const springs = columns.filter(c => c.hotSpring)
  expect(springs.length).toBeGreaterThan(0)
  for (const spring of springs) {
    expect(spring.y).toBeGreaterThan(sampler.heightAt(spring.x, spring.z))
    const wind = { x: 0, y: 0, z: 0 }
    addThermalWind(columns, data.size, { ...spring, y: spring.y + 15 }, 1, wind)
    expect(wind.y).toBeGreaterThan(0)
  }
})
