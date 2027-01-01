import { beforeAll, describe, expect, it } from 'vitest'
import { Quaternion, Vector3 } from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { hullOf } from '../../src/world/terrain/seaShaft'
import { harness } from './harness'

beforeAll(async () => { await initPhysics() })

const terrainGroups = groups(GROUP_TERRAIN, GROUP_ALL)
const steps = (seconds: number) => Math.round(seconds / FIXED_DT)

describe('Buggy under held throttle (#1121)', () => {
  for (const { run, size, gravity = 9.81, classic = false } of [
    { run: 3, size: 1 }, { run: 8, size: 1 }, { run: 20, size: 1 },
    { run: 8, size: 1.5 }, { run: 20, size: 2.5 }, { run: 20, size: 3 },
    { run: 8, size: 1, gravity: 1.62 }, { run: 20, size: 2.5, classic: true },
  ]) {
    it(`stops on four wheels after ${run} m on ${size}x tires at gravity ${gravity}${classic ? ' (classic)' : ''}`, () => {
      const previous = params.get('buggy.tyreSize')!.value
      const nextGen = params.get('buggy.nextGen')!.value
      const { world, game, terrain, step } = harness(gravity)
      params.set('buggy.tyreSize', size)
      params.set('buggy.nextGen', !classic)
      const v = new MiraBuggy(game, terrain, new Vector3(0, 1.5, 0), 0)
      try {
        step(v, steps(3))
        const half = hullOf(v.body).halfLength
        const face = v.body.translation().z - half - run
        world.createCollider(RAPIER.ColliderDesc.cuboid(1, 3, 6)
          .setRotation(new Quaternion().setFromAxisAngle(new Vector3(0, 1, 0), Math.PI / 2))
          .setTranslation(0, 3, face - 1).setCollisionGroups(terrainGroups))
        game.input.state.y = 1
        step(v, steps(5))
        // A bounce on impact is fine. Holding throttle must not hold the nose up.
        for (let i = 0; i < steps(1); i++) {
          step(v)
          const q = v.body.rotation()
          expect(1 - 2 * (q.x * q.x + q.z * q.z)).toBeGreaterThan(0.95)
          expect(v.wheelsGrounded).toBe(4)
          const gap = v.body.translation().z - face
          expect(gap).toBeGreaterThan(0)
          expect(gap).toBeLessThan(half + v.wheelRadius)
        }
      } finally {
        v.dispose()
        world.free()
        params.set('buggy.tyreSize', previous)
        params.set('buggy.nextGen', nextGen)
      }
    })
  }

  it('keeps traction up a steep ramp from rest', () => {
    const { world, game, terrain, step } = harness()
    const angle = Math.PI / 6
    // The upper face meets the floor at z = -4 and rises toward negative Z.
    const rotation = new Quaternion().setFromAxisAngle(new Vector3(1, 0, 0), angle)
    const center = new Vector3(0, -0.5, -25).applyQuaternion(rotation)
    world.createCollider(RAPIER.ColliderDesc.cuboid(5, 0.5, 25)
      .setRotation(rotation).setTranslation(0, center.y, center.z - 4).setCollisionGroups(terrainGroups))
    const v = new MiraBuggy(game, terrain, new Vector3(0, 1.5, 0), 0)
    try {
      step(v, steps(3))
      game.input.state.y = 1
      for (let i = 0; i < steps(6); i++) {
        step(v)
        if (v.body.translation().y > 5 && v.wheelsGrounded === 4) return
      }
      throw new Error('Buggy failed to climb on its wheels')
    } finally {
      v.dispose()
      world.free()
    }
  })
})
