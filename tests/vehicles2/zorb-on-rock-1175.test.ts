/**
 * The Zorb on rock and built things standing clear of the ground (#1175). It told whether it stood on
 * anything by the terrain's height alone, so on a cliff piece Space and the parking brake did nothing,
 * and a ball resting in a notch of a cliff could not leave it.
 */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { createVehicle } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)
/** Metres over the ground: far more than the ball's size, so nothing here can be taken for the terrain. */
const UP = 60
const X = new THREE.Vector3(1, 0, 0)
type V = { x: number; y: number; z: number }

/** A buggy in its ball, centred on (0, height, 0), with flat faces standing against the ball, each pushing it along its own direction. */
function amongRock(pushes: [number, number, number][], height = UP, long = 20) {
  const h = harness(), v = createVehicle(h.game, h.terrain, 'buggy', new THREE.Vector3(0, height + 40, 0))
  Object.assign(h.game, { camera: new THREE.PerspectiveCamera() })
  v.isLocal = false
  v.input.zorb = true; h.step(v, 60)
  const R = v.zorb.radius; expect(R).toBe(v.zorb.target)
  for (const p of pushes) {
    const n = new THREE.Vector3(...p).normalize(), at = new THREE.Vector3(0, height, 0).addScaledVector(n, -(R + 1))
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(1, long, long).setTranslation(at.x, at.y, at.z)
      .setRotation(new THREE.Quaternion().setFromUnitVectors(X, n)).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
  }
  put(v, height); h.step(v)
  return { h, v, done() { v.dispose(); h.world.free() } }
}
const centre = (v: Vehicle) => v.zorb.centre(new THREE.Vector3())
/** At rest with the ball's centre at a height over the origin. */
function put(v: Vehicle, height: number): void {
  const c = centre(v), p = v.body.translation(), still: V = { x: 0, y: 0, z: 0 }
  v.body.setTranslation({ x: p.x - c.x, y: p.y - c.y + height, z: p.z - c.z }, true); v.body.setLinvel(still, true); v.body.setAngvel(still, true)
}
const press = (v: Vehicle) => { v.input.special = !v.input.special }
/** How far one press of Space lifts the ball. */
function lift(h: ReturnType<typeof harness>, v: Vehicle): number {
  const from = centre(v).y; let top = from
  press(v); for (let i = 0; i < 60; i++) { h.step(v); top = Math.max(top, centre(v).y) }
  return top - from
}
const HOPS = () => Number(params.get('zorb.hopHeight')!.value) / 2

it('hops off level rock, as off the ground', () => {
  const { h, v, done } = amongRock([[0, 1, 0]])
  h.step(v, 100)
  expect(v.zorb.contact, 'the ground is far below').toBe(0)
  expect(lift(h, v)).toBeGreaterThan(HOPS()); expect(v.zorb.hops).toBe(1)
  done()
})

it('hops out of a notch that holds it from the sides, with nothing straight below', () => {
  // The two faces stand 72 degrees steep: neither could hold the ball alone.
  const { h, v, done } = amongRock([[0.95, 0.31, 0], [-0.95, 0.31, 0]])
  h.step(v, 100)
  expect(v.zorb.contact).toBe(0); expect(Math.abs(centre(v).y - UP), 'the notch holds it').toBeLessThan(0.5)
  expect(lift(h, v)).toBeGreaterThan(HOPS()); expect(v.zorb.hops).toBe(1)
  done()
})

it.each<[string, [number, number, number][]]>([['a sheer wall', [[-1, 0, 0]]], ['a sheer corner', [[-1, 0, 0], [0, 0, 1]]], ['a wall 80 degrees steep', [[-0.985, 0.174, 0]]]])('never climbs %s, steering into it with Space for 10 s', (_, walls) => {
  // High and tall enough to fall past for the whole time.
  const { h, v, done } = amongRock(walls, 800, 900)
  // The camera looks along +x and the stick is pushed ahead, and to the left as well at the corner.
  h.game.camera.rotation.y = -Math.PI / 2; h.game.camera.updateMatrixWorld()
  v.input.y = 1; if (walls.length > 1) v.input.x = -1
  let touching = 0, high = centre(v).y, rose = 0
  for (let i = 0; i < 10 / FIXED_DT; i++) {
    if (i % 10 === 0) press(v)
    h.step(v)
    h.world.contactPairsWith(v.zorb.collider!, o => h.world.contactPair(v.zorb.collider!, o, m => { if (m.numContacts() > 0) touching++ }))
    const y = centre(v).y; rose = Math.max(rose, y - high); high = Math.min(high, y)
  }
  expect(touching, 'it was against the wall').toBeGreaterThan(50)
  expect(v.zorb.hops).toBe(0); expect(rose).toBeLessThan(0.5)
  done()
})

it('stands on fixed things only, and only where the ball is simulated', () => {
  const { h, v, done } = amongRock([[0, 1, 0]])
  const load = h.world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, UP - v.zorb.radius + 0.5, 0))
  h.world.createCollider(RAPIER.ColliderDesc.cuboid(8, 0.5, 8).setDensity(5), load)
  put(v, UP + 1.1); h.step(v, 100)
  press(v); h.step(v, 30); expect(v.zorb.hops, 'on something that can move').toBe(0)
  h.world.removeRigidBody(load); h.step(v, 100)
  v.zorb.followsRemotePose = true; press(v); h.step(v, 30); expect(v.zorb.hops, 'a remote copy').toBe(0)
  v.zorb.followsRemotePose = false; press(v); h.step(v, 5); expect(v.zorb.hops, 'on the rock itself').toBe(1)
  done()
})

it('holds on sloping rock with the brake, and rolls away without it', () => {
  const rolled = (brakes: boolean) => {
    const { h, v, done } = amongRock([[0.14, 0.99, 0]])
    v.input.brakes = brakes; h.step(v, 50)
    const from = centre(v); h.step(v, 150)
    const far = centre(v).distanceTo(from); expect(v.zorb.contact).toBe(0); done(); return far
  }
  expect(rolled(false)).toBeGreaterThan(3); expect(rolled(true)).toBeLessThan(0.5)
})
