import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { mrt, nodeObject, output, uniform } from 'three/tsl'
import { createWorld, initPhysics } from '../../src/core/physics'
import { qualityProfile } from '../../src/core/quality'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { applyPlanet } from '../../src/world/planets'
import { ClipmapField, GroundReader } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { Trees } from '../../src/world/terrain/trees'
import { setFootGround } from '../../src/world/terrain/vegBlend'
import { heightFog, weatherFog } from '../../src/world/weather/fog'
import { standInRenderer } from '../helpers/standInGpu'
import { WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'
import { sharedTerrain } from './sharedTerrain'

const WEBGPU_MAX_VERTEX_ATTRIBUTES = 16

/** Count the inputs of the actual velocity pipeline. A matrix can use four locations in one buffer. */
async function checkLayout(source: THREE.InstancedMesh, capacity: number) {
  const { renderer } = await standInRenderer()
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  Object.assign(device.limits, { maxUniformBufferBindingSize: 65536 })
  // Three clears its reusable descriptor as soon as the device call returns.
  const create = device.createRenderPipeline.bind(device)
  const layouts: { buffers: number; locations: number[] }[] = []
  device.createRenderPipeline = descriptor => {
    if (descriptor.label?.includes('Conifer sprays') && Array.from(descriptor.fragment!.targets).length === 2) {
      const buffers = Array.from(descriptor.vertex.buffers!)
      const locations = buffers.flatMap(b => b ? Array.from(b.attributes, a => a.shaderLocation) : [])
      layouts.push({ buffers: buffers.length, locations })
    }
    return create(descriptor)
  }
  const target = new THREE.RenderTarget(4, 4, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(new CurvedVelocity()) }))
  const scene = new THREE.Scene()
  scene.fogNode = weatherFog(heightFog(uniform(new THREE.Color(0x88aacc)), uniform(0.0002)))
  const mesh = new THREE.InstancedMesh(source.geometry, source.material, capacity)
  mesh.count = 2
  mesh.setColorAt(0, new THREE.Color())
  mesh.frustumCulled = false
  mesh.receiveShadow = true
  try {
    renderer.render(scene.add(mesh), new THREE.PerspectiveCamera())
    const label = `${source.name}, ${capacity} allocated, ${mesh.count} drawn`
    expect(layouts, label).not.toHaveLength(0)
    for (const { buffers, locations } of layouts) {
      console.info(label, buffers, 'buffers', locations.length, 'locations')
      expect.soft(buffers, label).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
      expect.soft(locations.length, label).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_ATTRIBUTES)
      expect.soft(Math.max(...locations), label).toBeLessThan(WEBGPU_MAX_VERTEX_ATTRIBUTES)
    }
  } finally {
    device.createRenderPipeline = create
    mesh.dispose()
    target.dispose()
    renderer.dispose()
  }
}

it('fits desktop conifers and motion history on either side of the 64 KiB matrix limit', async () => {
  await initPhysics()
  const profile = qualityProfile.value
  qualityProfile.value = 2
  applyPlanet('alpine', 4, { fresh: true })
  const reader = new GroundReader(), look = createTerrainMaterial()
  reader.follow(new ClipmapField())
  setFootGround({ reader, look })
  const world = createWorld(9.81), scene = new THREE.Scene()
  const trees = new Trees(scene, new HeightSampler(sharedTerrain(4, currentTerrainSettings())), new THREE.PerspectiveCamera(), world)
  try {
    // Trees supplies the real ground blend, curve, lighting and position history.
    // Every conifer of the same layout shares one material and shader.
    const layouts = new Map<string, THREE.InstancedMesh>()
    scene.traverse(m => {
      if (m instanceof THREE.InstancedMesh && /^Conifer \d+ base$/.test(m.name)) {
        layouts.set(Object.keys(m.geometry.attributes).sort().join(','), m)
      }
    })
    expect([...layouts.values()].some(m => m.geometry.hasAttribute('pineShoot'))).toBe(true)
    for (const mesh of layouts.values()) {
      for (const capacity of [1000, 1025]) await checkLayout(mesh, capacity)
    }
  } finally {
    trees.dispose()
    world.free()
    setFootGround(null)
    reader.dispose()
    look.dispose()
    qualityProfile.value = profile
    applyPlanet('volcanic', 1)
  }
})
