/** A change of what an animal does takes a moment, and a snap that is a fault still shows (#1148). */
import { describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { PoseFade } from '../../src/world/creatures/fade'

const DOWN = -1.2
/** An animal with a head, one foot that stands and one that has to go elsewhere, `down` or up. */
function animal() {
  const head = new THREE.Object3D(), still = new THREE.Vector3(), other = new THREE.Vector3(), fade = new PoseFade([head], [], [still, other])
  const draw = (t: number, down: boolean, act = down, seconds?: number) => {
    fade.begin(t, act, 0, seconds)
    head.rotation.set(0, 0, down ? DOWN : 0)
    still.set(.1, 0, .1)
    other.set(down ? .2 : 0, 0, -.1)
    fade.carry()
    return head.rotation.z
  }
  return { still, other, draw }
}

describe('the fade between two poses', () => {
  it('starts where the last drawing was, never turns fast, and ends in the new pose', () => {
    const { still, other, draw } = animal()
    draw(0, true)
    let last = DOWN, most = 0, high = 0
    for (let k = 1; k <= 60; k++) {
      const now = draw(k / 60, false)
      expect(now).toBeGreaterThanOrEqual(last - 1e-9)
      most = Math.max(most, now - last); high = Math.max(high, other.y); last = now
      expect(still.toArray(), 'a foot that stands stays where it is').toEqual([.1, 0, .1])
    }
    expect(most).toBeLessThan(-DOWN / 5)
    expect(high, 'a foot that goes elsewhere is lifted there').toBeGreaterThan(.01)
    expect([last, ...other.toArray()]).toEqual([0, 0, 0, -.1])
  })

  it('goes by the clock: as far in many frames as in one, and nowhere while paused', () => {
    const few = animal(), many = animal()
    few.draw(0, true); many.draw(0, true)
    few.draw(.01, false); many.draw(.01, false)
    for (let k = 1; k <= 40; k++) many.draw(.01 + .14 * k / 40, false)
    const there = few.draw(.15, false)
    expect(there).toBeLessThan(-.1)
    expect(many.draw(.15, false)).toBeCloseTo(there, 9)
    for (let k = 0; k < 5; k++) expect(few.draw(.15, false)).toBe(there)
  })

  it('takes longer into an act that asks for it, and the usual time into the next', () => {
    const { draw } = animal()
    draw(0, true)
    for (let k = 1; k <= 24; k++) draw(k / 60, false, false, .6)
    expect(draw(.4, false, false, .6)).toBeLessThan(-.1)
    for (let k = 25; k <= 40; k++) draw(k / 60, false, false, .6)
    expect(draw(40 / 60, false, false, .6)).toBe(0)
    for (let k = 41; k <= 59; k++) draw(k / 60, true)
    expect(draw(59 / 60, true)).toBeCloseTo(DOWN, 9)
  })

  it('keeps fading when the clock is put back a little', () => {
    const { draw } = animal()
    draw(1, true)
    draw(1.01, false)
    const before = draw(1.1, false), after = draw(1.08, false)
    expect(after).toBeLessThan(before)
    expect(after).toBeGreaterThan(DOWN)
    expect(draw(.99, false), 'before the change it has not begun').toBeCloseTo(DOWN, 9)
  })

  it('leaves somebody drawn for the first time, after a while or at another hour as they are', () => {
    expect(animal().draw(0, false)).toBe(0)
    for (const t of [2, -50]) { const one = animal(); one.draw(0, true); expect(one.draw(t, false)).toBe(0) }
  })

  it('lets a foot stopped in the air land, though its new place was written before it was told', () => {
    // A walker's feet are given in its path's own coordinates. Those never wrap at the world's seam.
    const foot = { x: 0, y: .05, z: 0, swing: .7 }, fade = new PoseFade([], [], [foot])
    fade.begin(0, 'walks'); fade.carry()
    let swing = .3, y = .05
    for (let k = 1; k <= 30; k++) {
      Object.assign(foot, { x: .1, y: 0, swing: 0 })
      fade.begin(k / 60, 'stands'); fade.carry()
      expect(Math.abs(foot.swing - swing)).toBeLessThan(.06)
      expect(Math.abs(foot.y - y)).toBeLessThan(.015)
      swing = foot.swing; y = foot.y
    }
    expect(foot).toEqual({ x: .1, y: 0, z: 0, swing: 0 })
  })

  it('does not hide a joint that jumps while the animal does the same thing', () => {
    const { draw } = animal()
    draw(0, true, true)
    expect(draw(1 / 60, false, true)).toBe(0)
  })
})
