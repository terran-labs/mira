import { describe, expect, it } from 'vitest'
import { SWISH_CELL, SWISH_N, SwishField, type Footprint } from '../../src/world/terrain/swish'

// A buggy-sized footprint heading +x (east).
const buggy = (x: number, z: number, px = x, pz = z): Footprint => ({ x, z, px, pz, fx: 1, fz: 0, halfLength: 1.5, halfWidth: 1.05, w: 1 })
const RISE = 3, HOLD = 0.5, DT = 1 / 60

/** Drive a buggy east from x0 to x1 at 10 m/s along z = 0, the camera following. */
function drive(field: SwishField, x0: number, x1: number): void {
  for (let x = x0; x < x1; x += 10 * DT) field.update(DT, x, 0, [buggy(x + 10 * DT, 0, x, 0)], 1, RISE)
}

describe('wheel tracks through the grass', () => {
  it.each([[1, 0, 1], [-1, 0, 1], [0, 1, 1], [0, -1, 1], [0, 1, -1]])(
    'parts both sides along travel (%i, %i) with heading sign %i',
    (dx, dz, gear) => {
      const field = new SwishField()
      for (let step = 1; step <= 48; step++) {
        const t = step / 8
        const p = buggy(dx * t, dz * t, dx * (t - 0.125), dz * (t - 0.125))
        p.fx = dx * gear
        p.fz = dz * gear
        field.update(DT, p.x, p.z, [p], 1, RISE)
        for (const offset of [-0.75, 0, 0.75]) {
          const x = 3 * dx - offset * dz, z = 3 * dz + offset * dx
          if (field.bendAt(x, z) < 0.05) continue
          const push = field.pushAt(x, z)
          expect(push.x * dx + push.z * dz).toBeGreaterThan(0)
          if (offset) expect(offset * (push.z * dx - push.x * dz)).toBeGreaterThan(0)
        }
      }
    },
  )
  it('preserves the track direction across a recovered neighbour', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    field.update(RISE * 0.7, 6, 0, [], 0, RISE)
    const inside = field.pushAt(3, 0.25), outside = field.pushAt(3, 0.75)
    expect(Math.hypot(inside.x, inside.z)).toBeGreaterThan(0)
    expect(outside).toEqual({ x: 0, z: 0 })
    const x = (inside.x + outside.x) / 2, z = (inside.z + outside.z) / 2
    expect(Math.atan2(z, x)).toBeCloseTo(Math.atan2(inside.z, inside.x))
  })
  it('leaves the grass lying in the track, then lets it rise without bouncing back', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    expect(field.bendAt(3, 0)).toBe(1)
    // Watch the cell after the buggy has gone on: it never rises then falls again.
    let last = field.bendAt(3, 0), frames = 0
    while (field.bendAt(3, 0) > 0 && frames < 60 * 20) {
      field.update(DT, 6, 0, [], 0, RISE); frames++
      const now = field.bendAt(3, 0)
      expect(now).toBeLessThanOrEqual(last)
      last = now
    }
    // Up within the hold and the rise time it was given, give or take a frame.
    expect(frames / 60).toBeLessThanOrEqual(HOLD + RISE + 2 * DT)
    expect(frames / 60).toBeGreaterThan(RISE)
  })
  it('leaves an unbroken track behind a fast vehicle', () => {
    const field = new SwishField()
    // 30 m/s: 0.5 m a frame, a cell a frame.
    for (let x = 0; x < 15; x += 0.5) field.update(DT, x, 0, [buggy(x + 0.5, 0, x, 0)], 1, RISE)
    for (let x = 1; x < 14; x += SWISH_CELL) expect(field.bendAt(x, 0)).toBeGreaterThan(0.9)
  })
  // Bug this catches: grass in a track pointing at the vehicle that has just driven over it.
  it('parts the track forward and outward', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    // Behind it, in the track it has left.
    const middle = field.pushAt(3.1, 0.1), left = field.pushAt(3.1, -0.8), right = field.pushAt(3.1, 0.8)
    expect(middle.x).toBeGreaterThan(0.5); expect(Math.abs(middle.z)).toBeLessThan(0.3)
    expect(left.z).toBeLessThan(0); expect(right.z).toBeGreaterThan(0)
    expect(left.x).toBeGreaterThan(0); expect(right.x).toBeGreaterThan(0)
    // Under its nose, where it has not yet passed.
    const ahead = field.pushAt(7.1, 0.1)
    expect(field.bendAt(7.1, 0.1)).toBeGreaterThan(0)
    expect(ahead.x).toBeGreaterThan(0)
  })
  // Bug this catches: a whole footprint laid the wrong way on the first frame after a pause,
  // when the drawn position steps back a few centimetres.
  it('keeps the lay of a track when the vehicle steps back for one frame', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    const before = field.pushAt(5.1, 0.1)
    field.update(DT, 6, 0, [buggy(5.95, 0, 6, 0)], 1, RISE)
    const after = field.pushAt(5.1, 0.1)
    expect(before.x).toBeGreaterThan(0.5)
    expect(after.x).toBeGreaterThan(0.5)
  })
  it('does not bend grass beside the track', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    expect(field.bendAt(3, 2)).toBe(0); expect(field.bendAt(3, -2)).toBe(0)
  })
  it('forgets tracks the camera has left behind, so the map never shows them repeated', () => {
    const field = new SwishField()
    drive(field, 0, 6)
    // Out of the window and back, in no time at all: the old track was cleared on the way.
    field.update(0, 6 + SWISH_N * SWISH_CELL, 0, [], 0, RISE)
    field.update(0, 6, 0, [], 0, RISE)
    expect(field.bendAt(3, 0)).toBe(0)
  })
  it('keeps the track unbroken on a slow frame', () => {
    const field = new SwishField()
    // Five frames a second at 25 m/s: 5 m a frame.
    for (let x = 0; x < 15; x += 5) field.update(0.2, x, 0, [buggy(x + 5, 0, x, 0)], 1, RISE)
    for (let x = 1; x < 14; x += SWISH_CELL) expect(field.bendAt(x, 0)).toBeGreaterThan(0.5)
  })
  it('stamps nothing for a teleport, only where it lands', () => {
    const field = new SwishField()
    field.update(DT, 10, 0, [buggy(10, 0, -10, 0)], 1, RISE)
    expect(field.bendAt(10, 0)).toBe(1); expect(field.bendAt(0, 0)).toBe(0)
  })
})
