/**
 * Issue #2104: True world-up orbit pivot, always re-aiming at pivot when lifted/offset,
 * smooth inward pull near ground, and lockstep lift release when pitching down.
 *
 * Bugs caught:
 *  - Rotating the chase/orbit camera upward near ground or a hillside and then back down
 *    rotated the angle first and dropped the lens second, pushing the vehicle completely
 *    out of frame.
 *  - Offsetting the orbit pivot along camera-local up shifted the pivot off the vehicle at
 *    steep pitches.
 *  - Near-plane corners dipping underground during steep pitch sweeps near hills or flat ground.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import {
  ChaseCamera,
  camSensitivity,
  nearCornerFactor,
  type CameraVehicle,
} from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import type { Terrain } from '../../src/world/Terrain'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
})

const DT = 1 / 60

function projectVehicle(camera: THREE.PerspectiveCamera, pos: THREE.Vector3): THREE.Vector3 {
  camera.updateMatrixWorld(true)
  camera.updateProjectionMatrix()
  return pos.clone().project(camera)
}

function nearCorners(camera: THREE.PerspectiveCamera): THREE.Vector3[] {
  const hh = camera.near * Math.tan(camera.fov * Math.PI / 360)
  const hw = hh * camera.aspect
  return [[-1, -1], [1, -1], [1, 1], [-1, 1]].map(([sx, sy]) =>
    new THREE.Vector3(sx * hw, sy * hh, -camera.near).applyQuaternion(camera.quaternion).add(camera.position),
  )
}

describe('true-orbit camera pivot, re-aim, inward pull, and lockstep lift release (#2104)', () => {
  it('anchors the orbit pivot strictly on world-up over the vehicle across -80 deg to +75 deg pitch and full yaw', () => {
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, input: { suspended: false } } as unknown as Game
    const terrain = { heightAt: () => -100 } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const obj = new THREE.Object3D()
    obj.position.set(12.5, 25, -8.25)
    const ride = new THREE.Object3D()
    ride.position.set(0, 0.85, 0)
    obj.add(ride)
    obj.updateMatrixWorld(true)
    const veh = {
      kind: 'cyber',
      camOffset: 3.5,
      object: obj,
      ridePosition: ride,
      zorb: { active: false, radius: 0 },
      body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }), translation: () => obj.position },
    } as unknown as CameraVehicle
    chase.setVehicle(veh)
    const internal = chase as unknown as {
      yaw: number
      pitch: number
      shownYaw: number
      shownPitch: number
      pivot: THREE.Vector3
    }

    for (const yawDeg of [0, 45, 90, 150, 210, 300]) {
      for (const pitchDeg of [-80, -45, -15, 0, 20, 45, 75]) {
        internal.yaw = internal.shownYaw = (yawDeg * Math.PI) / 180
        internal.pitch = internal.shownPitch = (pitchDeg * Math.PI) / 180
        for (let i = 0; i < 6; i++) chase.update(DT)
        expect(internal.pivot.x, `yaw=${yawDeg} pitch=${pitchDeg} pivot.x`).toBeCloseTo(obj.position.x, 5)
        expect(internal.pivot.z, `yaw=${yawDeg} pitch=${pitchDeg} pivot.z`).toBeCloseTo(obj.position.z, 5)
        expect(internal.pivot.y, `yaw=${yawDeg} pitch=${pitchDeg} pivot.y`).toBeGreaterThan(obj.position.y + 1.2)
        const ndc = projectVehicle(camera, obj.position)
        expect(ndc.z, `yaw=${yawDeg} pitch=${pitchDeg} in front of camera`).toBeGreaterThan(-1)
        expect(ndc.z, `yaw=${yawDeg} pitch=${pitchDeg} before far plane`).toBeLessThan(1)
        expect(Math.abs(ndc.x), `yaw=${yawDeg} pitch=${pitchDeg} horizontally centered`).toBeLessThan(0.05)
        expect(Math.abs(ndc.y), `yaw=${yawDeg} pitch=${pitchDeg} inside vertical frustum`).toBeLessThan(0.85)
      }
    }

    // Paused orbit also keeps the pivot strictly on world-up over the vehicle.
    chase.orbitWhilePaused(120, -250)
    expect(internal.pivot.x).toBeCloseTo(obj.position.x, 5)
    expect(internal.pivot.z).toBeCloseTo(obj.position.z, 5)
    chase.orbitWhilePaused(-80, 320)
    expect(internal.pivot.x).toBeCloseTo(obj.position.x, 5)
    expect(internal.pivot.z).toBeCloseTo(obj.position.z, 5)
    chase.dispose()
  })

  it.each([
    ['flat ground', () => 0, 'buggy', 6.25],
    ['flat ground close cyber', () => 0, 'cyber', 2.4],
    ['steep Mire hillside behind cyber', (_x: number, z: number) => Math.max(0, (z - 0.5) * 0.55), 'cyber', 2.4],
    ['steep 30 deg bank behind buggy', (_x: number, z: number) => Math.max(0, z * Math.tan((30 * Math.PI) / 180)), 'buggy', 6.25],
  ] as const)(
    'keeps vehicle strictly in frame with lockstep lift release and zero ground penetration during pitch-up then pitch-down (%s)',
    (_label, heightAt, kind, camDist) => {
      const { world, game, terrain } = harness(0, false)
      const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.5, 2000)
      Object.assign(game, { camera })
      terrain.heightAt = heightAt
      terrain.liquidHeightAt = () => -Infinity
      // Flat floor collider under the vehicle so physics hull/ray probes are realistic.
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(100, 1, 100)
          .setTranslation(0, -1, 0)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
      )
      world.step()
      params.set('camera.distance', camDist)
      const v = createVehicle(game, terrain, kind, new THREE.Vector3(0, 1, 0), 0, 0)
      const at = new THREE.Vector3(0, heightAt(0, 0) + v.restHeight(), 0)
      const rot = new THREE.Quaternion()
      v.object.position.copy(at)
      v.snapPose(at, rot)
      world.step()

      const chase = new ChaseCamera(game, terrain)
      const internal = chase as unknown as { lift: number; pivot: THREE.Vector3 }
      const dragDeg = (deg: number) => chase.look(0, (-10 * deg) / camSensitivity.value)

      const assertFrame = (phase: string, step: number) => {
        const ndc = projectVehicle(camera, v.object.position)
        expect(Number.isFinite(ndc.x + ndc.y + ndc.z), `${phase}#${step} finite ndc`).toBe(true)
        expect(ndc.z, `${phase}#${step} in front of near plane`).toBeGreaterThan(-1)
        expect(ndc.z, `${phase}#${step} before far plane`).toBeLessThan(1)
        expect(Math.abs(ndc.x), `${phase}#${step} centered X`).toBeLessThan(0.35)
        expect(ndc.y, `${phase}#${step} inside vertical frustum top`).toBeLessThan(0.85)
        expect(ndc.y, `${phase}#${step} inside vertical frustum bottom`).toBeGreaterThan(-0.85)

        // All four near-plane corners stay strictly above terrain.
        const corners = nearCorners(camera)
        for (let c = 0; c < corners.length; c++) {
          const g = heightAt(corners[c].x, corners[c].z)
          expect(corners[c].y, `${phase}#${step} near corner ${c} above terrain`).toBeGreaterThanOrEqual(g - 0.02)
        }
        const r = camera.near * nearCornerFactor(camera.fov, camera.aspect)
        expect(camera.position.y, `${phase}#${step} eye above local ground`).toBeGreaterThanOrEqual(
          heightAt(camera.position.x, camera.position.z) + Math.min(0.25, r * 0.5),
        )
      }

      try {
        chase.setVehicle(v)
        for (let i = 0; i < 30; i++) {
          chase.update(DT)
          assertFrame('settle', i)
        }
        const levelY = camera.position.y

        // Phase 1: Pitch steeply upward (+75 deg drag).
        for (let i = 0; i < 50; i++) {
          dragDeg(1.5)
          chase.update(DT)
          assertFrame('pitch-up', i)
        }
        for (let i = 0; i < 25; i++) {
          chase.update(DT)
          assertFrame('hold-up', i)
        }
        const peakUpY = camera.position.y

        // Phase 2: Rotate back down (-100 deg drag, past level to looking down from above).
        let sawPitchDownResponse = false
        const startDownFwdY = camera.getWorldDirection(new THREE.Vector3()).y
        let prevY = camera.position.y
        let maxDropAfterStop = 0
        for (let i = 0; i < 45; i++) {
          dragDeg(-2.0)
          chase.update(DT)
          assertFrame('pitch-down', i)
          if (i < 5 && camera.getWorldDirection(new THREE.Vector3()).y < startDownFwdY - 0.02) {
            sawPitchDownResponse = true
          }
          prevY = camera.position.y
        }
        // Immediate downward pitch response (no dead-zone lag unwinding invisible pitch windup).
        expect(sawPitchDownResponse, 'camera responds immediately on downward drag').toBe(true)

        // Phase 3: Settle after stopping downward drag — lift must already be released in lockstep,
        // NOT floating high and dropping slowly for 2 seconds ("rotate first, drop second").
        const yAtDragEnd = prevY
        for (let i = 0; i < 40; i++) {
          chase.update(DT)
          assertFrame('post-down-settle', i)
          maxDropAfterStop = Math.max(maxDropAfterStop, yAtDragEnd - camera.position.y)
        }
        expect(internal.lift, 'lift released promptly after downward pitch').toBeLessThan(0.15)
        expect(maxDropAfterStop, 'no late vertical drop after downward rotation stops').toBeLessThan(0.6)
        // On flat ground, pitching upward must not float the camera metres above level height.
        if (heightAt(0, 5) === 0) {
          expect(peakUpY, 'flat ground upward pitch does not rocket above level').toBeLessThanOrEqual(levelY + 0.1)
        }
      } finally {
        chase.dispose()
        v.dispose()
        world.free()
      }
    },
  )

  it('keeps non-corridor mock orbit targets cleanly framed with lockstep lift release on steep terrain', () => {
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, input: { suspended: false } } as unknown as Game
    const heightAt = (_x: number, z: number) => Math.max(0, z * 0.5)
    const terrain = { heightAt } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const obj = new THREE.Object3D()
    obj.position.set(0, 1, 0)
    const ride = new THREE.Object3D()
    ride.position.set(0, 0.85, 0)
    obj.add(ride)
    obj.updateMatrixWorld(true)
    const veh = {
      kind: 'cyber',
      camOffset: 3.5,
      object: obj,
      ridePosition: ride,
      zorb: { active: false, radius: 0 },
      body: { isValid: () => true, linvel: () => ({ x: 0, y: 0, z: 0 }), translation: () => obj.position },
    } as unknown as CameraVehicle
    params.set('camera.distance', 2.4)
    chase.setVehicle(veh)
    for (let i = 0; i < 30; i++) chase.update(DT)

    // Pitch steeply up then steeply back down: vehicle center stays in frame every single frame.
    for (let i = 0; i < 40; i++) {
      chase.look(0, (-20) / camSensitivity.value)
      chase.update(DT)
      const ndc = projectVehicle(camera, obj.position)
      expect(ndc.z).toBeGreaterThan(-1)
      expect(ndc.z).toBeLessThan(1)
      expect(Math.abs(ndc.x)).toBeLessThan(0.25)
      expect(Math.abs(ndc.y)).toBeLessThan(0.85)
    }
    for (let i = 0; i < 50; i++) {
      chase.look(0, 20 / camSensitivity.value)
      chase.update(DT)
      const ndc = projectVehicle(camera, obj.position)
      expect(ndc.z).toBeGreaterThan(-1)
      expect(ndc.z).toBeLessThan(1)
      expect(Math.abs(ndc.x)).toBeLessThan(0.25)
      expect(Math.abs(ndc.y)).toBeLessThan(0.85)
    }
    chase.dispose()
  })

  it('preserves smooth hill-crest lift damping during automatic driving without manual pitch input', () => {
    const camera = new THREE.PerspectiveCamera(80, 16 / 9, 0.1, 1000)
    const game = { camera, input: { suspended: false } } as unknown as Game
    // A bump behind the car at z > 5 that drops off after the car passes z = -20.
    const heightAt = (_x: number, z: number) => (z > -2 && z < 8 ? 3.5 : 0)
    const terrain = { heightAt } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const vel = { x: 0, y: 0, z: -15 }
    const obj = new THREE.Object3D()
    obj.position.set(0, 1, -3)
    const veh = {
      kind: 'buggy',
      camOffset: 3,
      object: obj,
      body: { isValid: () => true, linvel: () => vel, translation: () => obj.position },
    } as unknown as CameraVehicle
    chase.setVehicle(veh)
    const internal = chase as unknown as { lift: number }
    // Drive across the mound so lift ramps up, then continue past it so wanted lift drops to 0.
    let peakLift = 0
    let decayStepChecked = false
    for (let i = 0; i < 90; i++) {
      obj.position.z -= 15 * DT
      chase.update(DT)
      const prevLift = peakLift
      if (internal.lift > peakLift) peakLift = internal.lift
      if (!decayStepChecked && obj.position.z < -14 && internal.lift > 0.3) {
        const before = internal.lift
        obj.position.z -= 15 * DT
        chase.update(DT)
        // Smooth hill-crest damping (~ease=2, ~0.967 per 60 Hz frame), not an instant lockstep snap.
        expect(internal.lift).toBeGreaterThan(before * 0.9)
        expect(internal.lift).toBeLessThan(before)
        decayStepChecked = true
        break
      }
      void prevLift
    }
    expect(peakLift).toBeGreaterThan(0.5)
    expect(decayStepChecked).toBe(true)
    chase.dispose()
  })
})
