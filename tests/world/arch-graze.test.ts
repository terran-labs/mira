/**
 * World arch (#993): real vehicles at the ring, clipping its foot at speed and driving through it.
 *
 * A player would hit each of these as a bug: a vehicle jammed against the ring with no way off it,
 * one carried to another world for hitting the stone, one that drove through and was not taken, and
 * one that drops onto the far deck as it arrives.
 * Real vehicles on their own wheels run at the real stone. How far they are thrown is not pinned.
 */
import { beforeAll, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Input } from '../../src/core/Input'
import { initPhysics, RAPIER } from '../../src/core/physics'
import { createVehicle, type VehicleKind } from '../../src/vehicles'
import { archReach, checkArchCrossing } from '../../src/world/arch/archCrossing'
import { buildArchShape } from '../../src/world/arch/archShapes'
import { ArchTransit } from '../../src/world/arch/archTransit'
import { ARCH_DECK_BACK, ARCH_OPENING_HEIGHT, archRampRun, archRingGap, ARCH_SILL_HALF_WIDTH, type PortalPose } from '../../src/world/arch/contract'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { harness } from '../vehicles2/harness'
import { hollowGround, loosePatches, rampCorners, slopeGround } from './archRampSlope'

beforeAll(initPhysics)

/** How far the ground lies under the deck, metres. */
const DROP = 3.5
const SPEED = 20
const ARCH: PortalPose = { p: [0, ARCH_OPENING_HEIGHT / 2, 0], n: [0, 0, 1], up: [0, 1, 0] }
/** The Leviathan is the longest and heaviest on wheels; a jet's wings are the widest of all. */
const VEHICLES: readonly [VehicleKind, number, string][] = [['buggy', 0, 'Buggy'], ['cyber', 3, 'Leviathan'], ['jet', 0, 'Jet']]

/** Runs one vehicle at the ring, `x` metres off the middle where it would meet it. Returns what went wrong, if anything. */
function clip(shape: ReturnType<typeof buildArchShape>, kind: VehicleKind, config: number, x: number, angle: number): string | null {
  const h = harness(9.81, false)
  try {
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(200, 0.5, 200).setTranslation(0, -DROP - 0.5, 0))
    const stone = shape.colliders.map(c => h.world.createCollider(monumentColliderDesc(c, { x: 0, y: ARCH.p[1], z: 0, scale: 1 }, 0).desc))
    const terrain = h.terrain as unknown as Record<string, unknown>
    terrain.heightAt = () => -DROP
    terrain.liquidHeightAt = () => -Infinity
    terrain.liquidKindAt = () => null
    const input = new Input(new EventTarget() as unknown as Window)
    const game = h.game as unknown as { input: Input; time: number }
    game.input = input; game.time = 0
    const start = new THREE.Vector3(x + Math.tan(angle) * 11, 1.6, 11)
    const v = createVehicle(h.game, h.terrain, kind, start, angle, config, false)
    v.isLocal = true
    v.teleport(start, angle)
    h.step(v, 60)
    v.body.setLinvel({ x: -Math.sin(angle) * SPEED, y: 0, z: -Math.cos(angle) * SPEED }, true)
    let prev = { ...v.body.translation() }
    let ended: string | null | undefined
    const drive = (steps: number) => {
      for (let i = 0; i < steps && ended === undefined; i++) {
        h.step(v); game.time += 0.02
        const p = { ...v.body.translation() }, vel = v.body.linvel()
        if (!Number.isFinite(p.x + p.y + p.z + vel.x + vel.y + vel.z)) ended = 'not finite'
        else if (checkArchCrossing(ARCH, prev, p, vel, archReach(v.bottomOffset))) ended = stone.some(s => s.containsPoint(p)) ? 'taken while in the stone' : null
        else if (prev.z >= 0 && p.z < 0 && p.y > 0 && archRingGap(p.x, p.y - ARCH.p[1]) > 0) ended = 'through the ring and not taken'
        prev = p
      }
    }
    input.state.y = 1
    drive(100)
    if (ended !== undefined) return ended
    // Held by the stone: its driver backs off it. A jet has no reverse, and lifts.
    const at = { ...prev }
    input.state.y = kind === 'jet' ? 0 : -1
    input.state.z = kind === 'jet' ? 1 : 0
    drive(200)
    if (ended !== undefined) return ended
    const moved = Math.hypot(prev.x - at.x, prev.y - at.y, prev.z - at.z)
    return moved > 3 ? null : `stuck: moved ${moved.toFixed(1)} m in 4 s`
  } finally {
    h.world.free()
  }
}

it.each([0, 1, 2] as const)('glances off the foot of the ring, goes through or stops, and can always drive on (look %i)', look => {
  const shape = buildArchShape(look, { look: 2, designation: 'VELMORA-0417', wet: false, groundDrop: DROP, ground: () => -DROP })
  const faults: string[] = []
  for (const [kind, config, name] of VEHICLES) for (const off of [-1, 0, 1, 2.5]) for (const degrees of [0, 15, -15]) {
    const fault = clip(shape, kind, config, ARCH_SILL_HALF_WIDTH + off, degrees * Math.PI / 180)
    if (fault) faults.push(`${name}, ${off} m past the end of the sill, ${degrees} degrees: ${fault}`)
  }
  expect(faults, faults.join('\n')).toEqual([])
}, 30_000)

it.each(['buggy', 'cyber'] as const)('drives out of the far ring at the height it drove in at (%s)', kind => {
  // The game's own clearance is more than these two ride at. Set down by it, they dropped 21 cm.
  const h = harness(9.81, false)
  const farTurn = 2.1, farDeck = 7
  const far: PortalPose = { p: [300, farDeck + ARCH_OPENING_HEIGHT / 2, -120], n: [Math.sin(farTurn), 0, Math.cos(farTurn)], up: [0, 1, 0] }
  for (const [site, turn] of [[ARCH, 0], [far, farTurn]] as const) {
    h.world.createCollider(RAPIER.ColliderDesc.cuboid(16.5, 0.5, 40).setTranslation(site.p[0], site.p[1] - ARCH_OPENING_HEIGHT / 2 - 0.5, site.p[2])
      .setRotation({ x: 0, y: Math.sin(turn / 2), z: 0, w: Math.cos(turn / 2) }))
  }
  const terrain = h.terrain as unknown as Record<string, unknown>
  // The far ground comes to just under its deck, where the game's clearance over it would lift them too.
  terrain.heightAt = (x: number) => (x > 150 ? farDeck - 0.1 : -DROP)
  terrain.liquidHeightAt = () => -Infinity
  terrain.liquidKindAt = () => null
  const input = new Input(new EventTarget() as unknown as Window)
  const game = h.game as unknown as { input: Input; time: number }
  game.input = input; game.time = 0
  const v = createVehicle(h.game, h.terrain, kind, new THREE.Vector3(2, 1.6, 12), 0, 0, false)
  v.isLocal = true
  h.step(v, 60)
  v.body.setLinvel({ x: 0, y: 0, z: -8 }, true)
  let now = 0
  const transit = new ArchTransit({
    now: () => now, vehicle: () => v, nearArch: () => ARCH, destination: () => ({ recipe: 'ice', seed: 7 }), open: () => true, begin: () => true,
    groundReady: () => true, roomReady: () => true, arrivalSite: () => ({ pose: far, heightAt: (x, z) => h.terrain.heightAt(x, z) }), seatAtPad: () => {},
    heldBodyType: RAPIER.RigidBodyType.KinematicPositionBased,
  })
  let left = NaN, least = Infinity, most = -Infinity
  for (let i = 0, after = 0; i < 300 && after < 40; i++) {
    const over = v.body.translation().y
    h.step(v); game.time += 0.02; now += 20
    if (transit.arriving && v.body.translation().x < 150) transit.onGround()
    transit.postPhysics()
    if (transit.arriving && Number.isNaN(left)) left = over
    if (transit.lastHold) {
      after++
      least = Math.min(least, v.body.translation().y - farDeck); most = Math.max(most, v.body.translation().y - farDeck)
    }
  }
  expect(transit.lastHold?.how).toBe('arch')
  expect(least).toBeGreaterThan(left - 0.02)
  expect(most).toBeLessThan(left + 0.02)
  h.world.free()
})

it('keeps the short road buried when a hollow opens under it beside the pool', () => {
  const ground = (x: number, z: number) => -0.15 - Math.max(0, 1 - Math.hypot(x - 5, z + 11))
  const shape = buildArchShape(0, { look: 3, designation: 'MIRA', ground })
  const start = -ARCH_DECK_BACK
  const { length } = archRampRun(out => ground(0, start - out))
  expect(loosePatches(shape, ground, start, start - length)).toEqual([])
})

for (const ground of [slopeGround, hollowGround]) {
  it(`buries the banks and shows the same corners through the ring on ${ground.name}`, () => {
    for (const { end, x, stone, seen, upright, depth } of rampCorners(ground)) {
      expect(depth).toBeGreaterThanOrEqual(0)
      const at = `x ${x}, z ${end}`
      expect(stone, at).toBeLessThanOrEqual(0)
      expect(seen, at).toBeCloseTo(stone, 3)
      expect(upright, at).toBe(0)
    }
  })

  it(`can drive sideways up the downhill bank at the bend and near the foot on ${ground.name}`, () => {
    const shape = buildArchShape(0, { look: 2, designation: 'MIRA', ground })
    const points: number[] = [], triangles: number[] = []
    for (const z of [-150, 15, 18, 21, 150]) {
      const i = points.length / 3
      for (const x of [-150, 150]) points.push(x, ground(x, z), z)
      if (i) triangles.push(i - 2, i, i - 1, i - 1, i, i + 1)
    }
    for (const kind of ['buggy', 'cyber'] as const) for (const speed of [2, kind === 'buggy' ? 60 : 64]) for (const z of [21, 23]) {
      const h = harness(9.81, false)
      try {
        h.world.createCollider(RAPIER.ColliderDesc.trimesh(new Float32Array(points), new Uint32Array(triangles), RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES))
        for (const c of shape.colliders) h.world.createCollider(monumentColliderDesc(c, { x: 0, y: ARCH.p[1], z: 0, scale: 1 }, 0).desc)
        Object.assign(h.terrain, {
          heightAt: ground, liquidHeightAt: () => -Infinity, liquidKindAt: () => null,
          normalAt: (x: number, z: number, out: THREE.Vector3) => out.set(-0.1, 1, (ground(x, z - 0.01) - ground(x, z + 0.01)) / 0.02).normalize(),
        })
        const input = new Input(new EventTarget() as unknown as Window)
        const game = Object.assign(h.game, { input, time: 0 })
        const start = new THREE.Vector3(-14, ground(-14, z) + 1.2, z), turn = -Math.PI / 2
        const v = createVehicle(h.game, h.terrain, kind, start, turn, 0, false)
        v.isLocal = true
        v.teleport(start, turn)
        h.step(v, 90)
        v.body.setLinvel({ x: speed, y: speed * 0.1, z: 0 }, true)
        let least = Infinity, upright = 1, lift = -Infinity
        for (let i = 0; i < 450; i++) {
          const p = v.body.translation(), s = v.body.linvel().x, q = v.body.rotation()
          least = Math.min(least, s)
          upright = Math.min(upright, 1 - 2 * (q.x * q.x + q.z * q.z))
          lift = Math.max(lift, p.y - v.restHeight() - Math.max(ground(p.x, p.z), -0.2 * (z - 15)))
          if (p.x > (speed === 2 ? 0 : 3)) break
          input.state.y = speed === 2 ? Math.min(1, Math.max(0, 0.18 + (2 - s) * 0.9)) : 1
          h.step(v)
          game.time += 0.02
        }
        const at = `${kind} at ${speed} m/s, z ${z}`
        expect(v.body.translation().x, at).toBeGreaterThan(0)
        expect(least, at).toBeGreaterThan(0)
        expect(upright, at).toBeGreaterThan(0)
        expect(lift, at).toBeLessThan(1)
      } finally {
        h.world.free()
      }
    }
  })
}
