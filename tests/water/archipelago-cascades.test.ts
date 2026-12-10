import { afterEach, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { applyPlanet } from '../../src/world/planets'
import { buildFernGeometry, fernSites } from '../../src/world/terrain/ArchipelagoFerns'
import { generateTerrain } from '../../src/world/terrain/generate'
import { lavaSurfaceAt } from '../../src/world/terrain/lava'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { drapedRivers, receivingWater } from '../../src/world/water/falls'

afterEach(() => applyPlanet('volcanic', 1))

it('feeds pools along the cascade without ending the river at its first shelf', () => {
  for (const seed of [1, 12, 8526]) {
    applyPlanet('archipelago', seed)
    params.set('terrain.archipelagoCascades', 1)
    const data = generateTerrain(seed, currentTerrainSettings())
    const ground = new HeightSampler(data)
    const shelves = data.lava.pools.filter(p => p.cascadeShelf)
    expect(shelves.length, `seed ${seed}`).toBeGreaterThanOrEqual(2)
    const i = data.lava.rivers.findIndex(r => r.cascade)
    expect(i).toBeGreaterThanOrEqual(0)
    const river = data.lava.rivers[i]
    const lines = drapedRivers(data.lava, ground, 0, true)
    const stillAt = receivingWater(data.lava, 0)
    const last = lines[i].at(-1)!
    expect(last.y).toBeLessThan(shelves.at(-1)!.surface)
    expect(last.y).toBeCloseTo(stillAt(last.x, last.z), 0)
    for (const shelf of shelves) {
      const bed = ground.heightAt(shelf.x, shelf.z)
      expect(lavaSurfaceAt(data.lava, shelf.x, shelf.z, 0, lines, bed)).toBeGreaterThan(bed)
      expect(shelf.radius * 2).toBeGreaterThan(river.width)
    }
    const sites = fernSites(ground).flat()
    expect(sites.length, `seed ${seed}`).toBeGreaterThan(0)
    for (const p of sites) expect(p.y).toBeGreaterThan(lavaSurfaceAt(data.lava, p.x, p.z, 0))
  }
})

it('keeps the far fern a cheaper distinct mesh with finite vertices', () => {
  const near = buildFernGeometry(true), far = buildFernGeometry(false)
  expect(far.index!.count).toBeLessThan(near.index!.count)
  for (const mesh of [near, far]) {
    expect(Array.from(mesh.getAttribute('position').array).every(Number.isFinite)).toBe(true)
    mesh.dispose()
  }
})
