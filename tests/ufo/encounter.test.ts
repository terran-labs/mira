/**
 * UFO encounter invariants (issue #630): every visit reaches depart and then gone, the same
 * seed and clock give every client the same visit, and the tractor beam study's bodies stay
 * finite and come back down. No tuning numbers.
 */
import { describe, expect, it } from 'vitest'
import { ACT_IDS, IDLE_IDS } from '../../src/world/ufo/encounter/behaviours'
import { PHASE_ORDER, encounterAt, encounterAtTime, encounterForSlot, planEncounter, phasesOf, sampleEncounter } from '../../src/world/ufo/encounter/machine'
import { makeBody, stepBody, type Beam } from '../../src/world/ufo/encounter/tractor'
import { ARRIVAL_KINDS, DEPARTURE_KINDS, emptySample } from '../../src/world/ufo/motion/trajectories'
import { defaultPlanetRadius } from '../../src/world/ufo/motion/planet'

const R = defaultPlanetRadius()
const ctx = { observer: { x: 0, y: 2, z: 0 }, trail: { dt: 0.1, x: [0, 1, 2, 1], y: [0, 0, 1, 0], z: [0, -1, -2, -3] }, coverDrop: 12 }

describe('ufo encounter machine', () => {
  it('always passes through its phases in order and reaches depart, then gone', () => {
    for (let seed = 1; seed <= 400; seed++) {
      const plan = planEncounter({ seed, start: 10, hover: { x: 20, y: 50, z: -140, yaw: 0 }, R, eye: 2, halfSize: 1 + (seed % 9) * 20 }, ctx)
      expect(Number.isFinite(plan.end)).toBe(true)
      const seen = phasesOf(plan)
      expect(seen).toContain('depart')
      expect(seen[seen.length - 1]).toBe('gone')
      const order = seen.map(p => PHASE_ORDER.indexOf(p))
      expect([...order].sort((a, b) => a - b)).toEqual(order)
      expect(encounterAt(plan, plan.end + 1).phase).toBe('gone')
      expect(sampleEncounter(plan, plan.end + 1, ctx, emptySample()).presence).toBe(0)
    }
  })

  it('every arrival, departure, idle and act combination is finite throughout', () => {
    for (const arrival of ARRIVAL_KINDS) for (const departure of DEPARTURE_KINDS) for (const idle of IDLE_IDS) for (const act of [...ACT_IDS, 'none' as const]) {
      const plan = planEncounter({ seed: 5, start: 0, hover: { x: 0, y: 40, z: -120, yaw: 1 }, R, eye: 2, halfSize: 4, arrival, departure, idle, act, idleSeconds: 8 }, ctx)
      for (let i = 0; i <= 60; i++) {
        const s = sampleEncounter(plan, (plan.end * i) / 60, ctx, emptySample())
        for (const [k, v] of Object.entries(s)) expect(Number.isFinite(v), `${arrival}/${departure}/${idle}/${act} ${k}`).toBe(true)
      }
    }
  })

  it('the same world seed and clock give the same visit on every client', () => {
    const o = { slotSeconds: 900, chance: 0.5, R, eye: 2 }
    let found = 0
    for (let slot = 0; slot < 60; slot++) {
      const a = encounterForSlot(4242, slot, o), b = encounterForSlot(4242, slot, o)
      expect(a === null).toBe(b === null)
      if (!a || !b) continue
      found++
      expect(a.start).toBe(b.start)
      expect(a.start).toBeGreaterThanOrEqual(slot * o.slotSeconds)
      expect(a.end).toBeLessThanOrEqual((slot + 1) * o.slotSeconds + 1e-6)
      const t = (a.start + a.end) / 2
      expect(sampleEncounter(a, t, ctx, emptySample())).toEqual(sampleEncounter(b, t, ctx, emptySample()))
      expect(encounterAtTime(4242, t, o)?.start).toBe(a.start)
    }
    expect(found).toBeGreaterThan(0)
  })
})

describe('tractor beam study', () => {
  const beam: Beam = { x: 0, z: 0, radius: 4.5, lift: 1.2, strength: 1.25, start: 0.5, seconds: 4 }

  it('both variants stay finite and every body is back on the ground after the beam', () => {
    for (const variant of ['force', 'hold'] as const) for (const mass of [900, 1200, 3400]) for (const throttle of [0, 1]) {
      const body = makeBody(0.5, -0.3, mass)
      for (let t = 0; t < 12; t += 1 / 60) {
        stepBody(body, beam, variant, { throttle, steer: throttle ? -1 : 0 }, t, 1 / 60)
        for (const k of ['x', 'y', 'z', 'vx', 'vy', 'vz', 'yaw', 'pitch', 'roll'] as const) expect(Number.isFinite(body[k])).toBe(true)
      }
      expect(body.y).toBeCloseTo(body.ride, 2)
      expect(body.controlled).toBe(true)
    }
  })

  it('the force variant never takes the controls; the hold takes them only while the beam is on', () => {
    const f = makeBody(), h = makeBody()
    for (let t = 0; t < 6; t += 1 / 60) {
      stepBody(f, beam, 'force', { throttle: 0, steer: 0 }, t, 1 / 60)
      stepBody(h, beam, 'hold', { throttle: 1, steer: 1 }, t, 1 / 60)
      expect(f.controlled).toBe(true)
      if (!h.controlled) { expect(t + 1 / 60).toBeGreaterThan(beam.start); expect(t).toBeLessThan(beam.start + beam.seconds) }
    }
  })
})
