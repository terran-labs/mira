import { beforeAll, expect, it, onTestFinished } from 'vitest'
import { PerspectiveCamera, Quaternion, Vector3, type Object3D } from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { maxPitch, maxYaw, minPitch } from '../../src/vehicles/rey/headLook'
import { ReyDriver } from '../../src/vehicles/drivers/ReyDriver'
import { OMEGA_SEAT } from '../../src/vehicles/omega/omegaBody'
import { harness } from './harness'

beforeAll(initPhysics)

const idle: ReyPoseInput = {
  dt: 1 / 60, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

function sight(head: Object3D) {
  return new Vector3(0, 0, -1).applyQuaternion(head.getWorldQuaternion(new Quaternion()))
}

const modes: [string, Partial<ReyPoseInput>][] = [
  ['standing', {}], ['walking', { speed: 2, forwardSpeed: 2 }],
  ['running', { speed: 8, forwardSpeed: 8 }], ['crouching', { crouch: 1 }],
  ['surfing', { boardActive: true, boardBlend: 1, speed: 10, forwardSpeed: 10 }],
  ['swimming', { swimming: true, grounded: false }],
  ['gliding', { glideBlend: .35, grounded: false, speed: 10, forwardSpeed: 10 }],
]

it.each(modes)('follows the view gradually while %s', (_, mode) => {
  const rig = new ReyRig(), camera = new PerspectiveCamera()
  onTestFinished(() => rig.dispose())
  const frame = (frames: number) => {
    for (let i = 0; i < frames; i++) rig.update({ ...idle, ...mode, camera })
    return sight(rig.head)
  }
  camera.rotation.set(-.34, -.5, 0, 'YXZ')
  const right = frame(50)
  camera.rotation.set(.25, .56, 0, 'YXZ')
  const first = frame(1), left = frame(49)
  expect(right.x).toBeGreaterThan(0)
  expect(first.x).toBeGreaterThan(0)
  expect(left.x).toBeLessThan(0)
  expect(left.y).toBeGreaterThan(right.y)
  expect(first.distanceTo(right)).toBeLessThan(first.distanceTo(left))
})

it.each(['standing', 'driving'])('keeps the neck inside its limits through a full orbit while %s', mode => {
  const driver = mode === 'driving' ? new ReyDriver(OMEGA_SEAT) : undefined
  const rig = driver?.rig ?? new ReyRig(), camera = new PerspectiveCamera()
  onTestFinished(() => rig.dispose())
  let last = sight(rig.head)
  for (let degree = 0; degree <= 360; degree++) {
    const yaw = degree * Math.PI / 180
    camera.rotation.set(.9 * Math.sin(2 * yaw), yaw, 0, 'YXZ')
    if (driver) driver.update(.7, 1, idle.dt, 0, camera)
    else rig.update({ ...idle, camera })
    const next = sight(rig.head)
    expect(Math.abs(rig.head.rotation.y)).toBeLessThanOrEqual(maxYaw + 1e-6)
    expect(rig.head.rotation.x).toBeGreaterThanOrEqual(minPitch - 1e-6)
    expect(rig.head.rotation.x).toBeLessThanOrEqual(maxPitch + 1e-6)
    expect(next.dot(last)).toBeGreaterThan(.99)
    expect(next.z).toBeLessThan(0)
    if (degree === 180) expect(Math.abs(next.x)).toBeLessThan(.2)
    last = next
  }
})

it('yields to a Yeti and a moving hook, then returns to the local view without jumping', () => {
  const h = harness(), camera = new PerspectiveCamera()
  Object.assign(h.game, { camera })
  const rey = new Rey(h.game, h.terrain, new Vector3(0, 1, 0))
  let nearby = false
  const remove = registerWildlifeSource(visit => {
    if (nearby) visit(3, 0, -3, 1, 2, 'glacial-yeti', 'a Yeti family', true, 14)
  })
  onTestFinished(() => { remove(); rey.dispose(); h.world.free() })
  const frame = (frames: number, hook?: Vector3) => {
    for (let i = 0; i < frames; i++) {
      if (hook) rey.reyAttention.trackGrapple(hook)
      rey.update(idle.dt, 1)
    }
    return sight(rey.rig.head).x
  }
  camera.rotation.y = .7
  expect(frame(45)).toBeLessThan(0)
  nearby = true
  expect(frame(1)).toBeLessThan(0)
  expect(frame(30)).toBeGreaterThan(0)
  nearby = false
  expect(frame(1)).toBeGreaterThan(0)
  expect(frame(30)).toBeLessThan(0)
  expect(frame(30, new Vector3(4, 3, -3))).toBeGreaterThan(0)
  expect(frame(1)).toBeGreaterThan(0)
  expect(frame(30)).toBeLessThan(0)
})
