import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { color as tslColor } from 'three/tsl'
import { RideVehicleLook } from '../../src/vehicles/effects/rideVisibility'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

afterEach(() => {
  vi.restoreAllMocks()
})

describe('Ride fade zero-warning clone and GroundCover storage-buffer disposal (#408)', () => {
  it('clones transparent MeshPhysicalNodeMaterial in RideVehicleLook without iridescenceThicknessRange warnings', () => {
    const warns: string[] = []
    vi.spyOn(console, 'warn').mockImplementation((...args) => { warns.push(args.map(String).join(' ')) })

    const root = new THREE.Group()
    const mat = new THREE.MeshPhysicalNodeMaterial({
      color: 0x2266aa,
      roughness: 0.12,
      metalness: 0.15,
      clearcoat: 0.85,
      iridescence: 0.4,
      iridescenceThicknessMinimum: 140,
      iridescenceThicknessMaximum: 360,
      transparent: true,
      opacity: 0.35,
      depthWrite: false,
      side: THREE.DoubleSide,
    })
    const customColorNode = tslColor(0x44aaff)
    mat.colorNode = customColorNode
    mat.userData = { tag: 'visor' }

    const mesh = new THREE.Mesh(new THREE.BoxGeometry(1, 1, 1), mat)
    root.add(mesh)

    const look = new RideVehicleLook()
    try {
      look.select({ object: root, colors: { accent: 0x49e6ff, body: 0x112231 } })
      look.apply(50)
      const active = mesh.material as unknown as THREE.MeshPhysicalNodeMaterial
      expect(active).not.toBe(mat)
      expect(active.isMeshPhysicalNodeMaterial).toBe(true)
      expect(active.clearcoat).toBeCloseTo(0.85)
      expect(active.iridescence).toBeCloseTo(0.4)
      expect(active.iridescenceThicknessMinimum).toBe(140)
      expect(active.iridescenceThicknessMaximum).toBe(360)
      expect(active.colorNode).toBe(customColorNode)
      expect(active.opacityNode).not.toBeNull()
      expect(active.userData.tag).toBe('visor')
      expect(warns.filter(w => w.includes('iridescenceThicknessRange'))).toEqual([])
    } finally {
      look.dispose()
      mat.dispose()
      mesh.geometry.dispose()
    }
  })

  it('disposes both StorageBufferAttributes and clears mesh.onBeforeRender when GroundCover disposes', () => {
    const data = generateTerrain(4, currentTerrainSettings())
    const sampler = new HeightSampler(data)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const cover = new GroundCover(scene, sampler, camera, () => 1, null, undefined, true)
    cover.setLevel(2)
    cover.sliceMs = Infinity
    cover.update()
    const internals = cover as unknown as {
      merged: {
        mesh: THREE.Mesh
        plants: THREE.StorageBufferAttribute
        shapes: THREE.StorageBufferAttribute
      } | null
    }
    expect(internals.merged).not.toBeNull()
    const merged = internals.merged!
    const origOnBeforeRender = merged.mesh.onBeforeRender

    let plantsDisposed = 0
    let shapesDisposed = 0
    ;(merged.plants as unknown as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => { plantsDisposed++ })
    ;(merged.shapes as unknown as THREE.EventDispatcher<{ dispose: object }>).addEventListener('dispose', () => { shapesDisposed++ })

    cover.dispose()

    expect(plantsDisposed).toBe(1)
    expect(shapesDisposed).toBe(1)
    expect(merged.mesh.onBeforeRender).not.toBe(origOnBeforeRender)
  })
})
