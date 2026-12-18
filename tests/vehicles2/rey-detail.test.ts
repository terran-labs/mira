import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { vehicleDetail } from '../../src/vehicles/Vehicle'
import { Rey } from '../../src/vehicles/rey/Rey'
import { reyDetailLevel, type ReyDetail } from '../../src/vehicles/rey/detail'
import { reyNearPixels } from '../../src/vehicles/rey/params'
import { detailLevel, vehicleDetailNear } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)

afterEach(() => {
  params.set(reyNearPixels.def.id, reyNearPixels.def.default)
  params.set(vehicleDetailNear.def.id, vehicleDetailNear.def.default)
  vehicleDetail.holdNear = false
})

describe('Rey’s detail selection', () => {
  it('keeps the player, large remote riders and opt-out views at full detail', () => {
    const camera = new PerspectiveCamera(80, 767 / 348)
    const rider = new Vector3(0, 0, -14)
    expect(reyDetailLevel(14, false, 1, rider, camera, 348)).toBe(0)
    expect(reyDetailLevel(14, true, 0, rider, camera, 348)).toBe(1)
    expect(reyDetailLevel(14, true, 1, rider, camera, 720)).toBe(0)
    const close = new Vector3(0, 0, -5)
    expect(reyDetailLevel(5, true, 1, close, camera, 348)).toBe(0)
    params.set(reyNearPixels.def.id, 0)
    expect(reyDetailLevel(14, true, 1, rider, camera, 348)).toBe(0)
  })

  it('uses camera-space depth and vertical zoom, with the shared distance cap', () => {
    const camera = new PerspectiveCamera(80, 4)
    camera.position.set(14, 0, 0)
    camera.rotation.y = Math.PI / 2
    const offAxis = new Vector3(0, 0, -8)
    expect(reyDetailLevel(camera.position.distanceTo(offAxis), true, 0, offAxis, camera, 348)).toBe(1)
    camera.zoom = 2
    camera.updateProjectionMatrix()
    expect(reyDetailLevel(camera.position.distanceTo(offAxis), true, 1, offAxis, camera, 348)).toBe(0)
    // Moving sideways at a fixed depth does not make a rider smaller in projection.
    const nearDepth = new Vector3(8, 0, -16)
    camera.zoom = 1
    camera.updateProjectionMatrix()
    expect(reyDetailLevel(camera.position.distanceTo(nearDepth), true, 1, nearDepth, camera, 348)).toBe(0)
    camera.aspect = 1
    camera.updateProjectionMatrix()
    expect(reyDetailLevel(camera.position.distanceTo(nearDepth), true, 1, nearDepth, camera, 348)).toBe(0)
    params.set(vehicleDetailNear.def.id, 10)
    expect(reyDetailLevel(camera.position.distanceTo(nearDepth), true, 1, nearDepth, camera, 1080)).toBe(1)
    expect(reyDetailLevel(60, true, 1, offAxis, camera, 1080)).toBe(2)
  })

  it('holds near and middle on their respective sides of the hysteresis band and falls back to shared tiers', () => {
    const camera = new PerspectiveCamera(80, 1)
    const band = new Vector3(0, 0, -10)
    expect(reyDetailLevel(10, true, 0, band, camera, 348)).toBe(0)
    expect(reyDetailLevel(10, true, 1, band, camera, 348)).toBe(1)
    for (const distance of [0, 35, 160]) {
      for (const last of [0, 1, 2] as const) {
        const expected = detailLevel(distance, true, last)
        expect(reyDetailLevel(distance, true, last, band, undefined, 348)).toBe(expected)
        expect(reyDetailLevel(distance, true, last, band, camera, 0)).toBe(expected)
      }
    }
  })

  it('keeps rider and board on the same tier during live updates and compile-ahead', async () => {
    const h = harness()
    const camera = new PerspectiveCamera(80, 767 / 348)
    const canvas = { height: 348 }
    Object.assign(h.game, { camera, renderer: { domElement: canvas } })
    const rey = new Rey(h.game, h.terrain, new Vector3(0, 2, -14))
    rey.isLocal = false
    rey.input.special = true
    camera.position.y = 2
    function expectTier(level: ReyDetail) {
      expect(rey.rig.detail).toBe(level)
      expect(rey.hoverboard.detail).toBe(level)
      expect(rey.hoverboard.deckMesh.visible).toBe(level < 2)
      expect(rey.hoverboard.waveMesh.visible).toBe(level === 0)
    }
    try {
      rey.update(1 / 60, 1)
      expectTier(1)
      const warmed: ReyDetail[] = []
      await rey.prepareLooks(async () => {
        // prepareLooks temporarily reveals the hidden meshes while compiling.
        expect(rey.rig.detail).toBe(rey.hoverboard.detail)
        warmed.push(rey.rig.detail)
      })
      expect(warmed).toEqual([0, 1, 2])
      expectTier(1)
      rey.drawCoveredParts(() => expect(rey.hoverboard.waveMesh.visible).toBe(true))
      expectTier(1)
      vehicleDetail.holdNear = true
      rey.update(1 / 60, 1)
      expectTier(0)
      vehicleDetail.holdNear = false
      rey.update(1 / 60, 1)
      expectTier(1)
      canvas.height = 720
      rey.update(1 / 60, 1)
      expectTier(0)
      canvas.height = 348
      rey.update(1 / 60, 1)
      expectTier(1)
      camera.position.z = 200
      rey.update(1 / 60, 1)
      expectTier(2)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})
