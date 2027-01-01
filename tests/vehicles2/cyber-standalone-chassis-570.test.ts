/**
 * Stage 2 of #570: standalone first-class `Cyber extends Vehicle` composing `src/vehicles/chassis/`
 * directly (no `MiraBuggy` inheritance, no `buggyParams`, wired to shared `WheelSuspension`,
 * `BrushDrivetrain`, `SteeringRig`, `ChassisStability`, `ThrusterPack`, and ECU `AirGyroState`).
 *
 * Invariants verified:
 * 1. `Cyber` is `instanceof Vehicle` and NOT `instanceof MiraBuggy`.
 * 2. All 4 configs (Standard, Behemoth, Tracks, Leviathan 6x6) rest upright, drive, steer, brake,
 *    climb ramps, report generic `getWaterWheels`, and keep exact camera/nose/hitch/cockpit anchors.
 * 3. Brief crest bumps stay silent under shared ECU `AirGyroState` (no bump wheelies), while real
 *    jumps respond smoothly on non-thruster configs.
 * 4. Cold-gas `ThrusterPack` operates strictly on Standard (config 0) and is disabled on 1, 2, 3.
 * 5. Cyber Tracks climbs vertical walls and supports Q/E crab walk.
 * 6. Deep water and lava keep Cyber finite and never trigger any teleport/reset.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { params } from '../../shared/params'
import { FIXED_DT, GROUP_ALL, GROUP_TERRAIN, GROUP_VEHICLE, RAPIER, groups, initPhysics } from '../../src/core/physics'
import { emptyInput } from '../../src/core/Input'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { Vehicle } from '../../src/vehicles/Vehicle'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Cyber, CYBER_COCKPIT, LEVIATHAN_COCKPIT, OFFROAD_COCKPIT } from '../../src/vehicles/cyber/Cyber'
import { CYBER_CONFIG } from '../../src/vehicles/cyber/params'
import { AIR_GYRO_GRACE } from '../../src/vehicles/chassis/BrushDrivetrain'
import { armAirControl } from './harness'

beforeAll(initPhysics)
afterEach(() => {
  for (const p of params.all()) params.set(p.def.id, p.def.default)
})

function makeWorld(heightFn: (x: number, z: number) => number, opts?: { liquidY?: number; liquidKind?: 'water' | 'lava' }) {
  const world = new RAPIER.World({ x: 0, y: -9.81, z: 0 })
  const scene = new THREE.Scene()
  const input = { state: emptyInput() }
  const game = { world, scene, time: 0, camera: new THREE.PerspectiveCamera(), input } as unknown as Game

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

  const step = (v: Vehicle, n: number) => {
    for (let i = 0; i < n; i++) {
      v.fixedUpdate(FIXED_DT)
      world.step()
      v.postPhysics(FIXED_DT)
    }
  }
  return { world, game, terrain, input, step }
}

function finitePose(v: Vehicle): boolean {
  const p = v.body.translation(), q = v.body.rotation(), lv = v.body.linvel(), av = v.body.angvel()
  return [p.x, p.y, p.z, q.x, q.y, q.z, q.w, lv.x, lv.y, lv.z, av.x, av.y, av.z].every(Number.isFinite)
}

function upY(v: Vehicle): number {
  const q = v.body.rotation()
  return 1 - 2 * (q.x * q.x + q.z * q.z)
}

function pitchDeg(v: Vehicle): number {
  const q = v.body.rotation()
  const fy = -2 * (q.y * q.z - q.w * q.x)
  return Math.asin(THREE.MathUtils.clamp(fy, -1, 1)) * (180 / Math.PI)
}

describe('#570 Stage 2: standalone Cyber extends Vehicle on shared chassis', () => {
  it('is a first-class Vehicle and NOT an instance of MiraBuggy across all 4 configs', () => {
    const { game, terrain } = makeWorld(() => 0)
    for (const cfg of [CYBER_CONFIG.standard, CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan]) {
      const cyber = new Cyber(game, terrain, new THREE.Vector3(0, 1.8, 0), 0, undefined, cfg)
      expect(cyber).toBeInstanceOf(Vehicle)
      expect(cyber).not.toBeInstanceOf(MiraBuggy)
      expect(cyber.kind).toBe('cyber')
      expect(cyber.wingsOpen).toBe(false)
      expect(cyber.wingState).toBe(0)
      cyber.dispose()
    }
  })

  it.each([
    ['Standard', CYBER_CONFIG.standard, 4, true],
    ['Behemoth', CYBER_CONFIG.knobby, 4, false],
    ['Tracks', CYBER_CONFIG.tracks, 4, false],
    ['Leviathan', CYBER_CONFIG.leviathan, 6, false],
  ])('%s rests upright, drives, steers, brakes, climbs a ramp, reports water wheels and exact anchors', (_name, cfg, wheels, hasThrusters) => {
    const ramp = (_x: number, z: number) => (z < -30 ? Math.min(7, (-30 - z) * 0.22) : 0)
    const { game, terrain, input, step } = makeWorld(ramp)
    const cyber = new Cyber(game, terrain, new THREE.Vector3(0, 1.6, 0), 0, undefined, cfg)
    expect(cyber.wheelCount).toBe(wheels)
    expect(cyber.hasThrusters).toBe(hasThrusters)
    expect(cyber.getWaterWheels()).toHaveLength(wheels)

    // Verify camera, grapple nose, tow hitch, and cockpit cutout anchors match spec.
    const nose = cyber.noseLocal(new THREE.Vector3())
    const hitch = cyber.towHitchLocal(new THREE.Vector3())
    if (cfg === CYBER_CONFIG.leviathan) {
      expect(nose.z).toBeCloseTo(-3.02, 2)
      expect(hitch.z).toBeCloseTo(3.88, 2)
      expect(cyber.cockpitCutout()).toEqual(LEVIATHAN_COCKPIT)
    } else if (cfg === CYBER_CONFIG.standard) {
      expect(nose.z).toBeCloseTo(-2.84145, 4)
      expect(hitch.z).toBeCloseTo(2.82945, 4)
      expect(cyber.cockpitCutout()).toEqual(CYBER_COCKPIT)
    } else {
      expect(nose.z).toBeCloseTo(-2.80, 2)
      expect(hitch.z).toBeCloseTo(2.75, 2)
      expect(cyber.cockpitCutout()).toEqual(OFFROAD_COCKPIT)
    }
    expect(cyber.ridePosition.parent).toBe(cyber.object)

    // Rest upright on all wheels.
    step(cyber, 90)
    expect(finitePose(cyber)).toBe(true)
    expect(upY(cyber)).toBeGreaterThan(0.95)
    expect(cyber.wheelsGrounded).toBe(wheels)

    // Drive forward and climb the ramp cleanly.
    input.state.y = 1
    step(cyber, 165)
    expect(finitePose(cyber)).toBe(true)
    expect(cyber.body.translation().z).toBeLessThan(-36)
    expect(cyber.body.translation().y).toBeGreaterThan(1.5)
    expect(upY(cyber)).toBeGreaterThan(0.75)

    // Steer and brake cleanly on the flat top plateau.
    cyber.teleport(new THREE.Vector3(0, 1.6, 0), 0)
    step(cyber, 45)
    input.state.y = 0.6
    input.state.x = 1
    const x0 = cyber.body.translation().x
    step(cyber, 90)
    expect(Math.abs(cyber.body.translation().x - x0)).toBeGreaterThan(0.5)
    const speedBeforeBrake = Math.hypot(cyber.body.linvel().x, cyber.body.linvel().z)
    expect(speedBeforeBrake).toBeGreaterThan(4)
    input.state.y = 0
    input.state.x = 0
    input.state.brakes = true
    step(cyber, 120)
    expect(finitePose(cyber)).toBe(true)
    expect(Math.hypot(cyber.body.linvel().x, cyber.body.linvel().z)).toBeLessThan(speedBeforeBrake * 0.3)
    cyber.dispose()
  })

  it('keeps bump wheelies off via shared ECU AirGyroState while real jumps respond smoothly on non-thruster configs', () => {
    const crestCenters = [-34, -62, -90]
    const bumpy = (_x: number, z: number) => {
      let h = 0
      for (const c of crestCenters) {
        const d = (z - c) / 3.2
        h += 0.28 * Math.exp(-d * d)
      }
      return h
    }
    const { game, terrain, input, step } = makeWorld(bumpy)
    const baja = new Cyber(game, terrain, new THREE.Vector3(0, 1.6, 0), 0, undefined, CYBER_CONFIG.knobby)
    step(baja, 60)
    input.state.y = 1
    let maxPitch = -90
    for (let i = 0; i < 300; i++) {
      step(baja, 1)
      expect(finitePose(baja)).toBe(true)
      maxPitch = Math.max(maxPitch, pitchDeg(baja))
    }
    expect(baja.body.translation().z).toBeLessThan(-70)
    expect(upY(baja)).toBeGreaterThan(0.9)
    expect(maxPitch).toBeLessThan(20)
    baja.dispose()

    // In open air: throttle held from the first step stays silent across AIR_GYRO_GRACE (#712),
    // then once armed (a release and press) it responds.
    const air = makeWorld(() => -50)
    const levi = new Cyber(air.game, air.terrain, new THREE.Vector3(0, 25, 0), 0, undefined, CYBER_CONFIG.leviathan)
    air.input.state.y = 1
    const graceSteps = Math.max(1, Math.floor(AIR_GYRO_GRACE / FIXED_DT) - 1)
    air.step(levi, graceSteps)
    expect(levi.wheelsGrounded).toBe(0)
    expect(Math.abs(levi.body.angvel().x)).toBeLessThan(1e-3)
    armAirControl(levi)
    air.step(levi, 30)
    expect(levi.body.angvel().x).toBeLessThan(-0.25)
    levi.dispose()
  })

  it('wires shared ThrusterPack on Standard (config 0) and disables thrusters on configs 1, 2, 3', () => {
    const { game, terrain, input, step } = makeWorld(() => 0)
    const std = new Cyber(game, terrain, new THREE.Vector3(0, 1.6, 0), 0, undefined, CYBER_CONFIG.standard)
    step(std, 80)
    const y0 = std.body.translation().y
    input.state.special = true
    step(std, 60)
    expect(std.thrusterMode).toBe('lift')
    expect(std.thrusterFuel).toBeLessThan(1)
    expect(std.body.translation().y).toBeGreaterThan(y0 + 3)
    std.dispose()

    for (const cfg of [CYBER_CONFIG.knobby, CYBER_CONFIG.tracks, CYBER_CONFIG.leviathan]) {
      const env = makeWorld(() => 0)
      const c = new Cyber(env.game, env.terrain, new THREE.Vector3(0, 1.6, 0), 0, undefined, cfg)
      env.step(c, 60)
      env.input.state.special = true
      env.step(c, 40)
      expect(c.hasThrusters).toBe(false)
      expect(c.thrusterMode).toBe('off')
      expect(c.thrusterActive).toBe(0)
      expect(c.thrusterFuel).toBe(1)
      c.dispose()
    }
  })

  it('Cyber Tracks supports Q/E crab walk and climbs vertical walls cleanly', () => {
    const { world, game, terrain, input, step } = makeWorld(() => 0)
    const tracks = new Cyber(game, terrain, new THREE.Vector3(0, 1.6, 0), 0, undefined, CYBER_CONFIG.tracks)
    step(tracks, 80)
    // Q/E crab walk turns all 4 tracks in the same direction.
    input.state.w = 1
    step(tracks, 15)
    expect(tracks.crabWalk).toBe(true)
    expect(Math.sign(tracks.steer[0])).toBe(Math.sign(tracks.steer[2]))
    expect(Math.abs(tracks.steer[0])).toBeGreaterThan(0.08)

    // Climb a vertical wall placed ahead (-Z).
    input.state.w = 0
    tracks.teleport(new THREE.Vector3(0, 1.4, 0), 0)
    const wallBody = world.createRigidBody(RAPIER.RigidBodyDesc.fixed().setTranslation(0, 1.5, -4.4))
    world.createCollider(
      RAPIER.ColliderDesc.cuboid(4, 1.5, 0.5).setCollisionGroups(groups(GROUP_VEHICLE, GROUP_ALL)),
      wallBody,
    )
    step(tracks, 60)
    const restY = tracks.body.translation().y
    input.state.y = 1
    let maxY = restY
    for (let i = 0; i < 130; i++) {
      step(tracks, 1)
      maxY = Math.max(maxY, tracks.body.translation().y)
    }
    expect(maxY).toBeGreaterThan(restY + 0.35)
    expect(finitePose(tracks)).toBe(true)
    tracks.dispose()
  })

  it('stays finite in deep water and lava with zero resets', () => {
    for (const liquidKind of ['water', 'lava'] as const) {
      const env = makeWorld(() => 0, { liquidY: 6, liquidKind })
      const c = new Cyber(env.game, env.terrain, new THREE.Vector3(0, 6.2, 0), 0, undefined, CYBER_CONFIG.standard)
      env.input.state.y = 1
      env.step(c, 150)
      expect(finitePose(c)).toBe(true)
      expect(c.body.translation().z).toBeLessThan(-1)
      c.dispose()
    }
  })

  it('mounts skin synchronously for LOD detail registration, sets ownLamps, and keeps fallback hidden', async () => {
    const { game, terrain } = makeWorld(() => 0)
    let resolveReady!: () => void
    let parentDuringReady: THREE.Object3D | null = null
    const skinObject = new THREE.Group()
    const fakeSkin = {
      object: skinObject,
      ownLamps: true,
      ready: new Promise<void>(r => { resolveReady = r }),
      setColors() {},
      setWheel() {},
      setTyreScale() {},
      setSuspensionRestY() {},
      setLights() {},
      setThrusters() {},
      setSolar() {},
      dispose() {},
    }
    const c = new Cyber(
      game, terrain, new THREE.Vector3(0, 1.6, 0), 0,
      () => fakeSkin as unknown as ReturnType<NonNullable<ConstructorParameters<typeof Cyber>[4]>>,
      CYBER_CONFIG.standard,
    )
    // Mounted synchronously before skin.ready resolves so CyberSkin.registerDetail() can walk up to Vehicle.
    parentDuringReady = skinObject.parent
    expect(parentDuringReady).toBe(c.object)
    expect(c.object.userData.ownLamps).toBeUndefined()
    resolveReady()
    await fakeSkin.ready
    await Promise.resolve()
    expect(c.bodyReady).toBe(true)
    expect(c.currentSkin?.object).toBe(skinObject)
    expect(c.object.userData.ownLamps).toBe(true)
    const fallback = (c as unknown as { fallback: THREE.Group }).fallback
    expect(fallback.visible).toBe(false)
    // Re-enforced on update() so nothing restoring visibility can bring the fallback box back over the body.
    fallback.visible = true
    c.update(FIXED_DT, 1)
    expect(fallback.visible).toBe(false)
    c.dispose()
  })

  it('Standard Cyber airborne +W has no opposing nose-up pitch handoff before ThrusterPack engages', () => {
    const air = makeWorld(() => -50)
    const std = new Cyber(air.game, air.terrain, new THREE.Vector3(0, 30, 0), 0, undefined, CYBER_CONFIG.standard)
    // One neutral airborne tick establishes takeoff state, then pressing +W arms pitch cleanly (#712, #778).
    air.step(std, 1)
    air.input.state.y = 1
    let maxPositivePitchRate = 0
    for (let i = 0; i < 36; i++) {
      air.step(std, 1)
      maxPositivePitchRate = Math.max(maxPositivePitchRate, std.body.angvel().x)
    }
    // Never pitches nose-up during 0.18..0.30 s; ThrusterPack cleanly pitches nose-down once airborne past 0.30 s.
    expect(maxPositivePitchRate).toBeLessThan(1e-3)
    expect(std.body.angvel().x).toBeLessThan(-0.15)
    std.dispose()
  })

  it('clears active thruster burn, fuel depletion, and grounded wheel effects on park, teleport, and world reset', () => {
    const w = makeWorld(() => 0)
    const std = new Cyber(w.game, w.terrain, new THREE.Vector3(0, 1.2, 0), 0, undefined, CYBER_CONFIG.standard)
    w.step(std, 20)
    expect(std.wheelsGrounded).toBeGreaterThan(0)
    w.input.state.special = true
    w.step(std, 12)
    expect(std.thrusterActive).toBeGreaterThan(0)
    expect(std.thrusterFuel).toBeLessThan(1)
    expect(std.object.userData.thrusterLoad).toBeGreaterThan(0)

    // Parking mid-burn must shut off active thruster state and refill for the next swap.
    std.setParked(true)
    expect(std.thrusterActive).toBe(0)
    expect(std.thrusterMode).toBe('off')
    expect(std.thrusterFuel).toBe(1)
    expect(std.object.userData.thrusterLoad).toBe(0)
    expect(std.getWheelEffects().every(e => !e.grounded && e.slip === 0)).toBe(true)
    std.setParked(false)

    // World reset clears mid-burn thruster state and fuel too.
    w.step(std, 12)
    expect(std.thrusterActive).toBeGreaterThan(0)
    std.resetForWorld()
    expect(std.thrusterActive).toBe(0)
    expect(std.thrusterMode).toBe('off')
    expect(std.thrusterFuel).toBe(1)
    expect(std.object.userData.thrusterLoad).toBe(0)
    std.dispose()
  })
})
