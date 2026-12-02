import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { wrapDelta } from '../../shared/wrap'
import { createNavigator } from '../../src/bots/nav/grid'
import type { NavProfile } from '../../src/bots/pilot/types'
import { applyPlanet } from '../../src/world/planets'
import type { Terrain } from '../../src/world/Terrain'
import {
  archDraftIntensityAt,
  archPierPositions,
  archSlipstreamForceAt,
  worldArchDraft,
  worldArches,
} from '../../src/world/terrain/archLayout'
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

  it('applies bounded Venturi slipstream and centering inside arch portals across speeds and wrap seams', () => {
    try {
      applyPlanet('alpine', 1)
      const data = sharedTerrain(1, currentTerrainSettings())
      const arch = data.arches?.[0]
      expect(arch).toBeDefined()
      if (!arch) return

      const sinY = Math.sin(arch.yaw)
      const cosY = Math.cos(arch.yaw)
      const portalY = arch.y + Math.min(2, arch.archHeight * 0.25)

      // Parked or creeping (< 2.5 m/s) receives zero draft.
      const parkedForce = { x: 0, y: 0, z: 0 }
      expect(archSlipstreamForceAt(data, arch.x, portalY, arch.z, parkedForce, sinY * 1.5, cosY * 1.5)).toBe(0)
      expect(parkedForce).toEqual({ x: 0, y: 0, z: 0 })

      // Driving forward (+dir) and reverse (-dir) both boost along travel direction without vertical drift.
      const fwdForce = { x: 0, y: 0, z: 0 }
      const fwdIntensity = archSlipstreamForceAt(data, arch.x, portalY, arch.z, fwdForce, sinY * 18, cosY * 18)
      expect(fwdIntensity).toBeGreaterThan(0.2)
      expect(fwdIntensity).toBeLessThanOrEqual(1)
      expect(fwdForce.x * sinY + fwdForce.z * cosY).toBeGreaterThan(1)
      expect(fwdForce.y).toBe(0)
      expect(Number.isFinite(fwdForce.x) && Number.isFinite(fwdForce.z)).toBe(true)

      const revForce = { x: 0, y: 0, z: 0 }
      const revIntensity = archSlipstreamForceAt(data, arch.x, portalY, arch.z, revForce, -sinY * 18, -cosY * 18)
      expect(revIntensity).toBeCloseTo(fwdIntensity, 6)
      expect(revForce.x * -sinY + revForce.z * -cosY).toBeGreaterThan(1)

      // Lateral offset pulls gently back toward centerline (right side = +across along (cosY, -sinY)).
      const offsetX = arch.x + cosY * (arch.halfSpan * 0.45)
      const offsetZ = arch.z - sinY * (arch.halfSpan * 0.45)
      const sideForce = { x: 0, y: 0, z: 0 }
      const sideIntensity = archSlipstreamForceAt(data, offsetX, portalY, offsetZ, sideForce, sinY * 18, cosY * 18)
      expect(sideIntensity).toBeGreaterThan(0)
      expect(sideForce.x * cosY + sideForce.z * -sinY).toBeLessThan(0)

      // Torus wrap produces identical force and intensity.
      const wrapForce = { x: 0, y: 0, z: 0 }
      const wrapIntensity = archSlipstreamForceAt(
        data,
        arch.x + data.size,
        portalY,
        arch.z - data.size,
        wrapForce,
        sinY * 18,
        cosY * 18,
      )
      expect(wrapIntensity).toBeCloseTo(fwdIntensity, 6)
      expect(wrapForce.x).toBeCloseTo(fwdForce.x, 6)
      expect(wrapForce.z).toBeCloseTo(fwdForce.z, 6)
      expect(archDraftIntensityAt(data, arch.x, portalY, arch.z, sinY * 18, cosY * 18)).toBeCloseTo(fwdIntensity, 6)

      // Disabling worldArchDraft or moving well outside portal yields zero force.
      ;(worldArchDraft as { value: number }).value = 0
      const disabledForce = { x: 0, y: 0, z: 0 }
      expect(archSlipstreamForceAt(data, arch.x, portalY, arch.z, disabledForce, sinY * 18, cosY * 18)).toBe(0)
      expect(disabledForce).toEqual({ x: 0, y: 0, z: 0 })

      ;(worldArchDraft as { value: number }).value = worldArchDraft.def.default
      const farForce = { x: 0, y: 0, z: 0 }
      expect(archSlipstreamForceAt(data, arch.x + 120, portalY, arch.z + 120, farForce, sinY * 18, cosY * 18)).toBe(0)
    } finally {
      worldArchDraft.value = worldArchDraft.def.default
    }
  })
})
