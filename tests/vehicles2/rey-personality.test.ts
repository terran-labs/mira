import { beforeAll, expect, it, vi } from 'vitest'
import { Group, Vector3, type Mesh, type Material } from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { initPhysics } from '../../src/core/physics'
import { registerWildlifeSource } from '../../src/world/wildlifeRegistry'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Rey } from '../../src/vehicles/rey/Rey'
import { ReyRig, type ReyPoseInput } from '../../src/vehicles/rey/ReyRig'
import { ReyAttention } from '../../src/vehicles/rey/attention'
import { OmegaBody } from '../../src/vehicles/omega/omegaBody'
import { mergedSurfaces } from '../../src/vehicles/skins/mergeStatic'
import { harness } from './harness'

beforeAll(initPhysics)

const idle: ReyPoseInput = {
  dt: 1 / 30, speed: 0, forwardSpeed: 0, lateralSpeed: 0, verticalSpeed: 0, steer: 0,
  grounded: true, boardBlend: 0, bankRad: 0, glideBlend: 0, towed: false, crouch: 0,
}

it('looks across a seam, then answers a rider before watching the animal again', () => {
  const attention = new ReyAttention()
  const rey = { object: new Group(), waving: false } as Vehicle
  const visitor = { object: new Group(), waving: true, kind: 'rey' } as Vehicle
  rey.object.position.x = 49
  visitor.object.position.set(46, 1, -4)
  const remove = registerWildlifeSource(visit => visit(-49, .12, -2, .2, undefined, undefined, undefined, true, 4))
  try {
    const look = attention.update(.1, rey, [rey], 100, true)!
    expect(look.right).toBeGreaterThan(0)
    expect(look.up).toBeLessThan(0)
    rey.waving = true
    const reply = attention.update(.1, rey, [rey, visitor], 100, false)!
    expect(reply.right).toBeLessThan(0)
    expect(reply.up).toBeGreaterThan(0)
    visitor.object.visible = false
    expect(attention.update(.2, rey, [visitor], 100, false)!.right).toBeGreaterThan(0)
  } finally { remove() }
})

it('keeps the ride camera and boot contacts independent of a returned look', () => {
  const a = new ReyRig(), b = new ReyRig()
  try {
    for (let i = 0; i < 40; i++) {
      a.update({ ...idle, look: { right: 1, up: .4 }, waving: true })
      b.update(idle)
    }
    expect(a.head.rotation.y).toBeLessThan(b.head.rotation.y)
    expect(a.head.rotation.x).toBeGreaterThan(b.head.rotation.x)
    expect(a.rideEye.distanceTo(b.rideEye)).toBeLessThan(1e-6)
    const ankle = (rig: ReyRig) => rig.leftLeg.ankle.getWorldPosition(new Vector3())
    expect(ankle(a).distanceTo(ankle(b))).toBeLessThan(1e-6)
    for (let i = 0; i < 600; i++) {
      a.update({ ...idle, glideBlend: Number.EPSILON })
      if (Math.abs(a.leftArm.wrist.rotation.y) > .1) break
    }
    expect(Math.abs(a.leftArm.wrist.rotation.y)).toBeGreaterThan(.1)
    for (let i = 0; i < 30; i++) a.update({ ...idle, busy: true })
    expect(a.leftArm.wrist.rotation.y).toBeCloseTo(0)
  } finally { a.dispose(); b.dispose() }
})

it('one west button press waves once, without firing, and a blocked wave expires on the rope', () => {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  Object.assign(h.game, { input })
  const rey = createVehicle(h.game, h.terrain, 'rey', new Vector3(0, 1, 0), 0) as Rey
  const west = { pressed: true }
  vi.stubGlobal('navigator', { getGamepads: () => [{ connected: true, axes: [], buttons: [,,west] }] })
  try {
    expect(input.poll().fire).toBe(false)
    h.step(rey)
    expect(rey.waving).toBe(true)
    input.poll()
    expect(input.takeWave()).toBe(false)
    rey.onWakeboardTow(0, 2, -5, 0, 0, 0, 1, true)
    west.pressed = false
    input.poll()
    west.pressed = true
    input.poll()
    h.step(rey, 26)
    expect(rey.waving).toBe(false)
    expect(input.takeWave()).toBe(false)
    input.state.zorb = true
    input.requestWave()
    h.step(rey)
    input.state.zorb = false
    h.step(rey)
    expect(rey.waving).toBe(false)
  } finally {
    input.dispose()
    vi.unstubAllGlobals()
    rey.dispose()
    h.world.free()
  }
})

it('the night collar and shield light only their own rider and return to daylight', () => {
  const truck = new OmegaBody(), rig = new ReyRig()
  try {
    truck.mountDriver()
    const light = (root: Group) => mergedSurfaces.get((root.getObjectByName('rey-sculpt-head') as Mesh).material as Material)!
      .reduce((sum, m) => sum + m.emissive.g, 0)
    truck.setLights(false, true, 0)
    const day = light(truck.driver.object)
    truck.setLights(false, true, 1)
    expect(light(truck.driver.object)).toBeGreaterThan(day)
    expect(light(rig.object)).toBe(day)
    rig.update({ ...idle, shield: 1 })
    expect(light(rig.object)).toBeGreaterThan(day)
    rig.update(idle)
    truck.setLights(false, true, 0)
    expect(light(rig.object)).toBe(day)
    expect(light(truck.driver.object)).toBe(day)
  } finally { rig.dispose(); truck.dispose() }
})
