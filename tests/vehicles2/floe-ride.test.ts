/**
 * Vehicles on, beside and under an ice floe (#1019), with the real physics engine.
 *
 * The owner asked for "giant floating slabs of ice that tilt and players can slide off of", and
 * his rule of 18 November 2026 stands: nothing but physics moves a player for where they drove.
 *
 * Bugs these catch: a floe that some vehicle does not tip (load taken from a kind name or a fixed
 * wheel count instead of the wheel contract); a slab a parked buggy does not slide off; a floe, or
 * anything about it, writing a vehicle's position; a vehicle that slid into the water and cannot
 * leave from beside the slab, or from under it, under its own power; a vehicle left parked that
 * creeps off a slab rocking in the swell; a slab swept out from under a player who comes back from
 * a pause, because the room's clock ran on without them.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { params } from '../../shared/params'
import { seaFloeDamping, seaFloeGiant, seaFloeMassShare, seaFloePeriod, seaFloeRefMass, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { createVehicle, VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import { FLOE_BODIES, Floes } from '../../src/world/terrain/floes/Floes'
import { FLOE_FREEBOARD, floePoseAt, type FloePlan } from '../../src/world/terrain/floes/plan'
import { FLOE_STATE, overFloe } from '../../src/world/terrain/floes/tilt'
import { harness } from './harness'
import { reseatPosition } from '../../src/core/worldEntry'
import { GLIDE_SECONDS } from '../../src/world/seaLevel'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)
/** The sea stands 12 m over a flat bed; the floe's top is half a metre above it. */
const SEA = 12, TOP = SEA + FLOE_FREEBOARD
const RADIUS = 30

/** One floe at the origin that does not wander or turn, so a test measures the tilt alone. */
function oneFloe(radius = RADIUS): FloePlan {
  const f = (v: number) => Float32Array.of(v)
  return { count: 1, size: 4096, sea: SEA, homeX: Float64Array.of(0), homeZ: Float64Array.of(0), radius: f(radius), shape: Uint8Array.of(0),
    amp: f(0), rate: f(0), phaseA: f(0), phaseB: f(0), yaw: f(0), swing: f(0), swingRate: f(0), swingPhase: f(0) }
}

/** Every write of the vehicle's position that physics did not make. */
function watchWrites(v: Vehicle): string[] {
  const writes: string[] = []
  const set = v.body.setTranslation.bind(v.body)
  v.body.setTranslation = (p, wake) => { writes.push(new Error().stack?.split('\n')[2]?.trim() ?? 'setTranslation'); set(p, wake) }
  const teleport = v.teleport.bind(v)
  v.teleport = (p, h) => { writes.push(`teleport ${new Error().stack?.split('\n')[2]?.trim()}`); teleport(p, h) }
  return writes
}

/** A sea with one floe in it and one vehicle, stepped as the game steps them: floes, then physics. */
function scene(kind: VehicleKind, at: THREE.Vector3, radius = RADIUS, plan: FloePlan = oneFloe(radius), start = 0) {
  const h = harness()
  h.terrain.liquidHeightAt = () => SEA
  h.terrain.liquidKindAt = () => 'water'
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const v = createVehicle(h.game, h.terrain, kind, at)
  v.isLocal = true
  const riders = [{ vehicle: v, simulated: true }]
  let t = start
  const floes = new Floes(h.game.scene, {
    plan: () => plan,
    tuning: () => ({ tipGiant: seaFloeTipAtRim.value, tipSmall: seaFloeTipSmall.value, refMass: seaFloeRefMass.value, period: seaFloePeriod.value,
      damping: seaFloeDamping.value, giantRadius: seaFloeGiant.value / 2, gravity: 9.81, massShare: seaFloeMassShare.value }),
    revision: () => 1, roomTime: () => t, riders: () => riders, view: out => out.set(0, 30, 0),
  }, h.world)
  // As ProceduralTerrain does: a wheel on the floe is on ice, with the floe's grip.
  h.terrain.groundAt = (x: number, y: number, z: number) => floes.under(x, y, z) ? 'ice' : 'rock'
  h.terrain.gripScaleAt = (x: number, y: number, z: number) => floes.gripOn(x, y, z) || 1
  const step = (n = 1): void => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      floes.fixedUpdate(FIXED_DT)
      h.world.step()
      v.postPhysics(FIXED_DT)
      t += FIXED_DT
    }
  }
  /** The room's clock runs on with no step taken here: a paused game, a hidden tab, a room joined. */
  const wait = (seconds: number): void => { t += seconds }
  /** Where the vehicle is on the slab, metres in the slab's own frame, whichever way that has drifted and turned. */
  const place = (): { x: number; z: number } => {
    const f = floes.view(), i = plan.count - 1, p = v.body.translation(), c = Math.cos(f.heading[i]), n = Math.sin(f.heading[i])
    const dx = p.x - f.x[i], dz = p.z - f.z[i]
    return { x: dx * c + dz * n, z: -dx * n + dz * c }
  }
  const onFloe = (): boolean => { const p = v.body.translation(); return overFloe(plan, plan.count - 1, { x: 0, z: 0, yaw: 0 }, p.x, p.z) && p.y > TOP - 1.5 }
  return { h, v, input, floes, plan, step, wait, place, time: () => t, onFloe }
}
/** How far the floe's outline reaches along +x, metres. */
function reach(plan: FloePlan): number { let x = 0; while (overFloe(plan, 0, { x: 0, z: 0, yaw: 0 }, x + 0.25, 0)) x += 0.25; return x }
const leanDeg = (floes: Floes): number => Math.atan(Math.hypot(floes.state[1], floes.state[2])) * 180 / Math.PI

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

describe('players can slide off', () => {
  it('a braked buggy parked near the rim of a giant slides off into the water by itself', () => {
    const s = scene('buggy', new THREE.Vector3(0, TOP + 1.6, 0), seaFloeGiant.value / 2)
    s.v.body.setTranslation({ x: reach(s.plan) * 0.8, y: TOP + 1.2, z: 0 }, true)
    const writes = watchWrites(s.v)
    Object.assign(s.input.state, { brakes: true })
    let off = Infinity
    for (let i = 0; i < 60 / FIXED_DT && off === Infinity; i++) { s.step(); if (!s.onFloe()) off = i * FIXED_DT }
    expect(off).toBeLessThan(60)
    expect(writes).toEqual([])
    // And once it is gone the floe comes back level.
    s.v.body.setTranslation({ x: 500, y: SEA + 1, z: 0 }, true)
    s.step(Math.round(40 / FIXED_DT))
    expect(leanDeg(s.floes)).toBeLessThan(0.1)
  }, 120_000)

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

  // Setting off at four moments of the swell: its rim is high at one of them and low at another.
  it.each([0, 2.25, 4.5, 6.75].flatMap(at => [[at, 0.3], [at, 1]] as const))('a hovercraft on open water, %s s into the swell and at throttle %s, gets up onto a giant, and it leans', (at, throttle) => {
    // The bug: a slab nobody can drive onto from the water its link starts them on, because its edge is a wall to a hover pad.
    const s = scene('hovercraft', new THREE.Vector3(0, TOP + 40, 0), seaFloeGiant.value / 2, undefined, at)
    s.v.teleport(new THREE.Vector3(reach(s.plan) + 12, SEA + s.v.restHeight() + 0.1, 0), Math.PI / 2)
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

/** A floe that wanders and turns as the planner's do, at the planner's own limits. */
function driftingFloe(radius: number): FloePlan {
  const f = (v: number) => Float32Array.of(v)
  return { ...oneFloe(radius), amp: f(12), rate: f(2 * Math.PI / 600), phaseA: f(1), phaseB: f(2), swing: f(0.5), swingRate: f(2 * Math.PI / 800), swingPhase: f(3) }
}

describe('a parked vehicle keeps its place on the ice', () => {
  // The smallest floe the planner makes of its own accord rocks the hardest.
  it.each(['buggy', 'hovercraft'] as const)('%s left alone for ten minutes on the smallest slab, drifting and rocking', kind => {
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

  it.each(['buggy', 'hovercraft'] as const)('%s on a slab stays on it when the room\'s clock has run on for five minutes without this game', kind => {
    const s = scene(kind, new THREE.Vector3(0, TOP + 5, 0), seaFloeGiant.value / 2, driftingFloe(seaFloeGiant.value / 2))
    const a = s.floes.arrival()!
    s.v.teleport(new THREE.Vector3(a.x, a.y + s.v.restHeight(), a.z), a.heading)
    s.step(Math.round(5 / FIXED_DT))
    const from = s.place(), writes = watchWrites(s.v)
    s.wait(300)
    let fastest = 0, most = 0
    for (let i = 0; i < 60 / FIXED_DT; i++) {
      s.step()
      const l = s.v.body.linvel(), at = s.place()
      fastest = Math.max(fastest, Math.hypot(l.x, l.y, l.z)); most = Math.max(most, Math.hypot(at.x - from.x, at.z - from.z))
    }
    // Carried by the ice at a walk, not thrown, and still where it stood.
    expect(fastest).toBeLessThan(3)
    expect(most).toBeLessThan(1)
    expect(writes).toEqual([])
    // And by then the slab is where every other player has it.
    const now = floePoseAt(s.plan, 0, s.time(), { x: 0, z: 0, yaw: 0 }), f = s.floes.view()
    expect(Math.hypot(f.x[0] - now.x, f.z[0] - now.z)).toBeLessThan(0.1)
    expect(Math.abs(f.heading[0] - now.yaw)).toBeLessThan(0.01)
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
