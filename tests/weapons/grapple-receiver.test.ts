import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { Bungee, type BungeeVehicle } from '../../src/weapons/bungee/Bungee'
import { towHitchWorld } from '../../src/weapons/nose'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

function setup(ownerKind: string, targetKind: string) {
  const world = createWorld(0)
  const make = (kind: string, position: THREE.Vector3, hitch: number): BungeeVehicle => {
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(position.x, position.y, position.z))
    // An off-center collider makes the real center of mass differ from the object origin.
    world.createCollider(RAPIER.ColliderDesc.cuboid(1, 1, 1).setTranslation(0.4, 0.3, 0.2), body)
    const object = new THREE.Group()
    object.position.copy(position)
    return { body, kind, object, towHitchLocal: out => out.set(0, 0.25, hitch) }
  }
  const owner = make(ownerKind, new THREE.Vector3(0, 5, 0), 2)
  const target = make(targetKind, new THREE.Vector3(0, 5, -14), 3.5)
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 8, 5)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = { world, camera, scene: new THREE.Scene(), canvas: {}, time: 0, input: { state: { fire: false } } } as unknown as Game
  const grapple = new Bungee(game, {
    self: () => 1, vehicleOf: id => id === 1 ? owner : id === 2 ? target : undefined,
    idOfBody: handle => handle === target.body.handle ? 2 : handle === owner.body.handle ? 1 : null,
    owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time,
    inHand: () => true,
  }, { addEventListener() {} } as unknown as Window)
  const step = () => { grapple.fixedUpdate(0.02); game.time += 0.02 }
  function latch() {
    world.step()
    expect(grapple.launch([0, 0, -1])).toBe(true)
    for (let i = 0; i < 100 && !grapple.attached; i++) step()
    expect(grapple.mine?.to).toBe(2)
    return grapple.mine!
  }
  return { world, grapple, owner, target, latch, step, close: () => { grapple.dispose(); world.free() } }
}

describe('vehicle tow receivers', () => {
  it('measures the configured receiver after a hit and follows its banked pose', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    const fixture = setup('buggy', 'jet')
    const { owner, target, grapple, latch, world } = fixture
    try {
      const cord = latch()
      const a = towHitchWorld(owner, new THREE.Vector3())
      const b = towHitchWorld(target, new THREE.Vector3())
      expect(cord.rest).toBeCloseTo(a.distanceTo(b), 5)

      const q = new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, 0.4))
      target.body.setTranslation({ x: 2, y: 7, z: -12 }, true)
      target.body.setRotation(q, true)
      towHitchWorld(target, b)
      target.object.position.copy(target.body.translation())
      target.object.quaternion.copy(q)
      world.propagateModifiedBodyPositionsToColliders()
      expect(grapple.activeLength).toBeCloseTo(a.distanceTo(b), 5)
      grapple.update(0)
      expect(cord.drawn?.at(-1)?.distanceTo(b)).toBeLessThan(1e-5)
    } finally { fixture.close() }
  })

  it('applies lateral and vertical tension through the towing Jet center of mass', ({ onTestFinished }) => {
    for (const key of ['bungee.allowed', 'bungee.vehicles']) {
      const before = params.get(key)!.value
      onTestFinished(() => { params.set(key, before) })
      params.set(key, true)
    }
    const fixture = setup('jet', 'buggy')
    const { owner, target, grapple, latch, step } = fixture
    try {
      const cord = latch()
      owner.body.setRotation(new THREE.Quaternion().setFromEuler(new THREE.Euler(0.2, 0.7, 0.4)), true)
      target.body.setTranslation({ x: 5, y: 9, z: -14 }, true)
      for (const { body } of [owner, target]) {
        body.setLinvel({ x: 0, y: 0, z: 0 }, true)
        body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      }
      const com = new THREE.Vector3().copy(owner.body.worldCom())
      const receiver = towHitchWorld(target, new THREE.Vector3())
      expect(grapple.activeLength).toBeCloseTo(com.distanceTo(receiver), 5)
      cord.rest = grapple.activeLength - 2
      step()
      const v = owner.body.linvel(), w = owner.body.angvel()
      expect(v.x).toBeGreaterThan(0)
      expect(v.y).toBeGreaterThan(0)
      expect(Math.hypot(w.x, w.y, w.z)).toBeLessThan(1e-7)
      const targetSpin = target.body.angvel()
      expect(Math.hypot(targetSpin.x, targetSpin.y, targetSpin.z)).toBeGreaterThan(0)
    } finally { fixture.close() }
  })
})
