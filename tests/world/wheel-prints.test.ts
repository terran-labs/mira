/**
 * Issue 533, owner 9 December 2026: ground cover is pressed where the wheels are, laid along the
 * travel, and stands back up slowly and smoothly.
 *
 * Bugs these catch: grass between the wheels of a high truck flattened as if its belly dragged;
 * plants bent out from a vehicle's middle and swinging round as it passes (the purple flora on
 * Obsidian); laid grass flipping over when a vehicle reverses across it; grass springing back
 * past upright, or rising in jerks.
 */
import { describe, expect, it } from 'vitest'
import { SWISH_FREE_TURN, SwishField, type Footprint } from '../../src/world/terrain/swish'
import { coverTrackTurn, coverWheelPrints, wheelFootprints, wheelTrail, type PrintWheel } from '../../src/world/flora/wheelPrints'

const DT = 1 / 60
const RISE = 4
/** A high truck: four wheels 1.6 m either side of its middle, the body well clear of the ground. */
const WHEELS: PrintWheel[] = [
  { x: -1.6, y: -0.6, z: -2.2, radius: 0.9, width: 0.7 }, { x: 1.6, y: -0.6, z: -2.2, radius: 0.9, width: 0.7 },
  { x: -1.6, y: -0.6, z: 2.2, radius: 0.9, width: 0.7 }, { x: 1.6, y: -0.6, z: 2.2, radius: 0.9, width: 0.7 },
]
const FLAT = (): number => 0
/** Body origin 1.5 m up: each tyre's bottom (-0.6 - 0.9) sits on the ground. */
const pose = (x: number, z: number) => ({ x, y: 1.5, z })
const facingNorth = { x: 0, y: 0, z: 0, w: 1 }
const angle = (v: { x: number; z: number }) => Math.atan2(v.z, v.x)
const turnBetween = (a: number, b: number) => Math.abs(Math.atan2(Math.sin(b - a), Math.cos(b - a)))

/** Drive the truck along z from `z0` to `z1` at `speed`, pressing the field each frame. */
function drive(field: SwishField, z0: number, z1: number, speed: number, trail: Float64Array, prints: Footprint[], each?: () => void): void {
  const dir = Math.sign(z1 - z0), steps = Math.round(Math.abs(z1 - z0) / (speed * DT))
  for (let i = 0; i <= steps; i++) {
    const z = z0 + dir * i * speed * DT
    const n = wheelFootprints(pose(0, z), facingNorth, WHEELS, FLAT, 0, dir, trail, prints, 0, coverTrackTurn.value)
    field.update(DT, 0, 0, prints, n, RISE)
    each?.()
  }
}

describe('ground cover under a vehicle\'s wheels (issue 533)', () => {
  it('is a preview: off in production, on in the beta', () => {
    expect(coverWheelPrints.def.default).toBe(0)
    expect(coverWheelPrints.def.betaDefault).toBe(1)
  })

  it('presses only under the wheels: a plant between them under a high body stands', () => {
    const field = new SwishField(), prints: Footprint[] = []
    drive(field, -10, 10, 6, wheelTrail(WHEELS.length), prints)
    expect(field.bendAt(1.6, 0)).toBeGreaterThan(0.8)
    expect(field.bendAt(-1.6, 0)).toBeGreaterThan(0.8)
    expect(field.bendAt(0, 0)).toBe(0)
    expect(field.bendAt(0.6, 0)).toBe(0)
  })

  it('presses nothing under a wheel that is off the ground', () => {
    const field = new SwishField(), prints: Footprint[] = []
    const n = wheelFootprints({ x: 0, y: 3, z: 0 }, facingNorth, WHEELS, FLAT, 0, 1, wheelTrail(4), prints, 0, coverTrackTurn.value)
    expect(n).toBe(0)
    field.update(DT, 0, 0, prints, n, RISE)
    expect(field.hasActive).toBe(false)
  })

  it('lays plants along the travel, across the whole tread, not out from the middle', () => {
    const field = new SwishField(), prints: Footprint[] = []
    drive(field, -10, 10, 6, wheelTrail(WHEELS.length), prints)
    for (const x of [1.35, 1.6, 1.85, -1.35, -1.6, -1.85]) {
      if (field.bendAt(x, 0) < 0.3) continue
      const push = field.pushAt(x, 0)
      // Travel is +z.
      expect(push.z / Math.hypot(push.x, push.z)).toBeGreaterThan(0.97)
    }
  })

  it('turns laid plants only slowly when the vehicle reverses over them: no flip', () => {
    const field = new SwishField(), prints: Footprint[] = [], trail = wheelTrail(WHEELS.length)
    drive(field, -10, 4, 6, trail, prints)
    let was = angle(field.pushAt(1.6, 0))
    let most = 0
    drive(field, 4, -10, 3, trail, prints, () => {
      if (field.bendAt(1.6, 0) < SWISH_FREE_TURN + 0.1) return
      const now = angle(field.pushAt(1.6, 0))
      most = Math.max(most, turnBetween(was, now))
      was = now
    })
    // A frame's turn is the setting's rate at most, and the byte the map stores it in.
    expect(most).toBeLessThanOrEqual(coverTrackTurn.value * DT + 0.03)
    // And it never got near flipped while it lay there.
    expect(field.pushAt(1.6, 0).z).toBeGreaterThan(-0.5)
  })

  it('lets plants rise smoothly once the vehicle has gone: never further over, never past upright, never turned', () => {
    const field = new SwishField(), prints: Footprint[] = []
    drive(field, -10, 10, 6, wheelTrail(WHEELS.length), prints)
    let bend = field.bendAt(1.6, 0)
    const dir = angle(field.pushAt(1.6, 0))
    let steps = 0
    while (field.hasActive && steps < 60 * (RISE + 2)) {
      field.update(DT, 0, 0, prints, 0, RISE)
      const now = field.bendAt(1.6, 0)
      expect(now).toBeLessThanOrEqual(bend + 1e-9)
      expect(now).toBeGreaterThanOrEqual(0)
      // No step is a jump: the rise is spread over the rise time.
      expect(bend - now).toBeLessThanOrEqual(DT / RISE + 1e-6)
      if (now > 0.1) expect(turnBetween(dir, angle(field.pushAt(1.6, 0)))).toBeLessThan(0.05)
      bend = now
      steps++
    }
    expect(field.bendAt(1.6, 0)).toBe(0)
  })
})
