/**
 * Floating pads move out of a hull's way and come home (issue 1011).
 *
 * The bug this catches: a vehicle drives straight over a lily pad that stays where it is. Also the
 * faults a moving pad could bring: two pads drawn through each other, a pad dragged off its stem,
 * a pad that never settles, a non-finite pose.
 *
 * Every limit is read from the parameter registry; no distance or rate is typed here.
 */
import { describe, expect, it } from 'vitest'
import { FloatingPads, newPad, padHullGap, padReturn, padStemReach, type Pad, type PadMover } from '../../src/world/terrain/floatingPads'

const DT = 1 / 60
const SIZE = 2048
const still = () => 0

/** A hull 4 m by 2 m on the water at (x, z), heading +z at `speed`. */
const mover = (x: number, z: number, speed: number, air = 0, bottom = -0.2): PadMover =>
  ({ x, z, bottom, vx: 0, vz: speed, fx: 0, fz: 1, halfLength: 2, halfWidth: 1, air })

/** A pond: a ring of pads round one in the middle, rims 0.3 m apart. */
function pond(): Pad[] {
  const pads = [newPad(0, 0, 1.2)]
  for (let i = 0; i < 6; i++) pads.push(newPad(Math.cos(i * Math.PI / 3) * 2.7, Math.sin(i * Math.PI / 3) * 2.7, 1.2))
  return pads
}

const finite = (p: Pad) => Number.isFinite(p.ox + p.oz + p.vx + p.vz + p.turn + p.spin + p.sink)
const offset = (p: Pad) => Math.hypot(p.ox, p.oz)

function overlap(pads: readonly Pad[]): number {
  let worst = 0
  for (let i = 0; i < pads.length; i++) for (let j = i + 1; j < pads.length; j++) {
    const a = pads[i], b = pads[j]
    worst = Math.max(worst, a.radius + b.radius - Math.hypot(a.x + a.ox - b.x - b.ox, a.z + a.oz - b.z - b.oz))
  }
  return worst
}

describe('floating pads part for a vehicle (#1011)', () => {
  it('a hull crossing a pond moves pads aside, within reach, never through each other, and they come home', () => {
    const pads = pond()
    const sim = new FloatingPads(SIZE)
    sim.setPads(SIZE, pads)
    const walking = 1.5
    let moved = 0
    // Straight through the middle pad, from well outside to well beyond.
    for (let z = -14; z < 14; z += walking * DT) {
      sim.step(DT, [mover(0.4, z, walking)], still)
      for (const p of pads) {
        expect(finite(p)).toBe(true)
        expect(offset(p)).toBeLessThanOrEqual(p.radius * padStemReach.value + 1e-6)
      }
      // Two relaxation passes a step leave at most a sliver between pads being pushed together.
      expect(overlap(pads)).toBeLessThan(0.1 * pads[0].radius)
      moved = Math.max(moved, offset(pads[0]))
    }
    expect(moved, 'the pad in the hull\'s path slid aside').toBeGreaterThan(padHullGap.value)
    // The hull has gone: every pad drifts home and stops.
    for (let t = 0; t < padReturn.value * 8; t += DT) sim.step(DT, [mover(0.4, 60, 0)], still)
    for (const p of pads) {
      expect(offset(p)).toBeLessThan(0.02)
      expect(Math.abs(p.turn)).toBeLessThan(0.02)
    }
    expect(sim.activeCount).toBe(0)
  })

  it('a pad is not moved by a hull that is not near it, or one flying far above the water', () => {
    const pad = newPad(0, 0, 1.2)
    const sim = new FloatingPads(SIZE)
    sim.setPads(SIZE, [pad])
    for (let i = 0; i < 120; i++) sim.step(DT, [mover(40, 0, 10), mover(0, 0, 10, 2, 50)], still)
    expect(offset(pad)).toBe(0)
  })

  it('a hull on a cushion parts the water wider than the same hull without one', () => {
    const beside = (air: number) => {
      const pad = newPad(2.6, 0, 1.2)
      const sim = new FloatingPads(SIZE)
      sim.setPads(SIZE, [pad])
      for (let i = 0; i < 120; i++) sim.step(DT, [mover(0, 0, 0, air, air ? 0.4 : -0.2)], still)
      return offset(pad)
    }
    expect(beside(0.5)).toBeGreaterThan(beside(0))
  })

  it('a pad starts moving without a jump: no step moves it further than its push allows', () => {
    const pad = newPad(0, 3.4, 1.2)
    const sim = new FloatingPads(SIZE)
    sim.setPads(SIZE, [pad])
    let last = 0, worst = 0
    for (let z = -6; z < 6; z += 3 * DT) {
      sim.step(DT, [mover(0, z, 3)], still)
      worst = Math.max(worst, Math.abs(offset(pad) - last))
      last = offset(pad)
    }
    // Never faster than the hull that pushes it plus the speed that opens the gap in a quarter second.
    expect(worst).toBeLessThanOrEqual((3 + (pad.radius + padHullGap.value) * 4) * DT + 1e-6)
  })
})
