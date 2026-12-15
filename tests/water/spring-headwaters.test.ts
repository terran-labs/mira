import { afterEach, expect, it } from 'vitest'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drapedRivers, receivingWater } from '../../src/world/water/falls'

afterEach(() => applyPlanet('volcanic', 1))

it('keeps the spring outlet wet from the headwater through the cave mouth across Archipelago, Alpine, and Volcanic seeds (#569)', () => {
  const cases: readonly (readonly [string, number])[] = [
    ['archipelago', 8526],
    ['archipelago', 1],
    ['archipelago', 12],
    ['alpine', 373048],
    ['alpine', 1],
    ['volcanic', 1],
    ['volcanic', 7],
  ]
  let sawAlpineCave = false
  let sawVolcanicSource = false
  for (const [planet, seed] of cases) {
    applyPlanet(planet, seed)
    const data = generateTerrain(seed, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const rivers = drapedRivers(data.lava, ground, 0, true)
    const stillAt = receivingWater(data.lava, 0, true)
    for (const [i, river] of data.lava.rivers.entries()) {
      const first = river.points[0]
      const label = `${planet} ${seed}, river ${i}`
      expect(first.y, label).toBeCloseTo(stillAt(first.x, first.z), 1)
      const line = rivers[i]
      expect(line.length, label).toBeGreaterThan(2)
      const end = line[line.length - 1]
      const endTarget = river.tributary ? Math.max(stillAt(end.x, end.z), river.pool.surface) : stillAt(end.x, end.z)
      expect(end.y, label).toBeCloseTo(endTarget, 0)
      expect(end.y, label).toBeGreaterThan(ground.heightAt(end.x, end.z))
      for (let p = 1; p < river.points.length; p++) {
        expect(river.points[p].y, label).toBeLessThanOrEqual(river.points[p - 1].y + 1e-6)
      }
      if (river.overflow) continue

      expect(river.source, label).toBeDefined()
      const cave = data.caves?.find(c => c.poolX === first.x && c.poolZ === first.z)
      if (planet === 'alpine' && cave) sawAlpineCave = true
      if (planet === 'volcanic') sawVolcanicSource = true
      const mouth = cave ?? river.points[2]
      const dx = mouth.x - first.x, dz = mouth.z - first.z
      const steps = Math.ceil(Math.hypot(dx, dz))
      for (let step = 0; step <= steps; step++) {
        const x = first.x + dx * step / steps
        const z = first.z + dz * step / steps
        const bed = ground.heightAt(x, z)
        expect(lavaSurfaceAt(data.lava, x, z, 0, rivers, bed), label).toBeGreaterThan(bed)
      }
    }
  }
  expect(sawAlpineCave).toBe(true)
  expect(sawVolcanicSource).toBe(true)
})
