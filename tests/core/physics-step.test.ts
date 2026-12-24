import { describe, expect, it } from 'vitest'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { stepPhysicsWorld } from '../../src/core/Game'

describe('stepPhysicsWorld', () => {
  it('advances rigid bodies and collisions identically to world.step() when no soft bodies exist', async () => {
    await initPhysics()
    const run = (useFast: boolean) => {
      const world = createWorld(9.81)
      const floor = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, 0))
      world.createCollider(RAPIER.ColliderDesc.cuboid(20, 0.5, 20), floor)
      const ball = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 4, 0))
      world.createCollider(RAPIER.ColliderDesc.ball(0.5), ball)
      for (let i = 0; i < 90; i++) {
        if (useFast) stepPhysicsWorld(world)
        else world.step()
      }
      const pos = ball.translation()
      const vel = ball.linvel()
      world.free()
      return { y: pos.y, vy: vel.y }
    }
    const ref = run(false)
    const fast = run(true)
    expect(fast.y).toBeCloseTo(ref.y, 6)
    expect(fast.vy).toBeCloseTo(ref.vy, 6)
    expect(fast.y).toBeGreaterThan(0.9)
    expect(fast.y).toBeLessThan(1.1)
  })

  it('guards non-finite gravity in createWorld so rigid bodies never turn NaN', async () => {
    await initPhysics()
    for (const badGravity of [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY]) {
      const world = createWorld(badGravity)
      const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
      world.createCollider(RAPIER.ColliderDesc.ball(0.5), body)
      world.step()
      const p = body.translation()
      const v = body.linvel()
      world.free()
      expect(Number.isFinite(p.y) && Number.isFinite(v.y)).toBe(true)
      expect(v.y).toBeLessThan(0)
    }
  })
})
