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
import { SeabedLife } from '../../src/world/terrain/SeabedLife'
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
  it('skips all 6 SeabedLife base geometry builders on dry/lava worlds and builds cleanly on wet worlds', () => {
    // 1. Volcanic (lava sea, 0 seabed life): constructor + rebuild allocates zero base shapes & disposes cleanly.
    applyPlanet('volcanic', 4)
    const dryData = generateTerrain(4, currentTerrainSettings())
    const drySampler = new HeightSampler(dryData)
    const dryScene = new THREE.Scene()
    const dryWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const drySeabed = new SeabedLife(dryScene, drySampler, new THREE.PerspectiveCamera(), dryWorld)
    try {
      const internal = drySeabed as unknown as {
        cobbleGeo: THREE.BufferGeometry | null
        grassBase: unknown
        kelpForms: unknown
        seaweedBase: unknown
        lanternBase: unknown
        fishBase: unknown
      }
      expect(drySeabed.cobbleCount + drySeabed.grassCount + drySeabed.kelpCount + drySeabed.seaweedCount + drySeabed.lanternCount + drySeabed.fishCount).toBe(0)
      expect(internal.cobbleGeo).toBeNull()
      expect(internal.grassBase).toBeNull()
      expect(internal.kelpForms).toBeNull()
      expect(internal.seaweedBase).toBeNull()
      expect(internal.lanternBase).toBeNull()
      expect(internal.fishBase).toBeNull()
    } finally {
      drySeabed.dispose()
      dryWorld.free()
    }

    // 2. Archipelago (water sea): builds all base shapes identically and disposes cleanly.
    applyPlanet('archipelago', 4)
    const wetData = generateTerrain(4, currentTerrainSettings())
    const wetSampler = new HeightSampler(wetData)
    const wetScene = new THREE.Scene()
    const wetWorld = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
    const wetSeabed = new SeabedLife(wetScene, wetSampler, new THREE.PerspectiveCamera(), wetWorld)
    try {
      const internal = wetSeabed as unknown as {
        cobbleGeo: THREE.BufferGeometry | null
        grassBase: unknown
        kelpForms: unknown
        seaweedBase: unknown
        lanternBase: unknown
        fishBase: unknown
      }
      expect(wetSeabed.cobbleCount + wetSeabed.grassCount + wetSeabed.kelpCount).toBeGreaterThan(0)
      expect(internal.cobbleGeo).toBeInstanceOf(THREE.BufferGeometry)
      expect(internal.grassBase).not.toBeNull()
      expect(internal.kelpForms).not.toBeNull()
      expect(internal.seaweedBase).not.toBeNull()
      expect(internal.lanternBase).not.toBeNull()
      expect(internal.fishBase).not.toBeNull()
    } finally {
      wetSeabed.dispose()
      wetWorld.free()
    }
  })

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
      // One with a mushroom big enough to be given a solid stem. A stand of small ones has none to build.
      const solid = sites.filter(s => s.plants.some(p => p.scale > 2))
      const farSite = solid.reduce((best, s) =>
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
