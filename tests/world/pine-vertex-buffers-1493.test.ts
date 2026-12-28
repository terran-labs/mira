import { expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { mrt, nodeObject, output } from 'three/tsl'
import { CurvedVelocity } from '../../src/fx/post/CurvedVelocity'
import { CONIFER_VARIANTS, desktopPineShoots } from '../../src/world/terrain/conifers/coniferForest'
import { coniferMaterial } from '../../src/world/terrain/conifers/coniferMaterial'
import { growVariant } from '../../src/world/terrain/conifers/coniferVariants'
import { standInRenderer } from '../helpers/standInGpu'
import { WEBGPU_MAX_VERTEX_BUFFERS } from '../lib/shaderScope'

it('fits the desktop pine and its motion history into the WebGPU vertex buffers of a large forest', async () => {
  const { renderer } = await standInRenderer()
  const { device } = renderer.backend as unknown as { device: GPUDevice }
  Object.assign(device.limits, { maxUniformBufferBindingSize: 65536 })
  // Three clears its reusable descriptor as soon as the device call returns.
  const create = device.createRenderPipeline.bind(device)
  const buffers: number[] = []
  device.createRenderPipeline = descriptor => {
    if (descriptor.label?.includes('Conifer sprays') && Array.from(descriptor.fragment!.targets).length === 2) {
      buffers.push(Array.from(descriptor.vertex.buffers!).length)
    }
    return create(descriptor)
  }
  const target = new THREE.RenderTarget(4, 4, { count: 2 })
  target.textures[0].name = 'output'
  target.textures[1].name = 'velocity'
  renderer.setRenderTarget(target)
  renderer.setMRT(mrt({ output, velocity: nodeObject(new CurvedVelocity()) }))

  const { base, detail } = growVariant(CONIFER_VARIANTS.find(v => v.form === 'sierraPine')!, true)
  const map = new THREE.DataTexture(new Uint8Array([40, 80, 40, 255]), 1, 1)
  // The allocated matrices exceed 64 KiB even when only two trees are in view.
  const mesh = new THREE.InstancedMesh(desktopPineShoots(base), coniferMaterial(map, { fade: true }), 1025)
  mesh.count = 2
  mesh.setColorAt(0, new THREE.Color())
  mesh.frustumCulled = false
  try {
    renderer.render(new THREE.Scene().add(mesh), new THREE.PerspectiveCamera())
    expect(buffers, 'pine draws with colour and velocity').not.toHaveLength(0)
    expect(Math.max(...buffers)).toBeLessThanOrEqual(WEBGPU_MAX_VERTEX_BUFFERS)
  } finally {
    device.createRenderPipeline = create
    mesh.dispose()
    mesh.geometry.dispose()
    mesh.material.dispose()
    map.dispose()
    base.dispose()
    detail?.dispose()
    target.dispose()
    renderer.dispose()
  }
})
