
import { beforeAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { REY_BOARD_CAMBER, REY_BOARD_Y } from '../../src/vehicles/rey/boardContact'
import { ReyMotion, type ReyMotionInput, type ReyMotionRig } from '../../src/vehicles/rey/motion'
import { REY_REST_HEIGHT, reyHoverHeight } from '../../src/vehicles/rey/params'
import { trackedAcrossWater } from '../../src/world/water/acrossSurface'
import { harness } from './harness'

beforeAll(initPhysics)

const basePose: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function sole(ankle: T.Object3D): T.Vector3 {
  return ankle.localToWorld(new T.Vector3(0, -0.109, -0.039))
}

function rigFixture() {
  const source = new ReyRig()
  // Exercise the production joint coordinates while the motion and sculpt branches are separate.
  const rig = source as unknown as ReyMotionRig
  return { rig, motion: new ReyMotion(), dispose: () => source.dispose() }
}

describe('Rey’s planted gait', () => {
  it('keeps a world-space support foot during forward, backward and sideways steps on a slope', () => {
    for (const [dx, dz] of [[0, -1], [0, 1], [1, 0]]) {
      const { rig, motion, dispose } = rigFixture()
      try {
        const height = (x: number, z: number) => x * 0.15 + z * 0.1
        const pose: ReyPoseInput & ReyMotionInput = {
          ...basePose, forwardSpeed: -3 * dz, lateralSpeed: 3 * dx, speed: 3,
          terrain(x, z, _y, out) {
            out.point.set(x, height(x, z), z)
            out.normal.set(-0.15, 1, -0.1).normalize()
            return true
          },
        }
        let previous = [new T.Vector3(), new T.Vector3()]
        let plants = 0
        let lifted = 0
        for (let frame = 0; frame < 95; frame++) {
          const x = dx * frame * 0.05, z = dz * frame * 0.05
          rig.object.position.set(x, height(x, z) + REY_REST_HEIGHT, z)
          motion.update({ ...pose, reset: frame === 0 }, rig)
          const feet = [sole(rig.leftLeg.ankle), sole(rig.rightLeg.ankle)]
          let held = false
          let clear = false
          for (const [i, foot] of feet.entries()) {
            const gap = foot.y - height(foot.x, foot.z)
            expect(gap).toBeGreaterThan(-0.015)
            held ||= Math.abs(gap) < 0.015 && foot.distanceTo(previous[i]) < 0.005
            clear ||= gap > 0.04
          }
          if (held) plants++
          if (clear) lifted++
          previous = feet
        }
        expect(plants).toBeGreaterThan(60)
        expect(lifted).toBeGreaterThan(15)
      } finally {
        dispose()
      }
    }
  })

  it('holds both soles at the banked deck through steering and crouch without applying body bank twice', () => {
    const { rig, motion, dispose } = rigFixture()
    try {
      rig.object.position.y = 1.5
      rig.object.rotation.z = 0.43
      for (const crouch of [0, 0.5, 1]) {
        motion.update({ ...basePose, boardActive: true, boardBlend: 1, bankRad: 0.43, physicalBank: true, steer: 0.8, crouch }, rig)
        expect(rig.boardAnchor.rotation.z).toBe(0)
        expect(rig.boardAnchor.position.y).toBeCloseTo(REY_BOARD_Y)
        for (const leg of [rig.leftLeg, rig.rightLeg]) {
          const point = rig.boardAnchor.worldToLocal(sole(leg.ankle))
          expect(point.y).toBeCloseTo(REY_BOARD_CAMBER, 3)
          expect(Math.abs(point.z)).toBeGreaterThan(0.25)
          expect(Math.abs(point.x)).toBeLessThan(0.06)
        }
      }
    } finally {
      dispose()
    }
  })
})

describe('Rey’s board support', () => {
  it('hovers without thrust over a ledge whose centre projection has no supporting collider', () => {
    const h = harness(9.81, false)
    h.terrain.heightAt = () => -12
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(4, 0.3, 0.5)
      .setTranslation(0, -0.3, -0.82).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(4, 0.3, 0.5)
      .setTranslation(0, -0.3, 0.82).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
    h.world.step()
    const rey = new Rey(h.game, h.terrain, new T.Vector3(0, reyHoverHeight.value - REY_BOARD_Y, 0))
    try {
      rey.input.special = true
      rey.input.y = 1
      h.step(rey, 120)
      const { x, y, z } = rey.body.translation()
      expect(y).toBeGreaterThan(-REY_BOARD_Y)
      expect(Math.hypot(x, z)).toBeLessThan(0.1)
      expect(rey.wheelsGrounded).toBeGreaterThan(0)
      expect(rey.getWaterWheels()).toHaveLength(2)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })

  it('hands detail off cleanly and preserves water registration and covered near draws', () => {
    const h = harness()
    const rey = new Rey(h.game, h.terrain, new T.Vector3(0, 2, 0))
    try {
      const board = rey.hoverboard
      const nearTriangles = (board.deckMesh.geometry.index!.count + board.waveMesh.geometry.index!.count) / 3
      expect(nearTriangles).toBeLessThanOrEqual(720)
      board.setDetail(1)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(false)
      board.setDetail(2)
      expect(board.deckMesh.visible).toBe(false)
      expect(board.waveMesh.visible).toBe(false)
      expect(trackedAcrossWater().has(board.deckMesh)).toBe(true)
      expect(trackedAcrossWater().has(board.waveMesh)).toBe(true)
      rey.drawCoveredParts(() => {
        expect(board.detail).toBe(0)
        expect(board.object.visible).toBe(true)
        expect(board.waveMesh.visible).toBe(true)
      })
      expect(board.detail).toBe(2)
      expect(board.deckMesh.visible).toBe(false)
      expect(board.object.visible).toBe(false)
      board.setDetail(0)
      expect(board.deckMesh.visible).toBe(true)
      expect(board.waveMesh.visible).toBe(true)
      expect(rey.ridePosition.position.y).toBeGreaterThan(rey.noseLocal(new T.Vector3()).y)
      expect(rey.noseLocal(new T.Vector3()).z).toBeLessThan(rey.towHitchLocal(new T.Vector3()).z)
      expect(rey.object.userData.ownLamps).toBe(true)
      expect(rey.rig.head.userData.hideInRide).toBe(true)
    } finally {
      rey.dispose()
      h.world.free()
    }
  })
})
