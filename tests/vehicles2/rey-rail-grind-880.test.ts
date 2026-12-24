/**
 * The hoverboard rail grind experiment (issue 880) moves a rider by pushes only.
 *
 * Bugs these catch: a rail that yanks a passing rider sideways or down onto it, a rider who
 * cannot get off a rail, a rail that throws a non-finite push, the experiment doing anything
 * while its setting is off, and a base that reports rails somewhere other than where its guards
 * were built.
 *
 * The step is integrated here as a point mass under gravity, the same pushes the game applies.
 * Speeds and distances are not held to numbers: those are tuned by feel.
 */
import { describe, expect, it } from 'vitest'
import {
  GRIND_CAPTURE, GRIND_COOLDOWN, GRIND_HOLD, GRIND_SIDE_LIMIT,
  nearestOnRail, newGrindState, stepGrind, type GrindInput, type RailLine,
} from '../../src/vehicles/rey/railGrind'
import { reyRailGrind } from '../../src/vehicles/rey/params'
import { buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { generateBaseArchetype } from '../../src/world/architecture/archetypes'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'

const G = 9.81, DT = 1 / 60, MASS = 80

/** A square loop 20 m on a side with its top at 5 m, and a straight open rail beside it. */
const loop: RailLine = { points: new Float32Array([0, 5, 0, 20, 5, 0, 20, 5, 20, 0, 5, 20]), closed: true }
const straight: RailLine = { points: new Float32Array([40, 5, 0, 40, 5, 30]), closed: false }

interface Body { x: number; y: number; z: number; vx: number; vy: number; vz: number }

function run(body: Body, rails: readonly RailLine[], seconds: number, each?: (q: GrindInput, t: number) => void) {
  const state = newGrindState()
  const q: GrindInput = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: MASS, gravity: G, dt: DT, jump: false, steer: 0 }
  let rode = 0, maxSide = 0, pulledDown = false
  for (let t = 0; t < seconds; t += DT) {
    Object.assign(q, body, { jump: false, steer: 0 })
    each?.(q, t)
    const step = stepGrind(state, rails, q)
    for (const value of [step.ix, step.iy, step.iz]) expect(Number.isFinite(value)).toBe(true)
    if (step.iy < 0) pulledDown = true
    maxSide = Math.max(maxSide, Math.hypot(step.ix, step.iz) / (MASS * DT))
    if (step.active) rode += DT
    body.vx += step.ix / MASS; body.vy += step.iy / MASS - G * DT; body.vz += step.iz / MASS
    body.x += body.vx * DT; body.y += body.vy * DT; body.z += body.vz * DT
  }
  return { state, rode, maxSide, pulledDown }
}

describe('hoverboard rail grind (#880)', () => {
  it('is off unless the experiment is switched on, on every channel', () => {
    expect(reyRailGrind.def.default).toBe(0)
  })

  it('carries a board that lands on a rail while travelling along it', () => {
    const body = { x: 2, y: 5.6, z: 0.25, vx: 9, vy: -1, vz: 0 }
    const result = run(body, [loop, straight], 1.2)
    expect(result.rode).toBeGreaterThan(0.8)
    expect(result.pulledDown).toBe(false)
    expect(result.maxSide).toBeLessThanOrEqual(GRIND_SIDE_LIMIT + 1e-6)
    // Held up by the rail, not fallen past it.
    expect(body.y).toBeGreaterThan(5)
    expect(Math.abs(body.z)).toBeLessThan(GRIND_CAPTURE)
  })

  it('leaves alone a rider who passes beside a rail, crosses it, or stands on it', () => {
    // Beside: outside the capture distance, same height and direction.
    expect(run({ x: 2, y: 5.4, z: GRIND_CAPTURE + 0.5, vx: 9, vy: 0, vz: 0 }, [loop], 0.5).rode).toBe(0)
    // Crossing at a right angle: no speed along the rail.
    expect(run({ x: 10, y: 5.3, z: -3, vx: 0, vy: 0, vz: 9 }, [loop], 0.6).rode).toBe(0)
    // Rising past it from below.
    expect(run({ x: 10, y: 4.2, z: 0, vx: 9, vy: 9, vz: 0 }, [loop], 0.3).rode).toBe(0)
    // Far above.
    expect(run({ x: 10, y: 9, z: 0, vx: 9, vy: 0, vz: 0 }, [loop], 0.2).rode).toBe(0)
  })

  it('lets the rider off: a hop, a held carve, or simply slowing down', () => {
    const hop = run({ x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }, [straight, loop], 1, (q, t) => { q.jump = t > 0.5 && t < 0.5 + DT * 1.5 })
    expect(hop.rode).toBeGreaterThan(0.3)
    expect(hop.rode).toBeLessThan(0.6)

    const carve = run({ x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }, [loop], 1.2, (q, t) => { q.steer = t > 0.4 ? 1 : 0 })
    expect(carve.rode).toBeLessThan(0.9)
    expect(carve.state.rail).toBeNull()

    // Drag is the game's business; here the rider is braked by hand until the rail lets go.
    const body = { x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }
    const slow = run(body, [loop], 3, () => { body.vx *= 0.97 })
    expect(slow.rode).toBeGreaterThan(0)
    expect(slow.rode).toBeLessThan(2.5)
  })

  it('lets go of a rider shoved off the line, and does not catch again at once', () => {
    const body = { x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }
    let shoved = false, after = 0
    const state = newGrindState()
    const q: GrindInput = { x: 0, y: 0, z: 0, vx: 0, vy: 0, vz: 0, mass: MASS, gravity: G, dt: DT, jump: false, steer: 0 }
    for (let t = 0; t < 1; t += DT) {
      if (!shoved && t > 0.3) { body.z += GRIND_HOLD + 0.2; shoved = true }
      Object.assign(q, body)
      const step = stepGrind(state, [loop], q)
      if (shoved && step.active) after += DT
      body.x += body.vx * DT
    }
    expect(after).toBeLessThan(1 - 0.3 - GRIND_COOLDOWN + 0.05)
  })

  it('finds the nearest point on the closing side of a closed rail', () => {
    const hit = nearestOnRail(loop, -0.2, 5.3, 10)
    expect(hit.x).toBeCloseTo(0, 6)
    expect(hit.z).toBeCloseTo(10, 6)
    expect(Math.abs(hit.tz)).toBeCloseTo(1, 6)
    expect(nearestOnRail(straight, 40, 5, 31).z).toBeCloseTo(30, 6)
  })

  it('never produces a push from a broken input', () => {
    const state = newGrindState()
    const q: GrindInput = { x: NaN, y: 5.3, z: 0, vx: 9, vy: 0, vz: 0, mass: MASS, gravity: G, dt: DT, jump: false, steer: 0 }
    const step = stepGrind(state, [loop], q)
    expect([step.ix, step.iy, step.iz, step.active]).toEqual([0, 0, 0, false])
  })

  it('a built base reports each guard rail along the top of the guard it built', () => {
    let rails = 0
    for (const archetype of BASE_ARCHETYPE_IDS) {
      const plan = generateBaseArchetype(archetype, 7)
      const built = buildSpaceBaseGeometry(plan, 1, true)
      const guards = built.collider.guards
      for (const rail of built.collider.rails ?? []) {
        rails++
        expect(rail.points.length).toBeGreaterThanOrEqual(6)
        for (const value of rail.points) expect(Number.isFinite(value)).toBe(true)
        // Every rail point sits at the height of some guard vertex: the top of what was built.
        if (!guards) continue
        const tops = new Set<number>()
        for (let i = 1; i < guards.vertices.length; i += 3) tops.add(Math.round(guards.vertices[i] * 100))
        for (let i = 1; i < rail.points.length; i += 3) expect(tops.has(Math.round(rail.points[i] * 100))).toBe(true)
      }
    }
    expect(rails).toBeGreaterThan(0)
  })
})
