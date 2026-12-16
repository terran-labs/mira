/**
 * The cave finds' material is compiled under cover, never in play (#724).
 *
 * The bug this catches: with far volumes deferred, only the cave nearest spawn has an entry when the
 * game precompiles. When that cave held no crystals the finds' warm mesh was not yielded, and the
 * finds' material and pipeline were built in view at the first crystal cave (seen on phone in
 * v26.12.1510).
 */
import { beforeAll, describe, expect, it } from 'vitest'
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

describe('cave finds are prewarmed with the other cave materials (#724)', () => {
  it('yields the finds warm mesh, indexed, when only a deferred cave holds crystals', () => {
    applyPlanet('alpine', 373048, { nameSeed: 1 })
    params.set(terrainCaves.def.id, 1)
    const full = generateTerrain(373048, currentTerrainSettings()); sealSeam(full)
    const caves = full.caverns ?? []
    expect(caves.length, 'a world with several caves').toBeGreaterThan(1)
    // Only the cave farthest from spawn keeps its crystals, so the one built at once has none.
    const spawn = full.layout.spawns?.[0] ?? { x: 0, z: 0 }
    let far = 0
    for (let i = 1; i < caves.length; i++) {
      if (Math.hypot(caves[i].centreX - spawn.x, caves[i].centreZ - spawn.z) > Math.hypot(caves[far].centreX - spawn.x, caves[far].centreZ - spawn.z)) far = i
    }
    const data = { ...full, caverns: caves.map((c, i) => ({ ...c, hasCrystals: i === far })) }
    const scene = new THREE.Scene()
    const physics = createWorld(9.81)
    const look = createTerrainMaterial()
    const rock = createCaveRock(look)
    const camera = new THREE.PerspectiveCamera()
    camera.position.set(spawn.x, 500, spawn.z)
    try {
      const caverns = new Caverns(scene, physics, new HeightSampler(data), camera, look, rock, true, true)
      const warm = [...caverns.precompileMeshes()].find(m => m.name === 'cave-finds-warm')
      expect(warm, 'finds warm mesh yielded before the crystal cave is built').toBeDefined()
      expect(warm!.geometry.index, 'warm geometry indexed like the finds').not.toBeNull()
      expect((warm!.material as THREE.Material).name).toBe('cave-finds')
      caverns.dispose()
    } finally {
      rock.dispose()
      look.dispose()
      physics.free()
      params.set(terrainCaves.def.id, terrainCaves.def.default)
    }
  }, 120000)
})
