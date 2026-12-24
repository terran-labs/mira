import { describe, expect, it } from 'vitest'
import { wrapCoord } from '../../shared/wrap'
import { terrainCeiling } from '../../src/world/ufo/motion/visitClearance'
import { continueVisitFlight, planVisitFlight, sampleVisitFlight, VISIT_PROFILE_CLIMB_MPS, VISIT_PROFILE_DESCENT_MPS } from '../../src/world/ufo/motion/visitFlight'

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

  it('points along the actual path during fast translation', () => {
    const { terrain } = fixture()
    const hover = { x: 508, z: 0, y: 30, yaw: Math.PI }
    const plan = planVisitFlight(terrain, hover, 22, 1, { x: 125, z: -27 })
    for (const t of [1, 8, plan.approach + plan.pause + 1, plan.total - 1]) {
      const a = sampleVisitFlight(plan, t - 0.001, none), b = sampleVisitFlight(plan, t + 0.001, none)
      const pose = sampleVisitFlight(plan, t, none)
      const dx = b.x - a.x, dz = b.z - a.z
      const alignment = (-Math.sin(pose.yaw) * dx - Math.cos(pose.yaw) * dz) / Math.hypot(dx, dz)
      expect(alignment).toBeGreaterThan(0.99)
    }
  })

  it('joins a reframed approach at the visible pose and rejects an unsafe descent', () => {
    const { terrain, peak } = fixture()
    const hover = { x: 0, z: -120, y: 30, yaw: Math.PI }
    const join = { x: 35, y: 67, z: -119, vx: -6, vy: -4, vz: 2, reach: 210 }
    const plan = continueVisitFlight(terrain, hover, 20, 1, { x: 0, z: 0 }, [], 0, join)
    expect(plan).not.toBeNull()
    if (!plan) throw new Error('Expected the approach to clear the fixture')
    const start = sampleVisitFlight(plan, 0, none)
    expect(start).toMatchObject({ x: join.x, y: join.y, z: join.z, presence: 1 })
    const dt = 0.0001
    const a = sampleVisitFlight(plan, dt, none)
    expect((a.x - start.x) / dt).toBeCloseTo(join.vx, 1)
    expect((a.y - start.y) / dt).toBeCloseTo(join.vy, 1)
    expect((a.z - start.z) / dt).toBeCloseTo(join.vz, 1)
    peak(join.x, join.z, 90)
    expect(continueVisitFlight(terrain, hover, 20, 1, { x: 0, z: 0 }, [], 0, join)).toBeNull()
  })

  it('carries a tall visible join through timed descent and across phase boundaries', () => {
    const { terrain, peak } = fixture()
    const hover = { x: 0, z: -115, y: 30, yaw: Math.PI }
    const join = { x: 110, y: 262, z: -85, vx: -11, vy: -20, vz: -2, reach: 210 }
    const radius = 20
    peak(0, -116, 73)
    const plan = continueVisitFlight(terrain, hover, radius, 1, { x: 0, z: 0 }, [], 0, join)
    if (!plan) throw new Error('Expected the tall join to descend safely')
    expect(sampleVisitFlight(plan, 0, none).y).toBe(join.y)
    const maxDescent = 2 * VISIT_PROFILE_DESCENT_MPS
    const maxClimb = 2 * VISIT_PROFILE_CLIMB_MPS
    const joinInterval = 0.2
    expect(sampleVisitFlight(plan, joinInterval, none).y).toBeGreaterThanOrEqual(join.y - maxDescent * joinInterval)
    for (const [a, b] of [[plan.inbound, plan.greeting], [plan.greeting, plan.outbound]]) {
      expect(a.heights[a.heights.length - 1]).toBe(b.heights[0])
    }
    const dt = 0.01
    let previous = join.y
    for (let t = dt; t <= plan.total; t += dt) {
      const pose = sampleVisitFlight(plan, t, none)
      // The greeting adds a separate bob on top of the bounded route profile.
      if (t <= plan.approach || t - dt >= plan.approach + plan.pause) {
        const verticalSpeed = (pose.y - previous) / dt
        expect(verticalSpeed).toBeGreaterThanOrEqual(-maxDescent)
        expect(verticalSpeed).toBeLessThanOrEqual(maxClimb)
      }
      if (Math.hypot(pose.x, pose.z + 116) <= radius) expect(pose.y - radius).toBeGreaterThan(73)
      previous = pose.y
    }
  })

  it('finds a ridge across both seams on wrapped terrain with only a height sampler', () => {
    const terrain = {
      wrapSize: size,
      renderCellSize: cell,
      heightAt: (x: number, z: number) => x === -size / 2 && z === size / 2 - cell ? 73 : 0,
    }
    const bounds = { minX: 506, maxX: 516, minZ: -516, maxZ: -506 }
    expect(terrainCeiling(terrain, bounds, 0, 0, 195)).toBe(73)
  })

  it('accounts for localized rock or ice meshes even when the native grid is flat', () => {
    const { terrain } = fixture()
    const bounds = { minX: 506, maxX: 512, minZ: 20, maxZ: 26 }
    const ice = { minX: -512, maxX: -511, minZ: 22, maxZ: 23, top: 47 }
    expect(terrainCeiling(terrain, bounds, 12, 0, 195, [ice])).toBe(47)
  })
})
