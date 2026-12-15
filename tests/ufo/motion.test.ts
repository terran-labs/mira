/**
 * UFO motion invariants (issue #630). A failure here means a player (or the lab) would see a
 * craft jump to nowhere, freeze on NaN, or fly into view where it was meant to be hidden.
 * No tuning numbers: timings come from the defaults the plans use.
 */
import { describe, expect, it } from 'vitest'
import { ARRIVAL_KINDS, DEPARTURE_KINDS, arrivalPlan, departurePlan, emptySample, horizonStart, type MotionSample, type PlanOptions } from '../../src/world/ufo/motion/trajectories'
import { bendPoint, clearanceOverSightline, defaultPlanetRadius, hiddenBeyond, horizonDistance, isHidden } from '../../src/world/ufo/motion/planet'
import { noseForward } from '../../src/world/ufo/motion/forward'
import { wrapAngle } from '../../src/world/ufo/motion/rng'
import { generateCraft } from '../../src/world/ufo/craft'
import * as THREE from 'three/webgpu'

const R = defaultPlanetRadius()
const SEEDS = [1, 7, 630, 1947, 99991]
const SIZES = [1.5, 9, 160]

function opts(seed: number, half: number): PlanOptions {
  return { seed, hover: { x: 30, y: 45 + half, z: -150, yaw: 0.4 }, R, eye: 2, halfSize: half }
}

function finite(s: MotionSample): boolean {
  return Object.values(s).every(v => Number.isFinite(v))
}

describe('ufo trajectories', () => {
  it('are deterministic for a seed and never produce a non-finite value', () => {
    for (const seed of SEEDS) for (const half of SIZES) {
      for (const make of [...ARRIVAL_KINDS.map(k => () => arrivalPlan(k, opts(seed, half))), ...DEPARTURE_KINDS.map(k => () => departurePlan(k, opts(seed, half)))]) {
        const a = make(), b = make()
        expect(Number.isFinite(a.duration) && a.duration >= 0).toBe(true)
        for (let i = -2; i <= 42; i++) {
          const t = (a.duration * i) / 40
          const sa = a.sample(t, emptySample()), sb = b.sample(t, emptySample())
          expect(finite(sa), `${a.kind} seed ${seed} t ${t}`).toBe(true)
          expect(sa).toEqual(sb)
        }
      }
    }
  })

  it('arrivals end exactly at the hover pose, fully present', () => {
    for (const seed of SEEDS) for (const k of ARRIVAL_KINDS) {
      const o = opts(seed, 9)
      const s = arrivalPlan(k, o).sample(arrivalPlan(k, o).duration, emptySample())
      expect([s.x, s.y, s.z]).toEqual([o.hover.x, o.hover.y, o.hover.z])
      expect(s.presence).toBe(1)
      expect(s.fold).toBe(1)
    }
  })

  it('departures start at the hover pose and end gone', () => {
    for (const seed of SEEDS) for (const k of DEPARTURE_KINDS) {
      const o = opts(seed, 9)
      const p = departurePlan(k, o)
      const s0 = p.sample(0, emptySample())
      expect(s0.presence).toBe(1)
      expect(Math.hypot(s0.x - o.hover.x, s0.y - o.hover.y, s0.z - o.hover.z)).toBeLessThan(1e-6)
      expect(p.sample(p.duration, emptySample()).presence).toBe(0)
    }
  })

  it('an over-the-horizon arrival starts below the horizon for the stated eye height', () => {
    for (const seed of SEEDS) for (const half of SIZES) for (const eye of [2, 5, 40]) {
      const o = { ...opts(seed, half), eye }
      const start = arrivalPlan('horizon', o).sample(0, emptySample())
      const d = Math.hypot(start.x, start.z)
      const top = start.y + half
      expect(isHidden(R, eye, d, top), `seed ${seed} half ${half} eye ${eye}`).toBe(true)
      expect(clearanceOverSightline(R, eye, d, top)).toBeLessThan(0)
      expect(horizonStart(o).distance).toBeGreaterThan(hiddenBeyond(R, eye, top))
    }
  })
})

describe('planet geometry', () => {
  it('a point hidden by the formula is below the eye\'s grazing sightline in the bent world', () => {
    for (const eye of [2, 5, 40, 200]) for (const top of [10, 60, 300]) {
      const d = hiddenBeyond(R, eye, top) * 1.01
      // The sightline from the eye that grazes the sphere: tangent at angle acos(R / (R + eye)).
      const e = bendPoint(R, 0, eye, 0, { x: 0, y: 0, z: 0 })
      const p = bendPoint(R, 0, top, -d, { x: 0, y: 0, z: 0 })
      const a0 = Math.acos(R / (R + eye))
      const tangent = bendPoint(R, 0, 0, -a0 * R, { x: 0, y: 0, z: 0 })
      const dirZ = tangent.z - e.z, dirY = tangent.y - e.y
      // Height of the sightline above the point, measured perpendicular to the line.
      const cross = dirZ * (p.y - e.y) - dirY * (p.z - e.z)
      expect(cross, `eye ${eye} top ${top}`).toBeGreaterThan(0) // point is on the planet's side of the line
    }
  })

  it('bending keeps distance from the planet centre equal to R plus height', () => {
    for (const [x, y, z] of [[10, 5, -20], [400, 60, 300], [-900, 1500, 50]]) {
      const p = bendPoint(R, x, y, z, { x: 0, y: 0, z: 0 })
      expect(Math.hypot(p.x, p.y + R, p.z)).toBeCloseTo(R + y, 6)
    }
  })
})

describe('ufo facing', () => {
  it('a craft with a nose flies nose first on an over-the-horizon arrival', () => {
    // The generator builds noses on +X; motion takes yaw 0 as facing -Z. The carrier joins them.
    for (const classId of ['cigar', 'triangle'] as const) for (const seed of [3, 630]) {
      const craft = noseForward(generateCraft({ classId, seed, lod: 2 }))
      const inner = craft.object.children[0]
      const plan = arrivalPlan('horizon', { ...opts(seed, craft.scale / 2), hover: { x: 40, y: 60, z: -150, yaw: 2.5 } })
      const s = plan.sample(plan.duration * 0.3, emptySample())
      craft.object.rotation.set(0, s.yaw, 0)
      craft.object.updateMatrixWorld(true)
      const nose = new THREE.Vector3(1, 0, 0).transformDirection(inner.matrixWorld)
      const travel = new THREE.Vector3(s.vx, 0, s.vz).normalize()
      expect(nose.dot(travel), `${classId} seed ${seed}`).toBeGreaterThan(0.99)
      craft.dispose()
    }
  })

  it('an over-the-horizon arrival turns to its hover heading the short way, without a spin', () => {
    for (const seed of SEEDS) for (const yaw of [-3, -1.5, 0, 1.5, 3, 9]) {
      const plan = arrivalPlan('horizon', { ...opts(seed, 9), hover: { x: 30, y: 54, z: -150, yaw } })
      let prev = plan.sample(0, emptySample()).yaw
      let turned = 0
      for (let t = 1 / 30; t <= plan.duration; t += 1 / 30) {
        const y = plan.sample(t, emptySample()).yaw
        const step = Math.abs(wrapAngle(y - prev))
        expect(step, `seed ${seed} yaw ${yaw}`).toBeLessThan(0.2)
        turned += step
        prev = y
      }
      expect(turned).toBeLessThanOrEqual(Math.PI + 1e-6)
    }
  })
})

describe('flat worlds', () => {
  it('horizon arithmetic stays defined with no curvature', () => {
    expect(Number.isFinite(defaultPlanetRadius(2048, 0))).toBe(true)
    expect(hiddenBeyond(Infinity, 2, 60)).toBe(Infinity)
    expect(horizonDistance(Infinity, 2)).toBe(Infinity)
    expect(isHidden(Infinity, 2, 1e6, 10)).toBe(false)
    expect(clearanceOverSightline(Infinity, 2, 500, 10)).toBeGreaterThan(0)
  })
})
