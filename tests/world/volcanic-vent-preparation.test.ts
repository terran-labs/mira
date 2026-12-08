import { expect, it } from 'vitest'
import { Scene, type Mesh, type InstancedBufferGeometry } from 'three/webgpu'
import { params } from '../../shared/params'
import { qualityLevel } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Volcanics } from '../../src/world/terrain/volcanics'
import { sharedTerrain } from './sharedTerrain'

it('draws the prepared vent batches on the first frame after a quality change and its return', () => {
  const previous = qualityLevel.value
  applyPlanet('volcanic', 4)
  params.set(qualityLevel.def.id, 4)
  const ground = new HeightSampler(sharedTerrain(4, currentTerrainSettings()))
  const scene = new Scene()
  const system = new Volcanics(scene, ground)
  const names = ['lava-vent-flame', 'lava-vent-embers', 'lava-vent-smoke']
  const batches = () => names.map(name => scene.getObjectByName(name) as Mesh<InstancedBufferGeometry> | undefined)
  try {
    system.prepareCoveredDraw()
    for (const level of [3, 4]) {
      params.set(qualityLevel.def.id, level)
      if (level === 3) system.update() // On the return trip the world is paused.
      // The settings veil submits this scene without running particle animation.
      Array.from(system.precompileQualityMeshes())
      const prepared = batches()
      prepared.forEach((mesh, index) => {
        expect(mesh?.visible, names[index]).toBe(true)
        expect(mesh?.geometry.instanceCount, names[index]).toBeGreaterThan(0)
      })
      system.update()
      system.renderUpdate(1 / 60)
      batches().forEach((mesh, index) => expect(mesh).toBe(prepared[index]))
    }
  } finally {
    system.dispose()
    params.set(qualityLevel.def.id, previous)
  }
})
