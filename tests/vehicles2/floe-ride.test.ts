/**
 * Vehicles on, beside and under an ice floe (#1019), with the real physics engine.
 *
 * The owner asked for "giant floating slabs of ice that tilt and players can slide off of", and
 * his rule of 18 November 2026 stands: nothing but physics moves a player for where they drove.
 *
 * Bugs these catch: a floe that some vehicle does not tip (load taken from a kind name or a fixed
 * wheel count instead of the wheel contract); a slab that sheds a braked buggy; a floe, or
 * anything about it, writing a vehicle's position; a vehicle that slid into the water and cannot
 * leave from beside the slab, or from under it, under its own power; a vehicle left parked that
 * creeps off a slab rocking in the swell; a paused player left behind in the water, on everybody
 * else's screen, by the slab they are parked on. (Coming back from that pause: no-reset.test.ts.)
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import RAPIER from '@dimforge/rapier3d-compat'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { seaFloeGiant } from '../../shared/seaFloeParams'
import { VEHICLE_KINDS, createVehicle, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { FLOE_BODIES } from '../../src/world/terrain/floes/Floes'
import { floePoseAt, type FloePlan } from '../../src/world/terrain/floes/plan'
import { FLOE_DRIFT_SHAPES } from '../../src/world/terrain/floes/shape'
import { FLOE_STATE, MAX_SLOPE } from '../../src/world/terrain/floes/tilt'
import { BASIN, RADIUS, SEA, TOP, crossJoint, driftingFloe, leanDeg, mooredPlan, mooredScene, oneFloe, parkAtSide, reach, scene, shelfAt, tie, watchWrites } from './floe-scene'
import { reseatPosition } from '../../src/core/worldEntry'
import { GLIDE_SECONDS } from '../../src/world/seaLevel'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)

describe('every vehicle stands on a floe and tips it', () => {
  it.each(KINDS)('%s set down off centre leans the floe toward itself, and nothing writes its pose', kind => {
    const s = scene(kind, new THREE.Vector3(0, TOP + 1.6, 0))
    const x = reach(s.plan) * 0.6
    s.v.body.setTranslation({ x, y: TOP + 1.6, z: 0 }, true)
    const writes = watchWrites(s.v)
    Object.assign(s.input.state, { brakes: true })
    let most = 0, down = 0
    for (let i = 0; i < 6 / FIXED_DT; i++) {
      s.step()
      if (leanDeg(s.floes) > most) { most = leanDeg(s.floes); down = s.floes.state[1] }
    }
    // It held the vehicle up: a floe is ground, not water.
    expect(s.floes.placed).toBe(1)
    expect(most).toBeGreaterThan(0.5)
    // Down on the vehicle's side.
    expect(down).toBeLessThan(0)
    expect(writes).toEqual([])
    const p = s.v.body.translation()
    expect([p.x, p.y, p.z, ...Array.from(s.floes.state.subarray(0, FLOE_STATE))].every(Number.isFinite)).toBe(true)
  }, 60_000)
})

describe('a crowded basin', () => {
  it('the floe a vehicle stands on has a body, however many floes lie nearer the start of the plan', () => {
    // More floes than bodies, all in reach, and the vehicle on the last: seen in the first browser
    // run, where the first twelve floes of a basin held every body and a buggy fell through the next.
    const n = FLOE_BODIES + 4
    // The last floe at the middle, the rest in a ring 45 m round it.
    const ring = (i: number, w: (a: number) => number): number => i === n - 1 ? 0 : 45 * w(i / (n - 1) * Math.PI * 2)
    const f = (v: number) => new Float32Array(n).fill(v)
    const plan: FloePlan = { count: n, size: 4096, sea: SEA, homeX: Float64Array.from({ length: n }, (_, i) => ring(i, Math.cos)), homeZ: Float64Array.from({ length: n }, (_, i) => ring(i, Math.sin)), radius: Float32Array.from({ length: n }, (_, i) => i === n - 1 ? 12 : 4), shape: new Uint8Array(n),
      amp: f(0), rate: f(0), phaseA: f(0), phaseB: f(0), yaw: f(0), swing: f(0), swingRate: f(0), swingPhase: f(0) }
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, 0), 12, plan)
    s.step(Math.round(3 / FIXED_DT))
    expect(s.v.body.translation().y).toBeGreaterThan(SEA)
  }, 60_000)
})

describe('a slab across the edge of the world', () => {
  // The world wraps, and a driver a little past its edge is moved a whole tile back, with the bots they drive.
  // A slab's body used to stay on its own side: the driver fell through ice that was still drawn, and met ice on
  // the far side that was not solid.
  const plan = { ...oneFloe(seaFloeGiant.value / 2), homeZ: Float64Array.of(2048) }, half = plan.size / 2
  /** As ProceduralTerrain.keepSeam, before anything else steps; true when it moved them. */
  const keepSeam = (driver: Vehicle, bots: Vehicle[] = []): boolean => {
    const z = driver.body.translation().z, dz = Math.abs(z) > half + 4 ? -Math.sign(z) * plan.size : 0
    if (dz) driver.shiftBy(0, dz)
    for (const bot of bots) { const d = bot.body.translation().z - z - dz; if (Math.abs(d) > half) bot.shiftBy(0, -Math.sign(d) * plan.size) }
    return dz !== 0
  }
  /** On the slab `off` metres short of the edge, going `way` along z at `speed`. */
  const set = (v: Vehicle, off: number, way: number, speed: number, x = 0): void => {
    v.teleport(new THREE.Vector3(x, TOP + 0.75, way * (half - off)), way > 0 ? Math.PI : 0)
    v.body.setLinvel({ x: 0, y: 0, z: way * speed }, true)
  }

  it.each([['onto it from its own side', 1], ['onto it from the far side', -1]] as const)('carries a buggy driven %s, and what rests on it, over the edge', (_, way) => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, way * (half - 12)), 1, plan)
    const bot = createVehicle(s.h.game, s.h.terrain, 'buggy', new THREE.Vector3(3, TOP + 1.2, way * (half - 2)))
    s.riders.push({ vehicle: bot, simulated: true })
    set(s.v, 14, way, 0); set(bot, 4, way, 0, 3)
    const ride = (): boolean => { const moved = keepSeam(s.v, [bot]); bot.fixedUpdate(FIXED_DT); s.step(); bot.postPhysics(FIXED_DT); return moved }
    for (let i = 0; i < 1 / FIXED_DT; i++) ride()
    s.v.body.setLinvel({ x: 0, y: 0, z: way * 8 }, true)
    Object.assign(s.input.state, { y: 0.6 })
    const high = (v: Vehicle): number => { const p = v.body.translation(); return p.y - s.floes.topAt(p.x, p.z) }
    let least = Infinity, moved = 0, dropped = 0, was = high(bot)
    for (let i = 0; i < 4 / FIXED_DT; i++) {
      const over = ride()
      least = Math.min(least, high(s.v), high(bot))
      if (over) { moved = i; dropped = was - high(bot) }
      was = high(bot)
      const z = s.v.body.translation().z
      if (moved && Math.abs(z) < half - 14) break
    }
    expect(moved).toBeGreaterThan(0)
    // Past the middle and well over the edge, both on the ice all the way: neither came down to the top of it.
    expect(Math.abs(s.v.body.translation().z)).toBeLessThan(half - 10)
    expect(least).toBeGreaterThan(0.3)
    // And the one at rest never noticed.
    expect(dropped).toBeLessThan(0.02)
  }, 60_000)

  it('stays put under a vehicle parked across the edge, on either side of it', () => {
    for (const way of [1, -1]) for (const off of [0.5, -0.5, -3.9]) {
      const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, way * (half - off)), 1, plan)
      set(s.v, off, way, 0); s.input.state.brakes = true
      s.step()
      let slab!: RAPIER.RigidBody
      s.h.world.forEachRigidBody(b => { if (b.isKinematic()) slab = b })
      const side = Math.sign(slab.translation().z)
      for (let i = 0; i < 10 / FIXED_DT; i++) {
        expect(keepSeam(s.v)).toBe(false)
        s.step()
        expect(Math.sign(slab.translation().z)).toBe(side)
      }
      expect(s.v.body.translation().y).toBeGreaterThan(TOP)
    }
  }, 60_000)

  it('is under a player who comes back to it from a pause, on whichever side of the edge they left', () => {
    for (const way of [1, -1]) {
      const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, way * (half - 3)), 1, plan)
      set(s.v, 3, way, 0); s.input.state.brakes = true
      s.step(Math.round(2 / FIXED_DT))
      const was = s.v.body.translation()
      s.wait(60); s.step(Math.round(2 / FIXED_DT))
      const now = s.v.body.translation()
      expect(Math.hypot(now.x - was.x, now.z - was.z)).toBeLessThan(0.3)
      expect(now.y).toBeGreaterThan(TOP)
    }
  }, 60_000)
})

describe('players can hold or drive off', () => {
  it('a braked buggy holds near the rim of a giant until the driver accelerates off', () => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.6, 0), seaFloeGiant.value / 2)
    s.v.body.setTranslation({ x: reach(s.plan) * 0.8, y: TOP + 1.2, z: 0 }, true)
    const writes = watchWrites(s.v)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(30 / FIXED_DT))
    expect(s.onFloe()).toBe(true)
    expect(leanDeg(s.floes)).toBeGreaterThan(3)
    Object.assign(s.input.state, { brakes: false, y: 1 })
    let off = Infinity
    for (let i = 0; i < 60 / FIXED_DT && off === Infinity; i++) { s.step(); if (!s.onFloe()) off = i * FIXED_DT }
    expect(off).toBeLessThan(60)
    expect(writes).toEqual([])
    // And once it is gone the floe comes back level.
    s.v.body.setTranslation({ x: 500, y: SEA + 1, z: 0 }, true)
    s.step(Math.round(40 / FIXED_DT))
    expect(leanDeg(s.floes)).toBeLessThan(0.1)
  }, 120_000)

  it.each([0.05, 1.5])('a small slab does not throw a buggy that stops half way out on it, set down from %s m', drop => {
    // The bug: on beta v26.12.2600 a 16 m slab leaned 12 degrees under a parked buggy and had it in the water in three seconds.
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.6, 0), 8), x = reach(s.plan) * 0.5
    s.v.teleport(new THREE.Vector3(x, TOP + s.v.restHeight() + drop, 0), 0)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(20 / FIXED_DT))
    expect(s.onFloe()).toBe(true)
    expect(leanDeg(s.floes), 'it leans all the same').toBeGreaterThan(3)
    expect(Math.abs(s.v.body.translation().x - x)).toBeLessThan(1)
  }, 60_000)

  it.each([6, 8])('a small slab, %s m in radius, drops a buggy that stops at its very rim and keeps one that stops half way out', radius => {
    // The owner asked for slabs that "tilt and players can slide off of", then found them too slippery. The bugs: a rim to park on, and ice that sheds whoever brakes.
    const stays = (share: number): boolean => {
      const s = scene('buggy', new THREE.Vector3(0, TOP + 1.6, 0), radius)
      s.v.teleport(new THREE.Vector3(reach(s.plan) * share, TOP + s.v.restHeight() + 0.05, 0), -Math.PI / 2)
      Object.assign(s.input.state, { brakes: true })
      for (let t = 0; t < 12 && s.onFloe(); t += FIXED_DT) s.step()
      return s.onFloe()
    }
    expect(stays(0.95), 'at the rim').toBe(false)
    expect(stays(0.5), 'half way out').toBe(true)
  }, 60_000)

  it.each(KINDS)('%s started where the link starts it stands on the widest slab, facing its nearest rim', kind => {
    // The bug: a start with no floor under it, or one that throws the vehicle off before anyone has touched the controls.
    const s = scene(kind, new THREE.Vector3(0, TOP + 5, 0), seaFloeGiant.value / 2)
    const a = s.floes.arrival()!
    expect(s.floes.topAt(a.x, a.z)).toBeCloseTo(a.y, 6)
    expect(s.floes.topAt(a.x + RADIUS * 3, a.z)).toBe(-Infinity)
    s.v.teleport(new THREE.Vector3(a.x, a.y + s.v.restHeight(), a.z), a.heading)
    // Its nose points at the rim the start named: no other way off is shorter.
    const nose = new THREE.Vector3(0, 0, -1).applyQuaternion(s.v.body.rotation() as unknown as THREE.Quaternion)
    const out = (x: number, z: number): number => { let d = 0; while (s.floes.topAt(a.x + x * d, a.z + z * d) > -Infinity) d += 0.25; return d }
    const ahead = out(nose.x, nose.z)
    for (let k = 0; k < 12; k++) expect(ahead).toBeLessThanOrEqual(out(Math.cos(k * Math.PI / 6), Math.sin(k * Math.PI / 6)) + 0.5)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(5 / FIXED_DT))
    const p = s.v.body.translation()
    expect(s.onFloe()).toBe(true)
    expect(Math.hypot(p.x - a.x, p.z - a.z)).toBeLessThan(3)
  }, 60_000)

  it('a world rebuilt under a vehicle on a slab seats it on the slab, and one in the water beneath stays in the water', () => {
    // The bug: seated at the water's surface, a vehicle that had been standing on a slab was put inside it.
    const sea = { heightAt: () => 0, liquidHeightAt: () => SEA, floeTopAt: () => TOP }
    expect(reseatPosition({ x: 0, y: TOP + 0.7, z: 0 }, sea, 0.7).y).toBeCloseTo(TOP + 0.7, 6)
    expect(reseatPosition({ x: 0, y: SEA - 3, z: 0 }, sea, 0.7).y).toBeCloseTo(SEA + 0.7, 6)
  })

  // Setting off at four moments of the swell: its rim is high at one of them and low at another. From the link's start, and from close in.
  it.each([0, 2.25, 4.5, 6.75].flatMap(at => [[at, 0.3, 12], [at, 1, 12], [at, 1, 5]] as const))('a hovercraft on open water, %s s into the swell, at throttle %s from %s m, gets up onto a giant, and it leans', (at, throttle, away) => {
    // The bug: a slab nobody can drive onto from the water its link starts them on, because its edge is a wall to a hover pad.
    const s = scene('hovercraft', new THREE.Vector3(0, TOP + 40, 0), seaFloeGiant.value / 2, undefined, at)
    s.v.teleport(new THREE.Vector3(reach(s.plan) + away, SEA + s.v.restHeight() + 0.1, 0), Math.PI / 2)
    s.step(Math.round(2 / FIXED_DT))
    expect(s.onFloe()).toBe(false)
    const writes = watchWrites(s.v)
    let on = false, lean = 0
    for (let i = 0; i < 20 / FIXED_DT; i++) {
      Object.assign(s.input.state, { y: throttle })
      s.step()
      const p = s.v.body.translation()
      if (p.y > s.floes.topAt(p.x, p.z) && s.floes.topAt(p.x, p.z) > -Infinity) { on = true; lean = Math.max(lean, leanDeg(s.floes)) }
    }
    expect(on).toBe(true)
    expect(lean).toBeGreaterThan(1)
    expect(writes).toEqual([])
  }, 60_000)

  it('a buggy on a slab rides it when the sea level is moved, up and then down', () => {
    // The bug: a slab's body left at the old level while its top is drawn at the new one, so the vehicle hangs in the air or sits inside the ice.
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, 0), seaFloeGiant.value / 2)
    s.h.terrain.liquidHeightAt = () => s.plan.sea
    const writes = watchWrites(s.v)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(2 / FIXED_DT))
    for (const to of [SEA + 3, SEA - 3]) {
      // Eased over the same time as the game's own sea (world/seaLevel.ts).
      const from = s.plan.sea, n = Math.round(GLIDE_SECONDS / FIXED_DT)
      for (let i = 1; i <= n; i++) { const u = i / n; s.plan.sea = from + (to - from) * u * u * (3 - 2 * u); s.step() }
      s.step(Math.round(3 / FIXED_DT))
      const p = s.v.body.translation()
      expect(Math.abs(p.y - s.v.restHeight() - s.floes.topAt(p.x, p.z))).toBeLessThan(0.3)
      expect(p.y).toBeGreaterThan(to)
    }
    expect(writes).toEqual([])
  }, 60_000)

  it('a buggy parked at the middle of a giant stays put', () => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.2, 0), seaFloeGiant.value / 2)
    Object.assign(s.input.state, { brakes: true })
    s.step(Math.round(20 / FIXED_DT))
    const p = s.v.body.translation()
    expect(Math.hypot(p.x, p.z)).toBeLessThan(3)
    expect(s.onFloe()).toBe(true)
  }, 60_000)
})

describe('a parked vehicle keeps its place on the ice', () => {
  // The bugs: brakes, tyres and gear that hold to the world while the slab drifts on under them; a jet that takes the sea bed for the ground and hangs over the slab with its gear up.
  // The smallest floe the planner makes of its own accord rocks the hardest.
  it.each(KINDS)('%s left alone for ten minutes on the smallest slab, drifting and rocking', kind => {
    const s = scene(kind, new THREE.Vector3(0, TOP + 5, 0), seaFloeGiant.value * 0.09, driftingFloe(seaFloeGiant.value * 0.09))
    const a = s.floes.arrival()!
    s.v.teleport(new THREE.Vector3(a.x, a.y + s.v.restHeight(), a.z), a.heading)
    s.step(Math.round(10 / FIXED_DT))
    const from = s.place(), writes = watchWrites(s.v)
    s.step(Math.round(600 / FIXED_DT))
    const to = s.place()
    expect(Math.hypot(to.x - from.x, to.z - from.z)).toBeLessThan(0.1)
    expect(writes).toEqual([])
  }, 120_000)

  it('a paused player on a slab is seen on the same spot of it by everyone else, for as long as they are away', () => {
    // The bug: a paused game sends the same point in the world once a second while the slab drifts on, so the others see its vehicle left behind in the water.
    const plan = driftingFloe(seaFloeGiant.value / 2)
    const a = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), seaFloeGiant.value / 2, plan), b = scene('buggy', new THREE.Vector3(500, 1, 0), seaFloeGiant.value / 2, plan)
    const start = a.floes.arrival()!
    a.v.teleport(new THREE.Vector3(start.x + 6, a.floes.topAt(start.x + 6, start.z) + a.v.restHeight(), start.z), start.heading)
    Object.assign(a.input.state, { brakes: true })
    for (const s of [a, b]) s.step(Math.round(5 / FIXED_DT))
    const parked = a.place(), dt = Math.round(1 / FIXED_DT)
    let worst = 0
    for (let second = 0; second < 120; second++) {
      const said = a.floes.poseOfPlace(a.floes.placeOf(a.v)!, true)!, at = a.time()
      // Between two words from the paused game, on the other player's screen.
      for (const part of [0.5, 0.5]) {
        b.step(Math.round(dt * part)); a.wait(Math.round(dt * part) * FIXED_DT)
        const seen = b.place(b.floes.poseSince(said.p, said.q, at)!.p)
        worst = Math.max(worst, Math.hypot(seen.x - parked.x, seen.z - parked.z))
      }
    }
    expect(worst).toBeLessThan(0.05)
  }, 60_000)

  /** A parked on one side of a giant, away; B, on the same slab, has gone out to the other side and tipped it. */
  function twoOnOne() {
    const radius = seaFloeGiant.value / 2, plan = driftingFloe(radius)
    const a = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), radius, plan), b = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), radius, plan)
    const link = tie(b, a), put = (s: typeof a, along: number): void => {
      const at = s.floes.arrival()!, x = at.x + along * radius
      s.v.teleport(new THREE.Vector3(x, s.floes.topAt(x, at.z) + s.v.restHeight(), at.z), at.heading)
      Object.assign(s.input.state, { brakes: true })
    }
    put(a, 0.3); put(b, 0)
    for (let n = 0; n < 5 / FIXED_DT; n++) { a.step(); b.step() }
    /** A is away: only B's game steps. */
    const away = (seconds: number): void => { for (let n = Math.round(seconds / FIXED_DT); n > 0; n--) { b.step(); a.wait(FIXED_DT) } }
    return { a, b, link, put, away }
  }
  const above = (s: ReturnType<typeof scene>, p: { x: number; y: number; z: number }): number => p.y - s.floes.topAt(p.x, p.z)

  it('somebody else tips the slab a paused player is parked on: they are seen on the same spot with their wheels on the ice', () => {
    // The bug: a paused game worked its spot out on the slab as it lay when it stopped, and the others looked for it there on theirs, found it in the air and left it hanging.
    const { a, b, put, away } = twoOnOne(), parked = a.place(), feet = above(a, a.v.body.translation())
    put(b, -0.35)
    let most = 0
    for (let half = 0; half < 20; half++) {
      const said = a.floes.poseOfPlace(a.floes.placeOf(a.v)!, true)!, at = a.time()
      away(0.5)
      most = Math.max(most, leanDeg(b.floes))
      const [x, y, z] = b.floes.poseSince(said.p, said.q, at)!.p, seen = b.place([x, y, z])
      expect(Math.abs(above(b, { x, y, z }) - feet)).toBeLessThan(0.05)
      expect(Math.hypot(seen.x - parked.x, seen.z - parked.z)).toBeLessThan(0.15)
    }
    expect(most).toBeGreaterThan(1.5)
  }, 60_000)

  it.each([['and hears of it at once', true], ['and hears of it only a moment later', false]] as const)('a player comes back to a slab somebody else has tipped meanwhile, %s, and is not thrown', (_when, open) => {
    // The bugs: the slab came back at the lean it had when they left and went to the one it has now in a few steps, with them on it; and
    // then, brought there gently, it rose at 2 m/s under wheels that were told 0.3, and pressed them 0.8 m into the ice.
    // B stands near enough to the middle to stay there: a slab that springs level when somebody slides off it is another matter.
    const { a, b, link, put, away } = twoOnOne(), from = a.floes.placeOf(a.v)!.p
    put(b, -0.2)
    link.open = open
    away(10)
    expect(Math.abs(leanDeg(b.floes) - leanDeg(a.floes))).toBeGreaterThan(1)
    const spot = (): number => { const p = a.floes.placeOf(a.v)!.p; return Math.hypot(p[0] - from[0], p[1] - from[1], p[2] - from[2]) }
    a.step(); b.step()
    expect(spot()).toBeLessThan(0.02)
    if (open) expect(Math.abs(leanDeg(b.floes) - leanDeg(a.floes))).toBeLessThan(0.2)
    // Whatever the slab does under them, they ride it: neither in the air over it nor pressed into it.
    const rest = above(a, a.v.body.translation())
    let most = 0
    for (let n = 0; n < 5 / FIXED_DT; n++) {
      if (n === 5) link.open = true
      a.step(); b.step()
      most = Math.max(most, Math.abs(above(a, a.v.body.translation()) - rest))
    }
    // A share of the buggy's own spring travel.
    expect(most).toBeLessThan(0.1)
    expect(spot()).toBeLessThan(0.1)
    expect(Math.abs(leanDeg(b.floes) - leanDeg(a.floes))).toBeLessThan(0.2)
  }, 60_000)

  it('a slab glides past a swimmer after a gap instead of sweeping into them, and ends where everyone has it', () => {
    const s = scene('hovercraft', new THREE.Vector3(0, TOP + 40, 0), RADIUS, driftingFloe(RADIUS))
    s.v.teleport(new THREE.Vector3(s.floes.view().x[0] + reach(s.plan) + 30, SEA + s.v.restHeight() + 0.1, 0), 0)
    s.step(Math.round(2 / FIXED_DT))
    const f = s.floes.view()
    let x = f.x[0], z = f.z[0], fastest = 0
    s.wait(300)
    for (let i = 0; i < 60 / FIXED_DT; i++) {
      s.step()
      const now = s.floes.view()
      fastest = Math.max(fastest, Math.hypot(now.x[0] - x, now.z[0] - z) / FIXED_DT); x = now.x[0]; z = now.z[0]
    }
    expect(fastest).toBeLessThan(4)
    const now = floePoseAt(s.plan, 0, s.time(), { x: 0, z: 0, yaw: 0 })
    expect(Math.hypot(x - now.x, z - now.z)).toBeLessThan(0.1)
  }, 60_000)

  it('a paused game draws a still slab while the room\'s clock runs on', () => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), RADIUS, driftingFloe(RADIUS))
    s.step(60)
    const drawn = (): number[] => { s.floes.update(); return s.floes.meshes.filter(m => m.count > 0).flatMap(m => Array.from(m.instanceMatrix.array.slice(0, 16))) }
    s.wait(1)
    const still = drawn()
    expect(still).toHaveLength(16)
    s.wait(60)
    expect(drawn()).toEqual(still)
  })
})

describe('a slab moored to the shore', () => {
  // The owner played for minutes and never found a slab, and nothing on wheels could have got onto one from the water.
  const half = (s: ReturnType<typeof mooredScene>): number => Math.hypot(s.m.jointX, s.m.jointZ)
  /** Faster than anything goes here, m/s: whoever is asked for it holds the throttle down. */
  const FLAT_OUT = 99
  /** Metres from the hinge to the slab's middle. */
  const middle = (s: ReturnType<typeof mooredScene>): number => 28 + half(s)

  it.each(KINDS)('%s drives from the firm ice to its middle at walking pace, off its far side, and out of the water again', kind => {
    // The bugs: a step at either end of the tongue that stops a small wheel; a tongue that goes under with a heavy vehicle on it; a vehicle caught between tongue and slab, or under them.
    const s = mooredScene(kind), writes = watchWrites(s.v), start = s.along().out
    let t = 0
    const go = (pace: number, done: () => boolean, most: number): void => { for (const from = t; !done() && t - from < most; t += FIXED_DT) { s.drive(pace); s.step() } }
    // Two metres a second, and ten seconds to set off in: a person at a brisk walk is there first if this fails.
    go(3, () => s.along().out > middle(s) - 2, 10 + (middle(s) - start) / 2)
    expect(s.along().out, 'metres out from the hinge').toBeGreaterThan(middle(s) - 2.1)
    const p = s.v.body.translation()
    expect(p.y, 'on the ice and not in the water').toBeGreaterThan(s.floes.topAt(p.x, p.z) - 0.2)
    go(6, () => { const at = s.v.body.translation(); return s.floes.topAt(at.x, at.z) === -Infinity }, 60)
    expect(s.along().out, 'off the far side').toBeGreaterThan(middle(s) + 15)
    const ashore = (): boolean => { const at = s.v.body.translation(); return Math.hypot(at.x, at.z) > BASIN + 3 && at.y > SEA - 0.2 }
    // The jet's engines are dead under water: it floats up, turns nose first and flies off, as in the tests below.
    if (kind === 'jet') for (let i = 0; i < 60 / FIXED_DT && !ashore(); i++) { Object.assign(s.input.state, { special: true, w: 0, brakes: false, y: i < 150 ? 0 : 0.4, z: 1 }); s.step() }
    else go(8, ashore, 60)
    const out = s.v.body.translation()
    expect(Math.hypot(out.x, out.z), 'metres from the middle of the basin').toBeGreaterThan(BASIN + 2)
    expect(writes).toEqual([])
  }, 120_000)

  it('its tongue meets the firm ice and the slab without a step however the slab leans, and stays out of the water', () => {
    const s = mooredScene('buggy'), { state } = s.floes, top = (out: number, side = 0): number => { const p = s.spot(out, side); return s.floes.topAt(p.x, p.z) }
    let high = -Infinity
    for (const lean of [0, 0.05, 0.09, 0.2, MAX_SLOPE]) for (let a = 0; a < 6.2; a += 0.5) {
      state[1] = Math.cos(a) * lean; state[2] = Math.sin(a) * lean
      expect(Math.abs(top(0.1) - SEA), 'at the firm ice').toBeLessThan(0.15)
      expect(Math.abs(top(27.99) - top(28.01)), 'at the slab').toBeLessThan(0.05)
      for (let out = 0.1; out < 28; out += 3) expect(top(out), `${out} m along it`).toBeGreaterThan(SEA - 0.05)
      high = Math.max(high, top(27.9) - SEA)
    }
    expect(high, 'its far end goes up with the slab').toBeGreaterThan(2)
  })

  it.each([['a buggy', 0.1, false], ['a buggy and an omega', 0.15, true]] as const)('with %s parked at one side rim, whoever drives on meets no step anywhere across the joint, and at most %s m at the hinge', (_, most, both) => {
    // The bug: a slab leaning sideways under one player while its tongue lay level, which stood a wall of ice 36 cm high in the next one's way.
    for (const way of [-1, 1]) {
      const s = mooredScene('buggy'), other = both ? createVehicle(s.h.game, s.h.terrain, 'omega', new THREE.Vector3(0, 90, 0)) : null
      const top = (out: number, side: number): number => { const p = s.spot(out, side); return s.floes.topAt(p.x, p.z) }
      let rim = 0
      while (top(middle(s), way * (rim + 2.5)) > -Infinity) rim += 0.25
      s.put(s.v, middle(s) - 2.5, way * rim)
      if (other) { s.riders.push({ vehicle: other, simulated: true }); s.put(other, middle(s) + 2.5, way * rim) }
      Object.assign(s.input.state, { brakes: true, x: 0, y: 0 })
      let joint = 0, hinge = 0
      for (let i = 0; i < 24 / FIXED_DT; i++) {
        other?.fixedUpdate(FIXED_DT); s.step(); other?.postPhysics(FIXED_DT)
        // Once it has settled, through a whole swell. Each top is carried on to where the two meet, the slab's from past the end of the tongue.
        if (i > 12 / FIXED_DT && i % 15 === 0) for (let side = -4; side <= 4; side++) {
          joint = Math.max(joint, Math.abs(2 * top(29.5, side) - top(31, side) - (2 * top(26, side) - top(24, side))))
          hinge = Math.max(hinge, Math.abs(2 * top(1, side) - top(2, side) - SEA))
        }
      }
      expect(Math.abs(s.along().side), 'still parked there').toBeGreaterThan(rim - 1)
      expect(joint, 'metres at the slab').toBeLessThan(0.01)
      expect(hinge, 'metres at the firm ice').toBeLessThan(most)
    }
  }, 60_000)

  it.each(KINDS)('%s crosses the joint out and back, at 8 m/s and flat out, no worse past a buggy and an omega parked at one side than past nobody', kind => {
    // The bugs: a slab that leaned sideways while its tongue lay level, and a notch a centimetre deep between the two solids. At full speed 3 cm of step threw the Jet 80 cm up, and the Rey 60.
    const alone = mooredScene(kind), s = mooredScene(kind), parked = parkAtSide(s, 1)
    for (const pace of [8, FLAT_OUT]) for (const way of [1, -1] as const) {
      // A slab that leans toward the parked cars stands proud of its tongue on the other side on the way out, and under it on theirs on the way back.
      const free = crossJoint(alone, pace, -3 * way, way), now = crossJoint(s, pace, -3 * way, way, parked)
      const said = `${way > 0 ? 'out' : 'back'} at ${now.fast.toFixed(1)} m/s: ${JSON.stringify(now)}, past nobody ${JSON.stringify(free)}`
      expect(free.over && now.over, said).toBe(true)
      expect(free.lift, `metres up past nobody; ${said}`).toBeLessThan(0.1)
      // Report the single-step acceleration separately from lift and tip. The Jet
      // can exceed the 15 m/s² reference with less than a centimetre of lift.
      console.info('Joint jolt (m/s²)', { kind, pace: pace === FLAT_OUT ? 'full' : pace, way, empty: free.jolt, parked: now.jolt })
      expect(free.tip - free.lean, `degrees tipped past the ice alone; ${said}`).toBeLessThan(6)
      expect(now.lift - free.lift, `metres up for the parked cars; ${said}`).toBeLessThan(0.05)
      expect(now.tip - now.lean, `degrees tipped past the ice; ${said}`).toBeLessThan(6)
      expect(now.sunk - free.sunk, `metres into the ice; ${said}`).toBeLessThan(0.05)
      expect(now.fast - free.fast, `speed gained, m/s; ${said}`).toBeLessThan(0.5)
    }
  }, 120_000)

  it('Rey returns down the middle without being thrown by the lip of the tongue', () => {
    // The capsule caught the lip and rose 47 cm with nobody parked. Replay the
    // approach in order because the slab is still moving from the preceding passes.
    const s = mooredScene('rey')
    for (const pace of [3, 8, FLAT_OUT]) for (const way of [1, -1] as const) for (const side of [0, 3]) {
      const pass = crossJoint(s, pace, side, way)
      expect(pass.over).toBe(true)
      expect(pass.lift, `Rey at ${pass.fast.toFixed(1)} m/s, direction ${way}, side ${side}`).toBeLessThan(0.1)
      expect(pass.tip - pass.lean).toBeLessThan(6)
    }
  }, 120_000)

  it('a wheel rolls from its tongue onto every shape of slab without dropping between the two', () => {
    // The bug: a slab whose rim lay askew to its tongue, so on one side a wheel went down the lip and met the slab's edge.
    const seen = new Set<number>()
    for (let seed = 1; seen.size < FLOE_DRIFT_SHAPES && seed < 60; seed++) {
      const plan = mooredPlan(seed), shape = plan.shape[plan.moorings![0].slab]
      if (seen.has(shape)) continue
      seen.add(shape)
      const s = mooredScene('buggy', 4, plan)
      s.step(30)
      const down = (out: number, side: number): number => {
        const p = s.spot(out, side), hit = s.h.world.castRay(new RAPIER.Ray({ x: p.x, y: SEA + 4, z: p.z }, { x: 0, y: -1, z: 0 }), 12, true)
        return hit ? SEA + 4 - hit.timeOfImpact : -Infinity
      }
      for (let side = -3; side <= 3; side += 0.5) {
        let least = Infinity
        for (let out = 27; out < 29.5; out += 0.02) least = Math.min(least, down(out, side))
        expect(Math.min(down(27, side), down(29.5, side)) - least, `shape ${shape}, ${side} m aside`).toBeLessThan(0.05)
      }
    }
    expect(seen.size).toBe(FLOE_DRIFT_SHAPES)
  }, 60_000)

  it('a buggy and an omega stand on it together, lean it toward wherever they stand, and neither is shed', () => {
    const s = mooredScene('buggy'), other = createVehicle(s.h.game, s.h.terrain, 'omega', new THREE.Vector3(0, 90, 0))
    s.riders.push({ vehicle: other, simulated: true })
    for (const at of [half(s) * 0.6, -half(s) * 0.6]) {
      s.put(s.v, middle(s) + at, -4); s.put(other, middle(s) + at, 4)
      Object.assign(s.input.state, { brakes: true, x: 0, y: 0 })
      for (let i = 0; i < 20 / FIXED_DT; i++) { other.fixedUpdate(FIXED_DT); s.step(); other.postPhysics(FIXED_DT) }
      const down = s.floes.state[1] * s.m.x + s.floes.state[2] * s.m.z
      expect(down * at, 'down on their side').toBeLessThan(0)
      expect(leanDeg(s.floes)).toBeGreaterThan(3)
      for (const v of [s.v, other]) expect(Math.abs(s.along(v.body.translation()).out - middle(s) - at)).toBeLessThan(1)
    }
  }, 60_000)

  it('two players see the slab and its tongue lie alike while one of them drives out', () => {
    const a = mooredScene('buggy'), b = mooredScene('buggy')
    tie(a, b)
    b.put(b.v, -30, 12)
    Object.assign(b.input.state, { brakes: true })
    let apart = 0, lean = 0
    for (let i = 0; i < 25 / FIXED_DT; i++) {
      // Out to near the far rim, and there it stays.
      if (a.along().out < middle(a) + half(a) * 0.6) a.drive(4); else Object.assign(a.input.state, { y: 0, x: 0, brakes: true })
      a.step(); b.step()
      lean = Math.max(lean, leanDeg(a.floes))
      for (const out of [5, 20, 27.9, middle(a) + 15]) { const p = a.spot(out); apart = Math.max(apart, Math.abs(a.floes.topAt(p.x, p.z) - b.floes.topAt(p.x, p.z))) }
    }
    expect(lean).toBeGreaterThan(1)
    expect(apart, 'metres between the two').toBeLessThan(0.25)
  }, 60_000)

  it('nothing on the shelf beside the tongue gets under it', () => {
    // The bug: a tongue that comes down on whoever waits in the water beneath it.
    const s = mooredScene('buggy')
    for (const out of [6, 12, 18, 24]) {
      const p = s.spot(out, 14)
      s.v.teleport(new THREE.Vector3(p.x, Math.max(shelfAt(p.x, p.z), SEA - 4) + 1, p.z), s.heading + Math.PI / 2)
      for (let i = 0; i < 6 / FIXED_DT; i++) { Object.assign(s.input.state, { y: 1, brakes: false }); s.step() }
      const at = s.v.body.translation(), lid = s.floes.topAt(at.x, at.z)
      expect(at.y, `from ${out} m out`).toBeGreaterThan(lid - 0.2)
    }
  }, 60_000)
})

describe('a vehicle in the water by a floe is moved by nothing but physics and leaves under its own power', () => {
  it.each(KINDS)('%s held under the floe for a minute', kind => {
    const s = scene(kind, new THREE.Vector3(0, 1.5, 0))
    const writes = watchWrites(s.v)
    s.step(Math.round(60 / FIXED_DT))
    expect(writes).toEqual([])
    const p = s.v.body.translation()
    expect([p.x, p.y, p.z].every(Number.isFinite)).toBe(true)
  }, 60_000)

  // Walking pace, as the pool tests in no-reset.test.ts: slower than a person walking has not escaped.
  const OUT = 45, BOUND_S = OUT / 1
  for (const start of ['beside', 'under'] as const) {
    it.each(KINDS)(`%s from ${start} the floe`, kind => {
      const s = scene(kind, start === 'beside' ? new THREE.Vector3(0, SEA + 1, 0) : new THREE.Vector3(0, 1.2, 0))
      if (start === 'beside') s.v.body.setTranslation({ x: reach(s.plan) + 5, y: SEA + 1, z: 0 }, true)
      const writes = watchWrites(s.v)
      s.step(150)
      const from = s.v.body.translation(), x0 = from.x, z0 = from.z
      let out = Infinity
      for (let i = 0; i < BOUND_S / FIXED_DT && out === Infinity; i++) {
        Object.assign(s.input.state, kind === 'jet' ? { y: i < 150 ? 0 : 0.4, z: 1 } : { y: 1 })
        s.step()
        const p = s.v.body.translation()
        if (Math.hypot(p.x - x0, p.z - z0) > OUT) out = i * FIXED_DT
      }
      expect(out).toBeLessThan(BOUND_S)
      expect(writes).toEqual([])
    }, 120_000)
  }
})
