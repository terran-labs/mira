/**
 * Lazy near-detail (1 m) mesh + FIX_INTERNAL_EDGES trimesh collider materialization for Caverns
 * (Wave 31A, #151):
 * - Eager mode (`camera = undefined`) preserves exact 4-mesh + eager collider behavior.
 * - Lazy mode (`camera` present, far from cavern) builds only the cheap 2 m far LOD at `rebuild()`,
 *   creating 0 Rapier colliders while still warming both materials via `precompileMeshes()`.
 * - Approaching within `LOD_DISTANCE + clearRadius + 40` via either `update()` or `syncColliders()`
 *   materializes the 1 m near meshes and Rapier trimesh at the toroidal nearest image, copies
 *   `caveSunShare` and `caveMouthSky` userData, and cleans up cleanly on `rebuild()` / `dispose()`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { terrainCaves } from '../../shared/previewParams'
import '../../src/world/terrain/settings'
import '../../src/core/quality'
import { createWorld, initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createCaveRock } from '../../src/world/terrain/caves/rockMaterial'
import { Caverns } from '../../src/world/terrain/caves/Caverns'
import { caveBounce } from '../../src/world/terrain/caves/caveBounce'
import { horizonSky } from '../../src/world/sky/horizonSky'

/** One-triangle stand-ins that only prepare a shader: finds, crystals (#724, #726) and the near rock's sun shadow (#1130). */
const STAND_INS = new Set(['cave-finds-warm', 'cave-crystals-warm', 'cave-shadow-warm'])

/** The cave level meshes precompileMeshes() yields, without the stand-ins. */
function caveLevelMeshes(caverns: { precompileMeshes(): Iterable<THREE.Mesh> }): THREE.Mesh[] {
  return [...caverns.precompileMeshes()].filter(m => !STAND_INS.has(m.name))
}

beforeAll(initPhysics)

afterEach(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
  params.set(terrainCaves.def.id, terrainCaves.def.default)
  caveBounce.value = caveBounce.def.default
})

describe('Caverns lazy near-detail materialization (#151)', () => {
  it('keeps eager mode intact when camera is omitted (4 precompile meshes + eager collider)', () => {
    applyPlanet('volcanic', 3, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(3, currentTerrainSettings()); sealSeam(data)
    const ground = new HeightSampler(data)
    const cavernCount = data.caverns!.length
    expect(cavernCount).toBeGreaterThanOrEqual(1)
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)

    try {
      const caverns = new Caverns(scene, physics, ground, undefined, look, rock)
      expect(caverns.stats.count).toBe(cavernCount)
      expect(caverns.stats.near).toBeGreaterThan(0)
      expect(caverns.stats.far).toBeGreaterThan(0)
      expect(caverns.stats.collider).toBeGreaterThan(0)
      expect(caverns.solidCaves).toBe(cavernCount)
      expect(caveLevelMeshes(caverns)).toHaveLength(cavernCount * 4)
      caverns.dispose()
      expect(physics.colliders.len()).toBe(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('defers 1 m mesh and trimesh collider until approach, copies lighting userData, wraps across seam, and cleans up cleanly', () => {
    applyPlanet('volcanic', 3, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const fullData = generateTerrain(3, currentTerrainSettings()); sealSeam(fullData)
    const c = fullData.caverns![0]
    expect(c).toBeDefined()
    const data = { ...fullData, caverns: [c] }
    const ground = new HeightSampler(data)

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    // Start far from the cavern (> 700 m away on the 2048 m torus).
    const farX = c.centreX + 800
    const farZ = c.centreZ + 800
    cam.position.set(farX, 20, farZ)

    try {
      const caverns = new Caverns(scene, physics, ground, cam, look, rock)
      expect(caverns.stats.count).toBe(1)
      expect(caverns.stats.far).toBeGreaterThan(0)
      expect(caverns.stats.near).toBe(0)
      expect(caverns.stats.collider).toBe(0)
      expect(physics.colliders.len()).toBe(0)

      // Only the 2 m far meshes exist at boot, warming both materials.
      const bootMeshes = caveLevelMeshes(caverns)
      expect(bootMeshes).toHaveLength(2)
      expect(bootMeshes.map(m => m.name)).toEqual(['cavern-ground-2m', 'cavern-rock-2m'])

      // Staying far away keeps near unbuilt across both syncColliders and update.
      caverns.syncColliders(farX, farZ)
      caverns.update()
      expect(physics.colliders.len()).toBe(0)
      expect(caverns.stats.near).toBe(0)

      // Stamp caveSunShare and caveMouthSky onto far meshes before near materializes.
      caveBounce.value = 1.5
      caverns.setSun({ x: 0.4, y: 0.7, z: 0.5 })
      const prevValid = horizonSky.valid
      horizonSky.valid = true
      try {
        caverns.setMouthSky()
      } finally {
        horizonSky.valid = prevValid
      }
      const farSunShare = bootMeshes[0].userData.caveSunShare
      const farMouthSky = bootMeshes[0].userData.caveMouthSky
      expect(farSunShare).toBeDefined()
      expect(farMouthSky).toBeDefined()

      // Approach at toroidal wrapped image (+size in X) via syncColliders: near meshes + collider materialize at wrapped image.
      const wrappedX = c.centreX + data.size
      const wrappedZ = c.centreZ
      caverns.syncColliders(wrappedX + 40, wrappedZ)
      cam.position.set(wrappedX + 40, 20, wrappedZ)
      caverns.update()
      expect(caverns.solidCaves).toBe(1)
      expect(caverns.stats.near).toBeGreaterThan(0)
      expect(caverns.stats.collider).toBeGreaterThan(0)

      const allMeshes = caveLevelMeshes(caverns)
      expect(allMeshes).toHaveLength(4)
      const nearGround = allMeshes.find(m => m.name === 'cavern-ground-1m')!
      const nearRock = allMeshes.find(m => m.name === 'cavern-rock-1m')!
      const farGround = allMeshes.find(m => m.name === 'cavern-ground-2m')!
      expect(nearGround).toBeDefined()
      expect(nearRock).toBeDefined()
      expect(nearGround.visible).toBe(true)
      expect(farGround.visible).toBe(false)
      expect(nearGround.position.x).toBeCloseTo(wrappedX, 3)
      expect(nearGround.position.z).toBeCloseTo(wrappedZ, 3)
      expect(nearGround.userData.caveSunShare).toBe(farSunShare)
      expect(nearRock.userData.caveSunShare).toBe(farSunShare)
      expect(nearGround.userData.caveMouthSky).toBe(farMouthSky)
      expect(nearRock.userData.caveMouthSky).toBe(farMouthSky)

      let colliderX = NaN
      let colliderZ = NaN
      physics.forEachCollider((col) => {
        const t = col.translation()
        colliderX = t.x
        colliderZ = t.z
      })
      expect(colliderX).toBeCloseTo(wrappedX, 3)
      expect(colliderZ).toBeCloseTo(wrappedZ, 3)

      // Moving camera back far away and rebuilding resets cleanly to 0 colliders / 2 meshes, then syncColliders approach materializes it too.
      cam.position.set(farX, 20, farZ)
      caverns.rebuild()
      expect(physics.colliders.len()).toBe(0)
      expect(caveLevelMeshes(caverns)).toHaveLength(2)

      caverns.syncColliders(c.centreX + 30, c.centreZ)
      expect(caverns.solidCaves).toBe(1)
      expect(caveLevelMeshes(caverns)).toHaveLength(4)

      // Dispose leaves zero colliders and zero scene children.
      caverns.dispose()
      expect(physics.colliders.len()).toBe(0)
      expect(scene.children).toHaveLength(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('does not materialize near mesh from origin camera during rebuild before syncColliders sets real player position', () => {
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const fullData = generateTerrain(4, currentTerrainSettings()); sealSeam(fullData)
    const c = fullData.caverns![0]
    expect(c).toBeDefined()
    const data = { ...fullData, caverns: [c] }
    const ground = new HeightSampler(data)

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    // Simulate boot camera at world origin (0, 0, 0), which is within 210 m of seed 4's cavern.
    const cam = new THREE.PerspectiveCamera()
    cam.position.set(0, 20, 0)

    try {
      const caverns = new Caverns(scene, physics, ground, cam, look, rock)
      expect(caverns.stats.count).toBe(1)
      expect(caverns.stats.far).toBeGreaterThan(0)
      expect(caverns.stats.near).toBe(0)
      expect(caverns.stats.collider).toBe(0)
      expect(physics.colliders.len()).toBe(0)

      // Real spawn is >600 m away from cavern0 on seed 4: syncColliders + lobby/dive camera passing right over cavern stay lazy.
      const spawnX = c.centreX + 700
      const spawnZ = c.centreZ - 500
      caverns.syncColliders(spawnX, spawnZ)
      cam.position.set(c.centreX, c.y + 40, c.centreZ)
      caverns.update()
      expect(caverns.stats.near).toBe(0)
      expect(physics.colliders.len()).toBe(0)

      // Approaching cavern0 later with player syncColliders materializes cleanly.
      caverns.syncColliders(c.centreX + 40, c.centreZ)
      cam.position.set(c.centreX + 40, c.y + 10, c.centreZ)
      caverns.update()
      expect(caverns.stats.near).toBeGreaterThan(0)
      expect(caverns.solidCaves).toBe(1)

      caverns.dispose()
      expect(physics.colliders.len()).toBe(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })

  it('materializes cavern trimesh when a remote bot or vehicle approaches while player stays far away', async () => {
    const { RAPIER } = await import('../../src/core/physics')
    applyPlanet('volcanic', 4, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const fullData = generateTerrain(4, currentTerrainSettings()); sealSeam(fullData)
    const c = fullData.caverns![0]
    expect(c).toBeDefined()
    const data = { ...fullData, caverns: [c] }
    const ground = new HeightSampler(data)

    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const cam = new THREE.PerspectiveCamera()
    const spawnX = c.centreX + 700
    const spawnZ = c.centreZ - 500
    cam.position.set(spawnX, c.y + 20, spawnZ)

    try {
      const caverns = new Caverns(scene, physics, ground, cam, look, rock)
      const mover = physics.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(spawnX + 10, c.y + 5, spawnZ))
      caverns.syncColliders(spawnX, spawnZ, [mover])
      expect(caverns.stats.near).toBe(0)
      expect(physics.colliders.len()).toBe(0)

      // Move remote bot onto the hillside approaching the carved cavern (> 600 m from stationary player).
      const wrappedX = c.centreX + data.size
      const wrappedZ = c.centreZ
      mover.setTranslation({ x: wrappedX + 80, y: c.y + 5, z: wrappedZ }, true)
      for (let tick = 0; tick < 16; tick++) {
        caverns.syncColliders(spawnX, spawnZ, [mover])
      }
      // Urgent approach attaches the prebuilt 2 m fallback collider immediately on the poll tick (#408).
      expect(caverns.solidCaves).toBe(1)
      let drain = 0
      while (caverns.hasPendingNearBuild && drain++ < 300) {
        caverns.syncColliders(spawnX, spawnZ, [mover])
      }
      expect(caverns.hasPendingNearBuild).toBe(false)
      expect(caverns.stats.near).toBeGreaterThan(0)
      expect(caverns.stats.collider).toBeGreaterThan(0)
      expect(caverns.solidCaves).toBe(1)

      let colX = NaN
      let colZ = NaN
      physics.forEachCollider((col) => {
        const t = col.translation()
        colX = t.x
        colZ = t.z
      })
      expect(colX).toBeCloseTo(wrappedX, 3)
      expect(colZ).toBeCloseTo(wrappedZ, 3)

      caverns.dispose()
      expect(physics.colliders.len()).toBe(0)
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
    }
  })
})
