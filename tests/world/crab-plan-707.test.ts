import { describe, expect, it } from 'vitest'
import {
  DANCE_EASE_S, DANCE_FIGURES, DANCE_GATHER_M, DANCE_S, DANCE_WINDOW_S, LEG_S, PLAN_MAX_SPEED, buildCrabRoute, danceAt, danceFloor, dancePose, walkPlan,
  type CrabPlanPoint, type CrabRoute,
} from '../../src/world/terrain/crabPlan'

// A straight beach along x, sea toward +z, dry and gentle from x = -90 to 90.
const beach = (x: number, z: number) => (Math.abs(x) <= 90 && Math.abs(z) < 4 ? { seaX: 0, seaZ: 1 } : null)
const route = buildCrabRoute(0, 0, 1, 0, 40, beach) as CrabRoute
const point = (): CrabPlanPoint => ({ x: 0, z: 0, vx: 0, vz: 0, dance: 0, figure: -1, beat: 0, danceYaw: NaN })

describe('Beach crab plans (#707)', () => {
  it('builds a route only over good beach, out from home both ways', () => {
    expect(route).not.toBeNull()
    expect(route.xs.length).toBeGreaterThan(40)
    for (let i = 0; i < route.xs.length; i++) expect(beach(route.xs[i], route.zs[i])).not.toBeNull()
    expect(buildCrabRoute(500, 0, 1, 0, 40, beach)).toBeNull()
  })

  it('is the same for every player: a pure function of seed and room time', () => {
    const a = point(), b = point()
    for (const t of [0, 13.7, 1e5 + 0.25, 1.7e9]) {
      walkPlan(route, 1234, 2, t, a)
      walkPlan(route, 1234, 2, t, b)
      expect([a.x, a.z, a.vx, a.vz]).toEqual([b.x, b.z, b.vx, b.vz])
    }
  })

  it('never jumps and never asks for more than its top speed, across many legs', () => {
    const p = point()
    for (const seed of [1, 77, 4242, 99991]) {
      walkPlan(route, seed, seed % 4, 0, p)
      let px = p.x, pz = p.z
      const dt = 1 / 30
      for (let t = dt; t < LEG_S * 40; t += dt) {
        walkPlan(route, seed, seed % 4, t, p)
        const step = Math.hypot(p.x - px, p.z - pz) / dt
        expect(step).toBeLessThanOrEqual(PLAN_MAX_SPEED * 1.05)
        px = p.x; pz = p.z
      }
    }
  })

  it('varies: rests, slow walks, quick walks and journeys far from home all happen', () => {
    const p = point()
    let rests = 0, slow = 0, quick = 0, farthest = 0
    for (let t = 0; t < LEG_S * 300; t += 0.5) {
      walkPlan(route, 31337, 1, t, p)
      const v = Math.hypot(p.vx, p.vz)
      if (v === 0) rests++
      else if (v < 0.5) slow++
      else if (v > 1.2) quick++
      farthest = Math.max(farthest, Math.abs(p.x - route.xs[route.home]))
      expect(Math.abs(p.z)).toBeLessThan(4)
    }
    expect(rests).toBeGreaterThan(0)
    expect(slow).toBeGreaterThan(0)
    expect(quick).toBeGreaterThan(0)
    expect(farthest).toBeGreaterThan(25)
  })

  it('dances only where every member can walk to the floor: no crab sprints in from down the beach', () => {
    // The first dance floor was the colony's home; a crab out on a journey dashed tens of metres to it.
    let ok = 0, refused = 0
    const floor = { x: 0, z: 0 }, p = point()
    for (let w = 0; w < 300; w++) {
      const t = w * DANCE_WINDOW_S + 1
      const seeds = [11, 22, 33]
      if (danceFloor(route, seeds, t, floor)) {
        ok++
        seeds.forEach((sd, m) => { walkPlan(route, sd, m, w * DANCE_WINDOW_S, p); expect(Math.hypot(p.x - floor.x, p.z - floor.z)).toBeLessThanOrEqual(DANCE_GATHER_M + 1e-9) })
      } else refused++
    }
    expect(ok).toBeGreaterThan(0)
    expect(refused).toBeGreaterThan(0)
  })

  it('dances only sometimes, eases in and out, and every member keeps its own place', () => {
    let windows = 0, dances = 0
    for (let w = 0; w < 200; w++) {
      windows++
      if (danceAt(555, 4, w * DANCE_WINDOW_S + DANCE_EASE_S + 1)) dances++
    }
    expect(dances).toBeGreaterThan(windows * 0.15)
    expect(dances).toBeLessThan(windows * 0.6)
    expect(danceAt(555, 1, 0)).toBeNull()
    for (let f = 0; f < DANCE_FIGURES.length; f++) {
      const ps = [0, 1, 2, 3].map(m => { const o = point(); dancePose(f, m, 4, DANCE_S * 0.5, 0, 0, 1, 0, 0, 1, o); return o })
      for (let i = 0; i < ps.length; i++) for (let j = i + 1; j < ps.length; j++) {
        // Dancers keep clear of each other's legs (a large crab is about 1.6 m across them).
        expect(Math.hypot(ps[i].x - ps[j].x, ps[i].z - ps[j].z)).toBeGreaterThan(1.6)
      }
      for (const o of ps) {
        expect(Number.isFinite(o.danceYaw)).toBe(true)
        expect(Math.hypot(o.vx, o.vz)).toBeLessThan(PLAN_MAX_SPEED * 1.6)
      }
    }
  })
})
