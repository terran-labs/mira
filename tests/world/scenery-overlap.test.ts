import { expect, it } from 'vitest'
import { wrapDistance } from '../../shared/wrap'
import { applyPlanet } from '../../src/world/planets'
import { buildSeabedLifeLayout } from '../../src/world/terrain/SeabedLife'
import { BENTHIC_KIND, BENTHIC_STRIDE, buildBenthicLayout } from '../../src/world/terrain/benthic'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { buildSunkenLayout } from '../../src/world/terrain/sunkenStructures'
import { sharedTerrain } from './sharedTerrain'
import { SceneryCatalog } from '../../src/world/terrain/sceneryCatalog'
import { SPECIES, TREE_STRIDE } from '../../src/world/terrain/forest'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { buildGrottoLayout } from '../../src/world/terrain/Grottos'
import { SPAWN_BLEND_RADIUS } from '../../src/world/terrain/generate'
import { SceneryOccupancy } from '../../src/world/terrain/sceneryOccupancy'

it('keeps the same clearance across both world seams', () => {
  const occupancy = new SceneryOccupancy(128)
  occupancy.register({ x: 63, z: 63, radius: 2, clearance: 1, category: 'tree' })
  expect(occupancy.overlaps(-63, -63, 0.5)).toBe(true)
  expect(occupancy.overlaps(-58, -58, 0.5)).toBe(false)
})

it('declares finite footprint and interaction values for forest and reef species', () => {
  for (const name of [...Object.keys(BENTHIC_KIND), ...Object.keys(SPECIES)]) {
    expect(SceneryCatalog).toHaveProperty(name)
  }
  for (const entry of Object.values(SceneryCatalog)) {
    expect(entry.radius).toBeGreaterThan(0)
    expect(Number.isFinite(entry.clearance)).toBe(true)
    expect(Object.keys(entry.parts).length).toBeGreaterThan(0)
    for (const part of Object.values(entry.parts)) {
      expect(['solid', 'resistant', 'springy', 'passThrough']).toContain(part.tier)
      for (const v of Object.values(part)) if (typeof v === 'number') expect(Number.isFinite(v)).toBe(true)
    }
  }
})

it.each(['archipelago', 'swamp', 'alpine', 'volcanic'] as const)('keeps kelp clear of coral colonies and wrecks on %s', planet => {
  let overlaps = 0
  try {
    for (const seed of [1, 2, 3]) {
      applyPlanet(planet, seed, { fresh: true })
      const data = sharedTerrain(seed, currentTerrainSettings())
      const sampler = new HeightSampler(data)
      const height = (x: number, z: number) => sampler.heightAt(x, z)
      const normal = { x: 0, y: 1, z: 0 }
      const grottos = buildGrottoLayout(data, height, (x, z) => 1 - sampler.normalAt(x, z, normal).y, () => 0, (x, z) => height(x, z) < 0, 1, 0, 0.5)
      const landObstacles = [
        ...data.layout.spawns.map(p => ({ ...p, radius: SPAWN_BLEND_RADIUS })),
        ...(data.arches ?? []).map(a => ({ ...a, radius: a.halfSpan + 2 * a.pierRadius })),
        ...(data.monument ? [data.monument] : []),
      ]
      for (const site of grottos) for (const p of site.plants) {
        const radius = p.scale * SceneryCatalog.mushroom.radius
        for (const o of landObstacles) {
          if (wrapDistance(p.x, p.z, o.x, o.z, data.size) < radius + o.radius) overlaps++
        }
        for (let i = 0; i < data.trees.length; i += TREE_STRIDE) {
          if (wrapDistance(p.x, p.z, data.trees[i], data.trees[i + 2], data.size) < radius + data.trees[i + 3] * SceneryCatalog.tree.radius) overlaps++
        }
      }
      const reef = buildBenthicLayout(data, 0).instances
      const obstacles = buildSunkenLayout(data, 0).map(w => ({ x: w.x, z: w.z, radius: w.radius }))
      for (let i = 0; i < reef.length; i += BENTHIC_STRIDE) {
        const kind = reef[i + 5]
        if (kind === BENTHIC_KIND.tubeCoral || kind === BENTHIC_KIND.staghornCoral) {
          obstacles.push({ x: reef[i], z: reef[i + 2], radius: (kind === BENTHIC_KIND.tubeCoral ? 3 : 5) * reef[i + 6] })
        }
      }
      for (const k of buildSeabedLifeLayout(data, 0, 1, false).kelp) {
        for (const o of obstacles) {
          if (wrapDistance(k.x, k.z, o.x, o.z, data.size) < o.radius + k.girth) overlaps++
        }
      }
    }
    expect(overlaps).toBe(0)
  } finally {
    applyPlanet('volcanic', 1)
  }
})
