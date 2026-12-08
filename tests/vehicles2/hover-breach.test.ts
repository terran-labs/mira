/**
 * The hovercraft's breach (issue 455), what must stay true:
 *
 *  - Out of the water the hull follows its arc: nose up as it leaves, level over the top, nose
 *    down into the sea again. The bug: it kept the attitude it left with, nose up all the way down.
 *  - A hull at rest is never turned, in the water or out of it.
 *  - The player's dive planes still work in the air, and with the setting at 0 nothing is done.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { hoverSubMode } from '../../shared/previewParams'
import { breachArc as breachArcGain, breachPitch } from '../../shared/hoverSubParams'
import { params } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { breachArc } from '../../src/vehicles/hover/subPhysics'
import { harness } from './harness'

beforeAll(initPhysics)
afterEach(() => { params.set(hoverSubMode.def.id, hoverSubMode.def.default); breachArcGain.value = breachArcGain.def.default })

const deg = (forwardY: number) => Math.asin(Math.max(-1, Math.min(1, forwardY))) * 180 / Math.PI

describe('where a breaching hull points', () => {
  it('follows its path: up on the way out, level over the top, down on the way in', () => {
    const out = breachArc(0, 12, -18, 1, 1, 0, 55, 32), top = breachArc(0, 0, -18, 1, 1, 0, 55, 32), back = breachArc(0, -12, -18, 1, 1, 0, 55, 32)
    expect(deg(out.forwardY)).toBeCloseTo(Math.atan2(12, 18) * 180 / Math.PI, 6)
    expect(top.forwardY).toBeCloseTo(0, 9)
    expect(back.forwardY).toBeCloseTo(-out.forwardY, 9)
    for (const aim of [out, top, back]) expect(aim.authority).toBe(1)
  })

  it('never asks for more than the steepest pitch, either way', () => {
    for (const vy of [-80, -30, 30, 80]) expect(Math.abs(deg(breachArc(0, vy, -3, 1, 1, 0, 55, 32).forwardY))).toBeLessThanOrEqual(55 + 1e-6)
    expect(deg(breachArc(0, 80, -3, 1, 1, 0, 20, 32).forwardY)).toBeCloseTo(20, 6)
  })

  it('leaves a hull at rest alone, and one in the water, and one on its side or back', () => {
    for (const vy of [-9, 0, 9]) expect(breachArc(0, vy, 0, 1, 1, 0, 55, 32).authority).toBe(0)
    expect(breachArc(1.2, 5, -1.2, 1, 1, 0, 55, 32).authority).toBe(0)
    expect(breachArc(0, 5, -18, 1, 0, 0, 55, 32).authority).toBe(0)
    expect(breachArc(0, 5, -18, 0.1, 1, 0, 55, 32).authority).toBe(0)
    expect(breachArc(0, 5, -18, -1, 1, 0, 55, 32).authority).toBe(0)
  })

  it('comes in smoothly with speed and with the hull leaving the water', () => {
    let last = 0
    for (let speed = 0; speed <= 8; speed += 0.1) { const now = breachArc(0, 4, -speed, 1, 1, 0, 55, 32).authority; expect(now).toBeGreaterThanOrEqual(last); expect(now - last).toBeLessThan(0.06); last = now }
    expect(last).toBe(1)
    expect(breachArc(0, 4, -18, 1, 0.5, 0, 55, 32).authority).toBeCloseTo(0.5, 9)
  })

  it('gives the dive planes to the player in proportion to the stick', () => {
    const path = breachArc(0, 10, -18, 1, 1, 0, 55, 32).forwardY
    expect(breachArc(0, 10, -18, 1, 1, -1, 55, 32).forwardY).toBeCloseTo(Math.sin(-32 * Math.PI / 180), 9)
    expect(breachArc(0, 10, -18, 1, 1, 1, 55, 32).forwardY).toBeCloseTo(Math.sin(32 * Math.PI / 180), 9)
    const half = breachArc(0, 10, -18, 1, 1, -0.5, 55, 32).forwardY
    expect(half).toBeLessThan(path); expect(half).toBeGreaterThan(Math.sin(-32 * Math.PI / 180))
  })

  it('is finite for any input', () => {
    for (const bad of [Number.NaN, Infinity, -Infinity]) for (const aim of [breachArc(bad, 1, 1, 1, 1, 0, 55, 32), breachArc(1, bad, 1, 1, 1, 0, 55, 32), breachArc(1, 1, 1, bad, 1, 0, 55, 32), breachArc(1, 1, 1, 1, bad, 0, 55, 32), breachArc(1, 1, 1, 1, 1, bad, 55, 32)]) {
      expect(Number.isFinite(aim.authority)).toBe(true); expect(Number.isFinite(aim.forwardY)).toBe(true)
    }
    expect(breachPitch.def.default).toBeGreaterThan(30)
  })
})

describe('a real breach', () => {
  function sea(position: Vector3) {
    const h = harness()
    h.terrain.liquidKindAt = () => 'water'
    h.terrain.liquidHeightAt = () => 40
    const v = new Hovercraft(h.game, h.terrain, position)
    v.isLocal = false
    return { ...h, v, dispose() { v.dispose(); h.world.free() } }
  }
  const noseOf = (v: Hovercraft) => new Vector3(0, 0, -1).applyQuaternion(v.object.quaternion.copy(v.body.rotation() as never)).y

  /** Dive, run up, breach, let go of the planes in the air. Returns the nose's height at the top and on the way back down. */
  function breach(gain: number) {
    params.set(hoverSubMode.def.id, 1)
    breachArcGain.value = gain
    const h = sea(new Vector3(0, 38, 0))
    try {
      h.step(h.v)
      h.v.input.special = true; h.v.input.y = 1; h.v.input.z = -1
      h.step(h.v, 150)
      expect(h.v.wingsOpen).toBe(true)
      h.v.input.z = 1
      for (let i = 0; i < 600 && h.v.body.translation().y <= 40.7; i++) h.step(h.v)
      expect(h.v.body.translation().y).toBeGreaterThan(40.7)
      // In the air: hands off.
      h.v.input.z = 0; h.v.input.y = 0
      const leaving = { nose: noseOf(h.v), vy: h.v.body.linvel().y }
      let top = Number.NaN, falling = Number.NaN, highest = -Infinity
      for (let i = 0; i < 900 && h.v.body.translation().y > 40.7; i++) {
        h.step(h.v)
        const vy = h.v.body.linvel().y, y = h.v.body.translation().y
        highest = Math.max(highest, y)
        if (Number.isNaN(top) && vy <= 0) top = noseOf(h.v)
        if (vy < -3) falling = noseOf(h.v)
        expect(h.v.wingsOpen).toBe(true)
      }
      for (const n of [h.v.body.translation().x, h.v.body.translation().y, h.v.body.translation().z]) expect(Number.isFinite(n)).toBe(true)
      return { leaving, top, falling, height: highest - 40 }
    } finally { h.dispose() }
  }

  it('leaves nose up, and with the arc comes back nose down', () => {
    const arc = breach(1)
    expect(arc.leaving.vy).toBeGreaterThan(2)
    expect(arc.leaving.nose).toBeGreaterThan(0.1)
    // If it never fell at 3 m/s the jump was too small to say anything.
    expect(arc.height).toBeGreaterThan(1)
    expect(arc.falling).toBeLessThan(-0.05)
    // Over the top it is flatter than it left.
    expect(arc.top).toBeLessThan(arc.leaving.nose)
  })

  it('with the setting at 0 keeps the nose where it left it, which is what the arc is for', () => {
    const free = breach(0), arc = breach(1)
    expect(free.falling).toBeGreaterThan(arc.falling + 0.1)
  })
})
