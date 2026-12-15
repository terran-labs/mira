/**
 * Whale sharks with the grapple, vehicles and shots (issue #717).
 *
 * Bugs these catch: the grapple hooking a young shark; a hook on a young shark stopping dead
 * instead of passing through; a towed vehicle moved by anything but the cord (a teleport, a
 * set velocity); the cord dragging the shark; a ride through a breach that yanks the vehicle
 * or goes non-finite; a ram, a laser or a tag shot changing a shark's course, speed or stroke;
 * a shot that sparks on a shark.
 */
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { FIXED_DT, RAPIER, createWorld, initPhysics } from '../../src/core/physics'
import { Bungee, type BungeeMovers, type BungeeVehicle } from '../../src/weapons/bungee/Bungee'
import { Lasers } from '../../src/weapons/Lasers'
import { WhaleSharkBodies, grappleMayHook, rotationOf, whaleSharkOf } from '../../src/world/water/whaleSharks/bodies'
import { BREACH_SURGE, BREACH_TOP, anchorOf, bodyPointOf, newPose, type WhaleSharkPose } from '../../src/world/water/whaleSharks/pose'

beforeAll(initPhysics)
afterEach(() => vi.unstubAllGlobals())

/** A scripted shark: a pure function of time, as the real ones are. */
interface Script { adult: boolean; length: number; at(t: number, out: WhaleSharkPose): WhaleSharkPose }

const cruising = (x0: number, y: number, z0: number, vx: number, vz: number, adult = true, length = 14): Script => ({
  adult, length,
  at: (t, out) => {
    out.x = x0 + vx * t; out.y = y; out.z = z0 + vz * t
    out.vx = vx; out.vy = 0; out.vz = vz
    out.yaw = Math.atan2(vx, vz || 1e-9); out.pitch = 0; out.bank = 0
    out.speed = Math.hypot(vx, vz); out.turn = 0; out.tail = 1.1 * t; out.mood = 'migrating'
    return out
  },
})

/** A breach as pose.ts shapes it (BREACH_TOP): dip, a climb in under two seconds clearing the surface (y = 0), a fall back. */
const breaching = (x0: number, z0: number, vz: number, length = 14): Script => ({
  adult: true, length,
  at: (t, out) => {
    const smooth = (a: number, b: number, x: number) => { const u = Math.min(1, Math.max(0, (x - a) / (b - a))); return u * u * (3 - 2 * u) }
    const bell = (q: number) => { const v = Math.min(1, Math.max(0, q)); const b = 4 * v * (1 - v); return b * b }
    const yAt = (s: number) => {
      const u = Math.min(1, Math.max(0, s / 10))
      return -6 + (BREACH_TOP * length + 6) * (smooth(0.28, 0.4, u) - smooth(0.4, 0.72, u)) - 2 * bell(Math.min(1, u / 0.3))
    }
    // The surge ahead through the climb (BREACH_SURGE), eased back after it lands.
    const zAt = (s: number) => { const u = Math.min(1, Math.max(0, s / 10)); return z0 + vz * s + BREACH_SURGE * length * (smooth(0.15, 0.42, u) - smooth(0.6, 1.0, u)) }
    out.x = x0; out.z = zAt(t); out.y = yAt(t)
    out.vx = 0; out.vz = (zAt(t + 0.01) - zAt(t - 0.01)) / 0.02; out.vy = (yAt(t + 0.01) - yAt(t - 0.01)) / 0.02
    out.yaw = 0; out.pitch = Math.atan2(out.vy, vz); out.bank = 0
    out.speed = Math.hypot(vz, out.vy); out.turn = 0; out.tail = t; out.mood = 'breach'
    return out
  },
})

function rig(scripts: Script[], opts: { vehicleAt?: THREE.Vector3; gravity?: number } = {}) {
  const world = createWorld(opts.gravity ?? 0)
  vi.stubGlobal('window', { performance })
  vi.stubGlobal('document', { pointerLockElement: null })
  const game = { world, camera: new THREE.PerspectiveCamera(), scene: new THREE.Scene(), canvas: {}, time: 0, input: { state: { fire: false } }, renderer: { toneMappingExposure: 1 } } as unknown as Game
  const p0 = opts.vehicleAt ?? new THREE.Vector3(0, 0, 0)
  const body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(p0.x, p0.y, p0.z).setCcdEnabled(true))
  world.createCollider(RAPIER.ColliderDesc.cuboid(1, 0.7, 2.2).setDensity(180), body)
  const object = new THREE.Group()
  object.position.copy(p0)
  const vehicle: BungeeVehicle = { body, kind: 'buggy', object, noseLocal: out => out.set(0, 0.3, -2.3), towHitchLocal: out => out.set(0, 0.2, 2.2) }
  const bodies = new WhaleSharkBodies(world)
  const pose = newPose()
  let t = 0
  const place = (at: number) => {
    bodies.begin()
    scripts.forEach((s, k) => bodies.place({ family: 0, member: k, adult: s.adult, length: s.length }, s.at(at, pose)))
    bodies.end()
  }
  const anchorOut = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0 }
  const held: number[] = []
  // The same arithmetic as WhaleSharks.catchAt / anchorAt, on the scripted poses.
  const movers: BungeeMovers = {
    refuses: h => !grappleMayHook(h),
    catch: (h, at) => {
      const ref = whaleSharkOf(h)
      if (!ref || !ref.adult) return null
      const b = bodyPointOf(scripts[ref.member].at(t, pose), at.x, at.y, at.z, 0)
      return { key: ref.member, local: [b.along, b.side, b.up] }
    },
    anchor: (key, local, pos, vel) => {
      anchorOf(scripts[key].at(t, pose), local[0], local[1], local[2], 1, anchorOut)
      pos.set(anchorOut.x, anchorOut.y, anchorOut.z); vel.set(anchorOut.vx, anchorOut.vy, anchorOut.vz)
      return true
    },
    held: (key, on) => { if (on) held.push(key) },
  }
  const grapple = new Bungee(game, {
    self: () => 1, vehicleOf: id => id === 1 ? vehicle : undefined,
    idOfBody: h => h === body.handle ? 1 : null,
    owns: () => true, lagOf: () => 0, wrapSize: () => 0, now: () => game.time, inHand: () => true,
    movers: () => movers,
  }, { addEventListener() {} } as unknown as Window)
  place(0)
  world.step()
  place(0)
  const step = () => {
    grapple.fixedUpdate(FIXED_DT)
    // Bodies go where each shark will be at the end of the step.
    place(t + FIXED_DT)
    world.step()
    t += FIXED_DT
    game.time = t
    const p = body.translation()
    object.position.set(p.x, p.y, p.z)
    object.quaternion.copy(body.rotation() as unknown as THREE.Quaternion)
  }
  const sharkBody = (member: number): RAPIER.RigidBody | null => {
    let found: RAPIER.RigidBody | null = null
    world.forEachRigidBody(b => { if (whaleSharkOf(b.collider(0)?.handle ?? -1)?.member === member) found = b })
    return found
  }
  return {
    world, game, grapple, vehicle, body, bodies, step, held, sharkBody,
    time: () => t,
    close: () => { grapple.dispose(); bodies.dispose(); world.free() },
  }
}

function allowGrapple(onTestFinished: (fn: () => void) => void): void {
  for (const key of ['bungee.allowed', 'bungee.vehicles']) {
    const before = params.get(key)!.value
    onTestFinished(() => { params.set(key, before) })
    params.set(key, true)
  }
}

describe('the grapple holds adults and never young', () => {
  it('passes through a young shark and ties to the adult behind it', ({ onTestFinished }) => {
    allowGrapple(onTestFinished)
    const r = rig([cruising(0, 0, -12, 0, 0, false, 6), cruising(0, 0, -40, 0, 0, true)])
    try {
      expect(r.grapple.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 100 && !r.grapple.attached; i++) r.step()
      expect(r.grapple.attached).toBe(true)
      expect(r.grapple.mine?.mover?.key).toBe(1)
      expect(r.held).toEqual([1])
    } finally { r.close() }
  })

  it('never ties to a young shark alone: the hook flies on through it', ({ onTestFinished }) => {
    allowGrapple(onTestFinished)
    const r = rig([cruising(0, 0, -12, 0, 0, false, 6)])
    try {
      expect(r.grapple.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 150; i++) {
        r.step()
        expect(r.grapple.mine?.mover).toBeUndefined()
      }
      expect(r.held).toEqual([])
    } finally { r.close() }
  })
})

describe('a tow is the cord and nothing else', () => {
  it('moves the towed vehicle only by the cord\'s pull, and never moves the shark', ({ onTestFinished }) => {
    allowGrapple(onTestFinished)
    const shark = cruising(0, 0, -30, 5, 0)
    const r = rig([shark])
    try {
      expect(r.grapple.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 100 && !r.grapple.attached; i++) r.step()
      expect(r.grapple.mine?.mover?.key).toBe(0)
      // Every way a body can be moved other than an impulse is watched; the pull is the only impulse.
      const writes: string[] = []
      for (const name of ['setTranslation', 'setLinvel', 'setAngvel', 'setNextKinematicTranslation', 'addForce', 'applyTorqueImpulse'] as const) {
        const original = (r.body as unknown as Record<string, (...a: unknown[]) => unknown>)[name].bind(r.body)
        ;(r.body as unknown as Record<string, unknown>)[name] = (...a: unknown[]) => { writes.push(name); return original(...a) }
      }
      const impulses: { j: THREE.Vector3; toward: THREE.Vector3 }[] = []
      const applyAt = r.body.applyImpulseAtPoint.bind(r.body)
      r.body.applyImpulseAtPoint = (j, at, wake) => {
        const anchor = shark.at(r.time(), newPose())
        impulses.push({ j: new THREE.Vector3(j.x, j.y, j.z), toward: new THREE.Vector3(anchor.x - at.x, anchor.y - at.y, anchor.z - at.z) })
        return applyAt(j, at, wake)
      }
      const start = r.body.translation()
      const s0 = { x: start.x, z: start.z }
      const sp = newPose()
      for (let i = 0; i < 50 * 20; i++) {
        r.step()
        // The shark's body is exactly where its own course puts it, every step.
        const sb = r.sharkBody(0)!
        const at = sb.translation()
        shark.at(r.time(), sp)
        expect(at.x).toBeCloseTo(sp.x, 4)
        expect(at.z).toBeCloseTo(sp.z, 4)
        const p = r.body.translation()
        expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
      }
      expect(writes).toEqual([])
      expect(impulses.length).toBeGreaterThan(0)
      // Every impulse pulls toward the shark, within the cord's stretch from its anchor point.
      for (const { j, toward } of impulses) expect(j.dot(toward)).toBeGreaterThan(0)
      // And the vehicle was carried along the shark's course.
      const end = r.body.translation()
      expect(end.x - s0.x).toBeGreaterThan(50)
      expect(r.grapple.attached).toBe(true)
    } finally { r.close() }
  })
})

describe('riding a breach on the cord', () => {
  // Owner, 15 December 2026: "Vertical yanks off of a breaching whale shark [while tow]
  // grappling sounds absolutely amazing. This is a feature, not a bug. Make sure you don't drop
  // it." Zero gravity here stands in for the water's buoyancy: what is measured is the cord.
  it('holds on through the whole breach and launches the vehicle upward, finite and stable', ({ onTestFinished }) => {
    allowGrapple(onTestFinished)
    const shark = breaching(0, -20, 5)
    const r = rig([shark], { vehicleAt: new THREE.Vector3(0, -6, 0) })
    try {
      expect(r.grapple.launch([0, 0, -1])).toBe(true)
      for (let i = 0; i < 100 && !r.grapple.attached; i++) r.step()
      expect(r.grapple.mine?.mover?.key).toBe(0)
      const v0 = r.body.linvel().y
      let upMost = -Infinity, highest = -Infinity
      for (let i = 0; i < 50 * 14; i++) {
        r.step()
        const v = r.body.linvel(), p = r.body.translation()
        expect([v.x, v.y, v.z, p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
        // Stable: nothing runs away (the shark itself tops out near 12 m/s).
        expect(Math.hypot(v.x, v.y, v.z)).toBeLessThan(200)
        // The cord never lets go during a breach.
        expect(r.grapple.attached).toBe(true)
        expect(r.grapple.mine?.mover?.key).toBe(0)
        upMost = Math.max(upMost, v.y)
        highest = Math.max(highest, p.y)
      }
      // The vehicle gains real upward speed, and is lifted out of the water (y = 0).
      expect(upMost - v0).toBeGreaterThan(5)
      expect(highest).toBeGreaterThan(0)
    } finally { r.close() }
  })
})

describe('nothing a player does changes a shark', () => {
  for (const speed of [5, 20, 45, 80]) {
    for (const offset of [0, 1.6, 3]) {
      it(`a vehicle ramming at ${speed} m/s, ${offset} m off centre, slides off and leaves the shark's course and stroke unchanged`, () => {
        const shark = cruising(0, 0, -40, 5, 0)
        const r = rig([shark], { vehicleAt: new THREE.Vector3(offset, 0, 20) })
        try {
          r.body.setLinvel({ x: 0, y: 0, z: -speed }, true)
          const sp = newPose()
          for (let i = 0; i < 50 * 4; i++) {
            r.step()
            const sb = r.sharkBody(0)!
            const at = sb.translation(), q = sb.rotation()
            shark.at(r.time(), sp)
            expect(at.x).toBeCloseTo(sp.x, 4)
            expect(at.y).toBeCloseTo(sp.y, 4)
            expect(at.z).toBeCloseTo(sp.z, 4)
            const want = rotationOf(sp)
            expect(Math.abs(q.x * want.x + q.y * want.y + q.z * want.z + q.w * want.w)).toBeCloseTo(1, 5)
            const p = r.body.translation(), v = r.body.linvel()
            expect([p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite)).toBe(true)
          }
        } finally { r.close() }
      })
    }
  }

  it('a laser and a tag shot pass through a shark with no impact on it, and stop on what lies beyond', () => {
    for (const red of [false, true]) {
      const shark = cruising(0, 1, -20, 0, 0)
      const r = rig([shark], { vehicleAt: new THREE.Vector3(0, 1, 0) })
      const wall = r.world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 1, -70))
      r.world.createCollider(RAPIER.ColliderDesc.cuboid(20, 20, 1), wall)
      const worldHits: number[] = []
      const impacts: THREE.Vector3[] = []
      const lasers = new Lasers(r.game, {
        bodyOf: id => (id === 7 ? r.body : undefined), judgedId: () => null, isVehicleBody: () => false, onHit: () => {},
        onWorldHit: h => { worldHits.push(h) },
        onImpact: at => { impacts.push(at.clone()) },
      })
      try {
        r.step()
        const shot = lasers.aim(r.body, 0)
        shot.d = [0, 0, -1]
        if (red) shot.k = 'red'
        lasers.spawn(7, shot, 0)
        const sp = newPose()
        for (let i = 0; i < 100; i++) {
          lasers.fixedUpdate(FIXED_DT)
          r.step()
          const at = r.sharkBody(0)!.translation()
          shark.at(r.time(), sp)
          expect(at.z).toBeCloseTo(sp.z, 4)
        }
        const sharkHandle = r.sharkBody(0)!.handle
        expect(worldHits).not.toContain(sharkHandle)
        // Nothing ended on the shark (z about -20); the shot reached the wall or flew on.
        for (const at of impacts) expect(Math.abs(at.z + 20) > 10).toBe(true)
      } finally { lasers.dispose(); r.close() }
    }
  })
})
