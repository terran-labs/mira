import { expect, it } from 'vitest'
import { PLANETS } from '../../src/world/planets'
import { settingsForRecipe } from '../../src/world/planetMap'
import { generateTerrain } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'

it.each(PLANETS.filter(p => p.id === 'volcanic' || p.id === 'obsidian'))(
  '$label has an unbroken downhill lava channel from its lake into the sea',
  recipe => {
    const data = generateTerrain(4821, { ...settingsForRecipe(recipe), massifStyle: 1 })
    const sampler = new HeightSampler(data)
    const lake = data.lava.lake!
    const outlets = data.lava.rivers.filter(r => r.overflow)
    expect(outlets).toHaveLength(1)
    const river = outlets[0]
    const inlet = river.points[0], mouth = river.points[river.points.length - 1]
    expect(Math.hypot(inlet.x - lake.x, inlet.z - lake.z)).toBeLessThan(lake.radius)
    expect(inlet.y).toBeCloseTo(lake.surface)
    // Under waterwaysV2 (#569), ocean mouths extend ~20 m below sea level for clean coastal clipping.
    if (data.settings.waterwaysV2) expect(mouth.y).toBeLessThanOrEqual(0.05)
    else expect(mouth.y).toBeCloseTo(0)
    expect(sampler.heightAt(mouth.x, mouth.z)).toBeLessThan(0)
    for (let i = 1; i < river.points.length; i++) {
      const a = river.points[i - 1], b = river.points[i]
      expect(b.y).toBeLessThanOrEqual(a.y)
      for (const road of data.roads) {
        const clearance = distanceToPolyline(road.points, road.closed, b.x, b.z)
        expect(clearance).toBeGreaterThan(ROAD_FLAT_HALF + river.width / 2)
      }
      // Sample between planning points too. A ridge left above the surface
      // breaks the flowing ribbon even when the planned heights are downhill.
      for (const t of [0, 0.5, 1]) {
        const x = a.x + (b.x - a.x) * t, z = a.z + (b.z - a.z) * t
        expect(sampler.heightAt(x, z)).toBeLessThan(a.y + (b.y - a.y) * t)
      }
    }
  },
)
