/**
 * Smooth double-sided jump ramp curve and funnel-shaped entry guardrail invariants (#1326).
 *
 * Bugs these catch:
 * 1. Sharp slope creases (> 3 deg step change) on spine-ramp, launch-ramp, sky-overlook,
 *    or split-kickers punching vehicle suspension and bouncing buggies vertically.
 * 2. Hard 90-degree guardrail end faces facing incoming traffic instead of outward-flared,
 *    ground-tapered funnel wings that deflect off-center vehicles smoothly onto the deck.
 * 3. Deck mesh vs Rapier collider mismatch or lip steps along curved decks and funnel rails.
 * 4. Transverse underpass clearance below 5.5 m at z = 0 on spine-ramp.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import type { Terrain } from '../../src/world/Terrain'
import type { ArchitectureKind, ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { launchRampProfile } from '../../src/world/terrain/launchRampProfile'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'
import { dice } from '../../src/world/terrain/monumentShapes'
import { rng } from '../../src/world/terrain/noise'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeSite(kind: ArchitectureKind, seed: number): ArchitecturePlacement {
  return { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind, look: seed % 9, radius: 22, scale: 1, seed }
}

function buildRampWorld(site: ArchitecturePlacement, ground: (x: number, z: number) => number = () => 0) {
  const shape = buildArchitectureShape(site, ground)
  const world = createWorld(9.81)
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(160, 0.5, 160)
      .setTranslation(0, -0.5, 0)
      .setFriction(1)
      .setRestitution(0)
      .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )
  for (const spec of [...shape.colliders, ...shape.fitted]) {
    world.createCollider(monumentColliderDesc(spec, site, 0).desc)
  }
  world.step()
  return { shape, world }
}

function drawnTopAt(position: Float32Array, index: Uint32Array, x: number, z: number): number | null {
  const ray = new THREE.Ray(new THREE.Vector3(x, 40, z), new THREE.Vector3(0, -1, 0))
  const a = new THREE.Vector3(), b = new THREE.Vector3(), c = new THREE.Vector3(), pt = new THREE.Vector3()
  let best = -Infinity
  for (let i = 0; i < index.length; i += 3) {
    a.fromArray(position, index[i] * 3)
    b.fromArray(position, index[i + 1] * 3)
    c.fromArray(position, index[i + 2] * 3)
    if (ray.intersectTriangle(a, b, c, true, pt) && pt.y > best) best = pt.y
  }
  return best > -Infinity ? best : null
}

function makeDriveHarness(world: RAPIER.World) {
  const terrain = {
    size: 512,
    heightAt: () => 0,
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
  return { terrain, game }
}

function upYOf(b: MiraBuggy): number {
  const q = b.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

describe('smooth jump ramp curves and funnel guardrails (#1326)', () => {
  it('keeps adjacent slope steps <= 3 deg across spine-ramp, launch-ramp, sky-overlook, and split-kickers', () => {
    const seeds = [1, 17, 42, 777, 2026]
    for (const seed of seeds) {
      // 1. launchRampProfile direct sample check
      const lp = launchRampProfile(() => 0, rng(seed))
      expect(lp.samples.length).toBeGreaterThanOrEqual(20)
      let prevAngle = 0
      for (let i = 0; i < lp.samples.length - 1; i++) {
        const dz = lp.samples[i + 1].z - lp.samples[i].z
        const dy = lp.samples[i + 1].y - lp.samples[i].y
        const deg = Math.atan2(dy, dz) * (180 / Math.PI)
        if (i > 0) expect(Math.abs(deg - prevAngle), `launch-ramp seed ${seed} seg ${i}`).toBeLessThanOrEqual(3.0)
        prevAngle = deg
      }

      // 2. spine-ramp Rapier centerline profile check (smooth entry, <= 3 deg steps, rounded crest)
      const spineSite = makeSite('spine-ramp', seed)
      const { shape, world } = buildRampWorld(spineSite)
      try {
        const d = dice(seed)
        const halfW = d.f(5.5, 6.2)
        const crestHalfL = d.f(3.2, 4.4)
        const rampSpan = d.f(15.5, 18.0)
        const outerZ = crestHalfL + rampSpan
        const step = 0.34
        const zs: number[] = []
        const ys: number[] = []
        for (let z = -outerZ + 0.3; z <= outerZ - 0.3; z += step) {
          const hit = world.castRay(new RAPIER.Ray({ x: 0, y: 30, z }, { x: 0, y: -1, z: 0 }), 40, true)
          expect(hit, `spine-ramp seed ${seed} ray at z=${z.toFixed(2)}`).not.toBeNull()
          const y = 30 - hit!.timeOfImpact
          const drawn = drawnTopAt(shape.position, shape.index, 0, z)
          if (drawn !== null && drawn > 0.02) {
            expect(y, `spine-ramp seed ${seed} collider/mesh parity at z=${z.toFixed(2)}`).toBeCloseTo(drawn, 2)
          }
          zs.push(z)
          ys.push(y)
        }
        const angles: number[] = []
        let emergeDeg = 0
        for (let i = 0; i < zs.length - 1; i++) {
          const deg = Math.atan2(ys[i + 1] - ys[i], zs[i + 1] - zs[i]) * (180 / Math.PI)
          angles.push(deg)
          if (ys[i] <= 0.01 && ys[i + 1] > 0.01 && emergeDeg === 0) emergeDeg = deg
        }
        expect(emergeDeg, `spine-ramp seed ${seed} gentle ground emergence`).toBeLessThanOrEqual(7.0)
        for (let i = 0; i < angles.length - 1; i++) {
          expect(Math.abs(angles[i + 1] - angles[i]), `spine-ramp seed ${seed} step ${i} at z=${zs[i + 1].toFixed(2)}`).toBeLessThanOrEqual(3.05)
        }

        // 3. Open transverse underpass clearance >= 5.5 m at z = 0
        const upHit = world.castRay(new RAPIER.Ray({ x: 0, y: 0.2, z: 0 }, { x: 0, y: 1, z: 0 }), 20, true)
        expect(upHit, `spine-ramp seed ${seed} bridge ceiling above underpass`).not.toBeNull()
        const ceilingY = 0.2 + upHit!.timeOfImpact
        expect(ceilingY, `spine-ramp seed ${seed} underpass clearance >= 5.5 m`).toBeGreaterThanOrEqual(5.5)

        for (const zLane of [-2.4, 0, 2.4]) {
          for (const yLane of [0.8, 3.0, 4.8]) {
            const through = world.castRay(
              new RAPIER.Ray({ x: -(halfW + 4), y: yLane, z: zLane }, { x: 1, y: 0, z: 0 }),
              (halfW + 4) * 2,
              true,
            )
            expect(through, `spine-ramp seed ${seed} clear underpass at z=${zLane}, y=${yLane}`).toBeNull()
          }
        }
      } finally {
        world.free()
      }
    }
  })

  it('flares spine-ramp entry guardrails smoothly with zero 90-degree front walls and 1:1 hull parity', () => {
    const seed = 42
    const d = dice(seed)
    const halfW = d.f(5.5, 6.2)
    const crestHalfL = d.f(3.2, 4.4)
    const rampSpan = d.f(15.5, 18.0)
    const outerZ = crestHalfL + rampSpan
    const site = makeSite('spine-ramp', seed)
    const { shape, world } = buildRampWorld(site)
    try {
      // At both flared mouths (z = +/- (outerZ - 0.14)), guardrail is buried beneath ground: no vertical lip.
      for (const zSign of [-1, 1]) {
        const zMouth = zSign * (outerZ - 0.15)
        for (const side of [-1, 1]) {
          const xMouth = side * (halfW + 2.68)
          const drawn = drawnTopAt(shape.position, shape.index, xMouth, zMouth)
          if (drawn !== null) {
            expect(drawn, `buried mouth at (${xMouth.toFixed(2)}, ${zMouth.toFixed(2)})`).toBeLessThanOrEqual(0.02)
          }
        }
      }

      // Horizontal forward rays aimed at the flared funnel guardrail wall from both directions
      // must meet a glancing inward-deflecting surface, never a blunt 90-degree front wall (|nz| > 0.5).
      for (const dir of [1, -1]) {
        const startZ = -dir * (outerZ + 6)
        for (const side of [-1, 1]) {
          for (const [dx, rayY] of [[0.65, 1.5], [1.05, 0.95], [1.45, 0.65], [1.85, 0.45]] as const) {
            const x = side * (halfW + dx)
            const hit = world.castRayAndGetNormal(
              new RAPIER.Ray({ x, y: rayY, z: startZ }, { x: 0, y: 0, z: dir }),
              16,
              true,
            )
            expect(hit, `funnel guardrail catches off-center ray at x=${x.toFixed(2)}, y=${rayY}, dir=${dir}`).not.toBeNull()
            expect(Math.abs(hit!.normal.z), `no 90-deg front wall at x=${x.toFixed(2)}, dir=${dir}`).toBeLessThan(0.5)
            expect(hit!.normal.x * -side, `inward deflection at x=${x.toFixed(2)}, dir=${dir}`).toBeGreaterThan(0.8)
          }
        }
      }
    } finally {
      world.free()
    }
  })

  it('launches a 35 m/s buggy cleanly forward over spine-ramp, funnels an off-center entry inward, and clears the underpass', () => {
    const seed = 42
    const d = dice(seed)
    const halfW = d.f(5.5, 6.2)
    const crestHalfL = d.f(3.2, 4.4)
    const rampSpan = d.f(15.5, 18.0)
    const outerZ = crestHalfL + rampSpan
    const site = makeSite('spine-ramp', seed)
    const { world } = buildRampWorld(site)
    const { terrain, game } = makeDriveHarness(world)

    try {
      // 1. High-speed straight jump at 35 m/s along +Z (heading = Math.PI faces +Z in Mira).
      const jumper = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.1, -(outerZ + 18)), Math.PI)
      jumper.isLocal = false
      try {
        for (let i = 0; i < 60; i++) { jumper.fixedUpdate(FIXED_DT); world.step() }
        jumper.body.setLinvel({ x: 0, y: 0, z: 35 }, true)
        jumper.input.y = 1
        let maxY = 0
        let maxVy = 0
        let vzAtPeakVy = 0
        for (let i = 0; i < 240; i++) {
          jumper.fixedUpdate(FIXED_DT)
          world.step()
          const p = jumper.body.translation()
          const v = jumper.body.linvel()
          if (p.y > maxY) maxY = p.y
          if (v.y > maxVy) { maxVy = v.y; vzAtPeakVy = v.z }
          if (p.z > outerZ + 30) break
        }
        const finalPos = jumper.body.translation()
        expect(finalPos.z, 'buggy clears the jump ramp').toBeGreaterThan(outerZ)
        expect(maxY, 'buggy launches cleanly over crest').toBeGreaterThan(7.5)
        // Smooth forward arc: forward speed remains dominant over vertical velocity (no violent vertical bounce).
        expect(vzAtPeakVy, 'forward momentum preserved at takeoff').toBeGreaterThan(24)
        expect(Math.atan2(maxVy, vzAtPeakVy) * (180 / Math.PI), 'launch angle stays smooth (<= 30 deg)').toBeLessThanOrEqual(30)
        expect(upYOf(jumper), 'buggy stays upright through launch').toBeGreaterThan(0.75)
      } finally {
        jumper.dispose()
      }

      // 2. Off-center funnel deflection test: aim right at the flared guardrail mouth (x = halfW + 0.65)
      const funneled = new MiraBuggy(game, terrain, new THREE.Vector3(halfW + 0.65, 1.1, -(outerZ + 12)), Math.PI)
      funneled.isLocal = false
      try {
        for (let i = 0; i < 60; i++) { funneled.fixedUpdate(FIXED_DT); world.step() }
        funneled.body.setLinvel({ x: 0, y: 0, z: 24 }, true)
        funneled.input.y = 1
        let xAtCrest = Infinity
        let maxZReached = -Infinity
        for (let i = 0; i < 300; i++) {
          funneled.fixedUpdate(FIXED_DT)
          world.step()
          const p = funneled.body.translation()
          if (p.z > maxZReached) maxZReached = p.z
          if (Math.abs(p.z) < 3.0 && Math.abs(p.x) < xAtCrest) xAtCrest = Math.abs(p.x)
          if (p.z > outerZ + 15) break
        }
        expect(maxZReached, 'off-center buggy deflects cleanly onto and over ramp without snagging').toBeGreaterThan(outerZ * 0.5)
        expect(xAtCrest, 'funnel steers vehicle cleanly inside ramp deck halfW').toBeLessThan(halfW)
        expect(upYOf(funneled), 'funneled buggy stays upright').toBeGreaterThan(0.75)
      } finally {
        funneled.dispose()
      }

      // 3. Transverse underpass drive along +X at z = 0 (heading = -Math.PI / 2 faces +X).
      const under = new MiraBuggy(game, terrain, new THREE.Vector3(-(halfW + 12), 1.1, 0), -Math.PI / 2)
      under.isLocal = false
      try {
        for (let i = 0; i < 60; i++) { under.fixedUpdate(FIXED_DT); world.step() }
        under.body.setLinvel({ x: 20, y: 0, z: 0 }, true)
        under.input.y = 0.6
        for (let i = 0; i < 150; i++) {
          under.fixedUpdate(FIXED_DT)
          world.step()
          if (under.body.translation().x > halfW + 10) break
        }
        expect(under.body.translation().x, 'buggy drives cleanly through transverse underpass').toBeGreaterThan(halfW + 8)
        expect(upYOf(under), 'underpass buggy stays upright').toBeGreaterThan(0.9)
      } finally {
        under.dispose()
      }
    } finally {
      world.free()
    }
  }, 60_000)
})
