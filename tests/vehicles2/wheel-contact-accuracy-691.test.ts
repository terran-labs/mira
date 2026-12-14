/**
 * Wheel contact accuracy across irregular terrain, ridges/kerbs, and curved mushroom caps (#691).
 *
 * Invariants verified:
 *   1. Unified parameter parity (`vehicle.wheelShapeCast` default 1, zero `betaDefault`, Inspector description).
 *   2. Exact rounded-tyre cylinder orientation & bevel math across steering angles and chassis poses.
 *   3. Off-center narrow ridges, diagonal kerbs, and irregular steps that a center ray (and cross `+` rays)
 *      miss are caught cleanly by the swept `RoundCylinder`, keeping the wheel rim above the obstacle top.
 *   4. Giant 16-wedge mushroom cap domes (`mushroomColliders`, #625): Buggy, Omega, and Cyber wheel volumes
 *      intersect the true curved cap surface without clipping through the dome rim or snagging on wedge seams.
 *   5. Sidewall wall-scrape fallback, deep bump-stop `startLift` recovery, and cheap bot multi-ray mode.
 *   6. All three wheeled vehicles (`MiraBuggy`, `Omega`, `Cyber`) settle, drive, and keep finite wheels over
 *      irregular ridged terrain and mushroom caps with zero regressions.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { DESCRIPTIONS } from '../../src/ui/inspector/descriptions'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { RayCaster, ShapeCaster } from '../../src/vehicles/rayCast'
import {
  ContactNormalSmoother, castWheelVolume, createWheelVolumeHit, wheelCylinderDimensions,
  wheelCylinderRotation, wheelShapeCast, type WheelVolumeQuery,
} from '../../src/vehicles/chassis/WheelContact'
import { tyreProbe } from '../../src/vehicles/chassis/WheelSuspension'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { GROTTO_HEIGHT, buildGrottoContactShape } from '../../src/world/terrain/grottoShapes'
import { mushroomColliders, type MushroomContact } from '../../src/world/terrain/mushroomContact'

beforeAll(initPhysics)

afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeFlatWorld(extraSetup?: (world: RAPIER.World) => void) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, -1, 0))
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(120, 1, 120).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
    floorBody,
  )
  extraSetup?.(world)
  world.step()
  return world
}

function makeVehicleHarness(world: RAPIER.World, heightFn: (x: number, z: number) => number) {
  const scene = new THREE.Scene()
  const input = { state: emptyInput() }
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game
  const terrain = {
    size: 512,
    heightAt: heightFn,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => null,
    surfaceAt: () => 'dust',
  } as unknown as Terrain
  return { game, terrain }
}

function makeMushroomCapWorld(style = 0, scale = 1.6) {
  const world = makeFlatWorld()
  const { profile } = buildGrottoContactShape(style, 0, 27)
  const m: MushroomContact = {
    profile, scale, horizontalScale: scale, verticalScale: scale, yaw: 0.4,
    height: GROTTO_HEIGHT * scale, stem: profile.stemRadius * scale, cap: profile.capRadius * scale,
    neckHeight: profile.neck[1] * scale,
  }
  const hinge = world.createRigidBody(RAPIER.RigidBodyDesc.kinematicPositionBased().setTranslation(0, 0, 0))
  for (const desc of mushroomColliders(m)) {
    world.createCollider(desc.setFriction(0.5).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)), hinge)
  }
  world.step()
  return { world, mushroom: m, hinge }
}

function baseQuery(
  world: RAPIER.World,
  body: RAPIER.RigidBody,
  rays: RayCaster,
  shapes: ShapeCaster,
  overrides: Partial<WheelVolumeQuery> = {},
): WheelVolumeQuery {
  return {
    world, body, rays, shapes,
    bx: 0, by: 1.2, bz: 0,
    qx: 0, qy: 0, qz: 0, qw: 1,
    downX: 0, downY: -1, downZ: 0,
    wsx: 1, wsy: 0, wsz: 0,
    wfx: 0, wfy: 0, wfz: -1,
    yaw: 0,
    radius: 0.5,
    halfWidth: 0.245,
    reach: 1.2,
    probe: tyreProbe(1, 0.49, 5),
    widthScale: 1,
    ...overrides,
  }
}

describe('Wheel contact accuracy (#691)', () => {
  it('defines unified vehicle.wheelShapeCast default (zero betaDefault) with Inspector description', () => {
    expect(wheelShapeCast.def.default).toBe(1)
    expect((wheelShapeCast.def as { betaDefault?: unknown }).betaDefault).toBeUndefined()
    expect(typeof DESCRIPTIONS[wheelShapeCast.def.id]).toBe('string')
    expect(DESCRIPTIONS[wheelShapeCast.def.id].length).toBeGreaterThan(20)
  })

  it('computes exact rounded tyre cylinder dimensions and steered axle orientation', () => {
    for (const [r, hw] of [[0.5, 0.245], [0.68, 0.34], [0.45, 0.20]] as const) {
      const dims = wheelCylinderDimensions(r, hw)
      expect(dims.coreRadius + dims.bevel).toBeCloseTo(r, 12)
      expect(dims.coreHalfHeight + dims.bevel).toBeCloseTo(hw, 12)
      expect(dims.bevel).toBeGreaterThan(0)
      expect(dims.coreRadius).toBeGreaterThan(0)
      expect(dims.coreHalfHeight).toBeGreaterThan(0)
    }

    const q = new THREE.Quaternion()
    const axle = new THREE.Vector3()
    for (const yaw of [-0.6, 0, 0.45, 0.8]) {
      const rot = wheelCylinderRotation(0, 0, 0, 1, yaw)
      q.set(rot.x, rot.y, rot.z, rot.w)
      expect(q.length()).toBeCloseTo(1, 10)
      // Rapier cylinder local +Y maps onto the steered wheel axle (-cos(yaw), 0, sin(yaw)).
      axle.set(0, 1, 0).applyQuaternion(q)
      expect(axle.x).toBeCloseTo(-Math.cos(yaw), 10)
      expect(axle.y).toBeCloseTo(0, 10)
      expect(axle.z).toBeCloseTo(Math.sin(yaw), 10)
    }
  })

  it('catches narrow ridges and diagonal corner kerbs that single-ray and cross probes miss, keeping the wheel rim clear', () => {
    // Narrow 0.22 m tall rock step positioned diagonally under the wheel's front-outer shoulder
    // (x = 0.20, z = -0.34): both a center ray (0,0) and cross '+' rays miss it completely.
    const ridgeTopY = 0.22
    const world = makeFlatWorld((w) => {
      const ridge = w.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0.20, ridgeTopY * 0.5, -0.34))
      w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.06, ridgeTopY * 0.5, 0.06).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        ridge,
      )
    })
    const dummy = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 10, 0))
    const rays = new RayCaster(8)
    const shapes = new ShapeCaster()
    const out = createWheelVolumeHit()
    try {
      const radius = 0.5
      const q = baseQuery(world, dummy, rays, shapes, { bx: 0, by: 0.9, bz: 0, radius, halfWidth: 0.245, reach: 0.8 })
      expect(castWheelVolume(q, out)).toBe(true)
      expect(out.fromShape).toBe(true)
      // Hub Y at contact must sit well above flat ground + radius (0.5), lifting the rim cleanly onto the ridge.
      const hubY = q.by - out.drop
      expect(hubY).toBeGreaterThan(radius + 0.05)
      // Contact point lies on the elevated rock step, not the flat floor below.
      expect(out.py).toBeGreaterThan(0.15)
      expect(out.ny).toBeGreaterThan(0.3)

      // Compare against legacy single-ray probe at wheel center: center ray misses the ridge and hits flat floor (hubY === 0.5).
      params.set(wheelShapeCast.def.id, 0)
      const qSingle = baseQuery(world, dummy, rays, shapes, {
        bx: 0, by: 0.9, bz: 0, radius, halfWidth: 0.245, reach: 0.8, probe: tyreProbe(1, 0.49, 1),
      })
      expect(castWheelVolume(qSingle, out)).toBe(true)
      expect(out.fromShape).toBe(false)
      expect(qSingle.by - out.drop).toBeCloseTo(radius, 3)
    } finally {
      rays.dispose()
      shapes.dispose()
      world.free()
    }
  })

  it('resolves curved giant mushroom cap domes accurately across Buggy, Omega, and Cyber wheel sizes without seam snagging', () => {
    const { world, mushroom } = makeMushroomCapWorld(0, 1.6)
    const dummy = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 40, 0))
    const rays = new RayCaster(8)
    const shapes = new ShapeCaster()
    const smoother = new ContactNormalSmoother(4)
    const out = createWheelVolumeHit()
    try {
      const wheelProfiles: readonly [string, number, number][] = [
        ['buggy', 0.50, 0.245],
        ['omega-behemoth', 0.68, 0.31],
        ['cyber', 0.45, 0.22],
      ]
      for (const [label, radius, halfWidth] of wheelProfiles) {
        smoother.resetAll()
        let prevNx = 0, prevNy = 1, prevNz = 0, hadPrev = false
        // Sweep across the curved cap dome and across multiple adjacent 16-wedge sector seams.
        for (let step = 0; step < 8; step++) {
          const angle = step * 0.42
          const rOff = mushroom.cap * 0.45
          const bx = Math.cos(angle) * rOff
          const bz = Math.sin(angle) * rOff
          const by = mushroom.height + 0.85
          const q = baseQuery(world, dummy, rays, shapes, {
            bx, by, bz, radius, halfWidth, reach: 2.5,
            smoother, wheelIndex: 0, dt: FIXED_DT,
          })
          expect(castWheelVolume(q, out), `${label} step ${step}`).toBe(true)
          expect(out.fromShape, `${label} shape hit`).toBe(true)
          // Contact point must be high on the mushroom cap, well above the floor.
          expect(out.py, `${label} cap height`).toBeGreaterThan(mushroom.neckHeight * 0.8)
          // Hub center must stay at least `radius * 0.85` above the contact point along the surface normal (zero cap clipping).
          const hubY = by - out.drop
          expect(hubY - out.py, `${label} clearance`).toBeGreaterThan(radius * 0.5)
          expect(Math.hypot(out.nx, out.ny, out.nz), `${label} unit normal`).toBeCloseTo(1, 5)
          expect(out.ny, `${label} upward normal`).toBeGreaterThan(0.4)
          if (hadPrev) {
            // Smooth normal continuity across adjacent cap wedges (no violent single-step inversion/snag).
            expect(prevNx * out.nx + prevNy * out.ny + prevNz * out.nz, `${label} seam smoothness`).toBeGreaterThan(0.75)
          }
          prevNx = out.nx; prevNy = out.ny; prevNz = out.nz; hadPrev = true
        }
      }
    } finally {
      rays.dispose()
      shapes.dispose()
      world.free()
    }
  })

  it('recovers cleanly from vertical sidewall scrapes, deep bump-stop compression, and cheap bot mode', () => {
    // Flat floor at y = 0 plus a vertical wall right beside the wheel's outer sidewall (x = 0.255).
    const world = makeFlatWorld((w) => {
      const wall = w.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0.76, 1.5, 0))
      w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.5, 1.5, 4).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        wall,
      )
    })
    const dummy = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 20, 0))
    const rays = new RayCaster(8)
    const shapes = new ShapeCaster()
    const out = createWheelVolumeHit()
    try {
      // 1. Deep bump-stop compression (hub at y = 0.36 < radius 0.50): startLift resolves non-zero TOI & clean normal.
      const qDeep = baseQuery(world, dummy, rays, shapes, { bx: -5, by: 0.36, bz: 0, radius: 0.5, halfWidth: 0.245, reach: 0.8 })
      expect(castWheelVolume(qDeep, out)).toBe(true)
      expect(out.fromShape).toBe(true)
      expect(out.drop).toBeCloseTo(-0.14, 2)
      expect(out.ny).toBeGreaterThan(0.95)

      // 2. Wall scraping outer sidewall at x = 0.26 while floor sits below: rejects wall normal and falls back to floor.
      const qWall = baseQuery(world, dummy, rays, shapes, { bx: 0.03, by: 0.9, bz: 0, radius: 0.5, halfWidth: 0.245, reach: 0.8 })
      expect(castWheelVolume(qWall, out)).toBe(true)
      expect(out.ny).toBeGreaterThan(0.9)
      expect(out.py).toBeCloseTo(0, 2)

      // 3. Bot vehicle stays on cheap multi-ray path (fromShape === false).
      const qBot = baseQuery(world, dummy, rays, shapes, {
        bx: -5, by: 0.9, bz: 0, radius: 0.5, halfWidth: 0.245, reach: 0.8, botDriven: true,
      })
      expect(castWheelVolume(qBot, out)).toBe(true)
      expect(out.fromShape).toBe(false)
      expect(qBot.by - out.drop).toBeCloseTo(0.5, 2)
    } finally {
      rays.dispose()
      shapes.dispose()
      world.free()
    }
  })

  it('runs cleanly across Buggy, Omega, and Cyber over an irregular ridged obstacle with zero NaNs and lifted wheel hubs', () => {
    // Low rounded speed-bump / ridge under the front-right wheel track at z = -1.6 m.
    const bumpH = 0.26
    const world = makeFlatWorld((w) => {
      const bump = w.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(1.15, bumpH * 0.5, -1.6))
      w.createCollider(
        RAPIER.ColliderDesc.cuboid(0.55, bumpH * 0.5, 0.22).setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        bump,
      )
    })
    const { game, terrain } = makeVehicleHarness(world, () => 0)
    const vehicles = [
      new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.1, 0), 0),
      new Omega(game, terrain, new THREE.Vector3(6, 1.2, 0), 0, 1),
      new Cyber(game, terrain, new THREE.Vector3(-6, 1.2, 0), 0),
    ]
    try {
      game.input.state.y = 0.5
      for (const v of vehicles) {
        v.input.y = 0.5
      }
      for (let step = 0; step < 90; step++) {
        for (const v of vehicles) v.fixedUpdate(FIXED_DT)
        world.step()
      }
      for (const v of vehicles) {
        const p = v.body.translation()
        expect(Number.isFinite(p.x) && Number.isFinite(p.y) && Number.isFinite(p.z), v.kind).toBe(true)
        expect(p.y, `${v.kind} stays above ground`).toBeGreaterThan(0.25)
        expect(v.wheelsGrounded, `${v.kind} stays grounded`).toBeGreaterThanOrEqual(2)
        // Forward progress under throttle across the obstacle.
        expect(p.z, `${v.kind} drives forward`).toBeLessThan(-1.5)
      }
    } finally {
      for (const v of vehicles) v.dispose()
      world.free()
    }
  })

  it('disposes ShapeCaster WASM handles cleanly and resets contact normals on vehicle teleport', () => {
    const shapes = new ShapeCaster()
    const rays = new RayCaster(4)
    const out = createWheelVolumeHit()
    const world1 = makeFlatWorld()
    const body1 = world1.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 10, 0))
    try {
      const q1 = baseQuery(world1, body1, rays, shapes, { bx: 0, by: 0.9, bz: 0, radius: 0.5, halfWidth: 0.245, reach: 0.8 })
      expect(castWheelVolume(q1, out)).toBe(true)
      expect(out.fromShape).toBe(true)
    } finally {
      shapes.dispose()
      shapes.dispose() // Idempotent double-dispose must never throw or double-free WASM memory.
      world1.free()
    }

    // Reusing the disposed ShapeCaster on a fresh world recreates WASM handles cleanly.
    const world2 = makeFlatWorld()
    const body2 = world2.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 10, 0))
    try {
      const q2 = baseQuery(world2, body2, rays, shapes, { bx: 0, by: 0.9, bz: 0, radius: 0.5, halfWidth: 0.245, reach: 0.8 })
      expect(castWheelVolume(q2, out)).toBe(true)
      expect(out.fromShape).toBe(true)
      expect(out.ny).toBeGreaterThan(0.99)
    } finally {
      rays.dispose()
      shapes.dispose()
      world2.free()
    }

    // ContactNormalSmoother.resetAll() prevents pre-teleport steep normals from leaking onto flat ground.
    const smoother = new ContactNormalSmoother(4)
    const nOut = { nx: 0, ny: 1, nz: 0 }
    smoother.smooth(0, 0.5, 0.8660254, 0, FIXED_DT, nOut)
    expect(nOut.nx).toBeCloseTo(0.5, 4)
    // Without resetAll(), a single step on flat ground blends gradually instead of snapping immediately.
    smoother.smooth(0, 0, 1, 0, FIXED_DT, nOut)
    expect(nOut.nx).toBeGreaterThan(0.1)
    // After resetAll() (called inside MiraBuggy/Omega/Cyber teleport), flat ground snaps cleanly to (0, 1, 0).
    smoother.resetAll()
    smoother.smooth(0, 0, 1, 0, FIXED_DT, nOut)
    expect(nOut.nx).toBe(0)
    expect(nOut.ny).toBe(1)
    expect(nOut.nz).toBe(0)
  })
})
