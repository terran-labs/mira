import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { Object3D, PerspectiveCamera, Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { CameraDirector } from '../../src/core/CameraDirector'
import {
  CAMERA_MODE,
  ChaseCamera,
  castCeilingClearance,
  clipCameraAgainstWorld,
  placeCurvedCamera,
  type CameraVehicle,
} from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { Input } from '../../src/core/Input'
import { ThrottleLatch } from '../../src/core/ThrottleLatch'
import type { Terrain } from '../../src/world/Terrain'

const DT = 1 / 60

function makeVehicle(at: Vector3, heading: number, vel: Vector3) {
  const object = new Object3D()
  object.position.copy(at)
  object.rotation.set(0, heading, 0)
  object.updateMatrixWorld(true)
  const ridePos = new Object3D()
  ridePos.position.set(0, 1.1, 0)
  object.add(ridePos)
  const velocity = vel.clone()
  const vehicle = {
    kind: 'buggy',
    camOffset: 3,
    object,
    ridePosition: ridePos,
    teleportSeq: 0,
    body: {
      isValid: () => true,
      translation: () => ({ x: object.position.x, y: object.position.y, z: object.position.z }),
      linvel: () => ({ x: velocity.x, y: velocity.y, z: velocity.z }),
    },
  }
  return { vehicle: vehicle as unknown as CameraVehicle & { teleportSeq: number }, object, velocity }
}

function makeHarness(wrapSize = 2048, world?: unknown) {
  const camera = new PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  const game = { camera, input: { suspended: false, typing: false }, world } as unknown as Game
  const terrain = { heightAt: () => 0, wrapSize } as unknown as Terrain
  const chase = new ChaseCamera(game, terrain)
  return { camera, chase, terrain }
}

describe('ChaseCamera portal transit snap, toroidal seam continuity, and non-finite guards', () => {
  beforeEach(() => {
    for (const p of params.all().filter(p => p.def.group === 'Camera')) params.set(p.def.id, p.def.default)
  })
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('keeps a landing view through the descent and follows the driver again on departure (#1725)', () => {
    const { camera, chase } = makeHarness()
    const { vehicle, object, velocity } = makeVehicle(new Vector3(0, 1, 0), 0, new Vector3())
    chase.setVehicle(vehicle)
    chase.arrivalYaw = 0.2
    chase.setCinematicPose(new Vector3(0, 40, 20), object.position)
    chase.update(DT)
    chase.clearCinematicPose()
    chase.update(DT)
    const yaw = () => Math.atan2(camera.position.x - object.position.x, camera.position.z - object.position.z)
    expect(yaw()).toBeCloseTo(0.2)
    expect(object.rotation.y).toBe(0)
    velocity.z = -12
    for (let i = 0; i < 180; i++) {
      object.position.addScaledVector(velocity, DT)
      object.updateMatrixWorld(true)
      chase.update(DT)
    }
    expect(yaw()).toBeCloseTo(0)
    chase.dispose()
  })

  it('snapBehind clears stale pre-portal velocity, rockAhead angular rates, and active blends on 180-degree short portal transit', () => {
    const { camera, chase } = makeHarness()
    const { vehicle, object, velocity } = makeVehicle(new Vector3(0, 1, 0), -Math.PI / 2, new Vector3(30, 0, 0))
    chase.setVehicle(vehicle)
    for (let i = 0; i < 60; i++) {
      object.position.addScaledVector(velocity, DT)
      object.updateMatrixWorld(true)
      chase.update(DT)
    }

    // Start a blend from far away (e.g. exiting Daydream/LivePhoto right before portal entry).
    chase.setCinematicPose(new Vector3(-500, 40, -500), new Vector3(0, 1, 0), 55)
    chase.update(DT)
    chase.clearCinematicPose(1.2)
    chase.update(DT)

    // Short 15 m portal transit reversing heading 180 degrees (+X -> -X).
    const exitPos = object.position.clone().add(new Vector3(15, 0, 0))
    const exitRot = new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2)
    object.position.copy(exitPos)
    object.quaternion.copy(exitRot)
    object.updateMatrixWorld(true)
    velocity.set(-30, 0, 0)
    vehicle.teleportSeq++
    chase.snapBehind(exitRot)

    const internal = chase as unknown as {
      steady: Vector3
      yawRate: number
      pitchRate: number
      blend: unknown
    }
    expect(internal.blend).toBeNull()
    expect(internal.steady.x).toBeCloseTo(-30, 4)
    expect(internal.yawRate).toBe(0)
    expect(internal.pitchRate).toBe(0)

    // Frame 1 and Frame 2 after snap must sit cleanly behind the -X exit (+X side) with no blend smear or yawRate spike.
    chase.update(DT)
    expect(camera.position.x).toBeGreaterThan(exitPos.x + 5)
    expect(Math.abs(camera.position.z - exitPos.z)).toBeLessThan(1)
    object.position.addScaledVector(velocity, DT)
    object.updateMatrixWorld(true)
    chase.update(DT)
    expect(Math.abs(internal.yawRate)).toBeLessThan(1)
    expect(camera.position.x).toBeGreaterThan(object.position.x + 5)
    chase.dispose()
  })

  it('resets behind the vehicle on short teleportSeq changes even without snapBehind and avoids frame-2 rockAhead rate spikes', () => {
    const { camera, chase } = makeHarness()
    const { vehicle, object, velocity } = makeVehicle(new Vector3(0, 1, 0), 0, new Vector3(0, 0, -15))
    chase.setVehicle(vehicle)
    for (let i = 0; i < 45; i++) {
      object.position.addScaledVector(velocity, DT)
      object.updateMatrixWorld(true)
      chase.update(DT)
    }

    // Short 10 m teleport (well under the 50 m distance threshold) flipping heading 180 degrees.
    object.position.z += 10
    object.rotation.set(0, Math.PI, 0)
    object.updateMatrixWorld(true)
    velocity.set(0, 0, 15)
    vehicle.teleportSeq++

    chase.update(DT)
    // Facing +Z means behind the vehicle is -Z.
    expect(camera.position.z).toBeLessThan(object.position.z - 5)

    // Frame 2 must not experience a pi / dt angular-velocity spike in rockAhead().
    const internal = chase as unknown as { yawRate: number; pitchRate: number }
    object.position.addScaledVector(velocity, DT)
    object.updateMatrixWorld(true)
    chase.update(DT)
    expect(Math.abs(internal.yawRate)).toBeLessThan(1)
    expect(Math.abs(internal.pitchRate)).toBeLessThan(1)
    chase.dispose()
  })

  it.each([
    [CAMERA_MODE.orbit, 'orbit'],
    [CAMERA_MODE.ride, 'ride'],
  ] as const)('keeps unwrapped camera motion continuous across +/-1024 m seam shift (%s)', (mode, _label) => {
    params.set('camera.mode', mode)
    const { camera, chase } = makeHarness(2048)
    const vel = new Vector3(24, 0, 0)
    const { vehicle, object } = makeVehicle(new Vector3(1020, 1, 12), -Math.PI / 2, vel)
    chase.setVehicle(vehicle)
    for (let i = 0; i < 30; i++) {
      object.position.addScaledVector(vel, DT)
      object.updateMatrixWorld(true)
      chase.update(DT)
    }

    const prevUnwrapped = camera.position.clone()
    let totalShiftX = 0
    let maxStep = 0
    for (let i = 0; i < 45; i++) {
      object.position.addScaledVector(vel, DT)
      if (object.position.x > 1028) {
        object.position.x -= 2048
        totalShiftX += 2048
        chase.shift(-2048, 0)
      }
      object.updateMatrixWorld(true)
      chase.update(DT)
      const unwrapped = camera.position.clone()
      unwrapped.x += totalShiftX
      maxStep = Math.max(maxStep, unwrapped.distanceTo(prevUnwrapped))
      prevUnwrapped.copy(unwrapped)
      expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true)
      expect(Number.isFinite(camera.quaternion.x + camera.quaternion.y + camera.quaternion.z + camera.quaternion.w)).toBe(true)
    }
    expect(totalShiftX).toBe(2048)
    expect(maxStep).toBeLessThan(1.0)
    chase.dispose()
  })

  it('resists NaN/Infinity dt, shift, and Rapier probe inputs without poisoning camera state', () => {
    const castShape = vi.fn(() => null)
    const castRay = vi.fn(() => null)
    const { camera, chase } = makeHarness(2048, { castShape, castRay })
    const { vehicle } = makeVehicle(new Vector3(10, 2, -5), 0, new Vector3(0, 0, -5))
    chase.setVehicle(vehicle)
    chase.update(DT)
    const before = camera.position.clone()

    chase.shift(Number.NaN, 0)
    chase.shift(0, Number.POSITIVE_INFINITY)
    chase.update(Number.NaN)
    chase.update(Number.POSITIVE_INFINITY)
    chase.update(-0.5)
    expect(Number.isFinite(camera.position.x + camera.position.y + camera.position.z)).toBe(true)
    expect(Number.isFinite(camera.quaternion.x + camera.quaternion.y + camera.quaternion.z + camera.quaternion.w)).toBe(true)
    expect(camera.position.distanceTo(before)).toBeLessThan(1)

    const eye = new Vector3(Number.NaN, 2, 0)
    placeCurvedCamera(new Vector3(0, 0, 0), eye, 500)
    expect(Number.isNaN(eye.x)).toBe(true)

    castShape.mockClear()
    castRay.mockClear()
    expect(clipCameraAgainstWorld({ castShape } as never, new Vector3(0, 0, 0), new Vector3(Number.NaN, 1, 2), 0.3)).toBe(false)
    expect(castShape).not.toHaveBeenCalled()
    expect(castCeilingClearance({ castRay } as never, Number.NaN, 1, 2, 10)).toBe(Infinity)
    expect(castRay).not.toHaveBeenCalled()
    chase.dispose()
  })
})

describe('CameraDirector non-finite guards and teleport flyby cut', () => {
  it('sanitizes non-finite dt and velocity and cuts stale flyby anchors on teleport', () => {
    const director = new CameraDirector()
    const terrain = { heightAt: () => 0 }
    const pos = new Vector3()
    const target = new Vector3()
    director.start()
    // Advance past initial 8s chase into orbit shot.
    director.update(8.1, new Vector3(0, 1, 0), { x: 0, y: 0, z: -20 }, terrain, pos, target)
    expect(director.shot).toBe('orbit')

    // Non-finite dt and velocity must never write NaN into position or target.
    expect(director.update(Number.NaN, new Vector3(0, 1, 0), { x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY }, terrain, pos, target)).toBe(true)
    expect(Number.isFinite(pos.x + pos.y + pos.z)).toBe(true)
    expect(Number.isFinite(target.x + target.y + target.z)).toBe(true)

    // Non-finite vehicle coordinates cleanly yield false.
    expect(director.update(0.016, new Vector3(Number.NaN, 1, 0), { x: 0, y: 0, z: -20 }, terrain, pos, target)).toBe(false)

    // Advance into flyby shot (orbit 12s + chase 6s).
    director.update(12.1, new Vector3(0, 1, 0), { x: 0, y: 0, z: -20 }, terrain, pos, target)
    director.update(6.1, new Vector3(0, 1, 0), { x: 0, y: 0, z: -20 }, terrain, pos, target)
    expect(director.shot).toBe('flyby')
    // Place flyby anchor ahead at z ~= -55.
    expect(director.update(0.1, new Vector3(0, 1, 0), { x: 0, y: 0, z: -20 }, terrain, pos, target)).toBe(true)
    // Teleport 400 m behind the anchor: director must cut immediately instead of staring across the map.
    expect(director.update(0.1, new Vector3(0, 1, 400), { x: 0, y: 0, z: -20 }, terrain, pos, target)).toBe(false)
    expect(director.shot).toBe('crane')
  })
})

describe('Input editable-target isolation and non-finite touch/throttle sanitization', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('ignores keyboard and mouse side-roll events targeting <select> or contentEditable elements', () => {
    const win = new EventTarget() as unknown as Window
    class FakeSelect extends EventTarget {}
    vi.stubGlobal('HTMLSelectElement', FakeSelect)
    vi.stubGlobal('navigator', {})
    const input = new Input(win)

    const selectEl = new FakeSelect()
    const spacePrevented = vi.fn()
    const spaceEv = Object.assign(new Event('keydown'), { code: 'Space', repeat: false, preventDefault: spacePrevented })
    Object.defineProperty(spaceEv, 'target', { value: selectEl })
    win.dispatchEvent(spaceEv)
    expect(spacePrevented).not.toHaveBeenCalled()
    expect(input.state.special).toBe(false)

    const editableEl = { isContentEditable: true }
    const zEv = Object.assign(new Event('keydown'), { code: 'KeyZ', repeat: false })
    Object.defineProperty(zEv, 'target', { value: editableEl })
    win.dispatchEvent(zEv)
    expect(input.state.zorb).toBe(false)

    const rollPrevented = vi.fn()
    const rollEv = Object.assign(new Event('pointerdown'), { button: 4, preventDefault: rollPrevented })
    Object.defineProperty(rollEv, 'target', { value: selectEl })
    win.dispatchEvent(rollEv)
    expect(rollPrevented).not.toHaveBeenCalled()
    expect(input.poll().w).toBe(0)
  })

  it('sanitizes non-finite sampleTouchDrive values and throttleEdge timestamps', () => {
    const win = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    const input = new Input(win)
    const latch = new ThrottleLatch()

    input.sampleTouchDrive(Number.NaN, 1000)
    expect(input.external.y).toBe(0)
    input.sampleTouchDrive(Number.POSITIVE_INFINITY, 1050)
    expect(input.external.y).toBe(0)

    input.throttleEdge('KeyE', 1, 'press', Number.NaN)
    const cmd = { ...input.poll() }
    latch.apply(input, cmd, true, DT)
    expect(Number.isFinite(cmd.z)).toBe(true)
    expect(latch.value).toBeNull()
  })
})
