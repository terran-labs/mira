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

beforeAll(initPhysics)

afterEach(() => {
  params.set(terrainCaves.def.id, terrainCaves.def.default)
})

describe('Retired grotto decorations (#817)', () => {
  it('streams the former glow worm grotto without rendering or warming the lights', () => {
    applyPlanet('archipelago', 8526, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const data = generateTerrain(8526, currentTerrainSettings())
    sealSeam(data)
    const cavernsList = data.caverns ?? []
    const grotto7 = cavernsList[7]
    expect(grotto7, 'archipelago.8526 grotto #7 exists').toBeDefined()
    // Old sites stay navigable without loading a light display.
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const camera = new THREE.PerspectiveCamera()
    const spawn = data.layout.spawns?.[0] ?? { x: 0, z: 0 }
    camera.position.set(spawn.x, 500, spawn.z)
    const caverns = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, true)
    try {
      const warm = [...caverns.precompileMeshes()].find(m => m.name === 'cave-crystals-warm') as THREE.InstancedMesh | undefined
      expect(warm).toBeUndefined()
      caverns.update(0.016)
      camera.position.set(grotto7.centreX, 2, grotto7.centreZ)
      caverns.syncColliders(grotto7.centreX, grotto7.centreZ)
      caverns.update(0.016)

      scene.traverse(o => expect(o.userData.easterEggMotif).toBeUndefined())
      // Zero extra Rapier colliders: collider count strictly equals built cavern trimeshes.
      expect(physics.colliders.len()).toBe(caverns.nearBuiltCount)
    } finally {
      caverns.dispose()
      rock.dispose()
      look.dispose()
      physics.free()
    }
  }, 120000)
})
