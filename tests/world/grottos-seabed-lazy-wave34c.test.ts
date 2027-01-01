/**
 * Wave 34C (#151): Lazy dry-world SeabedLife base geometry + opt-in lazy Grottos stands/LODs/physics.
 */
import * as THREE from 'three/webgpu'
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { mushroomSpringUpgrade, worldGrottos } from '../../shared/previewParams'
import { RAPIER, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { Grottos } from '../../src/world/terrain/Grottos'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { materializationPointOf } from '../../src/world/terrain/spawn'

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1)
  params.set(worldGrottos.def.id, worldGrottos.def.default)
  params.set(mushroomSpringUpgrade.def.id, mushroomSpringUpgrade.def.default)
  params.set('gfx.quality', 3)
})

describe('Wave 34C SeabedLife lazy dry-world shapes & Grottos lazy stands (#151)', () => {
  it('defers distant Grottos stands, LOD 3, and physics until approached by camera, player, or toroidal mover', () => {
    applyPlanet('archipelago', 4)
    const data = generateTerrain(4, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const pad = materializationPointOf(sampler)
    const liquidTop = () => 0
    const wet = (x: number, z: number) => sampler.heightAt(x, z) < 0

    params.set(worldGrottos.def.id, 1)
    params.set(mushroomSpringUpgrade.def.id, 0)
    params.set('gfx.quality', 3) // High -> LOD_CAP[3] = 2 (no LOD 3 at boot)

    const scene = new THREE.Scene()
    const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(pad.x, pad.y + 4, pad.z)

    const grottos = new Grottos(scene, world, sampler, camera, liquidTop, wet, true)
    const mover = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(pad.x, pad.y + 4, pad.z))

    try {
      const sites = grottos.grottoSites()
      expect(sites.length).toBeGreaterThanOrEqual(2)
      // 1. All minimap sites and GroundCover exclusion footprints exist eagerly from frame 0.
      expect(grottos.footprints).toBeDefined()
      for (const site of sites) {
        const pl = site.plants[0]
        expect(grottos.footprints!.overlaps(pl.x, pl.z, 0.5)).toBe(true)
      }

      // 2. precompileMeshes() yields a real grotto-mushrooms mesh even while distant stands stay deferred.
      const precompiled = [...grottos.precompileMeshes()]
      expect(precompiled).toHaveLength(1)
      expect(precompiled[0].name).toBe('grotto-mushrooms')

      // 3. No LOD 3 mesh built on High (LOD_CAP[3] = 2), and zero Rapier colliders before syncColliders.
      const group = scene.getObjectByName('grottos')!
      let maxLodAtBoot = -1
      group.traverse(o => {
        if (o instanceof THREE.InstancedMesh && typeof o.userData.lod === 'number') {
          maxLodAtBoot = Math.max(maxLodAtBoot, o.userData.lod)
        }
      })
      expect(maxLodAtBoot).toBeLessThanOrEqual(2)
      expect(world.colliders.len()).toBe(0)

      // Pick a stand far from spawn (> 650 m away).
      const size = data.size, half = size * 0.5
      const wrapDist = (ax: number, az: number, bx: number, bz: number) => {
        let dx = ax - bx, dz = az - bz
        if (dx > half) dx -= size; else if (dx < -half) dx += size
        if (dz > half) dz -= size; else if (dz < -half) dz += size
        return Math.hypot(dx, dz)
      }
      // Pick a distant stand with an elder (> 2.0 scale) so static Rapier stem capsules exist
      // to verify lazy physics activation (style=1 fairy rings cap at <= 2.0 scale under springs).
      const elderSites = sites.filter(s => s.plants.some(p => p.scale > 2))
      expect(elderSites.length).toBeGreaterThan(0)
      const farSite = elderSites.reduce((best, s) =>
        wrapDist(s.x, s.z, pad.x, pad.z) > wrapDist(best.x, best.z, pad.x, pad.z) ? s : best,
      )
      expect(wrapDist(farSite.x, farSite.z, pad.x, pad.z)).toBeGreaterThan(250)

      // 4. Sync at spawn leaves far stand's physics unbuilt; toroidal mover approaching far stand activates its capsules!
      grottos.syncColliders(pad.x, pad.z, [mover])
      const colsAtSpawn = world.colliders.len()
      mover.setTranslation({ x: farSite.x + size, y: farSite.plants[0].y + 2, z: farSite.z }, true)
      for (let tick = 0; tick < 20; tick++) grottos.syncColliders(pad.x, pad.z, [mover])
      expect(world.colliders.len()).toBeGreaterThan(colsAtSpawn)

      // 5. Moving camera right up to farSite on Cinematic (quality=4) lazily upgrades visual meshes to LOD 3!
      params.set('gfx.quality', 4)
      const elder = farSite.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
      camera.position.set(elder.x + 6, elder.y + 3, elder.z)
      grottos.update()
      const drawn = grottos.drawn()
      expect(drawn.byLod[3]).toBeGreaterThan(0)
    } finally {
      grottos.dispose()
      expect(world.colliders.len()).toBe(0)
      world.free()
    }
  })
})
