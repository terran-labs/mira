import { afterEach, beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import { createWorld, initPhysics, RAPIER } from '../../src/core/physics'
import { Bungee } from '../../src/gear/bungee/Bungee'
import { curveOffset, updateCurve } from '../../src/world/curve'

beforeAll(initPhysics)
afterEach(() => {
  updateCurve(new THREE.Vector3(), 0)
  vi.unstubAllGlobals()
})

function shot(gravity: number, wall: boolean, run: (b: Bungee, game: Game) => void) {
  const world = createWorld(gravity)
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 50, 0))
  world.createCollider(RAPIER.ColliderDesc.ball(1), body)
  if (wall) world.createCollider(RAPIER.ColliderDesc.cuboid(10, 30, 1).setTranslation(0, 50, -160))
  const object = new THREE.Group()
  const camera = new THREE.PerspectiveCamera()
  camera.position.set(0, 50, 5)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = { world, scene: new THREE.Scene(), camera, canvas: {}, time: 0,
    input: { state: { fire: false } } } as unknown as Game
  const b = new Bungee(game, {
    self: () => 1, vehicleOf: () => ({ body, object }), idOfBody: () => null,
    owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time, inHand: () => true,
  }, { addEventListener() {} } as unknown as Window)
  try {
    world.step()
    object.position.copy(body.translation())
    updateCurve(camera.position, wall ? 1024 : 0)
    expect(b.launch([0, 0.1, -1])).toBe(true)
    run(b, game)
  } finally { b.dispose(); world.free() }
}

for (const gravity of [1.62, 9.81, 18.81]) {
  it(`the head and every trailing point follow the launch parabola at ${gravity} m/s²`, () => {
    shot(gravity, false, (b, game) => {
      const hook = b.mine!.hook!, start = hook.pos.clone(), velocity = hook.vel.clone()
      for (const dt of [.02, .08, .1, .2]) {
        game.time += dt
        b.fixedUpdate(dt)
        b.update(dt)
        const points = b.mine!.drawn!
        for (const [i, p] of points.entries()) {
          const t = game.time * i / (points.length - 1)
          const expected = start.clone().addScaledVector(velocity, t)
          expected.y -= gravity * t * t / 2
          expect(p.distanceTo(expected)).toBeLessThan(1e-5)
        }
        expect(hook.vel.y).toBeCloseTo(velocity.y - gravity * game.time, 5)
      }
    })
  })

  for (const slack of [false, true]) {
    it(`drops the visible arch at impact on a curved planet, ${slack ? 'slack' : 'taut'} at ${gravity} m/s²`, () => {
      shot(gravity, true, (b, game) => {
        for (let i = 0; !b.attached && i < 100; i++) {
          b.fixedUpdate(.02)
          game.time += .02
        }
        expect(b.attached).toBe(true)
        // A small payout is easily lost if rigid attachment projection
        // changes the length used to decide whether the cord is taut.
        if (slack) b.mine!.rest += .1
        // Measure where the shader draws the cord. A straight world-space
        // line alone bows several metres above the chord on this planet.
        let age = 0
        for (const dt of [.02, .08, .15, .25]) {
          age += dt
          game.time += dt
          b.update(dt)
          const points = b.mine!.drawn!.map(p => {
            expect(p.toArray().every(Number.isFinite)).toBe(true)
            const offset = new THREE.Vector3()
            curveOffset(p.x, p.y, p.z, offset)
            return offset.add(p)
          })
          const a = points[0], z = points[points.length - 1]
          const slope = (z.y - a.y) / (z.z - a.z)
          for (const p of points.slice(1, -1)) {
            const above = p.y - a.y - (p.z - a.z) * slope
            if (slack) expect(above).toBeLessThan(0)
            else expect(Math.abs(above)).toBeLessThan(1e-4)
          }
          if (slack) {
            const mid = points[points.length >> 1]
            const drop = a.y + (mid.z - a.z) * slope - mid.y
            expect(drop).toBeCloseTo(gravity * age * age / 2, 1)
          }
        }
      })
    })
  }
}
