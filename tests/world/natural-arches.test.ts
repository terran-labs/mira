import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { createNavigator } from '../../src/bots/nav/grid'
import type { NavProfile } from '../../src/bots/pilot/types'
import { applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import { archPierPositions, worldArches } from '../../src/world/terrain/archLayout'
import { SPAWN_BLEND_RADIUS, defaultPasses, generateTerrain, terrainChecksum } from '../../src/world/terrain/generate'
import { ROAD_WIDTH } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldArches.def.id, worldArches.def.default)
})

const BIOMES = ['ice', 'alpine', 'badlands', 'volcanic', 'obsidian'] as const

describe('natural drive-through stone and ice arches (#21)', () => {
  it('places deterministic grounded arches clear of spawns and preserves terrainHeight / checksum', () => {
    for (const biome of BIOMES) {
      applyPlanet(biome, 1)
      const settings = currentTerrainSettings()
      const a = sharedTerrain(1, settings)
      const b = generateTerrain(1, settings)
      expect(a.arches).toEqual(b.arches)
      const arches = a.arches ?? []
      expect(arches.length, biome).toBeGreaterThanOrEqual(3)
      expect(arches.length, biome).toBeLessThanOrEqual(6)
      if (biome === 'ice' || biome === 'alpine') {
        expect(arches.length, biome).toBeGreaterThanOrEqual(5)
      }

      const without = generateTerrain(1, settings, {
        passes: defaultPasses().filter((p) => p.name !== 'arches'),
      })
      expect(terrainChecksum(a)).toBe(terrainChecksum(without))

      const s = new HeightSampler(a)
      for (const arch of arches) {
        expect(Number.isFinite(arch.x) && Number.isFinite(arch.y) && Number.isFinite(arch.z)).toBe(true)
        expect(arch.halfSpan * 2).toBeGreaterThan(ROAD_WIDTH + 6)
        expect(arch.archHeight).toBeGreaterThanOrEqual(10)
        for (const sp of a.layout.spawns) {
          const d = Math.hypot(wrapDelta(arch.x, sp.x, a.size), wrapDelta(arch.z, sp.z, a.size))
          expect(d).toBeGreaterThanOrEqual(SPAWN_BLEND_RADIUS + 18)
        }
        if (a.monument) {
          const md = Math.hypot(wrapDelta(arch.x, a.monument.x, a.size), wrapDelta(arch.z, a.monument.z, a.size))
          expect(md).toBeGreaterThanOrEqual(a.monument.radius + 30)
        }
        const [leftP, rightP] = archPierPositions(arch)
        expect(Math.abs(s.heightAt(leftP.x, leftP.z) - arch.footLeftY)).toBeLessThan(0.5)
        expect(Math.abs(s.heightAt(rightP.x, rightP.z) - arch.footRightY)).toBeLessThan(0.5)
        expect(arch.ice).toBe(biome === 'ice')
      }
    }
  })

  it('blocks bot ground routes through piers while keeping arch portals passable and lifting flight routes', () => {
    const flatTerrain: Terrain = {
      size: 1024,
      heightAt: () => 10,
      normalAt: (_x, _z, out) => out.set(0, 1, 0),
      spawnPoint: (i) => ({ position: { x: i * 10, y: 10, z: 0 } as never, heading: 0 }),
      staticObstacles: () => [
        { x: -12, z: 0, radius: 5, topY: 28 },
        { x: 12, z: 0, radius: 5, topY: 28 },
        { x: 0, z: 0, radius: 14, topY: 30, airOnly: true },
      ],
      dispose() {},
    }
    const nav = createNavigator(flatTerrain)
    const groundProfile: NavProfile = { maxGrade: 0.35, roadCost: 0.5, liquid: 'blocked', flies: false, cruiseAltitude: 0 }
    const airProfile: NavProfile = { maxGrade: 1, roadCost: 1, liquid: 'ignored', flies: true, cruiseAltitude: 12 }

    // Left and right piers are blocked; center opening between piers stays open.
    expect(nav.passable(-12, 0, groundProfile)).toBe(false)
    expect(nav.passable(12, 0, groundProfile)).toBe(false)
    expect(nav.passable(0, 0, groundProfile)).toBe(true)

    const groundRoute = nav.route({ x: 0, z: -40 }, { x: 0, z: 40 }, groundProfile)
    expect(groundRoute?.reached).toBe(true)
    for (const pt of groundRoute!.points) {
      expect(Math.hypot(pt.x - (-12), pt.z)).toBeGreaterThanOrEqual(4.5)
      expect(Math.hypot(pt.x - 12, pt.z)).toBeGreaterThanOrEqual(4.5)
    }

    const flyRoute = nav.route({ x: 0, z: -60 }, { x: 0, z: 60 }, airProfile)
    expect(flyRoute?.reached).toBe(true)
    const peakY = Math.max(...flyRoute!.points.map((p) => p.y ?? 0))
    expect(peakY).toBeGreaterThanOrEqual(30 + airProfile.cruiseAltitude - 1e-4)
    nav.dispose()
  })
})
