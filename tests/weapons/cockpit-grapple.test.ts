import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import { GearRack } from '../../src/weapons/Gear'
import { Bungee, isTransparentOnlyHit } from '../../src/weapons/bungee/Bungee'
import { bungeeLength } from '../../src/weapons/bungee/params'
import { COCKPIT_BELOW_EYE, muzzleWorld } from '../../src/weapons/cockpit'
import { harness } from '../vehicles2/harness'

beforeAll(initPhysics)

const PARAMS = ['bungee.allowed', 'bungee.length']
beforeEach(() => { for (const id of PARAMS) params.set(id, params.get(id)!.def.default) })
afterEach(() => {
  for (const id of PARAMS) params.set(id, params.get(id)!.def.default)
  vi.unstubAllGlobals()
})

const noTarget = { addEventListener() {} } as unknown as Window

describe('cockpit origins, 300 m grapple, COM anchoring, and transparent filter', () => {
  it('defaults bungee.length to 300 m and drives GearRack.controls().level from activeLength / 300', () => {
    expect(bungeeLength.def.default).toBe(300)
    expect(bungeeLength.value).toBe(300)

    const world = createWorld(0)
    world.createCollider(RAPIER.ColliderDesc.cuboid(10, 5, 2).setTranslation(0, 5, -150))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    const obj = new THREE.Group(); obj.position.set(0, 5, 0)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, input: { state: { fire: false }, external: {} } } as unknown as Game
    const rack = new GearRack(game, noTarget)
    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: (id) => (id === 1 ? { body, object: obj } : undefined),
      idOfBody: (h) => (h === body.handle ? 1 : null),
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      inHand: () => true,
    }, noTarget)
    rack.bind({ bungee, yoink: {} as never, bigRed: {} as never, pesters: {} as never })
    rack.select('bungee')

    try {
      expect(rack.controls().level).toBe(0)
      expect(bungee.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 80 && bungee.mine?.hook; i++) {
        game.time += 0.02
        bungee.fixedUpdate(0.02)
        world.step()
      }
      expect(bungee.attached).toBe(true)
      expect(bungee.activeLength).toBeGreaterThan(140)
      expect(bungee.activeLength).toBeLessThan(160)
      expect(rack.controls().level).toBeCloseTo(bungee.activeLength / 300, 3)
      expect(rack.controls().level!).toBeGreaterThan(0.45)
      expect(rack.controls().level!).toBeLessThan(0.55)
    } finally {
      bungee.dispose()
      world.free()
    }
  })

  it('aligns cockpit weapon origin with each vehicle ridePosition eye and anchors cords at COM', () => {
    expect(COCKPIT_BELOW_EYE).toBe(0)
    for (const kind of ['buggy', 'hovercraft', 'jet'] as const) {
      const h = harness()
      const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 20, 0))
      v.update(0, 1)
      const expected = v.ridePosition!.getWorldPosition(new THREE.Vector3())
      const muzzle = muzzleWorld(v.body, new THREE.Vector3())
      expect(muzzle.distanceTo(expected)).toBeLessThan(1e-5)

      const com = v.drawnCom(1, new THREE.Vector3())
      const wCom = v.body.worldCom()
      expect(com.distanceTo(new THREE.Vector3(wCom.x, wCom.y, wCom.z))).toBeLessThan(1e-4)
      v.dispose()
      h.world.free()
    }
  })

  it('rejects grapple hits on transparent-only canopy or wing meshes while catching opaque hull meshes and ground behind them', () => {
    const world = createWorld(0)
    // Backstop terrain wall at z = -20.
    world.createCollider(RAPIER.ColliderDesc.cuboid(20, 20, 1).setTranslation(0, 5, -20))

    const meBody = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(0.8), meBody)
    const meObj = new THREE.Group(); meObj.position.set(0, 5, 0)

    // Target vehicle at z = -10 with an opaque core (x in [-0.5, 0.5]) and transparent canopy/wings (x in [-2, 2]).
    const targetBody = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, -10))
    world.createCollider(RAPIER.ColliderDesc.cuboid(2.2, 1.2, 1.5), targetBody)
    const targetObj = new THREE.Group(); targetObj.position.set(0, 5, -10)
    const hull = new THREE.Mesh(new THREE.BoxGeometry(1, 2.4, 1), new THREE.MeshBasicMaterial({ color: 0x334455 }))
    const wing = new THREE.Mesh(new THREE.BoxGeometry(4.4, 2.4, 3), new THREE.MeshBasicMaterial({ color: 0x88ccff, transparent: true, opacity: 0.35 }))
    targetObj.add(hull, wing)

    const grazingOrigin = new THREE.Vector3(1.4, 5, 0)
    const grazingDir = new THREE.Vector3(0, 0, -1)
    expect(isTransparentOnlyHit(targetObj, grazingOrigin, grazingDir, 15)).toBe(true)

    const centerOrigin = new THREE.Vector3(0, 5, 0)
    expect(isTransparentOnlyHit(targetObj, centerOrigin, grazingDir, 15)).toBe(false)

    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, input: { state: { fire: false }, external: {} } } as unknown as Game
    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: (id) => (id === 1 ? { body: meBody, object: meObj } : id === 2 ? { body: targetBody, object: targetObj } : undefined),
      idOfBody: (h) => (h === meBody.handle ? 1 : h === targetBody.handle ? 2 : null),
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      inHand: () => true,
    }, noTarget)

    try {
      // Shift local origin onto the transparent wing lane x = 1.4: hook passes straight through to wall (to === null).
      meBody.setTranslation({ x: 1.4, y: 5, z: 0 }, true)
      expect(bungee.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 40 && bungee.mine?.hook; i++) {
        game.time += 0.02
        bungee.fixedUpdate(0.02)
        world.step()
      }
      expect(bungee.attached).toBe(true)
      expect(bungee.mine?.to).toBeNull()
    } finally {
      bungee.dispose()
      hull.geometry.dispose(); (hull.material as THREE.Material).dispose()
      wing.geometry.dispose(); (wing.material as THREE.Material).dispose()
      world.free()
    }
  })

  it('does not trigger double-tap release when a bot control toggles fire quickly', () => {
    const world = createWorld(0)
    world.createCollider(RAPIER.ColliderDesc.cuboid(10, 5, 2).setTranslation(0, 5, -30))
    const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    world.createCollider(RAPIER.ColliderDesc.ball(1), body)
    const obj = new THREE.Group(); obj.position.set(0, 5, 0)
    vi.stubGlobal('window', { performance })
    vi.stubGlobal('document', { pointerLockElement: null })
    const game = { world, scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), canvas: {}, time: 0, input: { state: { fire: false }, external: {} } } as unknown as Game
    const control = { fire: false, direction: [0, 0, -1] as [number, number, number] }
    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: (id) => (id === 1 ? { body, object: obj } : undefined),
      idOfBody: (h) => (h === body.handle ? 1 : null),
      owns: () => true,
      lagOf: () => 0,
      wrapSize: () => 0,
      now: () => game.time,
      inHand: () => true,
      control: () => control,
    }, noTarget)

    try {
      control.fire = true
      game.time += 0.02
      bungee.fixedUpdate(0.02)
      for (let i = 0; i < 20 && bungee.mine?.hook; i++) {
        game.time += 0.02
        bungee.fixedUpdate(0.02)
        world.step()
      }
      expect(bungee.attached).toBe(true)

      // Toggle off then back on well inside DOUBLE_TAP (0.35 s).
      control.fire = false
      game.time += 0.04
      bungee.fixedUpdate(0.02)
      control.fire = true
      game.time += 0.04
      bungee.fixedUpdate(0.02)
      expect(bungee.attached).toBe(true)
    } finally {
      bungee.dispose()
      world.free()
    }
  })
})
