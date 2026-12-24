import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { criticalEase } from '../../src/vehicles/damp'
import { BodyWriter } from '../../src/vehicles/bodyWrite'
import { RayCaster, ShapeCaster } from '../../src/vehicles/rayCast'
import { UnityBody } from '../../src/vehicles/unityBody'
import { applyWaterForces } from '../../src/vehicles/buoyancy'
import { applyHull, applyWings, createHullState, type HullProfile, type WingProfile } from '../../src/vehicles/liquidHull'
import { applyVehicleLiquid, createLiquidState } from '../../src/vehicles/lava'
import { applySkip, applyWetGrip } from '../../src/vehicles/skip'
import { VehicleSurfaceResponse } from '../../src/vehicles/wetBounce'
import { mixTint, TintTransition } from '../../src/vehicles/tints'
import { updateTrackPodAnim, updateTrackPodScroll, type TrackPodHandle } from '../../src/vehicles/trackPod'
import { COLD_GAS, newAccessoryState } from '../../src/vehicles/accessories'
import { SubPhysics, HoverSubPhysics, jetSubConfig } from '../../src/vehicles/hover/subPhysics'
import { implicitDampingScale, neutralPointAft, planeCommand } from '../../src/vehicles/hover/hullFluid'
import { DuctFan } from '../../src/vehicles/hover/DuctFan'
import { RAPIER } from '../../src/core/physics'
import { HoverBody } from '../../src/vehicles/hover/HoverBody'
import { LOWWING_SPEC } from '../../src/vehicles/hover/lowwing'
import { stage, Torpedo } from '../../src/vehicles/hover/Torpedo'
import { GameHover } from '../../src/vehicles/hover/GameHover'
import {
  brushForce,
  frictionCircle,
  motorForce,
  pitchRockAssist,
  rollAssist,
  shoulderCatch,
  torqueSplit,
} from '../../src/vehicles/chassis/BrushDrivetrain'
import { finStability, finYawDecay } from '../../src/vehicles/chassis/ChassisStability'
import { ThrusterPack } from '../../src/vehicles/chassis/ThrusterPack'
import { wheelCylinderDimensions } from '../../src/vehicles/chassis/WheelContact'
import { createForceFieldState, forceField, hitForceFieldState } from '../../src/vehicles/skins/forceField'
import { MotorSparks } from '../../src/vehicles/skins/motorSparks'
import { trimTint } from '../../src/vehicles/skins/trimTint'
import { DynamicMeshBatch } from '../../src/vehicles/skins/dynamicBatch'
import { motorDrive, motorLoad, smoothEffort, smoothSparks, sparkLevel } from '../../src/vehicles/skins/motorDrive'
import { WheelRenderSupport } from '../../src/vehicles/skins/wheelRenderSupport'
import { isSharedGeometry } from '../../src/vehicles/skins/mergeStatic'

function makeMockBody(overrides: Record<string, unknown> = {}) {
  const calls = { force: 0, torque: 0, linvel: 0, angvel: 0, impulse: 0, forceAtPoint: 0 }
  const body = {
    handle: 1,
    isKinematic: () => false,
    mass: () => 20,
    translation: () => ({ x: 0, y: 0, z: 0 }),
    rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }),
    linvel: () => ({ x: 5, y: -1, z: 0 }),
    angvel: () => ({ x: 0, y: 0, z: 0 }),
    worldCom: () => ({ x: 0, y: 0, z: 0 }),
    localCom: () => ({ x: 0, y: 0, z: 0 }),
    principalInertia: () => ({ x: 10, y: 12, z: 10 }),
    userForce: () => ({ x: 0, y: 0, z: 0 }),
    userTorque: () => ({ x: 0, y: 0, z: 0 }),
    velocityAtPoint: () => ({ x: 5, y: -1, z: 0 }),
    resetForces: () => {},
    resetTorques: () => {},
    numColliders: () => 0,
    addForce: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.force++
    },
    addTorque: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.torque++
    },
    addForceAtPoint: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.forceAtPoint++
    },
    setLinvel: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.linvel++
    },
    setAngvel: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.angvel++
    },
    applyImpulse: (v: { x: number; y: number; z: number }) => {
      expect(Number.isFinite(v.x + v.y + v.z)).toBe(true)
      calls.impulse++
    },
    ...overrides,
  }
  return { body: body as never, calls }
}

const mockWaterTerrain = {
  heightAt: () => -5,
  liquidKindAt: () => 'water' as const,
  liquidHeightAt: () => 2,
  liquidFlowAt: (_x: number, _z: number, out: { x: number; z: number }) => {
    out.x = Number.NaN
    out.z = Number.POSITIVE_INFINITY
  },
  liquidVerticalSpeedAt: () => Number.NaN,
} as never

describe('vehicles physics, hover, track & skins edge-case audit', () => {
  it('criticalEase rejects non-finite dt/time/target and recovers poisoned state', () => {
    const s = { x: Number.NaN, v: Number.POSITIVE_INFINITY }
    expect(criticalEase(s, 1, 0.2, 1 / 60)).toBe(1)
    expect(s).toEqual({ x: 1, v: 0 })

    expect(criticalEase(s, 2, 0.2, Number.NaN)).toBe(1)
    expect(criticalEase(s, 2, 0.2, Number.POSITIVE_INFINITY)).toBe(1)
    expect(criticalEase(s, Number.NaN, 0.2, 1 / 60)).toBe(1)
    expect(criticalEase(s, 3, Number.NaN, 1 / 60)).toBe(3)
    expect(Number.isFinite(s.x + s.v)).toBe(true)
  })

  it('BodyWriter drops non-finite vectors before calling Rapier', () => {
    const { body, calls } = makeMockBody()
    const writer = new BodyWriter(body, {} as never)
    writer.setLinvel({ x: Number.NaN, y: 0, z: 0 })
    writer.setAngvel({ x: 0, y: Number.POSITIVE_INFINITY, z: 0 })
    writer.addForce({ x: 0, y: 0, z: Number.NEGATIVE_INFINITY })
    writer.addTorque({ x: Number.NaN, y: Number.NaN, z: Number.NaN })
    writer.applyImpulse({ x: 1, y: Number.NaN, z: 0 })
    expect(calls).toEqual({ force: 0, torque: 0, linvel: 0, angvel: 0, impulse: 0, forceAtPoint: 0 })

    writer.addForce({ x: 1, y: 2, z: 3 })
    expect(calls.force).toBe(1)
  })

  it('RayCaster and ShapeCaster reject non-finite inputs and out-of-range slots', () => {
    const castRayAndGetNormal = vi.fn(() => null)
    const castShape = vi.fn(() => null)
    const world = { castRayAndGetNormal, castShape } as never
    const rays = new RayCaster(2)
    const flags = RAPIER.QueryFilterFlags.EXCLUDE_SENSORS
    expect(rays.cast(world, { x: Number.NaN, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, 5, true, flags, undefined, undefined, 0)).toBeNull()
    expect(rays.cast(world, { x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, -1, true, flags, undefined, undefined, 0)).toBeNull()
    expect(rays.cast(world, { x: 0, y: 0, z: 0 }, { x: 0, y: -1, z: 0 }, 5, true, flags, undefined, undefined, 4)).toBeNull()
    expect(castRayAndGetNormal).not.toHaveBeenCalled()

    const shapes = new ShapeCaster()
    const out = shapes.castCylinder(
      world,
      { x: 0, y: Number.NaN, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      { x: 0, y: -1, z: 0 },
      0.1,
      0.4,
      0.05,
      2,
      flags,
      undefined,
      undefined,
    )
    expect(out).toEqual({ supported: true, hit: null })
    expect(castShape).not.toHaveBeenCalled()
  })

  it('UnityBody.flush guards non-finite dt and poisoned accumulators without leaking NaN', () => {
    const { body } = makeMockBody()
    const ub = new UnityBody(body, { gravity: { x: 0, y: -9.81, z: 0 } } as never, 0.5, 0.5)
    ub.begin()
    ub.addForce(new THREE.Vector3(Number.NaN, 10, 0))
    ub.addTorque(new THREE.Vector3(0, Number.POSITIVE_INFINITY, 0))
    ub.flush(Number.NaN)
    expect(Number.isFinite(ub.linvel.x + ub.linvel.y + ub.linvel.z)).toBe(true)
    expect(Number.isFinite(ub.angvel.x + ub.angvel.y + ub.angvel.z)).toBe(true)
  })

  it('applyWaterForces, applyHull, applyWings, applyVehicleLiquid, applySkip and applyWetGrip never emit NaN', () => {
    const { body, calls } = makeMockBody()
    const world = { gravity: { x: 0, y: -9.81, z: 0 } } as never

    applyWaterForces(body, world, mockWaterTerrain, 'buggy', 0)
    applyWaterForces(body, world, mockWaterTerrain, 'buggy', Number.NaN)
    applyWaterForces(body, world, mockWaterTerrain, 'buggy', 1 / 60)
    expect(calls.force).toBeGreaterThan(0)

    const hullState = createHullState()
    const hullProfile: HullProfile = {
      buoyancy: 1.6, thickness: 1, linear: 0.5, quadratic: 0.04, heave: 3, paddle: 6, paddleSpeed: 8,
      porpoise: 0.3, waddle: 0.2, gait: 1.6, planing: 10, skim: 0.3, planeLift: 0, deep: 0, steer: 0.55,
    }
    expect(applyHull(body, world, mockWaterTerrain, 'water', hullProfile, hullState, { throttle: Number.NaN, wheelSpeed: Number.NaN }, 0)).toBe(0)
    expect(applyHull(body, world, mockWaterTerrain, 'water', hullProfile, hullState, { throttle: 1, wheelSpeed: 10 }, Number.NaN)).toBe(0)
    expect(Number.isFinite(hullState.phase + hullState.lift)).toBe(true)

    const wingProfile: WingProfile = { buoyancy: 0.9, authority: 1, density: 1 }
    expect(applyWings(body, world, mockWaterTerrain, 'water', wingProfile, hullState, { x: Number.NaN, y: Number.NaN }, 0)).toBe(0)
    expect(applyWings(body, world, mockWaterTerrain, 'water', wingProfile, hullState, { x: 0.5, y: 0.5 }, 1 / 60)).toBeGreaterThan(0)

    const liqState = createLiquidState()
    liqState.heat = 0.8
    applyVehicleLiquid(body, world, mockWaterTerrain, { x: Number.NaN, y: Number.NaN, z: Number.NaN }, 'hovercraft', liqState, Number.NaN)
    expect(Number.isFinite(liqState.heat)).toBe(true)

    const zeroMass = makeMockBody({ mass: () => 0 }).body
    const patch = { minX: -1, maxX: 1, minZ: -1.5, maxZ: 1.5, bottom: -0.5, area: 6 }
    expect(applySkip(zeroMass, mockWaterTerrain, 9.81, 1.5, 1, -0.5, 1, undefined, { grip: 1, skeg: 0.2, steer: 0.3, dt: Number.NaN }, undefined, undefined, 0, patch)).toBe(0)
    expect(applySkip(body, mockWaterTerrain, 9.81, 1.5, 1, -0.5, 1, undefined, { grip: 1, skeg: 0.2, steer: 0.3, dt: Number.NaN }, undefined, undefined, 0, patch)).toBeGreaterThanOrEqual(0)
    applyWetGrip(zeroMass, mockWaterTerrain, { x: 1, z: 1.3, radius: 0.5 }, -0.5, 0, 1 / 60)
    applyWetGrip(body, mockWaterTerrain, { x: 1, z: 1.3, radius: 0.5 }, -0.5, 0, Number.NaN)
  })

  it('VehicleSurfaceResponse.finish guards non-finite dt and non-finite terrain heights', () => {
    const owner = new THREE.Object3D()
    const terrain = { heightAt: () => Number.NaN, liquidKindAt: () => null } as never
    const resp = new VehicleSurfaceResponse(terrain, owner)
    resp.wetness = 0.5
    resp.finish(Number.NaN)
    expect(resp.wetness).toBe(0.5)
    expect(resp.groundGain).toBe(0)
    expect(Number.isFinite(resp.groundHeight)).toBe(true)
  })

  it('mixTint and TintTransition never produce #undefinedundefinedundefined on NaN', () => {
    expect(mixTint('#1768b4', '#49e6ff', Number.NaN)).toBe('#1768b4')
    expect(mixTint('#1768b4', '#49e6ff', Number.POSITIVE_INFINITY)).toBe('#1768b4')

    const tr = new TintTransition({ body: '#1768b4', accent: '#49e6ff' })
    tr.set({ body: '#ff2200', accent: '#00ffaa' }, Number.NaN)
    expect(tr.current).toEqual({ body: '#ff2200', accent: '#00ffaa' })
    expect(tr.active).toBe(false)

    tr.set({ body: '#112233', accent: '#445566' }, 1)
    expect(tr.update(Number.NaN)).toBe(false)
    expect(tr.update(-0.5)).toBe(false)
    expect(tr.current.body).toMatch(/^#[0-9a-f]{6}$/)
  })

  it('trackPod, COLD_GAS accessory, and trimTint guard non-finite inputs', () => {
    const handle: TrackPodHandle = {
      root: new THREE.Group(),
      scaleNode: new THREE.Group(),
      rock: new THREE.Group(),
      sprocket: new THREE.Group(),
      belts: [new THREE.Mesh()],
      flipped: false,
      baseRadiusScale: 1,
      baseWidthScale: 1,
    }
    handle.belts[0].userData.trackScroll = 2
    updateTrackPodScroll(handle, Number.NaN, 0.5)
    updateTrackPodAnim(handle, Number.NaN, Number.POSITIVE_INFINITY, Number.NaN)
    expect(handle.rock.rotation.x).toBe(0)
    expect(handle.sprocket!.rotation.x).toBe(0)
    expect(handle.belts[0].userData.trackScroll).toBe(2)

    const accOut = newAccessoryState()
    COLD_GAS.read({ kind: 'cyber', hasThrusters: true, thrusterFuel: Number.NaN }, { zorb: false } as never, accOut)
    expect(accOut.value).toBe('Ready')
    expect(Number.isFinite(accOut.level!)).toBe(true)

    const base = new THREE.Color('#334455')
    const trim = new THREE.Color('#ff0088')
    const tinted = trimTint(new THREE.Color(), base, trim, Number.NaN)
    expect(Number.isFinite(tinted.r + tinted.g + tinted.b)).toBe(true)
    expect(tinted.getHex()).toBe(base.getHex())
  })

  it('HoverBody non-game dispose preserves shared Torpedo geometry cache and DuctFan/Torpedo/GameHover guard NaN', () => {
    const labBody = new HoverBody(LOWWING_SPEC, 0, false, true)
    const torpedoGeos = new Set<THREE.BufferGeometry>()
    labBody.object.traverse(o => {
      if (o instanceof THREE.Mesh && isSharedGeometry(o.geometry)) torpedoGeos.add(o.geometry)
    })
    expect(torpedoGeos.size).toBeGreaterThan(0)
    const disposeSpies = [...torpedoGeos].map(g => vi.spyOn(g, 'dispose'))
    labBody.dispose()
    for (const spy of disposeSpies) expect(spy).not.toHaveBeenCalled()

    expect(stage(Number.NaN, 0.1, 0.5)).toBe(0)
    const fan = new DuctFan(new THREE.MeshStandardMaterial(), false)
    fan.update(1 / 60, Number.NaN, true)
    expect(Number.isFinite(fan.fans[0].quaternion.x + fan.fans[0].quaternion.w)).toBe(true)

    const root = new THREE.Group()
    const mat = new THREE.MeshStandardMaterial()
    const torp = new Torpedo(root, { paint: mat, chrome: mat, edge: mat, drive: mat }, true)
    torp.pose(1, 0)
    torp.spin(Number.POSITIVE_INFINITY, Number.NaN)
    root.traverse(o => {
      if (o instanceof THREE.Mesh) expect(Number.isFinite(o.rotation.z)).toBe(true)
    })

    const gh = new GameHover(LOWWING_SPEC)
    gh.update(Number.NaN, Number.NaN, false, true, Number.NaN, Number.NaN, [Number.NaN, 0, 0, 0], Number.NaN)
    gh.dispose()
  })

  it('SubPhysics, HoverSubPhysics, and hullFluid guard zero mass, zero liftSlope, and non-finite inputs', () => {
    const sub = new SubPhysics(jetSubConfig)
    const { body, calls } = makeMockBody()
    const input = { x: Number.NaN, y: Number.NaN, z: Number.NaN, w: Number.NaN, brakes: false } as never
    sub.apply(body, input, Number.NaN, 9.81, 10, new THREE.Vector3(1, 1, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), { x: 0, y: 0, z: 0 }, { x: 0, y: 0, z: 0 })
    expect(calls.force).toBe(0)

    const hsub = new HoverSubPhysics()
    hsub.apply(body, input, mockWaterTerrain, { x: 0, y: 0, z: 0 }, 9.81, 0, new THREE.Vector3(1, 1, 1), new THREE.Vector3(0, 0, -1), new THREE.Vector3(1, 0, 0), new THREE.Vector3(0, 1, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 0), new THREE.Vector3(0, 0, 1), 1 / 60)
    expect(calls.force).toBe(0)

    expect(Number.isFinite(neutralPointAft(0, 1))).toBe(true)
    expect(implicitDampingScale(Number.NaN, 1, 1 / 60)).toBe(1)
    expect(implicitDampingScale(-10, 1, 1 / 60)).toBe(1)
    expect(planeCommand(0.1, Number.NaN, 0, 5, 1, 0.1, 0.4, 2, 1 / 60)).toBe(0.1)
  })

  it('BrushDrivetrain, ChassisStability, ThrusterPack, and WheelContact guard div-by-zero and non-finite inputs', () => {
    const wind = [0]
    expect(brushForce(wind, 0, 1, 0, 5)).toBe(0)
    expect(brushForce(wind, 0, Number.NaN, 1 / 60, 5)).toBe(0)
    expect(wind[0]).toBe(0)
    expect(frictionCircle(100, 0, Number.NaN)).toBe(0)
    expect(motorForce(1, 0, 5, 9.81, 0, 500)).toBe(0)
    expect(motorForce(Number.NaN, 0, 5, 9.81, 20, 500)).toBe(0)
    expect(torqueSplit(100, [true, false], Number.NaN, [])).toEqual([50, 50])
    expect(shoulderCatch({ depth: 0.1, vN: 0, throttle: 1, share: 5, g: -9.81, grip: Number.NaN })).toEqual({ normal: 0, drive: 0 })
    const rs = { charge: 0.5, t: 0 }
    expect(rollAssist(rs, { biting: true, engaged: true, into: 1, throttle: 1, upY: 0, rate: 0 }, Number.POSITIVE_INFINITY)).toBe(0)
    expect(pitchRockAssist(rs, { engaged: true, throttle: 1, pitchSin: 0.8, rate: 0 }, Number.POSITIVE_INFINITY)).toBe(0)

    const fin = finStability(
      { sideSpeed: 2, yawRate: 1, speed: 20, finZ: 1.5, steer: 0, strength: 1, mass: 20, yawInertia: 10 },
      { finCoeff: 0.01, yawStability: 1, aeroMax: 30, assistFrom: 10, assistTo: 10 },
    )
    expect(Number.isFinite(fin.side + fin.yawTorque)).toBe(true)
    expect(finYawDecay({ finCoeff: 0.01, yawStability: 1, aeroMax: 30, assistFrom: 10, assistTo: 20 }, 20, 1.5, 20, 0)).toBe(0)

    const pack = new ThrusterPack()
    const tout = pack.step({ x: 0, y: 1, w: 0, space: true }, true, Number.POSITIVE_INFINITY, 20, { x: 1, y: 1, z: 1 })
    expect(tout.firing).toBe(0)

    const dims = wheelCylinderDimensions(Number.NaN, Number.NaN)
    expect(Number.isFinite(dims.coreHalfHeight + dims.coreRadius + dims.bevel)).toBe(true)
  })

  it('forceField, MotorSparks, DynamicMeshBatch, motorDrive, and WheelRenderSupport reject non-finite/OOB inputs', () => {
    const ffs = createForceFieldState()
    hitForceFieldState(ffs, new THREE.Vector3(Number.NaN, 0, 0), 1)
    hitForceFieldState(ffs, new THREE.Vector3(0, 0, 0), Number.NaN)
    expect(ffs.strengths.x).toBe(0)
    const ff = forceField()
    ff.hit(new THREE.Vector3(Number.NaN, 0, 0), 1)

    const sparks = new MotorSparks(2, 4)
    sparks.setHalo(-1, 0, 0, 0, 1, 1, 1, 1)
    sparks.setHalo(5, 0, 0, 0, 1, 1, 1, 1)
    sparks.setHalo(0, Number.NaN, 0, 0, 1, 1, 1, 1)
    sparks.emit(0, 0, 0, 1, 1, 1, 0, 0.2, 1, 1, 1)
    sparks.emit(0, 0, 0, 1, 1, 1, Number.NaN, 0.2, 1, 1, 1)
    sparks.commit(Number.NaN, true)
    expect(sparks.mesh.visible).toBe(false)
    sparks.dispose()

    const box = new THREE.BoxGeometry(1, 1, 1)
    const batch = new DynamicMeshBatch(box, new THREE.MeshStandardMaterial(), 2)
    const badMat = new THREE.Matrix4()
    badMat.elements[0] = Number.NaN
    batch.setMatrixAt(-1, new THREE.Matrix4())
    batch.setMatrixAt(3, new THREE.Matrix4())
    batch.setMatrixAt(0, badMat)
    const posArr = batch.geometry.getAttribute('position').array as Float32Array
    expect(Number.isFinite(posArr[0])).toBe(true)
    box.dispose()
    batch.geometry.dispose()

    expect(motorDrive({ throttle: Number.NaN, forwardSpeed: 0, motorSpeed: 0, topSpeed: 30, brakes: false, wingsOpen: false, grounded: true, sliding: false })).toEqual({ effort: 0, regen: false })
    expect(motorLoad({ throttle: Number.NaN, forwardSpeed: 0, topSpeed: 30, brakes: false, wingsOpen: false, grounded: true, afloat: false })).toBe(0)
    expect(sparkLevel(Number.NaN, 0.75)).toBe(0)
    expect(smoothEffort(0.2, Number.NaN, 1 / 60)).toBe(0.2)
    expect(smoothSparks(0.2, 1, Number.NaN)).toBe(0.2)

    const wrs = new WheelRenderSupport()
    wrs.normal.set(0, 0, 1)
    expect(wrs.height(new THREE.Vector3(0, 1.5, 0), 0.5)).toBe(1.5)
  })
})
