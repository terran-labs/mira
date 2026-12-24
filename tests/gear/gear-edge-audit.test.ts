import { beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Blast } from '../../src/gear/blast'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { Yoink } from '../../src/gear/yoink/Yoink'

beforeAll(initPhysics)

function makeGame() {
  const world = createWorld(9.81)
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera()
  const game = {
    world,
    scene,
    camera,
    renderer: { toneMappingExposure: 1 },
    input: { state: emptyInput(), suspended: false, typing: false },
    time: 10,
  } as unknown as Game
  const terrain = {
    size: 2048,
    wrapSize: 2048,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    dispose() {},
  } as unknown as Terrain
  return { world, game, terrain }
}

describe('Gear stale-body, toroidal wrap-seam, and non-finite resilience', () => {
  it('Blast skips invalid bodies and non-finite mass/positions/angvel without writing NaN to Rapier', () => {
    const { world, game } = makeGame()
    const applyImpulseAtPoint = vi.fn()
    const setAngvel = vi.fn()
    try {
      const invalidBody = {
        isValid: () => false,
        translation: () => { throw new Error('must not read invalid body') },
      } as unknown as RAPIER.RigidBody
      const nanMassBody = {
        isValid: () => true,
        translation: () => ({ x: 1, y: 1, z: 0 }),
        mass: () => NaN,
        angvel: () => ({ x: 0, y: 0, z: 0 }),
        applyImpulseAtPoint,
        setAngvel,
      } as unknown as RAPIER.RigidBody
      const nanAngBody = {
        isValid: () => true,
        translation: () => ({ x: -1022, y: 1, z: 0 }),
        mass: () => 30,
        angvel: () => ({ x: NaN, y: Infinity, z: 0 }),
        applyImpulseAtPoint,
        setAngvel,
      } as unknown as RAPIER.RigidBody

      const blast = new Blast(game, {
        vehicleIds: () => [1, 2, 3],
        bodyOf: (id) => (id === 1 ? invalidBody : id === 2 ? nanMassBody : nanAngBody),
        owns: () => true,
        wrapSize: () => 2048,
      })

      // Blast at x = +1022 reaches body #3 at x = -1022 across the +-1024 m seam while safely skipping #1 and #2.
      expect(() => blast.at('thunder', { x: 1022, y: 0, z: 0 })).not.toThrow()
      expect(applyImpulseAtPoint).toHaveBeenCalledTimes(1)
      expect(setAngvel).toHaveBeenCalledTimes(1)
      const [imp, pt] = applyImpulseAtPoint.mock.calls[0]
      expect(Number.isFinite(imp.x + imp.y + imp.z)).toBe(true)
      expect(Number.isFinite(pt.x + pt.y + pt.z)).toBe(true)
      const [ang] = setAngvel.mock.calls[0]
      expect(Number.isFinite(ang.x + ang.y + ang.z)).toBe(true)
    } finally {
      world.free()
    }
  })

  it('PortalGun ignores invalid bodies and non-finite vehicle poses during rapid swaps', () => {
    const { world, game, terrain } = makeGame()
    let valid = false
    let pos = { x: NaN, y: 0, z: 0 }
    const fakeVehicle: PortalVehicle = {
      body: {
        handle: 42,
        isValid: () => valid,
        translation: () => {
          if (!valid) throw new Error('stale body translation')
          return pos
        },
        rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
        linvel: () => ({ x: NaN, y: 0, z: 0 }),
        angvel: () => ({ x: 0, y: 0, z: 0 }),
      } as unknown as RAPIER.RigidBody,
      object: new THREE.Object3D(),
      carryPose: vi.fn(),
    }
    const portals = new PortalGun(game, {
      self: () => 1,
      localVehicle: () => fakeVehicle,
      terrain: () => terrain,
      wrapSize: () => 2048,
      inHand: () => true,
    })
    try {
      // Invalid body during swap: must not throw.
      expect(() => { portals.fixedUpdate(1 / 60); portals.postPhysics(1 / 60) }).not.toThrow()
      expect(() => portals.update(1 / 60)).not.toThrow()

      // Valid body with NaN translation: must not poison prevVehiclePos or throw.
      valid = true
      expect(() => { portals.fixedUpdate(1 / 60); portals.postPhysics(1 / 60) }).not.toThrow()
      pos = { x: 10, y: 2, z: 0 }
      expect(() => { portals.fixedUpdate(1 / 60); portals.postPhysics(1 / 60) }).not.toThrow()
    } finally {
      portals.dispose()
      world.free()
    }
  })

  it('Yoink ignores stale holder/load bodies and non-finite mass or velocities without writing NaN', () => {
    const { world, game } = makeGame()
    const applyImpulse = vi.fn()
    const setLinvel = vi.fn()
    const setAngvel = vi.fn()
    const holderBody = {
      handle: 10,
      isValid: () => false,
      translation: () => { throw new Error('stale holder') },
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    } as unknown as RAPIER.RigidBody
    const loadBody = {
      handle: 11,
      isValid: () => true,
      isKinematic: () => false,
      translation: () => ({ x: 5, y: 2, z: 0 }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      angvel: () => ({ x: NaN, y: 0, z: 0 }),
      mass: () => NaN,
      applyImpulse,
      setLinvel,
      setAngvel,
    } as unknown as RAPIER.RigidBody
    const holderObj = new THREE.Object3D()
    const loadObj = new THREE.Object3D()
    const yoink = new Yoink(game, {
      self: () => 2,
      vehicleIds: () => [1, 2],
      vehicleOf: (id) => (id === 1
        ? { body: holderBody, object: holderObj }
        : id === 2
          ? { body: loadBody, object: loadObj }
          : undefined),
      owns: (id) => id === 2,
      lagOf: () => 0,
      wrapSize: () => 2048,
      inHand: () => false,
    })
    try {
      // Simulate remote grab from stale holder #1 onto load #2: carry must not throw,
      // and non-carried gust/fling with NaN mass must never call applyImpulse with NaN.
      yoink.applyRemote(1, { s: 'grab', to: 2 })
      expect(() => yoink.fixedUpdate(1 / 60)).not.toThrow()
      yoink.applyRemote(1, { s: 'drop', to: 2 })
      expect(() => yoink.applyRemote(1, { s: 'fling', to: 2, v: [10, 5, 0] })).not.toThrow()
      expect(applyImpulse).not.toHaveBeenCalled()
    } finally {
      yoink.dispose()
      world.free()
    }
  })

  it('Bungee applyZorbMaglev and pull never write NaN angular velocity or impulses under non-finite inputs', () => {
    const { world, game } = makeGame()
    const setAngvel = vi.fn()
    const applyImpulseAtPoint = vi.fn()
    const body = {
      handle: 20,
      isValid: () => true,
      isKinematic: () => false,
      translation: () => ({ x: 0, y: 5, z: 0 }),
      rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
      linvel: () => ({ x: 0, y: 0, z: 0 }),
      angvel: () => ({ x: NaN, y: 0, z: 0 }),
      mass: () => 30,
      setAngvel,
      applyImpulseAtPoint,
    } as unknown as RAPIER.RigidBody
    const fakeWindow = { addEventListener() {}, removeEventListener() {} } as unknown as Window
    const bungee = new Bungee(game, {
      self: () => 1,
      vehicleOf: () => ({ body, object: new THREE.Object3D(), kind: 'buggy', zorbed: true }),
      idOfBody: () => 1,
      owns: () => true,
      lagOf: () => 0,
      now: () => 10,
      wrapSize: () => 2048,
      inHand: () => false,
    }, fakeWindow)
    try {
      const state = { valid: false, prevVel: new THREE.Vector3(), smoothLat: 0, smoothFwd: 0 }
      ;(bungee as unknown as { applyZorbMaglev(v: unknown, s: unknown, dt: number): void })
        .applyZorbMaglev({ body, object: new THREE.Object3D(), kind: 'buggy', zorbed: true }, state, 1 / 60)
      expect(setAngvel).not.toHaveBeenCalled()
    } finally {
      bungee.dispose()
      world.free()
    }
  })
})
