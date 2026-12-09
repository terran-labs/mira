/**
 * The shared wheel layout (issue 450): the buggy's suspension, tyres, steering and wheel effects
 * loop over a layout, so the same code carries four wheels or six. What must stay true for any
 * layout: the vehicle rests upright on all its wheels with nothing non-finite, moves under
 * input, steers, and reports one contact per wheel. Bugs these catch: a truck whose third axle
 * hangs in the air or throws it over; wheel effects that stop at four; a tandem axle that
 * fights the turn. How fast or how tightly a layout drives is tuning and is not asserted.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { initPhysics } from '../../src/core/physics'
import { Input } from '../../src/core/Input'
import { BUGGY_WHEELS, MiraBuggy, axlePair, type WheelSpec } from '../../src/vehicles/MiraBuggy'
import { harness } from './harness'

beforeAll(initPhysics)

/** A bare four-wheeled truck chassis on a longer wheelbase than the buggy's. */
class FourByFour extends MiraBuggy {
  static override readonly WHEELS: readonly WheelSpec[] = [...axlePair(1.2, true), ...axlePair(-1.2, false)]
}
/** A bare six-wheeled chassis: one front axle and a rear tandem, the leading axle steering half as far. */
class SixBySix extends MiraBuggy {
  static override readonly WHEELS: readonly WheelSpec[] = [...axlePair(1.3, true), ...axlePair(-0.5, false, 0.5), ...axlePair(-1.4, false)]
}
const CHASSIS = [['the buggy', MiraBuggy], ['a 4x4 chassis', FourByFour], ['a 6x6 chassis', SixBySix]] as const

function drive(Chassis: typeof MiraBuggy) {
  const h = harness()
  const input = new Input(new EventTarget() as unknown as Window)
  ;(h.game as unknown as { input: Input }).input = input
  const v = new Chassis(h.game, h.terrain, new THREE.Vector3(0, 1.5, 0))
  v.isLocal = true
  const up = () => new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion().copy(v.body.rotation() as THREE.Quaternion)).y
  const finite = () => {
    const p = v.body.translation(), q = v.body.rotation(), l = v.body.linvel(), w = v.body.angvel()
    return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, l.x, l.y, l.z, w.x, w.y, w.z].every(Number.isFinite)
  }
  return { h, v, input, up, finite }
}

describe('wheel layouts', () => {
  it('the buggy keeps its four wheels: front left, front right, rear left, rear right', () => {
    expect(MiraBuggy.WHEELS).toBe(BUGGY_WHEELS)
    expect(BUGGY_WHEELS.map(w => [w.side, w.axle, w.front, w.steerShare])).toEqual([[-1, 1, true, 1], [1, 1, true, 1], [-1, -1, false, 1], [1, -1, false, 1]])
  })

  it.each(CHASSIS)('%s sizes every per-wheel state by its layout', (_name, Chassis) => {
    const { v } = drive(Chassis)
    const n = Chassis.WHEELS.length
    expect(v.wheelCount).toBe(n)
    for (const list of [v.hitDistance, v.hitCompress, v.hitVelocity, v.steer, v.sliding, v.motorEffort, v.motorSparks, v.getWheelEffects()]) expect(list).toHaveLength(n)
  })

  it.each(CHASSIS)('%s rests upright on every wheel with nothing non-finite', (_name, Chassis) => {
    const { h, v, up, finite } = drive(Chassis)
    h.step(v, 250)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.95)
    expect(v.wheelsGrounded).toBe(v.wheelCount)
    for (const contact of v.getWheelEffects()) expect(contact.grounded).toBe(true)
    // At rest it stays where it is: it does not creep, bounce or sink.
    const before = v.body.translation(), y0 = before.y, x0 = before.x, z0 = before.z
    h.step(v, 100)
    const after = v.body.translation()
    expect(Math.abs(after.y - y0)).toBeLessThan(0.05)
    expect(Math.hypot(after.x - x0, after.z - z0)).toBeLessThan(0.5)
  })

  it.each(CHASSIS)('%s moves forward under throttle and turns under steering', (_name, Chassis) => {
    const { h, v, input, up, finite } = drive(Chassis)
    h.step(v, 150)
    const z0 = v.body.translation().z
    Object.assign(input.state, { y: 1 })
    h.step(v, 150)
    expect(v.body.translation().z).toBeLessThan(z0 - 1) // -Z is forward
    const heading = () => { const q = v.body.rotation(); return Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.y * q.y + q.x * q.x)) }
    const h0 = heading()
    Object.assign(input.state, { y: 0.5, x: 1 })
    h.step(v, 100)
    expect(Math.abs(heading() - h0)).toBeGreaterThan(0.05)
    expect(finite()).toBe(true)
    expect(up()).toBeGreaterThan(0.5)
  })

  it('a tandem axle follows the turn: each wheel takes its end\'s angle times its share, and both sides of an axle agree', () => {
    const { h, v, input } = drive(SixBySix)
    h.step(v, 150)
    Object.assign(input.state, { x: 1 })
    h.step(v, 25)
    const [fl, fr, ml, mr, rl, rr] = v.steer
    expect(fl).not.toBe(0)
    expect(fr).toBe(fl); expect(mr).toBe(ml); expect(rr).toBe(rl)
    // Slow, the rear end steers against the front; the leading tandem axle turns half as far as the trailing one.
    expect(Math.sign(rl)).toBe(-Math.sign(fl))
    expect(ml).toBeCloseTo(rl * 0.5, 12)
  })
})
