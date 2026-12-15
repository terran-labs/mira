/**
 * The keel bow only where a keel is (issue 710, slice 2).
 *
 * The bug this catches: seaweed and lantern plumes pressed flat on the sand while a hull was still
 * metres away. The wake's push reaches 5.5 m past a hull, and it wrote the hull's keel into every
 * cell it reached, so the keel bow (keelBend.ts) laid down every plant near a vehicle as if the
 * vehicle stood over it. The wake now keeps a separate cover map: 1 under a hull's footprint, 0 out
 * in the reach. The keel bow is weighted by it.
 */
import { describe, expect, it } from 'vitest'
import { SeaWake, WAKE_CELL, type WakeMover } from '../../src/world/terrain/seaWake'

const omega = (z: number): WakeMover => ({ x: 0.75, y: -28.8, z, vx: 0, vy: 0, vz: 2, fx: 0, fz: 1, halfLength: 2.4, halfWidth: 1.15, halfHeight: 0.95, w: 1 })

describe('the wake covers only what a hull is over', () => {
  it('leans plants ahead of a hull without covering them, covers those under it, and lets go when it leaves', () => {
    const wake = new SeaWake()
    for (let i = 0; i < 60; i++) wake.update(1 / 60, 0, 0, [omega(0)], 1)
    // 1.5 m and 3.5 m ahead of the nose (nose at z 2.4): pushed, not under the hull.
    for (const z of [3.9, 5.9]) {
      const ahead = wake.leanAt(0.75, z)
      expect(Math.hypot(ahead.x, ahead.z), `a plant ${(z - 2.4).toFixed(1)} m ahead is leaned`).toBeGreaterThan(0.05)
      expect(wake.coverAt(0.75, z), 'but not covered').toBe(0)
    }
    // Beside it, 3 m out from its flank: leaned, not covered.
    expect(wake.coverAt(0.75 + 1.15 + 3, 0)).toBe(0)
    // Under its middle and under its flank: covered.
    expect(wake.coverAt(0.75, 0)).toBe(1)
    expect(wake.coverAt(0.75 + 1.15 - WAKE_CELL * 0.4, 0)).toBeGreaterThan(0.5)
    // Gone: nothing stays covered once no hull is there, while the lean still swings.
    wake.update(1 / 60, 0, 0, [], 0)
    expect(wake.coverAt(0.75, 0)).toBe(0)
  })

  it('counts a direct touch on a stalk as covered', () => {
    const wake = new SeaWake()
    wake.update(1 / 60, 0, 0, [], 0)
    wake.contact(3, -27, 3, 0, 1, 0.8, -28)
    wake.update(1 / 60, 0, 0, [], 0)
    expect(wake.coverAt(3, 3)).toBe(1)
  })
})
