/**
 * The hoverboard rail grind (issue 880) moves a rider by pushes only.
 *
 * Bugs these catch: a rail that yanks a passing rider sideways or down onto it, a rider who
 * cannot get off a rail, a rider dropped off by a light touch of the steering (the rail is
 * balanced on since issue 1753, not left by steering), a rail that throws a non-finite push, the board grinding
 * while its setting is off, and a base that reports rails somewhere other than where its guards
 * were built.
 *
 * The step is integrated here as a point mass under gravity, the same pushes the game applies.
 * Speeds and distances are not held to numbers: those are tuned by feel.
 */
import { beforeAll, describe, expect, it, vi } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { defaultForChannel, params } from '../../shared/params'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Rey } from '../../src/vehicles/rey/Rey'
import { REY_BOARD_Y } from '../../src/vehicles/rey/boardContact'
import { harness } from './harness'
import {
  GRIND_CAPTURE, GRIND_COOLDOWN, GRIND_HOLD, GRIND_SIDE_LIMIT,
  nearestOnRail, newGrindState, stepGrind, type GrindInput, type RailLine,
} from '../../src/vehicles/rey/railGrind'
import { reyRailGrind } from '../../src/vehicles/rey/params'
import { attachSpaceBaseCollider, buildSpaceBaseGeometry } from '../../src/world/architecture/meshBuilder'
import { generateBaseArchetype } from '../../src/world/architecture/archetypes'
import { BASE_ARCHETYPE_IDS } from '../../src/world/architecture/grammar'
import { SpaceBaseSystem } from '../../src/world/architecture/SpaceBaseSystem'
import { generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'

beforeAll(initPhysics)

const G = 9.81, DT = FIXED_DT, MASS = 80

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
  it('enables the same ride on beta and production', () => {
    expect(defaultForChannel(reyRailGrind.def, 'beta')).toBe(1)
    expect(defaultForChannel(reyRailGrind.def, 'production')).toBe(1)
  })

  it('leaves ordinary falls on foot alone and honours the grind setting', () => {
    const h = harness()
    const query = h.terrain.railsNear = vi.fn(() => [straight])
    const rey = new Rey(h.game, h.terrain, new Vector3(40, 5.5 - REY_BOARD_Y, 20))
    try {
      rey.body.setLinvel({ x: 0, y: -1, z: -9 }, true)
      h.step(rey)
      params.set(reyRailGrind.def.id, 0)
      h.game.input.state.special = true
      h.step(rey)
      expect(query).not.toHaveBeenCalled()
      params.set(reyRailGrind.def.id, 1)
      h.step(rey)
      expect(rey.railGrinding).toBe(true)
      params.set(reyRailGrind.def.id, 0)
      h.step(rey)
      expect(rey.railContact).toBeUndefined()
    } finally {
      params.set(reyRailGrind.def.id, reyRailGrind.def.default)
      rey.dispose()
      h.world.free()
    }
  })

  it.each(['left', 'right', 'edge', 'hop'] as const)('answers %s on the rail without moving the body by hand', action => {
    const h = harness()
    // Long enough that the rail does not run out under a rider held on it.
    const long: RailLine = { points: new Float32Array([40, 5, -200, 40, 5, 30]), closed: false }
    h.terrain.railsNear = () => [long]
    const rey = new Rey(h.game, h.terrain, new Vector3(40, 5.4 - REY_BOARD_Y, 24))
    try {
      const input = h.game.input.state
      input.special = true
      rey.body.setLinvel({ x: 0, y: -1, z: -9 }, true)
      const writes = [vi.spyOn(rey.body, 'setTranslation'), vi.spyOn(rey.body, 'setRotation'),
        vi.spyOn(rey.body, 'setLinvel'), vi.spyOn(rey, 'teleport')]
      h.step(rey, 5)
      expect(rey.railGrinding).toBe(true)
      if (action === 'hop') {
        // An ollie leaves on the first tick.
        input.brakes = true
        h.step(rey)
        expect(rey.railGrinding).toBe(false)
        expect(rey.body.linvel().y).toBeGreaterThan(0)
      } else if (action === 'edge') {
        // The edge key turns the board across the rail. He stays on it.
        input.w = 1
        h.step(rey, 30)
        expect(rey.railGrinding).toBe(true)
        expect(rey.railStance).toBe('slide')
      } else {
        // A touch of steering leans him and leaves him on the rail.
        const side = action === 'left' ? -1 : 1
        input.x = side * 0.4
        h.step(rey)
        expect(rey.railGrinding).toBe(true)
        // Held hard, the lean runs away and he steps off to that side.
        input.x = side
        let leaned = 0
        for (let i = 0; i < 3 / DT && rey.railGrinding; i++) {
          leaned = rey.railBalance
          h.step(rey)
        }
        expect(leaned * side).toBeGreaterThan(0.5)
        expect(rey.railGrinding).toBe(false)
        // He travels along -Z, so his right is +X.
        expect(rey.body.linvel().x * side).toBeGreaterThan(0)
      }
      for (const write of writes) expect(write).not.toHaveBeenCalled()
      if (action !== 'edge') {
        input.brakes = false
        input.x = input.w = 0
        h.step(rey, Math.ceil(GRIND_COOLDOWN / DT) + 2)
        expect(rey.railGrinding).toBe(false)
      }
    } finally { rey.dispose(); h.world.free() }
  })

  it('carries a real board through successive raised deck joints in either direction', () => {
    const built = buildSpaceBaseGeometry({
      ...generateBaseArchetype('mire-spire-atrium', 7),
      primitives: [{ kind: 'deck', x: 0, y: 6, z: 0, radius: 24, innerRadius: 14,
        thickness: 1, sides: 28, guardRails: true }],
    })
    const rails = built.collider.rails!
    const ring = rails.find(r => r.closed && Math.hypot(r.points[0], r.points[2]) > 20)!
    const p = ring.points
    for (const direction of [-1, 1]) {
      const h = harness()
      attachSpaceBaseCollider(h.world, built)
      h.terrain.railsNear = () => rails
      const start = new Vector3((p[0] + p[3]) / 2, p[1] + 0.5 - REY_BOARD_Y, (p[2] + p[5]) / 2)
      const vel = new Vector3(p[3] - p[0], 0, p[5] - p[2]).normalize().multiplyScalar(direction * 11)
      const rey = new Rey(h.game, h.terrain, start, Math.atan2(-vel.x, -vel.z))
      try {
        h.game.input.state.special = true
        rey.body.setLinvel(vel, true)
        for (let i = 0; i < 2 / DT; i++) {
          h.step(rey)
          expect(rey.railGrinding).toBe(true)
        }
        const end = rey.body.translation()
        expect(Math.hypot(end.x - start.x, end.z - start.z)).toBeGreaterThan(2 * Math.hypot(p[3] - p[0], p[5] - p[2]))
        expect(end.y + REY_BOARD_Y).toBeGreaterThan(p[1])
      } finally { rey.dispose(); h.world.free() }
    }
  })

  it('stops supporting the board past either open end and rejects nearly perpendicular crossings', () => {
    for (const direction of [-1, 1]) {
      const state = newGrindState()
      const q = { x: 40, y: 5.3, z: direction > 0 ? 29.9 : 0.1,
        vx: 0, vy: 0, vz: direction * 9, mass: MASS, gravity: G, dt: DT, jump: false, steer: 0 }
      expect(stepGrind(state, [straight], q).active).toBe(true)
      q.z += q.vz * DT
      expect(stepGrind(state, [straight], q)).toMatchObject({ active: false, ix: 0, iy: 0, iz: 0 })
      expect(stepGrind(newGrindState(), [straight], q).active).toBe(false)
      expect(stepGrind(newGrindState(), [straight], { ...q, z: 12, vx: 8, vz: direction }).active).toBe(false)
    }
  })

  const approach: GrindInput = { x: 41, y: 5.4, z: 18, vx: -8, vy: -1, vz: -5,
    mass: MASS, gravity: G, dt: DT, jump: false, steer: 0, airborne: true }

  it('centres an oblique landing and turns its momentum along the rail over several steps', () => {
    const first = stepGrind(newGrindState(), [straight], approach)
    expect(first.active).toBe(true)
    expect(Math.abs(first.balance)).toBeLessThanOrEqual(.15)
    const body = { ...approach }
    const ride = run(body, [straight], .7)
    expect(ride.state.rail).toBe(straight)
    expect(ride.maxSide).toBeLessThanOrEqual(GRIND_SIDE_LIMIT + 1e-6)
    expect(Math.abs(body.vx)).toBeLessThan(Math.abs(body.vz))
    expect(body.vz).toBeLessThan(approach.vz)
    expect(Math.abs(body.x - 40)).toBeLessThan(.2)
  })

  it('supports a slow hop still rising from just below the lip', () => {
    const body = { ...approach, x: 40.3, y: 4.85, vx: 0, vy: 2, vz: -1.5 }
    expect(run(body, [straight], .6).state.rail).toBe(straight)
    expect(body.vz).toBeLessThan(-1.5)
  })

  it('pulls in an airborne near miss and respects steering away, the ground and the reach limit', () => {
    const pull = (extra: Partial<GrindInput>) => stepGrind(newGrindState(), [straight],
      { ...approach, x: 41.4, vx: -.5, ...extra }).ix
    const passive = pull({})
    expect(passive).toBeLessThan(0)
    expect(pull({ steer: 1 })).toBe(0)
    expect(pull({ vx: 3 })).toBe(0)
    expect(pull({ airborne: false, tuck: true })).toBe(0)
    expect(pull({ tuck: true })).toBeLessThan(passive)
    expect(pull({ x: 42, vx: -14 })).toBe(0)
    expect(pull({ x: 42, vx: -14, tuck: true })).toBeLessThan(0)
    expect(pull({ x: 43, tuck: true })).toBe(0)
  })

  it('blocks only the rail just left and can immediately catch a neighbour', () => {
    const other: RailLine = { points: new Float32Array([42, 5, 0, 42, 5, 30]), closed: false }
    const state = newGrindState()
    stepGrind(state, [straight], approach)
    expect(stepGrind(state, [straight], { ...approach, jump: true }).hopped).toBe(true)
    expect(stepGrind(state, [straight], approach)).toMatchObject({ active: false, ix: 0 })
    expect(stepGrind(state, [straight, other], { ...approach, vx: 8 }).active).toBe(true)
    expect(state.rail).toBe(other)
    expect(stepGrind(state, [straight, other], approach).active).toBe(true)
  })

  it('deploys on a running jump from the ground and leaves the board under the rider', () => {
    const h = harness()
    const rail: RailLine = { points: new Float32Array([.6, 1.2, -50, .6, 1.2, 20]), closed: false }
    h.terrain.railsNear = () => [rail]
    const rey = new Rey(h.game, h.terrain, new Vector3(0, 1, 10))
    try {
      const input = h.game.input.state
      input.y = 1
      h.step(rey, 30)
      expect(rey.isHoverboarding).toBe(false)
      const move = vi.spyOn(rey.body, 'setTranslation')
      input.brakes = true
      h.step(rey)
      input.brakes = false
      for (let i = 0; i < 2 / DT && !rey.railGrinding; i++) h.step(rey)
      expect(input.special).toBe(true)
      h.step(rey, 10)
      expect(rey.isHoverboarding && rey.railGrinding).toBe(true)
      expect(rey.railLocks).toBe(1)
      expect(move).not.toHaveBeenCalled()
    } finally { rey.dispose(); h.world.free() }
  })

  it('unhooks a grapple exactly once when the rail takes over', () => {
    const h = harness()
    h.terrain.railsNear = () => [straight]
    const rey = new Rey(h.game, h.terrain, new Vector3(41, 5.4 - REY_BOARD_Y, 18))
    try {
      const release = vi.fn()
      rey.body.setLinvel({ x: -8, y: -1, z: -5 }, true)
      rey.traversal.hook(rey.body.translation(), new Vector3(40, 10, 0), 0, 1, 100, release)
      h.step(rey, 5)
      expect(release).toHaveBeenCalledOnce()
      expect(rey.traversal.attached).toBe(false)
      expect(rey.isHoverboarding && rey.railGrinding).toBe(true)
      expect(rey.railLocks).toBe(1)
    } finally { rey.dispose(); h.world.free() }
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

  it('lets the rider off: a hop, a lean held too far, or braking to a crawl', () => {
    const hop = run({ x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }, [straight, loop], 1, (q, t) => { q.jump = t > 0.5 && t < 0.5 + DT * 1.5 })
    expect(hop.rode).toBeGreaterThan(0.3)
    expect(hop.rode).toBeLessThan(0.6)

    // A short nudge is balance, not an exit. A full lean held tips him off.
    const nudge = run({ x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }, [straight, loop], 0.8, (q, t) => { q.steer = t > 0.4 && t < 0.5 ? 0.5 : 0 })
    expect(nudge.state.rail).not.toBeNull()
    const lean = run({ x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }, [loop], 1.8, (q, t) => { q.steer = t > 0.4 ? 1 : 0 })
    expect(lean.rode).toBeGreaterThan(0.4)
    expect(lean.rode).toBeLessThan(1.7)
    expect(lean.state.rail).toBeNull()

    // Drag is the game's business; here the rider brakes and is slowed by hand until the rail lets go.
    const body = { x: 2, y: 5.4, z: 0, vx: 9, vy: 0, vz: 0 }
    const slow = run(body, [loop], 3, q => { q.brake = true; body.vx *= 0.97 })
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

  it('keeps the visible ring on the curved surface and removes its guides with the placed base', () => {
    const h = harness(), scene = new Scene()
    const sampler = new HeightSampler(generateTerrain(1, { ...currentTerrainSettings(), spaceBases: 0 }))
    const bases = new SpaceBaseSystem(scene, h.world, sampler, undefined, false, true)
    const plan = generateBaseArchetype('mire-spire-atrium', 7)
    const { archetype, seed, footprintRadius } = plan
    const x = 20, z = 30
    try {
      bases.setPlayerBases([{ x, z, y: sampler.heightAt(x, z), yaw: Math.PI / 2, look: 1,
        plan, archetype, seed, footprintRadius, plinthRadius: footprintRadius }])
      // As for the arrival road, a single rigid pivot draws the rail above the rider.
      const ring = scene.getObjectByName('player-base-0')!
      expect(ring.userData.rigidCurveRoot).not.toBe(true)
      expect(bases.railsNear(x, z, footprintRadius).length).toBeGreaterThan(0)
      bases.setPlayerBases([])
      expect(bases.railsNear(x, z, footprintRadius)).toHaveLength(0)
    } finally { bases.dispose(); h.world.free() }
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
        expect(guards).toBeDefined()
        if (!guards) continue
        const tops = new Set<number>()
        for (let i = 1; i < guards.vertices.length; i += 3) tops.add(Math.round(guards.vertices[i] * 100))
        for (let i = 1; i < rail.points.length; i += 3) expect(tops.has(Math.round(rail.points[i] * 100))).toBe(true)
      }
    }
    expect(rails).toBeGreaterThan(0)
  })
})
