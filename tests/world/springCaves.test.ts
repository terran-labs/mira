import { afterEach, describe, expect, it } from 'vitest'
import { TREE_STRIDE } from '../../src/world/terrain/forest'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { distanceToPolyline } from '../../src/world/terrain/raster'
import { ROAD_FLAT_HALF, ROAD_SHOULDER } from '../../src/world/terrain/roadConstants'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { worldSpringCaves } from '../../src/world/terrain/springCaveLayout'
import { applyPlanet } from '../../src/world/planets'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import { wrapDelta } from '../../shared/wrap'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldSpringCaves.def.id, worldSpringCaves.def.default)
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

const TEST_BIOMES = ['volcanic', 'alpine', 'desert', 'archipelago', 'ice', 'badlands', 'swamp', 'obsidian'] as const

describe('mountain spring reservations (#132)', () => {
  it('deterministically places headwaters on water and lava rivers and places none on dry worlds', () => {
    let biomesWithCaves = 0
    for (const biome of TEST_BIOMES) {
      applyPlanet(biome, 1)
      const settings = currentTerrainSettings()
      const a = sharedTerrain(1, settings)
      const b = generateTerrain(1, settings)
      expect(a.caves).toEqual(b.caves)
      if ((a.caves?.length ?? 0) > 0) biomesWithCaves++
      for (const c of a.caves ?? []) {
        expect([c.x, c.y, c.z, c.surfaceY, c.frontSurfaceY, c.dirX, c.dirZ, c.halfWidth, c.archHeight, c.depthBack, c.depthFront]).toSatisfy(
          (vals: number[]) => vals.every(Number.isFinite),
        )
        expect(c.halfWidth).toBeGreaterThan(4.5)
        expect(c.archHeight).toBeGreaterThan(5.0)
        expect(c.depthFront).toBeGreaterThan(2.0)
        expect(c.clearRadius).toBeGreaterThan(c.halfWidth)
        // Must sit at a non-overflow river source.
        const matchingRiver = a.lava.rivers.find((r) => !r.overflow && r.source?.x === c.poolX && r.source.z === c.poolZ)
        expect(matchingRiver).toBeTruthy()
      }
    }
    expect(biomesWithCaves).toBeGreaterThanOrEqual(4)

    applyPlanet('moon', 1)
    const moon = sharedTerrain(1, currentTerrainSettings())
    expect(moon.caves).toEqual([])
  })

  it('respects road, spawn, caldera, and neighbor clearances and keeps alcove floors valid for river drape and localSafety', () => {
    for (const biome of ['volcanic', 'alpine', 'archipelago'] as const) {
      for (const seed of [1, 3]) {
        applyPlanet(biome, seed)
        const settings = currentTerrainSettings()
        // Compare a single terrain pass. Omitting it would move later features (including
        // real cavern cuts) and attribute those unrelated height changes to the spring.
        const passes = defaultPasses()
        const index = passes.findIndex(p => p.name === 'springCaves')
        const d = generateTerrain(seed, settings, { passes: passes.slice(0, index) })
        const before = d.heights.slice()
        passes[index].run(d)
        const s = new HeightSampler(d)
        const caves = d.caves ?? []
        for (let i = 0; i < caves.length; i++) {
          const c = caves[i]
          const ground = s.heightAt(c.x, c.z)
          expect(ground).toBeLessThan(c.surfaceY)
          // No grid cell in the cave's footprint is carved below `min(before, floorY)` of nearby caves.
          const minNearbyFloor = caves.reduce(
            (minY, o) => (Math.hypot(o.x - c.x, o.z - c.z) < 60 ? Math.min(minY, o.y) : minY),
            c.y,
          )
          const half = d.size / 2
          const cix = Math.max(0, Math.min(d.resolution - 1, Math.round((c.x + half) / d.cell)))
          const ciz = Math.max(0, Math.min(d.resolution - 1, Math.round((c.z + half) / d.cell)))
          for (let dz = -3; dz <= 3; dz++) {
            for (let dx = -3; dx <= 3; dx++) {
              const ix = Math.max(0, Math.min(d.resolution - 1, cix + dx))
              const iz = Math.max(0, Math.min(d.resolution - 1, ciz + dz))
              const idx = iz * d.resolution + ix
              // Allow a low bank around the pool while keeping the bed within its depth budget.
              const maxAllowed = c.outletHalfWidth !== undefined
                ? Math.max(before[idx], c.surfaceY + 1.1)
                : before[idx]
              const minAllowed = c.outletHalfWidth !== undefined
                ? Math.min(before[idx], minNearbyFloor, c.surfaceY - 2.7)
                : Math.min(before[idx], minNearbyFloor)
              expect(d.heights[idx]).toBeLessThanOrEqual(maxAllowed + 1e-5)
              expect(d.heights[idx]).toBeGreaterThanOrEqual(minAllowed - 1e-4)
            }
          }

          if (d.lava.lake) {
            expect(Math.hypot(c.x - d.lava.lake.x, c.z - d.lava.lake.z)).toBeGreaterThanOrEqual(d.lava.lake.radius + 20)
          }
          for (const pad of d.layout.spawns) {
            expect(Math.hypot(c.x - pad.x, c.z - pad.z)).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + 16)
          }
          for (const road of d.roads) {
            expect(distanceToPolyline(road.points, road.closed, c.x, c.z)).toBeGreaterThanOrEqual(ROAD_FLAT_HALF + ROAD_SHOULDER + 2.5)
          }
          for (let j = i + 1; j < caves.length; j++) {
            expect(Math.hypot(c.x - caves[j].x, c.z - caves[j].z)).toBeGreaterThanOrEqual(29.5)
          }
        }
      }
    }
  })

  it('keeps trees and shrubs clear of each source', () => {
    for (const biome of ['volcanic', 'alpine', 'archipelago', 'desert'] as const) {
      applyPlanet(biome, 1)
      const d = sharedTerrain(1, { ...currentTerrainSettings(), treeCover: 1 })
      const caves = d.caves ?? []
      if (!caves.length) continue
      for (let i = 0; i < d.trees.length; i += TREE_STRIDE) {
        const tx = d.trees[i]
        const tz = d.trees[i + 2]
        for (const c of caves) {
          const dist = Math.hypot(wrapDelta(tx, c.x, d.size), wrapDelta(tz, c.z, d.size))
          expect(dist).toBeGreaterThanOrEqual(c.clearRadius - 0.05)
        }
      }
    }
  })
})
