import { describe, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import { terrainCeiling } from '../../src/world/ufo/motion/visitClearance'
import { planVisitFlight, sampleVisitFlight } from '../../src/world/ufo/motion/visitFlight'

const size = 1024, cell = 4, resolution = size / cell + 1
const none = { x: 0, z: 0, speed: 0 }
const index = (v: number) => Math.round((wrapCoord(v, size) + size / 2) / cell)

function fixture() {
  const heights = new Float32Array(resolution * resolution)
  return {
    terrain: { wrapSize: size, heightAt: () => 0, data: { size, cell, resolution, heights } },
    peak(x: number, z: number, height: number) { heights[index(z) * resolution + index(x)] = height },
  }
}

describe('UFO swept clearance', () => {
  it('climbs over a one-vertex ridge before a low frame rate can carry the whole hull across it', () => {
    const { terrain, peak } = fixture()
    const hover = { x: 0, z: -58, y: 28, yaw: Math.PI }
    const radius = 14
    const velocity = { x: 36, z: 8 }
    const baseline = planVisitFlight(terrain, hover, radius, 1, velocity)
    const ridgeTime = 6.5
    const ridge = sampleVisitFlight(baseline, ridgeTime, none)
    peak(ridge.x, ridge.z, 113)
    const flight = planVisitFlight(terrain, hover, radius, 1, velocity)
    const before = sampleVisitFlight(flight, 4, none), after = sampleVisitFlight(flight, 9, none)
    expect(Math.hypot(after.x - before.x, after.z - before.z)).toBeGreaterThan(2 * radius)
    for (let t = 4; t <= 9; t += 0.01) {
      const p = sampleVisitFlight(flight, t, none)
      const x = index(ridge.x) * cell - size / 2, z = index(ridge.z) * cell - size / 2
      if (Math.hypot(wrapCoord(p.x - x, size), wrapCoord(p.z - z, size)) <= radius + cell) {
        expect(p.y - radius).toBeGreaterThan(113)
      }
    }
    expect(sampleVisitFlight(flight, ridgeTime, none).y - radius).toBeGreaterThan(113)
  })

  it('checks a banked tip across the seam and terrain vertices outside the footprint that can support a coarse triangle', () => {
    const { terrain, peak } = fixture()
    const radius = 22
    const hover = { x: 508, z: 0, y: 30, yaw: Math.PI }
    peak(-496, 0, 117)
    peak(-476, 0, 121)
    const plan = planVisitFlight(terrain, hover, radius, 1)
    const reaction = { x: 4, z: 0, speed: 24 }
    const bank = sampleVisitFlight(plan, plan.approach + plan.pause / 2, reaction)
    expect(Math.abs(bank.roll)).toBeGreaterThan(0.02)
    expect(bank.y - radius).toBeGreaterThan(121)
    expect(terrainCeiling(terrain, { minX: 508, maxX: 508, minZ: 0, maxZ: 0 }, radius, 0, 195)).toBe(121)
  })

  it('accounts for localized rock or ice meshes even when the native grid is flat', () => {
    const { terrain } = fixture()
    const bounds = { minX: 506, maxX: 512, minZ: 20, maxZ: 26 }
    const ice = { minX: -512, maxX: -511, minZ: 22, maxZ: 23, top: 47 }
    expect(terrainCeiling(terrain, bounds, 12, 0, 195, [ice])).toBe(47)
  })
})
