/**
 * Mode marker disposal & Alpine Rev 2 KotH placement invariants.
 *
 * Bugs these catch:
 *  - HillMarker.dispose() and TagMarker.dispose() leaking GPU BufferGeometry and Material
 *    allocations when leaving a world or tearing down modes.
 *  - King of the Hill placing its summit zone or perimeter posts inside an Alpine Rev 2 inland
 *    lake or over a #705 real-cut cavern void.
 */
import * as THREE from 'three/webgpu'
import { afterAll, describe, expect, it, vi } from 'vitest'
import type { Game } from '../../src/core/Game'
import { HillMarker } from '../../src/modes/HillMarker'
import { computeHillZone } from '../../src/modes/hill'
import { TagMarker } from '../../src/modes/Tag'
import { applyPlanet } from '../../src/world/planets'
import { generateTerrain } from '../../src/world/terrain/generate'
import { rimRoadRadius } from '../../src/world/terrain/roads'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { isRealHoleEligible } from '../../src/world/terrain/caves/realHoles'
import { planDistance, toLocal } from '../../src/world/terrain/caves/cavernShape'
import { wrapDelta } from '../../shared/wrap'

afterAll(() => applyPlanet('volcanic', 1, { nameSeed: 0 }))

describe('mode marker disposal', () => {
  it('disposes every geometry and material owned by HillMarker and removes it from the scene', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const marker = new HillMarker(game, { heightAt: () => 10 })
    marker.setZone({ x: 0, z: 0, inner: 20, outer: 40, yMin: 0, yMax: 40 })

    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    for (const root of scene.children) {
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh) {
          geometries.add(obj.geometry)
          if (Array.isArray(obj.material)) obj.material.forEach(m => materials.add(m))
          else materials.add(obj.material)
        }
      })
    }
    const geoSpies = [...geometries].map(g => vi.spyOn(g, 'dispose'))
    const matSpies = [...materials].map(m => vi.spyOn(m, 'dispose'))

    marker.dispose()

    expect(scene.children).toHaveLength(0)
    expect(geoSpies.length).toBeGreaterThan(0)
    expect(matSpies.length).toBeGreaterThan(0)
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1)
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1)
  })

  it('exposes HillMarker wall and post meshes for covered precompile while staying hidden before setZone', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const marker = new HillMarker(game, { heightAt: () => 10 })
    try {
      expect(marker.visible).toBe(false)
      const meshes = [...marker.precompileMeshes()]
      const qualityMeshes = [...marker.precompileQualityMeshes()]
      expect(meshes).toHaveLength(2)
      expect(qualityMeshes).toEqual(meshes)
      const instanced = meshes.find((m): m is THREE.InstancedMesh => m instanceof THREE.InstancedMesh)
      expect(instanced).toBeDefined()
      expect(instanced!.visible).toBe(false)
      expect(instanced!.count).toBeGreaterThanOrEqual(1)
    } finally {
      marker.dispose()
    }
  })

  it('disposes every geometry and material owned by TagMarker and removes it from the scene', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const game = { scene, camera } as unknown as Game
    const marker = new TagMarker(game)

    const geometries = new Set<THREE.BufferGeometry>()
    const materials = new Set<THREE.Material>()
    for (const root of scene.children) {
      root.traverse(obj => {
        if (obj instanceof THREE.Mesh) {
          geometries.add(obj.geometry)
          if (Array.isArray(obj.material)) obj.material.forEach(m => materials.add(m))
          else materials.add(obj.material)
        }
      })
    }
    const geoSpies = [...geometries].map(g => vi.spyOn(g, 'dispose'))
    const matSpies = [...materials].map(m => vi.spyOn(m, 'dispose'))

    marker.dispose()

    expect(scene.children).toHaveLength(0)
    expect(geoSpies.length).toBeGreaterThan(0)
    expect(matSpies.length).toBeGreaterThan(0)
    for (const spy of geoSpies) expect(spy).toHaveBeenCalledTimes(1)
    for (const spy of matSpies) expect(spy).toHaveBeenCalledTimes(1)
  })
})

describe('KotH placement on Alpine Rev 2 lakes and real-cut caverns (#762, #705)', () => {
  it('places the hill clear of Alpine Rev 2 inland lakes and dry cavern openings', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1, fresh: true })
    const data = generateTerrain(373048, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const v = data.layout.volcano
    const rim = data.roads.find(r => r.kind === 'rim')
    const landing = data.layout.massif ? rim?.points[0] : undefined
    const zone = computeHillZone({
      heightAt: (x, z) => sampler.heightAt(x, z),
      spawnPoint: () => ({ position: { x: 0, z: 0 } }),
      summit: () => ({
        x: v.x, z: v.z,
        rimRadius: rimRoadRadius(data),
        rimHeight: landing ? landing.y : sampler.heightAt(v.x + rimRoadRadius(data), v.z),
        ...(landing && { landing }),
        lake: data.lava.lake ? { radius: data.lava.lake.radius, surface: data.lava.lake.surface } : null,
      }),
    })

    expect(data.inlandLakes?.length ?? 0).toBeGreaterThanOrEqual(3)
    for (const lake of data.inlandLakes ?? []) {
      const dist = Math.hypot(wrapDelta(zone.x, lake.x, data.size), wrapDelta(zone.z, lake.z, data.size))
      expect(dist).toBeGreaterThan(lake.radius + zone.outer)
    }

    const local = { s: 0, t: 0 }
    for (const c of data.caverns ?? []) {
      if (!isRealHoleEligible(c)) continue
      const dx = wrapDelta(c.centreX, zone.x, data.size)
      const dz = wrapDelta(c.centreZ, zone.z, data.size)
      if (dx * dx + dz * dz > (c.clearRadius + zone.outer + 8) ** 2) continue
      toLocal(c, c.centreX + dx, c.centreZ + dz, local)
      expect(planDistance(c, local.s, local.t) < 0 && local.s >= c.portal - 4).toBe(false)
    }
  })
})
