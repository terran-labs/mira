import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { SwishField, SWISH_CELL, SWISH_N } from '../../src/world/terrain/swish'
import { FireflyScare, fireflies } from '../../src/world/terrain/fireflies'
import { flowAt } from '../../src/world/terrain/groundcover'
import { desertCactusShare } from '../../src/world/terrain/forest'
import { exciteBioGlow, stirBioWake } from '../../src/world/terrain/bioGlow'
import { applyContact, newLean, recover, vehicleContact } from '../../src/world/terrain/sceneryContact'
import { bendMushroomColliders, mushroomBentPoint, mushroomRestPoint, type MushroomContact } from '../../src/world/terrain/mushroomContact'
import { SanctuaryVisit } from '../../src/world/terrain/sanctuaryVisit'
import { boulderNearness, createPebbleField, rockCluster } from '../../src/world/terrain/marsPebbleLayout'
import { LOOK_MARS } from '../../src/world/terrain/marsRegolith'
import type { MarsRock } from '../../src/world/terrain/marsRockLayout'
import type { TerrainData } from '../../src/world/terrain/generate'
import type { HeightSampler } from '../../src/world/terrain/sampler'

describe('flora, interactive scenery, reef & mars wrap-seam and guard audit', () => {
  it('SwishField preserves bent tire tracks across a +-1024 m seam wrap and guards non-finite inputs', () => {
    const field = new SwishField()
    const print = [{ x: 1022.25, z: 0.25, px: 1021.25, pz: 0.25, fx: 1, fz: 0, halfLength: 1.4, halfWidth: 0.9, w: 1 }]
    field.update(1 / 60, 1022, 0, print, 1, 4, 0.5)
    expect(field.hasActive).toBe(true)
    const beforeBend = field.bendAt(1022.25, 0.25)
    const beforePush = field.pushAt(1022.25, 0.25)
    expect(beforeBend).toBeGreaterThan(0.9)

    // Crossing the +1024 -> -1024 seam shifts world coordinates by -2048 m (not divisible by 48 m swish width).
    expect(field.shiftTile(-2048, 0)).toBe(true)
    field.update(1 / 60, -1026, 0, [], 0, 4, 0.5)
    expect(field.hasActive).toBe(true)
    expect(field.bendAt(-1025.75, 0.25)).toBeCloseTo(beforeBend, 2)
    expect(field.pushAt(-1025.75, 0.25).x).toBeCloseTo(beforePush.x, 1)

    // Non-finite camera, dt, rise, or footprint fields must not poison the field.
    field.update(Number.NaN, Number.NaN, 0, [{ x: Number.NaN, z: 0, px: 0, pz: 0, fx: 1, fz: 0, halfLength: 1, halfWidth: 1, w: 1 }], 1, Number.NaN, Number.NaN)
    expect(Number.isFinite(field.top)).toBe(true)
    expect(field.bendAt(Number.NaN, 0)).toBe(0)
    expect(field.pushAt(Number.NaN, 0)).toEqual({ x: 0, z: 0 })

    // Post-dispose upload and update are safe no-ops.
    field.dispose()
    const writeTexture = vi.fn()
    field.upload({ backend: { isWebGPUBackend: true, device: { queue: { writeTexture } }, has: () => true, get: () => ({ texture: {} }) } })
    expect(writeTexture).not.toHaveBeenCalled()
    expect(SWISH_N * SWISH_CELL).toBe(48)
  })

  it('FireflyScare keeps scatter radius across a +-1024 m seam wrap and rejects non-finite dt/positions', () => {
    const scare = new FireflyScare()
    const cam = new THREE.Vector3(1018, 2, 0)
    const vehicle = new THREE.Object3D()
    vehicle.position.set(1016, 0.5, 0)
    const ground = () => 0

    // Accelerate toward the +1024 seam so the scatter radius ramps well above the parked minimum.
    for (let step = 0; step < 20; step++) {
      vehicle.position.x = 1010 + step * 0.6
      cam.x = vehicle.position.x - 2
      scare.update(1 / 30, cam, [vehicle], ground)
    }
    const radiusBeforeWrap = fireflies.scare[0].value.z
    expect(radiusBeforeWrap).toBeGreaterThan(4.5)

    // Shift both the scare state and the scene across the seam (-2048 m), then advance 0.6 m.
    scare.shiftTile(-2048, 0)
    vehicle.position.x += -2048 + 0.6
    cam.x = vehicle.position.x - 2
    scare.update(1 / 30, cam, [vehicle], ground)
    expect(fireflies.scare[0].value.z).toBeGreaterThanOrEqual(radiusBeforeWrap)
    expect(fireflies.scare[0].value.x).toBeCloseTo(vehicle.position.x, 4)

    // Non-finite dt, camera, or vehicle positions must never poison scare uniforms.
    const bad = new THREE.Object3D()
    bad.position.set(Number.NaN, 0, 0)
    scare.update(Number.NaN, cam, [vehicle], ground)
    scare.update(-0.1, cam, [vehicle], ground)
    scare.update(1 / 60, new THREE.Vector3(Number.NaN, 0, 0), [vehicle], ground)
    scare.update(1 / 60, cam, [bad], ground)
    for (const u of fireflies.scare) {
      expect(Number.isFinite(u.value.x + u.value.y + u.value.z + u.value.w)).toBe(true)
    }
    scare.update(1 / 60, cam, null, ground)
  })

  it('flowAt and desertCactusShare wrap pool distances across the +-1024 m seam', () => {
    const res = 65
    const data = {
      size: 2048,
      resolution: res,
      cell: 2048 / (res - 1),
      volcanic: new Float32Array(res * res),
      lava: {
        pools: [{ x: 1020, z: 0, radius: 10, surface: 0 }],
        rivers: [],
        lake: null,
      },
    } as unknown as TerrainData
    const sampler = { data } as HeightSampler

    // Point at x = -1020 is 8 m across the 2048 m seam from the pool at x = +1020 (edge is inside pool radius 10).
    expect(flowAt(sampler, -1020, 0, 40)).toBe(1)
    expect(flowAt(sampler, -1012, 0, 40)).toBeGreaterThan(0.5)
    expect(desertCactusShare(data, -1012, 0, 1024, 1 / data.cell)).toBe(1)
  })

  it('stirBioWake and exciteBioGlow reject non-finite speed/now without poisoning subsequent frames', () => {
    stirBioWake(10, -5, 10, 8, 2048, 100)
    exciteBioGlow(10, -5, 10, 0.9, 100.1)
    expect(() => stirBioWake(10, -5, 10, Number.NaN, 2048, Number.NaN)).not.toThrow()
    expect(() => exciteBioGlow(10, -5, 10, 1, Number.NaN)).not.toThrow()
    expect(() => stirBioWake(10, -5, 10, 6, 2048, 100.5)).not.toThrow()
  })

  it('sceneryContact guards non-finite and non-positive inputs in recover, vehicleContact, and applyContact', () => {
    const lean = newLean()
    lean.x = Number.POSITIVE_INFINITY
    lean.vx = Number.NaN
    expect(recover(lean, 1 / 60, 10, 4, 0.8)).toBe(false)
    expect(lean).toEqual({ x: 0, z: 0, vx: 0, vz: 0 })

    lean.x = 0.2
    expect(recover(lean, -1, 10, 4, 0.8)).toBe(true)
    expect(lean.x).toBe(0.2)
    expect(recover(lean, Number.NaN, 10, 4, 0.8)).toBe(true)
    expect(lean.x).toBe(0.2)

    const translateSpy = vi.fn(() => ({ x: 0, y: 0, z: 0 }))
    const impulseSpy = vi.fn()
    const body = {
      isDynamic: () => true,
      translation: translateSpy,
      mass: () => 0,
      applyImpulse: impulseSpy,
    } as unknown as Parameters<typeof vehicleContact>[0]
    const part = { tier: 'springy', stiffness: 1, damping: 1, restoreScaleExponent: 1, massScaleExponent: 1 } as unknown as Parameters<typeof vehicleContact>[1]
    expect(vehicleContact(body, part, 1, Number.NaN, 0, 1, 0, 0, 1 / 60)).toBeUndefined()
    expect(translateSpy).not.toHaveBeenCalled()

    applyContact(body, { x: Number.NaN, y: 0, z: 0, bendX: 0, bendZ: 0 })
    expect(impulseSpy).not.toHaveBeenCalled()
  })

  it('mushroomContact guards non-finite bend angles and zero neckHeight', () => {
    const m: MushroomContact = { height: 4, stem: 0.4, cap: 1.5, scale: 1, neckHeight: 0 }
    const colliderSpy = vi.fn()
    const body = { collider: colliderSpy, numColliders: () => 3 } as unknown as Parameters<typeof bendMushroomColliders>[0]
    bendMushroomColliders(body, m, 0.2, 0.1, 0.22)
    bendMushroomColliders(body, { ...m, neckHeight: 2.5 }, Number.NaN, 0, 0.2)
    expect(colliderSpy).not.toHaveBeenCalled()

    const outV = new THREE.Vector3()
    mushroomBentPoint({ ...m, neckHeight: 2.5 }, Number.NaN, 0, 0.2, { x: 1, y: 2, z: 3 }, outV)
    expect([outV.x, outV.y, outV.z]).toEqual([1, 2, 3])

    const outRest = { x: 0, y: 0, z: 0 }
    mushroomRestPoint({ ...m, neckHeight: 2.5 }, 0.1, 0.1, Number.POSITIVE_INFINITY, { x: 1, y: 2, z: 3 }, outRest)
    expect(outRest).toEqual({ x: 1, y: 2, z: 3 })
  })

  it('SanctuaryVisit ignores non-finite dt/delay and out-of-range forced effects', () => {
    const visit = new SanctuaryVisit(() => 0)
    expect(visit.step(Number.NaN, true, true, 1, -1)).toBe(false)
    expect(visit.step(1, true, true, 0, -1)).toBe(false)
    expect(visit.charge).toBe(0)
    expect(visit.effect).toBe(-1)

    // Out-of-range forced index falls back to deck draw instead of leaving remaining = undefined -> NaN.
    expect(visit.step(1, true, true, 0.5, 999)).toBe(true)
    expect(visit.effect).toBeGreaterThanOrEqual(0)
    expect(visit.effect).toBeLessThan(6)
    visit.step(0.4, true, true, 0.5, -1)
    expect(Number.isFinite(visit.strength)).toBe(true)
    expect(visit.strength).toBeGreaterThan(0)
  })

  it('marsPebbleLayout boulderNearness and rockCluster wrap across the +-1024 m seam', () => {
    const data = {
      seed: 1,
      size: 2048,
      resolution: 65,
      cell: 32,
      settings: { look: LOOK_MARS },
      layout: { islandRadius: 900, spawns: [] },
      roads: [],
      roadDist: new Float32Array(65 * 65).fill(999),
      volcanic: new Float32Array(65 * 65),
      lava: { pools: [], rivers: [], lake: null },
    } as unknown as TerrainData
    const rocks: MarsRock[] = [
      { x: -1022, y: 5, z: 0, yaw: 0, pitch: 0, roll: 0, sx: 2, sy: 1.5, sz: 2, radius: 2.5, variant: 0, solid: true, footMinY: 5 },
      { x: -1021, y: 5, z: 2, yaw: 0, pitch: 0, roll: 0, sx: 1.5, sy: 1, sz: 1.5, radius: 1.5, variant: 0, solid: true, footMinY: 5 },
      { x: -1020, y: 5, z: -2, yaw: 0, pitch: 0, roll: 0, sx: 1.5, sy: 1, sz: 1.5, radius: 1.5, variant: 1, solid: true, footMinY: 5 },
    ]
    const field = createPebbleField(data, {} as HeightSampler, rocks)
    expect(field).not.toBeNull()
    // x = +1022 is 4 m across the 2048 m seam from x = -1022.
    expect(boulderNearness(field!, 1022, 0)).toBeGreaterThan(0.5)
    // x = +1023.5 is 2.5 m -> wait: distance from -1022 to +1023.5 wrapped is 2.5 m; +1023.9 is 2.1 m < 2.5 * 0.95 = 2.375 -> inside boulder!
    expect(boulderNearness(field!, 1023.9, 0)).toBe(-1)
    // All 3 boulders are within 20 m across the seam.
    expect(rockCluster(field!, 1022, 0)).toBe(1)
  })
})
