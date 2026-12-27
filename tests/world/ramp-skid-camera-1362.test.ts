/**
 * Blocking invariants for #1362: high-speed ramp gliding without Rapier CCD motion-clamping
 * stutter or ChaseCamera rockAhead pull-in collapse across Buggy, Omega, Cyber, and Hovercraft.
 *
 * Bugs these catch:
 * 1. Rapier CCD `maxCcdSubsteps = 1` truncating vehicle displacement to a tiny TOI slice when a
 *    fast vehicle's skid plate grazes a curved `#1326` trimesh ramp (causing slow-motion grinding
 *    stutters that look and feel like frame-rate drops).
 * 2. `ChaseCamera.rockAhead()` projecting `rockPivot` horizontally into a rising ramp deck and
 *    collapsing `arm` from 1.0 down to ~0.07 (~1.0 m camera distance) during approach and ascent.
 * 3. Regressing `#713` vertical wall / cave anticipation while fixing drivable ramp approaches.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { ChaseCamera, camRockHold } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, RAPIER, createWorld, groups, initPhysics } from '../../src/core/physics'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { Terrain } from '../../src/world/Terrain'
import type { ArchitectureKind, ArchitecturePlacement } from '../../src/world/terrain/architectureLayout'
import { buildArchitectureShape } from '../../src/world/terrain/architectureShapes'
import { monumentColliderDesc } from '../../src/world/terrain/MonumentSystem'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeRampWorld(kind: ArchitectureKind, seed = 42) {
  const site: ArchitecturePlacement = { x: 0, y: 0, z: 0, dirX: 0, dirZ: 1, kind, look: seed % 9, radius: 22, scale: 1, seed }
  const shape = buildArchitectureShape(site, () => 0)
  const world = createWorld(9.81)
  const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
  world.createCollider(
    RAPIER.ColliderDesc.cuboid(240, 0.5, 240)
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

  const terrain = {
    size: 512,
    heightAt: () => 0,
    normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
    liquidHeightAt: () => -Infinity,
    liquidKindAt: () => null,
  } as unknown as Terrain

  const camera = new THREE.PerspectiveCamera(80, 1440 / 900, 0.5, 2000)
  const game = {
    world,
    scene: new THREE.Scene(),
    time: 0,
    camera,
    input: { state: emptyInput(), suspended: false, typing: false, onClear: () => () => {} },
    canvas: { addEventListener() {}, removeEventListener() {} },
  } as unknown as Game

  return { site, shape, world, terrain, game, camera }
}

type TestKind = 'buggy' | 'omega' | 'cyber' | 'hovercraft'

function spawnVehicle(kind: TestKind, game: Game, terrain: Terrain, pos: THREE.Vector3, heading: number): Vehicle {
  if (kind === 'omega') return new Omega(game, terrain, pos, heading)
  if (kind === 'cyber') return new Cyber(game, terrain, pos, heading)
  if (kind === 'hovercraft') return new Hovercraft(game, terrain, pos, heading)
  return new MiraBuggy(game, terrain, pos, heading)
}

function upYOf(v: Vehicle): number {
  const q = v.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

function driveRamp(opts: {
  ramp: ArchitectureKind
  vehicle: TestKind
  speed0: number
  dirSign: 1 | -1
  startX?: number
  seed?: number
  withCamera?: boolean
}) {
  const { ramp, vehicle: kind, speed0, dirSign, startX = 0, seed = 42, withCamera = false } = opts
  const { world, terrain, game } = makeRampWorld(ramp, seed)
  // Vehicle nose is -Z, so driving along +Z uses heading PI and along -Z uses heading 0.
  const heading = dirSign > 0 ? Math.PI : 0
  const startZ = -44 * dirSign
  const startY = kind === 'hovercraft' ? 1.8 : 1.25
  const v = spawnVehicle(kind, game, terrain, new THREE.Vector3(startX, startY, startZ), heading)
  v.isLocal = true
  const chase = withCamera ? new ChaseCamera(game, terrain) : null
  if (chase) {
    params.set(camRockHold.def.id, 1)
    chase.setVehicle(v as never)
  }

  try {
    for (let i = 0; i < 55; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
      chase?.update(FIXED_DT)
    }

    game.input.state.y = 1
    v.input.y = 1
    v.body.setLinvel({ x: 0, y: 0, z: speed0 * dirSign }, true)
    for (let i = 0; i < 8; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
      chase?.update(FIXED_DT)
    }

    let stalledSteps = 0
    let frozenSteps = 0
    let minDispRatio = 1
    let minForwardSpeed = Infinity
    let maxY = 0
    let minUpY = 1
    let minArm = 1
    let minAhead = 1
    let prevX = v.body.translation().x
    let prevZ = v.body.translation().z
    let prevY = v.body.translation().y

    for (let i = 0; i < 150; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
      chase?.update(FIXED_DT)

      const p = v.body.translation()
      const lv = v.body.linvel()
      const localZ = p.z * dirSign
      const vf = lv.z * dirSign
      const stepDist = Math.hypot(p.x - prevX, p.y - prevY, p.z - prevZ)
      prevX = p.x
      prevZ = p.z
      prevY = p.y

      if (localZ > -24 && localZ < 14) {
        const speed = Math.hypot(lv.x, lv.y, lv.z)
        if (speed > 10) {
          const expected = speed * FIXED_DT
          const ratio = stepDist / expected
          if (ratio < minDispRatio) minDispRatio = ratio
          // Rapier CCD motion-clamping freeze shows up as < 45% (stalled) or < 12% (hard freeze) of expected travel.
          if (ratio < 0.45) stalledSteps++
          if (ratio < 0.12) frozenSteps++
        }
        if (vf < minForwardSpeed) minForwardSpeed = vf
        if (p.y > maxY) maxY = p.y
        const up = upYOf(v)
        if (up < minUpY) minUpY = up
        if (chase) {
          const arm = (chase as unknown as { arm: number }).arm
          if (arm < minArm) minArm = arm
          if (chase.rockTrace[0] < minAhead) minAhead = chase.rockTrace[0]
        }
      }
      if (localZ > 26) break
    }

    return { stalledSteps, frozenSteps, minDispRatio, minForwardSpeed, maxY, minUpY, minArm, minAhead }
  } finally {
    chase?.dispose()
    v.dispose()
    world.free()
  }
}

describe('high-speed ramp glide, CCD continuity, and chase camera stability (#1362)', () => {
  it('keeps ordinary collision behavior under the bridge and after two vehicles share a ramp step', () => {
    const { world, terrain, game } = makeRampWorld('spine-ramp')
    const normal = world.integrationParameters.maxCcdSubsteps
    const below = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1, 0), -Math.PI / 2)
    const pair = [-2, 2].map(x => new MiraBuggy(game, terrain, new THREE.Vector3(x, 1, -17), Math.PI))
    try {
      below.body.setLinvel({ x: 35, y: 0, z: 0 }, true)
      below.fixedUpdate(FIXED_DT)
      expect(world.integrationParameters.maxCcdSubsteps).toBe(normal)
      for (const car of pair) {
        car.body.setLinvel({ x: 0, y: 0, z: 35 }, true)
        car.fixedUpdate(FIXED_DT)
      }
      expect(world.integrationParameters.maxCcdSubsteps).toBeGreaterThan(normal)
      world.step()
      below.postPhysics(FIXED_DT)
      for (const car of pair) car.postPhysics(FIXED_DT)
      expect(world.integrationParameters.maxCcdSubsteps).toBe(normal)
    } finally {
      below.dispose()
      for (const car of pair) car.dispose()
      world.free()
    }
  })

  it('glides Buggy across both ends of spine-ramp, launch-ramp, split-kickers, and off-center funnels at 25 to 45 m/s without CCD slow-motion clamping', () => {
    const cases: Array<{ name: string; ramp: ArchitectureKind; speed0: number; dirSign: 1 | -1; startX?: number; funnelGlance?: boolean }> = [
      { name: 'spine-ramp +Z 25 m/s', ramp: 'spine-ramp', speed0: 25, dirSign: 1 },
      { name: 'spine-ramp +Z 35 m/s', ramp: 'spine-ramp', speed0: 35, dirSign: 1 },
      { name: 'spine-ramp +Z 45 m/s', ramp: 'spine-ramp', speed0: 45, dirSign: 1 },
      { name: 'spine-ramp -Z 35 m/s', ramp: 'spine-ramp', speed0: 35, dirSign: -1 },
      { name: 'spine-ramp +Z off-center funnel 35 m/s', ramp: 'spine-ramp', speed0: 35, dirSign: 1, startX: 4.4, funnelGlance: true },
      { name: 'launch-ramp +Z 35 m/s', ramp: 'launch-ramp', speed0: 35, dirSign: 1 },
      { name: 'split-kickers +Z 35 m/s', ramp: 'split-kickers', speed0: 35, dirSign: 1, startX: -5.8 },
    ]
    for (const c of cases) {
      const r = driveRamp({ ramp: c.ramp, vehicle: 'buggy', speed0: c.speed0, dirSign: c.dirSign, startX: c.startX })
      expect(r.frozenSteps, `${c.name}: zero hard CCD frozen steps`).toBe(0)
      const isExtreme = c.speed0 >= 45 || Boolean(c.funnelGlance)
      expect(r.stalledSteps, `${c.name}: no sustained CCD motion-clamping stutter`).toBeLessThanOrEqual(isExtreme ? 4 : 0)
      expect(r.minDispRatio, `${c.name}: continuous per-step displacement`).toBeGreaterThan(c.funnelGlance ? 0.12 : c.speed0 >= 45 ? 0.25 : 0.50)
      expect(r.minForwardSpeed, `${c.name}: forward speed retained`).toBeGreaterThan(c.speed0 * 0.65)
      expect(r.maxY, `${c.name}: climbs and launches`).toBeGreaterThan(5.0)
      expect(r.minUpY, `${c.name}: stays upright`).toBeGreaterThan(0.6)
    }
  })

  it('glides Omega, Cyber, and Hovercraft cleanly over spine-ramp and launch-ramp at speed', () => {
    for (const vehicle of ['omega', 'cyber', 'hovercraft'] as const) {
      const speed0 = vehicle === 'hovercraft' ? 32 : 30
      for (const ramp of ['spine-ramp', 'launch-ramp'] as const) {
        const r = driveRamp({ ramp, vehicle, speed0, dirSign: 1 })
        expect(r.frozenSteps, `${vehicle} on ${ramp}: zero hard CCD frozen steps`).toBe(0)
        expect(r.minForwardSpeed, `${vehicle} on ${ramp}: forward speed retained`).toBeGreaterThan(speed0 * 0.55)
        expect(r.maxY, `${vehicle} on ${ramp}: climbs cleanly`).toBeGreaterThan(4.5)
        expect(r.minUpY, `${vehicle} on ${ramp}: stays upright`).toBeGreaterThan(0.55)
      }
    }
  })

  it('keeps ChaseCamera arm open when approaching and climbing spine-ramp and launch-ramp while still anticipating vertical walls (#713)', () => {
    for (const cfg of [
      { name: 'spine-ramp +Z', ramp: 'spine-ramp' as const, dirSign: 1 as const, startX: 0 },
      { name: 'spine-ramp -Z', ramp: 'spine-ramp' as const, dirSign: -1 as const, startX: 0 },
      { name: 'spine-ramp off-center', ramp: 'spine-ramp' as const, dirSign: 1 as const, startX: 4.0 },
      { name: 'launch-ramp +Z', ramp: 'launch-ramp' as const, dirSign: 1 as const, startX: 0 },
    ]) {
      const r = driveRamp({ ramp: cfg.ramp, vehicle: 'buggy', speed0: 35, dirSign: cfg.dirSign, startX: cfg.startX, withCamera: true })
      expect(r.minArm, `${cfg.name}: chase camera arm stays open`).toBeGreaterThanOrEqual(0.85)
      expect(r.minAhead, `${cfg.name}: rockAhead does not false-trigger on rising ramp`).toBeGreaterThanOrEqual(0.85)
    }

    // Verify vertical wall anticipation (#713) still draws the arm in when driving toward a solid vertical rock wall.
    const world = createWorld(9.81)
    try {
      const floorBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(120, 0.5, 120).setTranslation(0, -0.5, 0)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        floorBody,
      )
      // Solid vertical cliff wall directly behind the camera at z = -24 so backing toward it triggers rockAhead (#713).
      const wallBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed())
      world.createCollider(
        RAPIER.ColliderDesc.cuboid(12, 10, 2).setTranslation(0, 10, -24)
          .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL)),
        wallBody,
      )
      world.step()
      const terrain = {
        size: 512,
        heightAt: () => 0,
        normalAt: (_x: number, _z: number, out: THREE.Vector3) => out.set(0, 1, 0),
        liquidHeightAt: () => -Infinity,
        liquidKindAt: () => null,
      } as unknown as Terrain
      const camera = new THREE.PerspectiveCamera(80, 1440 / 900, 0.5, 2000)
      const game = {
        world, scene: new THREE.Scene(), time: 0, camera,
        input: { state: emptyInput(), suspended: false, typing: false, onClear: () => () => {} },
        canvas: { addEventListener() {}, removeEventListener() {} },
      } as unknown as Game
      const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, -10), Math.PI)
      buggy.isLocal = true
      const chase = new ChaseCamera(game, terrain)
      params.set(camRockHold.def.id, 1)
      chase.setVehicle(buggy as never)
      try {
        for (let i = 0; i < 40; i++) {
          buggy.fixedUpdate(FIXED_DT); world.step(); buggy.postPhysics(FIXED_DT); chase.update(FIXED_DT)
        }
        // Back toward the vertical wall at -12 m/s so rockLens sweeps directly into the wall.
        buggy.body.setLinvel({ x: 0, y: 0, z: -12 }, true)
        let minAheadWall = 1
        for (let i = 0; i < 20; i++) {
          buggy.fixedUpdate(FIXED_DT); world.step(); buggy.postPhysics(FIXED_DT); chase.update(FIXED_DT)
          if (chase.rockTrace[0] < minAheadWall) minAheadWall = chase.rockTrace[0]
        }
        expect(minAheadWall, 'rockAhead still anticipates a vertical wall behind the lens').toBeLessThan(0.8)
      } finally {
        chase.dispose()
        buggy.dispose()
      }
    } finally {
      world.free()
    }
  })
})
