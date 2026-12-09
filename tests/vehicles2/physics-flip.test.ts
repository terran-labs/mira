/**
 * #514: Flip upright (`flipUpright` and dry-ground `uprightRescue`) uses a gentle explosion-style
 * physics impulse instead of hard-teleporting translation/rotation. Every vehicle bounces cleanly
 * upright from both 90-degree side-lie and 180-degree dead-flat roof poses, respects the cooldown
 * so spamming U never launches into orbit, and never calls `teleport`, `setTranslation`, or `setRotation`.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { Vehicle } from '../../src/vehicles/Vehicle'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const FLIP_KINDS: readonly VehicleKind[] = ['buggy', 'omega', 'cyber', 'jet', 'hovercraft']

function watchPoseWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const setT = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => {
    writes.push(`setTranslation:${new Error().stack?.split('\n')[2]?.trim() ?? ''}`)
    setT(p, wake)
  }
  const setR = v.body.setRotation.bind(v.body)
  v.body.setRotation = (q, wake) => {
    writes.push(`setRotation:${new Error().stack?.split('\n')[2]?.trim() ?? ''}`)
    setR(q, wake)
  }
  const tp = v.teleport.bind(v)
  v.teleport = (p, h) => {
    writes.push('teleport')
    tp(p, h)
  }
  return writes
}

function upYOf(v: Vehicle): number {
  const r = v.body.rotation()
  return 1 - 2 * (r.x * r.x + r.z * r.z)
}

function setupFlipped(kind: VehicleKind, angle: number) {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 10
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.4, 0))
  v.isLocal = true
  // Settle upright first, then place cleanly on its side (90 deg) or dead-flat roof (180 deg).
  h.step(v, 25)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle)
  v.body.setTranslation({ x: 0, y: 1.5, z: 0 }, true)
  v.body.setRotation(q, true)
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  // Step briefly so it rests on the ground in the flipped orientation (less than STUCK_SECONDS = 3 s).
  for (let i = 0; i < 45; i++) {
    h.step(v)
    game.time += 0.02
  }
  // Zero residual velocity if still rocking slightly so flipPossible is deterministic.
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setRotation(q, true)
  return { h, game, v }
}

describe('#514 gentle explosion-style bouncy physics flip', () => {
  for (const [label, angle] of [['90-deg side lie', Math.PI * 0.5], ['180-deg dead-flat roof', Math.PI]] as const) {
    it.each(FLIP_KINDS)(`%s flips upright from ${label} purely via physics impulse without teleporting`, (kind) => {
      const { h, game, v } = setupFlipped(kind, angle)
      const y0 = v.body.translation().y
      const writes = watchPoseWrites(v)

      expect(v.flipPossible()).toBe(true)
      expect(v.flipUpright()).toBe(true)
      // Cooldown immediately prevents spam-launching into orbit.
      expect(v.flipPossible()).toBe(false)
      expect(v.flipUpright()).toBe(false)

      // Upward pop velocity was imparted by physics impulse (not teleport).
      expect(writes).toEqual([])
      expect(v.body.linvel().y).toBeGreaterThan(1)

      let apexY = -Infinity
      for (let i = 0; i < 150; i++) {
        h.step(v)
        game.time += 0.02
        const p = v.body.translation()
        expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
        if (p.y > apexY) apexY = p.y
      }

      // Never teleported, gentle bounded hop (never orbiting), and settled cleanly upright.
      expect(writes).toEqual([])
      expect(apexY).toBeGreaterThan(y0 + 0.35)
      expect(apexY).toBeLessThan(kind === 'jet' ? 16 : 8)
      expect(upYOf(v)).toBeGreaterThan(0.85)
    }, 30_000)
  }

  it('dry-ground uprightRescue flips via physics impulse without teleporting', () => {
    const { h, game, v } = setupFlipped('buggy', Math.PI)
    const writes = watchPoseWrites(v)

    let rescued = false
    for (let i = 0; i < 260; i++) {
      const beforeVy = v.body.linvel().y
      h.step(v)
      game.time += 0.02
      if (!rescued && v.body.linvel().y - beforeVy > 2.5) rescued = true
    }

    expect(rescued).toBe(true)
    expect(writes).toEqual([])
    expect(upYOf(v)).toBeGreaterThan(0.75)
  }, 30_000)
})
