// The vehicle state snapshot (src/vehicles/bodyState.ts). Bug it catches: a cached position,
// rotation or velocity that differs from what Rapier would return at that moment, after a
// world step (either way it is stepped), a setter, an impulse, a sleep or a body removal.
import { beforeAll, describe, expect, it } from 'vitest'
import { RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { stepPhysicsWorld } from '../../src/core/Game'
import { BodyState, bodyStateCounts } from '../../src/vehicles/bodyState'

beforeAll(initPhysics)

function setup() {
  const world = createWorld(9.81)
  world.createCollider(RAPIER.ColliderDesc.cuboid(50, 0.5, 50))
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 3, 0).setCanSleep(false))
  world.createCollider(RAPIER.ColliderDesc.cuboid(0.5, 0.5, 1), body)
  const state = new BodyState(body, world)
  return { world, body, state }
}
/** Every cached quantity equals a fresh Rapier read, exactly. */
function same(body: RAPIER.RigidBody, state: BodyState) {
  const t = body.translation(), q = body.rotation(), v = body.linvel(), w = body.angvel()
  expect({ ...state.translation() }).toEqual({ x: t.x, y: t.y, z: t.z })
  expect({ ...state.rotation() }).toEqual({ x: q.x, y: q.y, z: q.z, w: q.w })
  expect({ ...state.linvel() }).toEqual({ x: v.x, y: v.y, z: v.z })
  expect({ ...state.angvel() }).toEqual({ x: w.x, y: w.y, z: w.z })
}

describe('vehicle body state snapshot', () => {
  it('answers repeat reads from its copy until something changes the body', () => {
    const { body, state } = setup()
    same(body, state)
    const before = bodyStateCounts.cached
    state.translation(); state.linvel(); state.rotation(); state.angvel()
    expect(bodyStateCounts.cached - before).toBe(4)
  })

  it('follows World.step and the pipeline step Game.stepPhysicsWorld uses', () => {
    const { world, body, state } = setup()
    same(body, state)
    world.step()
    same(body, state)
    for (let i = 0; i < 5; i++) { stepPhysicsWorld(world); same(body, state) }
  })

  it('follows every setter and impulse at once, and forces only after the step', () => {
    const { world, body, state } = setup()
    same(body, state)
    body.setTranslation({ x: 4, y: 5, z: 6 }, true); same(body, state)
    body.setRotation({ x: 0, y: Math.SQRT1_2, z: 0, w: Math.SQRT1_2 }, true); same(body, state)
    body.setLinvel({ x: 1, y: 2, z: 3 }, true); same(body, state)
    body.setAngvel({ x: 0.1, y: 0.2, z: 0.3 }, true); same(body, state)
    body.applyImpulse({ x: 10, y: 0, z: 0 }, true); same(body, state)
    body.applyTorqueImpulse({ x: 0, y: 5, z: 0 }, true); same(body, state)
    body.applyImpulseAtPoint({ x: 0, y: 3, z: 0 }, { x: 1, y: 3, z: 0 }, true); same(body, state)
    body.addForce({ x: 500, y: 0, z: 0 }, true); same(body, state)
    stepPhysicsWorld(world); same(body, state)
    body.sleep(); same(body, state)
    body.setBodyType(RAPIER.RigidBodyType.KinematicPositionBased, true); same(body, state)
    body.setNextKinematicTranslation({ x: 9, y: 9, z: 9 }); same(body, state)
    stepPhysicsWorld(world); same(body, state)
  })

  it('goes back to Rapier after the body is removed, failing or answering as a direct read does', () => {
    const { world, body, state } = setup()
    state.translation()
    world.removeRigidBody(body)
    expect(body.isValid()).toBe(false)
    const attempt = (read: () => unknown) => { try { return { value: JSON.stringify(read()) } } catch { return { threw: true } } }
    expect(attempt(() => ({ ...state.translation() }))).toEqual(attempt(() => { const t = body.translation(); return { x: t.x, y: t.y, z: t.z } }))
  })
})
