/**
 * Vehicles on ground that moves: an ice slab adrift (#1019, Vehicle.movingGround), with the real
 * physics engine.
 *
 * Bugs these catch: a slab somewhere in the world changing how a vehicle drives on still ground; a
 * vehicle that drives, turns or brakes differently on a drifting slab from how it does on still ice,
 * because its controller measures its speed against the world; a jump in speed as it leaves the slab;
 * a jet that comes down on a slab with its gear up, taking the sea bed for the ground; a hovercraft
 * nobody is driving that glides off a slab at the smallest lean, one that a slab can never shed, or one
 * that is still down on its skirt when somebody drives it.
 * (Parked on a slab: floe-ride.test.ts.)
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { params } from '../../shared/params'
import { seaFloeGiant, seaFloeSkirt, seaFloeSlickAt, seaFloeSwell, seaFloeTipAtRim, seaFloeTipSmall } from '../../shared/seaFloeParams'
import { VEHICLE_KINDS, type VehicleKind } from '../../src/vehicles'
import { SKIRT_DROP, SKIRT_LIFT, SKIRT_SPRING } from '../../src/vehicles/Hovercraft'
import { emptyFloePlan, type FloePlan } from '../../src/world/terrain/floes/plan'
import { RADIUS, SEA, TOP, driftingFloe, leanDeg, oneFloe, reach, scene } from './floe-scene'

beforeAll(initPhysics)
afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

const KINDS: VehicleKind[] = VEHICLE_KINDS.map(vehicle => vehicle.kind)
const steps = (seconds: number): number => Math.round(seconds / FIXED_DT)
type Scene = ReturnType<typeof scene>

/** Flat slabs that neither tip nor rock, so that only the drift is left. */
function flat(): void { for (const p of [seaFloeTipAtRim, seaFloeTipSmall, seaFloeSwell]) params.set(p.def.id, 0) }

/** Full throttle, or as much as given, then a turn on it, then the brakes. */
function drive(s: Scene, second: number, gas = 1): void {
  Object.assign(s.input.state, { y: second < 5 ? gas : 0, x: second >= 3 && second < 5 ? 0.5 : 0, brakes: second >= 5 })
  // A jet rolls on its gear under its flight engine, and not so fast here that it leaves the ground.
  if (s.v.kind === 'jet') Object.assign(s.input.state, { special: true, y: 0, z: second < 3 ? 0.15 : 0 })
}

describe('a slab in the world', () => {
  it.each(KINDS)('changes not one number of how %s drives on still ground', kind => {
    const run = (plan: FloePlan): number[] => {
      const s = scene(kind, new THREE.Vector3(0, 1.5, 0), RADIUS, plan), numbers: number[] = []
      s.h.terrain.liquidHeightAt = () => -Infinity
      s.h.terrain.liquidKindAt = () => null
      for (let n = 0; n < steps(8); n++) {
        drive(s, n * FIXED_DT); s.step()
        const p = s.v.body.translation(), q = s.v.body.rotation(), v = s.v.body.linvel(), w = s.v.body.angvel()
        numbers.push(p.x, p.y, p.z, q.x, q.y, q.z, q.w, v.x, v.y, v.z, w.x, w.y, w.z)
        expect(s.v.movingGround.on).toBe(false)
      }
      return numbers
    }
    // Close enough to have a body, and far enough above the ground to be driven under.
    expect(run(driftingFloe(RADIUS))).toEqual(run(emptyFloePlan(4096, SEA)))
  }, 60_000)
})

describe('on a drifting slab', () => {
  it.each(KINDS)('%s drives, turns and brakes over the ice as it does on still ice', kind => {
    flat()
    // On the sheet's grip (#1277) the buggy spins out of this turn at full throttle, and where a spin ends is chance: on
    // still ice alone, starts a millimetre apart ended 9 degrees apart. At half it holds the turn, and they end alike.
    const gas = kind === 'buggy' ? 0.5 : 1
    const run = (plan: FloePlan): { top: number; far: number; side: number; heading: number; end: number } => {
      const s = scene(kind, new THREE.Vector3(0, TOP + 5, 0), plan.radius[0], plan), f = s.floes.view()
      s.v.teleport(new THREE.Vector3(f.x[0], TOP + s.v.restHeight(), f.z[0]), 0)
      s.step(steps(2))
      const from = s.place()
      let was = from, top = 0, speed = 0
      for (let n = 0; n < steps(10); n++) {
        drive(s, n * FIXED_DT, gas); s.step()
        const at = s.place()
        speed = Math.hypot(at.x - was.x, at.z - was.z) / FIXED_DT; top = Math.max(top, speed); was = at
      }
      expect(s.v.movingGround.on).toBe(true)
      const turned = was.heading - from.heading
      return { top, far: from.z - was.z, side: was.x - from.x, heading: Math.atan2(Math.sin(turned), Math.cos(turned)), end: speed }
    }
    // Wide enough for a hovercraft's run. It drifts as the planner's do but does not turn: over turning ice a straight line bends, whoever drives it.
    const wide = 400, still = run(oneFloe(wide)), adrift = run({ ...driftingFloe(wide), swing: Float32Array.of(0) })
    console.log(`ON ICE ${kind}: still ${JSON.stringify(still)} adrift ${JSON.stringify(adrift)}`)
    expect(still.top).toBeGreaterThan(3)
    expect(Math.abs(adrift.top - still.top)).toBeLessThan(still.top * 0.01)
    expect(Math.hypot(adrift.far - still.far, adrift.side - still.side)).toBeLessThan(Math.hypot(still.far, still.side) * 0.02)
    expect(Math.abs(adrift.heading - still.heading)).toBeLessThan(0.03)
    expect(Math.abs(adrift.end - still.end)).toBeLessThan(0.1)
  }, 60_000)

  it('a buggy that drives off the edge takes the slab\'s motion with it, with no jump', () => {
    flat()
    // Far faster than any slab drifts, so that a jump by its speed would show.
    const f = (v: number) => Float32Array.of(v), plan = { ...oneFloe(RADIUS), amp: f(100), rate: f(0.05) }
    const s = scene('buggy', new THREE.Vector3(0, TOP + 5, 0), RADIUS, plan), x = s.floes.view().x[0] + reach(plan) - 12
    s.v.teleport(new THREE.Vector3(x, TOP + s.v.restHeight(), s.floes.view().z[0]), -Math.PI / 2)
    // Set down at the slab's own speed.
    s.step()
    s.v.body.setLinvel(s.v.movingGround.v, true)
    s.step(steps(3))
    const slab = Math.hypot(s.v.movingGround.v.x, s.v.movingGround.v.z)
    expect(slab).toBeGreaterThan(3)
    Object.assign(s.input.state, { y: 1 })
    let v = s.v.body.linvel(), worst = 0, left = -1
    for (let n = 0; n < steps(15) && (left < 0 || n < left + 10); n++) {
      s.step()
      const now = s.v.body.linvel()
      worst = Math.max(worst, Math.hypot(now.x - v.x, now.z - v.z)); v = now
      if (left < 0 && !s.v.movingGround.on) left = n
    }
    expect(left).toBeGreaterThan(0)
    expect(worst).toBeLessThan(slab * 0.25)
  }, 60_000)

  it('a jet coming down on it lowers its gear and stands on it as it does on land', () => {
    // The second bug: its flat feet touched the ice at one point each, sank 10 cm into it and shook.
    flat()
    const land = scene('jet', new THREE.Vector3(0, 1.5, 0), RADIUS, emptyFloePlan(4096, SEA))
    land.h.terrain.liquidHeightAt = () => -Infinity
    land.h.terrain.liquidKindAt = () => null
    land.step(steps(6))
    const s = scene('jet', new THREE.Vector3(0, TOP + 40, 0), RADIUS, driftingFloe(RADIUS)), at = s.floes.arrival()!
    s.v.teleport(new THREE.Vector3(at.x, TOP + 6, at.z), at.heading)
    Object.assign(s.input.state, { z: -1 })
    s.step(steps(6))
    Object.assign(s.input.state, { z: 0 })
    s.step(steps(4))
    expect(s.v.wheelsGrounded).toBe(1)
    const p = s.v.body.translation()
    expect(Math.abs(p.y - s.floes.topAt(p.x, p.z) - land.v.body.translation().y)).toBeLessThan(0.03)
  }, 60_000)

  /** A hovercraft set down this far out on a giant, as a share of its reach, with nobody at the controls. */
  function left(share: number): Scene {
    const s = scene('hovercraft', new THREE.Vector3(0, TOP + 5, 0), seaFloeGiant.value / 2, driftingFloe(seaFloeGiant.value / 2))
    const at = s.floes.arrival()!, x = at.x + share * reach(s.plan)
    s.v.teleport(new THREE.Vector3(x, s.floes.topAt(x, at.z) + s.v.restHeight(), at.z), at.heading)
    return s
  }
  const above = (s: Scene): number => { const p = s.v.body.translation(); return p.y - s.floes.topAt(p.x, p.z) }
  const moved = (from: ReturnType<Scene['place']>, to: ReturnType<Scene['place']>): number => Math.hypot(to.x - from.x, to.z - from.z)
  /** The lean it holds on up to, degrees, and how far its hold gives at that lean, metres: nearer its spot than this it has not left it. */
  const hold = (): number => seaFloeSlickAt.value + seaFloeSkirt.value
  const give = (): number => 9.81 * Math.tan(hold() * Math.PI / 180) / SKIRT_SPRING

  it('a hovercraft left alone settles and stays where it stopped, and lifts when it is driven', () => {
    const s = left(0.3)
    let was = above(s), fastest = 0
    const watch = (seconds: number): void => { for (let n = 0; n < steps(seconds); n++) { s.step(); const now = above(s); fastest = Math.max(fastest, Math.abs(now - was) / FIXED_DT); was = now } }
    watch(5)
    const sat = above(s), from = s.place()
    s.step(steps(60))
    const to = s.place()
    // On ice that leans, though less than it holds on.
    expect(leanDeg(s.floes)).toBeGreaterThan(hold() / 4)
    expect(leanDeg(s.floes)).toBeLessThan(hold())
    expect(moved(from, to)).toBeLessThan(give())
    was = above(s)
    Object.assign(s.input.state, { y: 1 })
    watch(1)
    expect(above(s)).toBeGreaterThan(sat + SKIRT_DROP / 2)
    expect(moved(to, s.place())).toBeGreaterThan(give())
    // It settles and lifts, with no snap: never faster than the lift at its quickest.
    expect(fastest).toBeLessThan(1.5 * SKIRT_DROP / SKIRT_LIFT)
  }, 60_000)

  it('a hovercraft lets go once the slab leans past its hold, and near the rim it is shed', () => {
    const s = left(0.3)
    s.step(steps(5))
    const sat = above(s), from = s.place()
    expect(leanDeg(s.floes)).toBeLessThan(hold())
    // The same slab, with a hold that ends short of the lean it has.
    params.set(seaFloeSlickAt.def.id, seaFloeSlickAt.def.min!)
    expect(leanDeg(s.floes)).toBeGreaterThan(hold())
    s.step(steps(20))
    expect(above(s)).toBeGreaterThan(sat + SKIRT_DROP / 2)
    expect(moved(from, s.place())).toBeGreaterThan(give())
    params.set(seaFloeSlickAt.def.id, seaFloeSlickAt.def.default)
    const rim = left(0.75)
    let gone = false, lean = 0
    for (let n = 0; n < steps(90) && !gone; n++) { rim.step(); lean = Math.max(lean, leanDeg(rim.floes)); gone = !rim.onFloe() }
    expect(lean).toBeGreaterThan(hold())
    expect(gone).toBe(true)
  }, 60_000)
})
