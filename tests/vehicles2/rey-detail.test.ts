import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import { Mesh, PerspectiveCamera, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { vehicleDetail } from '../../src/vehicles/Vehicle'
import { Rey } from '../../src/vehicles/rey/Rey'
import { EnergyHoverboard } from '../../src/vehicles/rey/hoverboard'
import { REY_BOARD_PAD_Z } from '../../src/vehicles/rey/boardContact'
import { reyDetailLevel, type ReyDetail } from '../../src/vehicles/rey/detail'
import { REY_REST_HEIGHT, reyNearPixels } from '../../src/vehicles/rey/params'
import { DETAIL_FAR_RATIO, detailLevel, vehicleDetailNear } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)

const NEAR_DISTANCE = 30
const FAR_DISTANCE = NEAR_DISTANCE * DETAIL_FAR_RATIO

beforeEach(() => {
  const previousPixels = reyNearPixels.value
  const previousNear = vehicleDetailNear.value
  const previousHoldNear = vehicleDetail.holdNear
  params.set(reyNearPixels.def.id, 39)
  params.set(vehicleDetailNear.def.id, NEAR_DISTANCE)
  vehicleDetail.holdNear = false
  return () => {
    params.set(reyNearPixels.def.id, previousPixels)
    params.set(vehicleDetailNear.def.id, previousNear)
    vehicleDetail.holdNear = previousHoldNear
  }
})

describe('Rey’s detail selection', () => {
  it.each([1, 2, 3])('keeps field %i under the same boot and maglev contacts on both water halves', index => {
    const stock = new EnergyHoverboard(undefined, 0), study = new EnergyHoverboard(undefined, index)
    try {
      for (const level of [0, 1] as const) {
        stock.setDetail(level)
        study.setDetail(level)
        const deck = study.deckMesh, baseline = stock.deckMesh.geometry.getAttribute('position')
        const vertices = deck.geometry.getAttribute('position')
        const half = deck.children.find(child => child.userData.waterFarHalf)
        expect(half instanceof Mesh && half.geometry === deck.geometry).toBe(true)
        expect(vertices.count).toBe(baseline.count)
        for (let i = 0; i < vertices.count; i++) {
          const a = new Vector3().fromBufferAttribute(baseline, i)
          const b = new Vector3().fromBufferAttribute(vertices, i)
          expect(Number.isFinite(b.lengthSq())).toBe(true)
          if (Math.abs(a.z) <= REY_BOARD_PAD_Z) expect(b).toEqual(a)
        }
      }
    } finally {
      stock.dispose()
      study.dispose()
    }
  })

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
    for (const distance of [0, (NEAR_DISTANCE + FAR_DISTANCE) / 2, FAR_DISTANCE * 2]) {
      for (const last of [0, 1, 2] as const) {
        const expected = detailLevel(distance, true, last)
        expect(reyDetailLevel(distance, true, last, band, undefined, 348)).toBe(expected)
        expect(reyDetailLevel(distance, true, last, band, camera, 0)).toBe(expected)
      }
    }
  })

  it('keeps both boots seated on a cross slope as a distant rider comes into view', () => {
    const h = harness(9.81, false)
    const slope = .31
    const normal = new Vector3(-slope, 1, 0).normalize()
    h.terrain.heightAt = x => x * slope
    h.terrain.normalAt = (_x, _z, out) => out.copy(normal)
    const camera = new PerspectiveCamera(80, 1)
    Object.assign(h.game, { camera })
    const rey = new Rey(h.game, h.terrain, new Vector3(0, REY_REST_HEIGHT, 0))
    rey.isLocal = false
    const boots = [rey.rig.leftLeg.ankle, rey.rig.rightLeg.ankle]
    const sole = () => boots.map(ankle => ankle.localToWorld(new Vector3(0, -.109, -.039)))
    try {
      let planted: Vector3[] | undefined
      for (const [level, distance] of [[2, FAR_DISTANCE * 2], [1, NEAR_DISTANCE * 2], [0, 3]]) {
        camera.position.z = distance
        rey.update(1 / 60, 1)
        expect(rey.rig.detail).toBe(level)
        const start = planted ?? sole()
        planted = start
        sole().forEach((p, side) => {
          expect(p.distanceTo(start[side])).toBeLessThan(1e-5)
          expect(p.y).toBeCloseTo(slope * p.x, 5)
          const up = new Vector3(0, 1, 0).transformDirection(boots[side].matrixWorld)
          expect(up.dot(normal)).toBeCloseTo(1, 5)
        })
      }
      // He can climb faster than the vertical threshold used to recognise a jump.
      // Running parallel to the slope should still put a boot down.
      const start = rey.footfalls
      const speed = 11
      for (let i = 1; i <= 36; i++) {
        const x = i * speed / 60
        rey.snapPose(new Vector3(x, REY_REST_HEIGHT + slope * x, 0), rey.object.quaternion)
        rey.body.setLinvel({ x: speed, y: speed * slope, z: 0 }, true)
        rey.update(1 / 60, 1)
      }
      expect(rey.footfalls).toBeGreaterThan(start)
    } finally {
      rey.dispose()
      h.world.free()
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
      const deck = rey.hoverboard.deckMesh
      expect(deck.visible).toBe(level < 2)
      expect(rey.hoverboard.waveMesh.visible).toBe(level === 0)
      const farHalf = deck.children.find(child => child.userData.waterFarHalf === true)
      if (farHalf) {
        expect(farHalf).toBeInstanceOf(Mesh)
        if (farHalf instanceof Mesh) expect(farHalf.geometry).toBe(deck.geometry)
      }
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
      camera.position.z = FAR_DISTANCE * 2
      rey.update(1 / 60, 1)
      expectTier(2)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})
