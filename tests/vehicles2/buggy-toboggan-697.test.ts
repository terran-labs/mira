/**
 * Buggy waxed-toboggan underbody skid invariants (#697):
 *
 * Bugs these catch:
 * 1. Square 90-degree skid cuboid catching/bouncing at concave multi-angle ramp transitions.
 * 2. Protruding lower hull nose/chin/tail contacting ramps ahead of the zero-friction skid and
 *    imparting 0.6+ friction hitches and 0.25 restitution bounce.
 * 3. Skid material losing zero-friction (Multiply) or zero-bounce (Min) combine rules.
 * 4. Toboggan shaping altering chassis mass/inertia or shielding the upper side/roof grip
 *    needed for upside-down tumbling recovery.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { BUGGY_CHASSIS, MiraBuggy, buildTobogganSkidPoints } from '../../src/vehicles/MiraBuggy'
import { buggyBodyGrip, buggyRoofGrip } from '../../src/vehicles/buggyParams'
import type { Terrain } from '../../src/world/Terrain'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

interface RampSegment {
  readonly z0: number
  readonly y0: number
  readonly z1: number
  readonly y1: number
}

/**
 * Build a flat approach plus a multi-angle concave launch ramp matching Arbeta's launchRampProfile
 * (facets climbing toward -Z: 0 -> 7 -> 12 -> 20 -> 28 deg) with a static 0.9-friction trimesh
 * collider (FIX_INTERNAL_EDGES) and matching Terrain query facade.
 */
function makeMultiAngleRampWorld(segments: readonly RampSegment[], halfW = 8) {
  const world = createWorld(9.81)
  // Flat ground plane under the entire run.
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(120, 0.5, 220)
      .setTranslation(0, -0.5, -60)
      .setFriction(1)
      .setRestitution(0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )

  // Continuous multi-segment trimesh deck (two triangles per facet, winding +Y normal).
  const verts: number[] = []
  const indices: number[] = []
  for (let i = 0; i < segments.length; i++) {
    const s = segments[i]
    const base = verts.length / 3
    verts.push(-halfW, s.y0, s.z0, halfW, s.y0, s.z0, -halfW, s.y1, s.z1, halfW, s.y1, s.z1)
    indices.push(base, base + 1, base + 2, base + 1, base + 3, base + 2)
  }
  const rampBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(
    RAPIER.ColliderDesc.trimesh(
      new Float32Array(verts),
      new Uint32Array(indices),
      RAPIER.TriMeshFlags.FIX_INTERNAL_EDGES,
    )
      .setFriction(0.9)
      .setRestitution(0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    rampBody,
  )

  const heightAt = (x: number, z: number): number => {
    if (Math.abs(x) <= halfW) {
      for (const s of segments) {
        if (z <= s.z0 && z >= s.z1) {
          const t = (s.z0 - z) / Math.max(1e-6, s.z0 - s.z1)
          return s.y0 + (s.y1 - s.y0) * t
        }
      }
    }
    return 0
  }
  const terrain = {
    size: 512,
    heightAt,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => 'none' as const,
  } as unknown as Terrain
  const game = {
    world,
    scene: new THREE.Scene(),
    time: 0,
    camera: new THREE.PerspectiveCamera(),
    input: { state: emptyInput() },
  } as unknown as Game
  return { world, terrain, game }
}

/** Arbeta-style 4-segment concave launch ramp climbing along -Z from z = -10 to z = -42 (total rise 10.5 m). */
const ARBETA_LAUNCH_SEGMENTS: readonly RampSegment[] = [
  { z0: -10.0, y0: 0.0, z1: -16.72, y1: 0.84 },
  { z0: -16.72, y0: 0.84, z1: -25.04, y1: 2.625 },
  { z0: -25.04, y0: 2.625, z1: -33.68, y1: 5.88 },
  { z0: -33.68, y0: 5.88, z1: -42.0, y1: 10.5 },
]

function upYOf(b: MiraBuggy): number {
  const q = b.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

describe('Buggy waxed toboggan underbody skid (#697)', () => {
  it('enforces zero-friction Multiply and zero-bounce Min on skid while shielding lower hull chin and tail', () => {
    const pts = buildTobogganSkidPoints(BUGGY_CHASSIS.skid, BUGGY_CHASSIS.hull, BUGGY_CHASSIS.hullCut)
    const n = pts.length / 3
    expect(n).toBeGreaterThanOrEqual(16)

    // Flat central gliding sole stays at exact original skid floor y = center.y - half.y.
    const expectedFloor = BUGGY_CHASSIS.skid.center.y - BUGGY_CHASSIS.skid.half.y
    let minY = Infinity
    let maxY = -Infinity
    let maxX = 0
    for (let i = 0; i < pts.length; i += 3) {
      minY = Math.min(minY, pts[i + 1])
      maxY = Math.max(maxY, pts[i + 1])
      maxX = Math.max(maxX, Math.abs(pts[i]))
    }
    expect(minY).toBeCloseTo(expectedFloor, 5)
    // Buried central cap stays well below HULL_CUT (0.55) and inboard of upper fenders (+/-1.369)
    // while keeping vertical span >= 0.385 m (above this.hull's 0.378 m) for Rapier CCD parity.
    expect(maxY).toBeLessThan(0.40)
    expect(maxY - minY).toBeGreaterThanOrEqual(0.38)
    expect(maxX).toBeLessThan(1.34)

    // Support-function check: for every approach ramp slope (0..45 deg) and departure slope
    // (0..40 deg), the waxed toboggan contacts strictly ahead/below every lower hull vertex.
    const lowerHull: [number, number, number][] = []
    for (let i = 0; i < BUGGY_CHASSIS.hull.length; i += 3) {
      if (BUGGY_CHASSIS.hull[i + 1] < 0.25) {
        lowerHull.push([BUGGY_CHASSIS.hull[i], BUGGY_CHASSIS.hull[i + 1], BUGGY_CHASSIS.hull[i + 2]])
      }
    }
    for (const deg of [0, 10, 20, 30, 35, 45]) {
      const t = Math.tan((deg * Math.PI) / 180)
      let minTob = Infinity
      for (let i = 0; i < pts.length; i += 3) minTob = Math.min(minTob, pts[i + 1] + t * pts[i + 2])
      let minHull = Infinity
      for (const [, y, z] of lowerHull) minHull = Math.min(minHull, y + t * z)
      expect(minTob).toBeLessThan(minHull - 0.02)
    }
    for (const deg of [0, 15, 25, 35, 40]) {
      const t = Math.tan((deg * Math.PI) / 180)
      let minTob = Infinity
      for (let i = 0; i < pts.length; i += 3) minTob = Math.min(minTob, pts[i + 1] - t * pts[i + 2])
      let minHull = Infinity
      for (const [, y, z] of lowerHull) minHull = Math.min(minHull, y - t * z)
      expect(minTob).toBeLessThan(minHull - 0.02)
    }

    // Live collider material and mass invariants on MiraBuggy.
    const { world, terrain, game } = makeMultiAngleRampWorld(ARBETA_LAUNCH_SEGMENTS)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.5, 20), 0)
    buggy.isLocal = false
    try {
      expect(buggy.skid.friction()).toBe(0)
      expect(buggy.skid.frictionCombineRule()).toBe(RAPIER.CoefficientCombineRule.Multiply)
      expect(buggy.skid.restitution()).toBe(0)
      expect(buggy.skid.restitutionCombineRule()).toBe(RAPIER.CoefficientCombineRule.Min)
      expect(buggy.hull.friction()).toBeCloseTo(buggyBodyGrip.value, 5)
      expect(buggy.hull.restitutionCombineRule()).toBe(RAPIER.CoefficientCombineRule.Min)
      expect(buggy.roof.friction()).toBeCloseTo(buggyRoofGrip.value, 5)
      expect(buggy.roof.frictionCombineRule()).toBe(RAPIER.CoefficientCombineRule.Max)
      expect(buggy.body.mass()).toBeCloseTo(BUGGY_CHASSIS.mass, 3)
    } finally {
      buggy.dispose()
      world.free()
    }
  })

  it('glides over a 1.0-friction surface with near-zero drag and zero rebound bounce on belly drop', () => {
    const world = createWorld(9.81)
    try {
      const ground = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(200, 0.5, 200)
          .setTranslation(0, -0.5, 0)
          .setFriction(1.0)
          .setRestitution(0.15),
        ground,
      )
      const pts = buildTobogganSkidPoints(BUGGY_CHASSIS.skid, BUGGY_CHASSIS.hull, BUGGY_CHASSIS.hullCut)
      const sled = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 0.09, 0))
      world.createCollider(
        RAPIER.ColliderDesc.convexHull(pts)!
          .setDensity(1)
          .setFriction(0)
          .setFrictionCombineRule(RAPIER.CoefficientCombineRule.Multiply)
          .setRestitution(0)
          .setRestitutionCombineRule(RAPIER.CoefficientCombineRule.Min),
        sled,
      )

      // Waxed toboggan slide: 25 m/s across 1.0-friction ground for 1.0 s keeps > 99% speed.
      sled.setLinvel({ x: 0, y: 0, z: -25 }, true)
      for (let i = 0; i < 50; i++) world.step()
      expect(-sled.linvel().z).toBeGreaterThan(24.75)

      // Belly drop at -8 m/s onto 0.15-restitution rocky ground produces zero bounce (Min rule).
      sled.setTranslation({ x: 0, y: 0.4, z: 0 }, true)
      sled.setRotation({ x: 0, y: 0, z: 0, w: 1 }, true)
      sled.setLinvel({ x: 0, y: -8, z: 0 }, true)
      sled.setAngvel({ x: 0, y: 0, z: 0 }, true)
      let hit = false
      let maxReboundVy = 0
      for (let i = 0; i < 40; i++) {
        world.step()
        const vy = sled.linvel().y
        if (sled.translation().y < 0.15 && vy >= -0.5) hit = true
        if (hit) maxReboundVy = Math.max(maxReboundVy, vy)
      }
      expect(hit).toBe(true)
      // Zero restitution (Min rule): only tiny solver penetration recovery (< 4% of -8 m/s impact).
      expect(maxReboundVy).toBeLessThan(0.35)
    } finally {
      world.free()
    }
  })

  it('sails smoothly over an Arbeta multi-angle launch ramp at speed without hitching or bouncing off facet angles', () => {
    const { world, terrain, game } = makeMultiAngleRampWorld(ARBETA_LAUNCH_SEGMENTS)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 20), 0)
    buggy.isLocal = false
    try {
      // Settle on flat approach, then enter the 4-stage concave ramp at 34 m/s full throttle.
      for (let i = 0; i < 60; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        buggy.postPhysics(FIXED_DT)
      }
      buggy.input.y = 1
      buggy.body.setLinvel({ x: 0, y: 0, z: -34 }, true)

      let prevSpeed = 34
      let maxTickDrop = 0
      let minOnRampSpeed = Infinity
      let lipSpeed = 0
      let lipVy = 0
      let lipY = 0
      let minUp = 1
      let maxAbsX = 0
      let crossedLip = false

      for (let i = 0; i < 160; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        const v = buggy.body.linvel()
        const speed = Math.hypot(v.x, v.y, v.z)
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z)).toBe(true)
        expect(Number.isFinite(speed)).toBe(true)

        if (p.z <= -10 && p.z >= -42) {
          minOnRampSpeed = Math.min(minOnRampSpeed, speed)
          maxTickDrop = Math.max(maxTickDrop, prevSpeed - speed)
          minUp = Math.min(minUp, upYOf(buggy))
          maxAbsX = Math.max(maxAbsX, Math.abs(p.x))
        }
        if (!crossedLip && p.z < -42) {
          crossedLip = true
          lipSpeed = speed
          lipVy = v.y
          lipY = p.y
          break
        }
        prevSpeed = speed
      }

      expect(crossedLip).toBe(true)
      expect(lipY).toBeGreaterThan(10.5)
      expect(lipVy).toBeGreaterThan(8)
      // Smooth glide across all four facet transitions: high speed retention and no sharp snag impulse.
      expect(lipSpeed).toBeGreaterThan(24)
      expect(minOnRampSpeed).toBeGreaterThan(23)
      expect(maxTickDrop).toBeLessThan(3.5)
      expect(minUp).toBeGreaterThan(0.65)
      expect(maxAbsX).toBeLessThan(1.5)
    } finally {
      buggy.dispose()
      world.free()
    }
  })

  it('glides smoothly when bottoming the skid bow directly into a steep concave ramp crease', () => {
    const { world, terrain, game } = makeMultiAngleRampWorld(ARBETA_LAUNCH_SEGMENTS)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.0, -7.5), 0)
    buggy.isLocal = false
    try {
      // Force heavy nose compression directly into the concave ramp entry and first facet breaks.
      buggy.input.y = 1
      buggy.body.setLinvel({ x: 0, y: -3.0, z: -32 }, true)

      let crossedLip = false
      let minUp = 1
      let lipSpeed = 0
      let maxTickDrop = 0
      let prevSpeed = Math.hypot(32, 3)

      for (let i = 0; i < 120; i++) {
        buggy.fixedUpdate(FIXED_DT)
        world.step()
        buggy.postPhysics(FIXED_DT)
        const p = buggy.body.translation()
        const v = buggy.body.linvel()
        const speed = Math.hypot(v.x, v.y, v.z)
        if (p.z <= -10 && p.z >= -42) {
          maxTickDrop = Math.max(maxTickDrop, prevSpeed - speed)
          minUp = Math.min(minUp, upYOf(buggy))
        }
        if (!crossedLip && p.z < -42) {
          crossedLip = true
          lipSpeed = speed
          break
        }
        prevSpeed = speed
      }

      expect(crossedLip).toBe(true)
      expect(lipSpeed).toBeGreaterThan(20)
      expect(maxTickDrop).toBeLessThan(4.5)
      expect(minUp).toBeGreaterThan(0.6)
    } finally {
      buggy.dispose()
      world.free()
    }
  })
})
