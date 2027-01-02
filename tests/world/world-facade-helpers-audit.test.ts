import * as THREE from 'three'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params, worldLavaAltitude } from '../../shared/params'
import { createPlaceholderTerrain } from '../../src/world/Terrain'
import { lobbyLook } from '../../src/world/lobbyLook'
import { PLANETS } from '../../src/world/planets'
import {
  GLIDE_SECONDS,
  onSeaSettled,
  seaLevel,
  seaLevelSpeed,
  seaSettled,
  setSeaClock,
  snapSeaLevel,
} from '../../src/world/seaLevel'
import {
  type LandmarkResonance,
  resonanceDrive,
  stepResonance,
} from '../../src/world/terrain/landmarkResonance'
import {
  type GroundClearanceState,
  easedHeight,
  limbAngle,
  limbEase,
  limbEaseFloor,
  updateGroundClearance,
} from '../../src/world/terrain/limbEase'
import { nameSeedKeptAcross } from '../../src/world/worldName'

describe('world facade, recipes, and scenery helpers audit', () => {
  afterEach(() => {
    setSeaClock()
    params.set(worldLavaAltitude.def.id, worldLavaAltitude.def.default)
    snapSeaLevel()
  })

  it('createPlaceholderTerrain disposes both geometry and material and guards non-finite queries', () => {
    const added: THREE.Object3D[] = []
    const removed: THREE.Object3D[] = []
    const collider = { id: 'mock-collider' }
    const removeCollider = vi.fn()
    const fakeGame = {
      scene: {
        add(obj: THREE.Object3D) { added.push(obj) },
        remove(obj: THREE.Object3D) { removed.push(obj) },
      },
      world: {
        createCollider: vi.fn(() => collider),
        removeCollider,
      },
      rapier: {
        ColliderDesc: {
          heightfield: vi.fn(() => ({ setFriction: vi.fn() })),
        },
      },
    }

    const terrain = createPlaceholderTerrain(fakeGame as never, Number.NaN)
    expect(added).toHaveLength(1)
    const mesh = added[0] as THREE.Mesh
    const geoDispose = vi.spyOn(mesh.geometry, 'dispose')
    const matDispose = vi.spyOn(mesh.material as THREE.Material, 'dispose')

    expect(terrain.heightAt(Number.NaN, 10)).toBe(0)
    expect(terrain.heightAt(10, Number.POSITIVE_INFINITY)).toBe(0)
    expect(Number.isFinite(terrain.heightAt(12, -18))).toBe(true)

    const n = terrain.normalAt(Number.NaN, 0, new THREE.Vector3())
    expect(n.x).toBe(0)
    expect(n.y).toBe(1)
    expect(n.z).toBe(0)

    const spawn = terrain.spawnPoint(Number.NaN)
    expect(Number.isFinite(spawn.position.x)).toBe(true)
    expect(Number.isFinite(spawn.position.y)).toBe(true)
    expect(Number.isFinite(spawn.position.z)).toBe(true)

    terrain.dispose()
    expect(removed).toContain(mesh)
    expect(geoDispose).toHaveBeenCalledTimes(1)
    expect(matDispose).toHaveBeenCalledTimes(1)
    expect(removeCollider).toHaveBeenCalledWith(collider, false)
  })

  it('seaLevel handles non-finite clock values without hanging unsettled', () => {
    let now = 10
    setSeaClock(() => now)
    params.set(worldLavaAltitude.def.id, 0)
    snapSeaLevel()

    let settledCalls = 0
    const off = onSeaSettled(() => { settledCalls++ })
    try {
      params.set(worldLavaAltitude.def.id, 6)
      expect(seaSettled()).toBe(false)

      // A non-finite clock reading during sampling returns the finite target without NaN.
      now = Number.NaN
      expect(seaLevel()).toBe(6)
      expect(seaLevelSpeed()).toBe(0)
      expect(seaSettled()).toBe(true)
      expect(settledCalls).toBe(1)

      // Retargeting while the clock is non-finite snaps immediately instead of staying stuck moving.
      params.set(worldLavaAltitude.def.id, 2)
      expect(seaSettled()).toBe(true)
      expect(seaLevel()).toBe(2)

      // Normal finite glide still works cleanly afterwards.
      now = 20
      params.set(worldLavaAltitude.def.id, 8)
      expect(seaSettled()).toBe(false)
      now = 20 + GLIDE_SECONDS * 0.5
      expect(seaLevel()).toBeGreaterThan(2)
      expect(seaLevel()).toBeLessThan(8)
      now = 20 + GLIDE_SECONDS + 0.1
      expect(seaSettled()).toBe(true)
      expect(seaLevel()).toBe(8)
      expect(settledCalls).toBe(2)
    } finally {
      off()
    }
  })

  it('lobbyLook clamps and guards non-finite or out-of-range recipe overrides across all planets', () => {
    for (const p of PLANETS) {
      const look = lobbyLook(p.id, {
        'world.atmosphere': Number.NaN,
        'sky.rayleigh': Number.POSITIVE_INFINITY,
        'sky.rayleighR': -4,
        'sky.rayleighG': Number.NaN,
        'sky.rayleighB': Number.NEGATIVE_INFINITY,
        'sky.turbidity': Number.NaN,
        'weather.hazeTintR': Number.NaN,
        'weather.hazeTintAmount': Number.POSITIVE_INFINITY,
        'weather.cloudCoverage': -3,
        'terrain.landShare': Number.NaN,
        'terrain.snowLine': Number.NaN,
      })
      expect(Number.isFinite(look.land)).toBe(true)
      expect(Number.isFinite(look.sea)).toBe(true)
      expect(look.landShare).toBeGreaterThanOrEqual(0)
      expect(look.landShare).toBeLessThanOrEqual(1)
      expect(Number.isFinite(look.airDepth) && look.airDepth >= 0).toBe(true)
      expect(look.air.every(Number.isFinite)).toBe(true)
      expect(look.cloud).toBeGreaterThanOrEqual(0)
      expect(look.cloud).toBeLessThanOrEqual(1)
      expect(look.cloudTint.every(Number.isFinite)).toBe(true)
      expect(Number.isFinite(look.gloss)).toBe(true)
    }
  })

  it('nameSeedKeptAcross guards non-finite nameSeed and seed values', () => {
    expect(nameSeedKeptAcross(0, 42)).toBe(-42)
    expect(nameSeedKeptAcross(17, 42)).toBe(17)
    expect(nameSeedKeptAcross(Number.NaN, 42)).toBe(-42)
    expect(nameSeedKeptAcross(0, Number.NaN)).toBe(-0)
    expect(Number.isFinite(nameSeedKeptAcross(Number.POSITIVE_INFINITY, Number.NaN))).toBe(true)
  })

  it('stepResonance and resonanceDrive never poison last camera pose or produce NaN on non-finite input', () => {
    expect(resonanceDrive(Number.NaN, Number.NaN, Number.NaN)).toBe(0)
    expect(resonanceDrive(5, Number.POSITIVE_INFINITY, 15)).toBeGreaterThan(0)

    const s: LandmarkResonance = {
      active: true, x: 0, y: 0, z: 0, kind: 0, seed: 1, radius: 15,
      distance: Infinity, speed: 0, swell: 0, clock: 0, effect: 1, gathered: 0, chorus: 1,
    }
    const last = { x: 0, y: 0, z: 0, set: false }

    // Initial valid step establishes camera tracking.
    stepResonance(s, 0.05, 5, 0, 0, last)
    expect(last.set).toBe(true)
    expect(s.distance).toBeCloseTo(5, 5)

    // Non-finite camera frame must not poison `last` or leave NaN in `s`.
    stepResonance(s, 0.05, Number.NaN, 0, 0, last)
    expect(s.distance).toBe(Infinity)
    expect(Number.isFinite(s.speed)).toBe(true)
    expect(Number.isFinite(s.swell)).toBe(true)
    expect(Number.isFinite(last.x)).toBe(true)

    // Subsequent valid frame resumes smoothly without NaN.
    stepResonance(s, 0.05, 6, 0, 0, last)
    expect(s.distance).toBeCloseTo(6, 5)
    expect(s.speed).toBeGreaterThan(0)
    expect(s.swell).toBeGreaterThan(0)

    // Large wrap-seam jump (>= 400 m/s) is ignored for speed smoothing.
    const speedBeforeSeam = s.speed
    stepResonance(s, 0.05, -2042, 0, 0, last)
    expect(s.speed).toBeCloseTo(speedBeforeSeam, 5)
  })

  it('limbEase helpers stay finite and recover cleanly after non-finite coordinates or timestamps', () => {
    const state: GroundClearanceState = { initialized: false, groundY: 0, lastX: 0, lastZ: 0, lastMs: 0 }
    expect(updateGroundClearance(state, 10, 20, 45, 1000)).toBe(45)

    // Non-finite x/z or timestamp must not corrupt state.lastX/Z/Ms.
    expect(updateGroundClearance(state, Number.NaN, 20, 80, Number.NaN)).toBe(45)
    expect(Number.isFinite(state.lastX)).toBe(true)
    expect(Number.isFinite(state.lastZ)).toBe(true)
    expect(Number.isFinite(state.lastMs)).toBe(true)

    // Next valid frame continues tracking terrain rise instead of staying frozen.
    const nextY = updateGroundClearance(state, 12, 20, 90, 1250)
    expect(nextY).toBeGreaterThan(45)
    expect(Number.isFinite(nextY)).toBe(true)

    expect(limbAngle(2500, Number.POSITIVE_INFINITY)).toBe(0)
    expect(limbAngle(Number.POSITIVE_INFINITY, 500)).toBe(0)
    expect(limbEaseFloor(2500, Number.NaN, 100)).toBe(Infinity)
    expect(Number.isFinite(limbEaseFloor(2500, 1024, Number.NaN))).toBe(true)

    const e = limbEase({
      height: Number.NaN,
      radius: 2500,
      halfTile: 1024,
      relief: 200,
      strength: 1,
      startDegrees: 18,
      groundHeight: 0,
    })
    expect(e.gain).toBe(0)
    expect(easedHeight(Number.NaN, 0.5)).toBe(0)
    expect(easedHeight(100, Number.NaN)).toBe(100)
    expect(easedHeight(100, 2)).toBe(0)
  })
})
