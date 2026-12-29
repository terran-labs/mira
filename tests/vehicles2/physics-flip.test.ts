/**
 * #514: Flip upright (`flipUpright` and dry-ground `uprightRescue`) uses a gentle explosion-style
 * physics impulse instead of hard-teleporting translation/rotation. Every vehicle bounces cleanly
 * upright from both 90-degree side-lie and 180-degree dead-flat roof poses, respects the cooldown
 * so spamming U never launches into orbit, and never calls `teleport`, `setTranslation`, or `setRotation`.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { vehicleConfigs } from '../../src/vehicles/configs'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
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

function dropVehicle(kind: VehicleKind, angle: number, config = 0) {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input
  game.time = 10
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(0, 1.4, 0), 0, config)
  v.isLocal = true
  // Settle upright first, then place cleanly on its side (90 deg) or dead-flat roof (180 deg).
  h.step(v, 25)
  const q = new THREE.Quaternion().setFromAxisAngle(new THREE.Vector3(0, 0, 1), angle)
  v.body.setTranslation({ x: 0, y: 1.5, z: 0 }, true)
  v.body.setRotation(q, true)
  v.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
  v.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  return { h, game, v, q }
}

function setupFlipped(kind: VehicleKind, angle: number) {
  const { h, game, v, q } = dropVehicle(kind, angle)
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

describe('#1541 automatic roof recovery', () => {
  const builds = VEHICLE_KINDS.flatMap(({ kind }) => {
    const configs = vehicleConfigs(kind, { includeLabOnly: true })
    return (configs.length ? configs : [{ id: 0 }]).map(({ id }) => ({ kind, config: id, cave: false }))
  })
  builds.push({ kind: 'cyber', config: CYBER_CONFIG.leviathan, cave: true })

  it.each(builds)('$kind $config recovers with at most one push (cave $cave)', ({ kind, config, cave }) => {
    // Let the roof settle at its own rake. Resetting it to exactly inverted masks the bad pitch.
    const { h, game, v } = dropVehicle(kind, Math.PI, config)
    try {
      // Six metres leaves room for a roll. Pitching the long chassis wedges it against the ceiling.
      if (cave) h.world.createCollider(RAPIER.ColliderDesc.cuboid(10, 0.5, 10)
        .setTranslation(0, 6.5, 0).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)))
      const pushes = vi.spyOn(v as unknown as { setUpright(): void }, 'setUpright')
      for (let i = 0; i < 4 * Vehicle.STUCK_SECONDS / FIXED_DT; i++) {
        h.step(v)
        game.time += FIXED_DT
      }
      expect(pushes.mock.calls.length).toBeLessThanOrEqual(1)
      expect(upYOf(v)).toBeGreaterThan(0.75)
    } finally { v.dispose(); h.world.free() }
  })

  it.each(['water', 'lava'] as const)('never pushes an inverted Cyber in or over %s', liquid => {
    const { h, v } = dropVehicle('cyber', Math.PI, CYBER_CONFIG.leviathan)
    try {
      // Keep the body still so buoyancy cannot right it before the timer expires.
      const rescue = v as unknown as { uprightRescue(): boolean }
      h.terrain.liquidKindAt = () => liquid
      for (const surface of [2, 1]) {
        h.terrain.liquidHeightAt = () => surface
        for (let i = 0; i <= Vehicle.STUCK_SECONDS / FIXED_DT; i++) expect(rescue.uprightRescue()).toBe(false)
      }
    } finally { v.dispose(); h.world.free() }
  })
})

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
    })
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
  })
})
