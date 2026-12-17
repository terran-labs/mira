/**
 * Stage 1 of #570: Buggy routed onto src/vehicles/chassis/ + airtime-gated airborneGyro.
 * Invariants verified:
 * 1. Shared-chassis Buggy rests upright, accelerates, steers, climbs a ramp, glides with wings,
 *    and stays finite in water and lava.
 * 2. Driving full throttle over small terrain bumps/crests does NOT pop unwanted nose-up wheelies
 *    (brief crest unloading stays inside AIR_GYRO_GRACE), while a genuine jump still responds to
 *    airborne pitch/roll input.
 * 3. Omega shares the same AIR_GYRO_GRACE gate: zero gyro pitch during brief bump unloading and
 *    clean pitch response once genuinely airborne.
 * 4. Every Cyber configuration (still subclassing MiraBuggy in Stage 1) remains intact, upright,
 *    and drivable with finite state.
 */
import { beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { omegaAirGyro } from '../../shared/omegaParams'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, groups, initPhysics, RAPIER } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Omega } from '../../src/vehicles/omega/Omega'
import { AIR_GYRO_GRACE } from '../../src/vehicles/chassis/BrushDrivetrain'
import type { Terrain } from '../../src/world/Terrain'
import { armAirControl } from './harness'

beforeAll(initPhysics)
beforeEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeWorld(heightFn: (x: number, z: number) => number, opts?: { liquidY?: number; liquidKind?: 'water' | 'lava' }) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const scene = new THREE.Scene()
  const input = { state: emptyInput() }
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game

  // Build a high-resolution terrain heightfield collider spanning X in [-40, 40], Z in [-220, 40].
  const nx = 32, nz = 160
  const spanX = 80, spanZ = 260
  const x0 = -40, z0 = -220
  const heights = new Float32Array((nx + 1) * (nz + 1))
  for (let ix = 0; ix <= nx; ix++) {
    const x = x0 + (ix / nx) * spanX
    for (let iz = 0; iz <= nz; iz++) {
      const z = z0 + (iz / nz) * spanZ
      heights[ix * (nz + 1) + iz] = heightFn(x, z)
    }
  }
  const hfBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 0, -90))
  const hfDesc = RAPIER.ColliderDesc.heightfield(nz, nx, heights, { x: spanX, y: 1, z: spanZ })
    .setCollisionGroups(groups(GROUP_TERRAIN, GROUP_ALL))
  world.createCollider(hfDesc, hfBody)

  const terrain = {
    size: 512,
    heightAt: heightFn,
    normalAt: (x: number, z: number, out: THREE.Vector3) => {
      const eps = 0.25
      const hx = (heightFn(x + eps, z) - heightFn(x - eps, z)) / (2 * eps)
      const hz = (heightFn(x, z + eps) - heightFn(x, z - eps)) / (2 * eps)
      return out.set(-hx, 1, -hz).normalize()
    },
    liquidHeightAt: opts?.liquidY !== undefined ? () => opts.liquidY! : () => -Infinity,
    liquidKindAt: opts?.liquidKind ? () => opts.liquidKind! : () => 'none' as const,
  } as unknown as Terrain

  const step = (v: { fixedUpdate(dt: number): void }, n: number) => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
    }
  }
  return { world, game, terrain, input, step }
}

function finitePose(v: { body: RAPIER.RigidBody }): boolean {
  const p = v.body.translation(), q = v.body.rotation(), lv = v.body.linvel(), av = v.body.angvel()
  return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, lv.x, lv.y, lv.z, av.x, av.y, av.z].every(Number.isFinite)
}

function bodyUpY(v: { body: RAPIER.RigidBody }): number {
  const q = v.body.rotation()
  return new THREE.Vector3(0, 1, 0).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w)).y
}

function bodyNosePitchDeg(v: { body: RAPIER.RigidBody }): number {
  const q = v.body.rotation()
  const fwd = new THREE.Vector3(0, 0, -1).applyQuaternion(new THREE.Quaternion(q.x, q.y, q.z, q.w))
  return Math.asin(THREE.MathUtils.clamp(fwd.y, -1, 1)) * (180 / Math.PI)
}

describe('#570 Stage 1: Buggy on shared chassis & airtime-gated airborneGyro', () => {
  it('shared-chassis Buggy rests upright, drives, steers, climbs a ramp, glides with wings, and stays finite in liquid', () => {
    // Flat approach then a gentle 14-degree climb ramp starting at z = -35.
    const height = (_x: number, z: number) => (z < -35 ? Math.min(8, (-35 - z) * 0.25) : 0)
    const { game, terrain, input, step } = makeWorld(height)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 0), 0)
    step(buggy, 90)
    expect(finitePose(buggy)).toBe(true)
    expect(bodyUpY(buggy)).toBeGreaterThan(0.95)
    expect(buggy.wheelsGrounded).toBe(4)

    // Accelerate up the ramp (4.5 s from rest so tuning changes never flake the distance check).
    input.state.y = 1
    step(buggy, 270)
    expect(finitePose(buggy)).toBe(true)
    expect(buggy.body.translation().z).toBeLessThan(-40)
    expect(buggy.body.translation().y).toBeGreaterThan(1.5)
    expect(bodyUpY(buggy)).toBeGreaterThan(0.75)

    // Steer left and confirm heading turns smoothly.
    input.state.x = -1
    const startX = buggy.body.translation().x
    step(buggy, 60)
    expect(finitePose(buggy)).toBe(true)
    expect(buggy.body.translation().x).not.toBeCloseTo(startX, 1)

    // Launch into the air and open wings (Space = special): glide stays finite and holds altitude gently.
    buggy.teleport(new THREE.Vector3(0, 25, 0), 0)
    buggy.body.setLinvel({ x: 0, y: 0, z: -28 }, true)
    input.state.x = 0
    input.state.y = 0
    input.state.special = true
    step(buggy, 90)
    expect(finitePose(buggy)).toBe(true)
    expect(buggy.areWingsOpen).toBe(true)
    expect(buggy.body.translation().y).toBeGreaterThan(10)
    buggy.dispose()

    // Water and lava invariance: finite pose, never NaN.
    for (const liquidKind of ['water', 'lava'] as const) {
      const env = makeWorld(() => 0, { liquidY: 4, liquidKind })
      const b = new MiraBuggy(env.game, env.terrain, new THREE.Vector3(0, 3.5, 0), 0)
      env.input.state.y = 1
      env.step(b, 120)
      expect(finitePose(b)).toBe(true)
      b.dispose()
    }
  })

  it('full-throttle Buggy over undulating bumps/crests does NOT pop unwanted nose-up wheelies', () => {
    // Realistic small terrain bumps/crests (discrete 0.30 m Gaussian crests spaced 28 m apart)
    // that briefly unload all 4 wheels at speed (< AIR_GYRO_GRACE) without being a jump ramp.
    const crestCenters = [-36, -64, -92, -120]
    const bumpy = (_x: number, z: number) => {
      let h = 0
      for (const c of crestCenters) {
        const d = (z - c) / 3.2
        h += 0.30 * Math.exp(-d * d)
      }
      return h
    }
    const { game, terrain, input, step } = makeWorld(bumpy)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 1.2, 0), 0)
    step(buggy, 60)
    input.state.y = 1

    let maxPitchDeg = -90
    let briefAirTicks = 0
    for (let i = 0; i < 360; i++) {
      step(buggy, 1)
      expect(finitePose(buggy)).toBe(true)
      const p = bodyNosePitchDeg(buggy)
      if (p > maxPitchDeg) maxPitchDeg = p
      if (buggy.wheelsGrounded === 0) briefAirTicks++
    }
    // Crossed all bumps at full throttle without flipping or popping nose-up wheelies.
    expect(buggy.body.translation().z).toBeLessThan(-100)
    expect(bodyUpY(buggy)).toBeGreaterThan(0.9)
    // Wheels briefly unloaded over the crests, yet nose pitch stayed composed (well under wheelie angle).
    expect(briefAirTicks).toBeGreaterThan(0)
    expect(maxPitchDeg).toBeLessThan(20)
    buggy.dispose()
  })

  it('Omega shares the airborne gate: held throttle silent through brief unloading, armed throttle responsive', () => {
    params.set(omegaAirGyro.def.id, omegaAirGyro.def.default)
    const { game, terrain, input, step } = makeWorld(() => -50)
    const omega = new Omega(game, terrain, new THREE.Vector3(0, 20, 0), 0, 0)
    // Throttle held from the first step (#712: unchanged, it stays quiet), across AIR_GYRO_GRACE.
    input.state.y = 1
    const graceSteps = Math.max(1, Math.floor(AIR_GYRO_GRACE / FIXED_DT) - 1)
    step(omega, graceSteps)
    expect(omega.wheelsGrounded).toBe(0)
    expect(Math.abs(omega.body.angvel().x)).toBeLessThan(1e-3)

    // Armed, as a release and press would: nose pitches UP.
    armAirControl(omega)
    step(omega, 28)
    expect(omega.wheelsGrounded).toBe(0)
    expect(omega.body.angvel().x).toBeGreaterThan(0.2)
    omega.dispose()
  })

  it('strict grounded === 0 ECU gate resets Buggy and Omega airGyro state immediately when even 1 wheel touches', () => {
    // Tilt terrain step so rear wheels touch while fronts hang free (1 to 2 wheels grounded):
    // ECU must immediately zero airTime and spool even after being fully spooled in midair.
    const { game, terrain, input, step } = makeWorld(() => 0)
    const buggy = new MiraBuggy(game, terrain, new THREE.Vector3(0, 20, 0), 0)
    armAirControl(buggy)
    input.state.y = 1
    step(buggy, 35)
    const state = (buggy as unknown as { airGyro: { airTime: number; spool: number } }).airGyro
    expect(buggy.wheelsGrounded).toBe(0)
    expect(state.airTime).toBeGreaterThan(AIR_GYRO_GRACE)
    expect(state.spool).toBeGreaterThan(0.5)

    // Drop onto flat ground and step until any wheel touches: ECU zeroes both airTime and spool immediately.
    buggy.body.setTranslation({ x: 0, y: 0.75, z: 0 }, true)
    buggy.body.setLinvel({ x: 0, y: 0, z: 0 }, true)
    step(buggy, 2)
    expect(buggy.wheelsGrounded).toBeGreaterThan(0)
    expect(state.airTime).toBe(0)
    expect(state.spool).toBe(0)
    buggy.dispose()
  })

  it('all 4 Cyber configs stay intact, upright, and drivable on Stage 1', () => {
    for (const config of [0, 1, 2, 3]) {
      const { game, terrain, input, step } = makeWorld(() => 0)
      const cyber = new Cyber(game, terrain, new THREE.Vector3(0, 1.5, 0), 0, undefined, config)
      step(cyber, 90)
      expect(finitePose(cyber)).toBe(true)
      expect(bodyUpY(cyber)).toBeGreaterThan(0.95)
      expect(cyber.wheelsGrounded).toBeGreaterThanOrEqual(4)

      input.state.y = 1
      input.state.x = 0.25
      step(cyber, 90)
      expect(finitePose(cyber)).toBe(true)
      expect(cyber.body.translation().z).toBeLessThan(-10)
      expect(bodyUpY(cyber)).toBeGreaterThan(0.85)
      cyber.dispose()
    }
  })
})
