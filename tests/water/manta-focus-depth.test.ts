import { describe, expect, it } from 'vitest'
import { InstancedBufferGeometry, Mesh, MeshBasicNodeMaterial, PerspectiveCamera, Scene } from 'three/webgpu'
import { float, positionLocal } from 'three/tsl'
import { mantaFocusPass, registerMantaFocusDepth } from '../../src/world/water/mantaFocusDepth'

describe('manta participation in underwater focus', () => {
  it('shares the live wing geometry and deformation without writing visual scene depth', () => {
    const scene = new Scene()
    const geometry = new InstancedBufferGeometry()
    geometry.instanceCount = 1
    const material = new MeshBasicNodeMaterial({ transparent: true, depthWrite: false })
    material.positionNode = positionLocal
    material.opacityNode = float(.78)
    const manta = new Mesh(geometry, material)
    scene.add(manta)
    const far = new Mesh(new InstancedBufferGeometry(), material)
    far.geometry.instanceCount = 0
    const remove = registerMantaFocusDepth(scene, manta, far)
    const focus = mantaFocusPass(scene, new PerspectiveCamera())
    try {
      expect(scene.children).toEqual([manta])
      expect(manta.material.depthWrite).toBe(false)
      expect(manta.material.transparent).toBe(true)
      const proxy = focus.pass.scene.children[0] as typeof manta
      expect(proxy.geometry).toBe(geometry)
      expect(proxy.material.positionNode).toBe(material.positionNode)
      expect(proxy.material.depthWrite).toBe(true)

      focus.setActive(false)
      expect(focus.enabled.value).toBe(0)
      focus.setActive(true)
      expect(focus.enabled.value).toBe(1)
      manta.visible = false
      focus.setActive(true)
      expect(focus.enabled.value).toBe(0)
      manta.visible = true
      geometry.instanceCount = 0
      focus.setActive(true)
      expect(focus.enabled.value).toBe(0)
      far.geometry.instanceCount = 1
      focus.setActive(true)
      expect(focus.enabled.value).toBe(1)
      expect(proxy.visible).toBe(false)
      expect(focus.pass.scene.children[1].visible).toBe(true)
    } finally {
      remove()
      focus.pass.dispose()
      material.dispose()
      geometry.dispose()
      far.geometry.dispose()
    }
    expect(focus.pass.scene.children).toHaveLength(0)
  })
})
