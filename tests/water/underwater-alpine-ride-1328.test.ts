/**
 * Regression invariants for #1328: Alpine pond underwater optics, Ride camera per-pixel waterline
 * splitting, elevated pond caustics, and PostChain base-graph meniscus preservation.
 *
 * Bugs caught:
 * - Ride camera disables per-pixel waterline splitting on elevated Alpine ponds and Tropic ocean.
 * - High-noon underwater tint/scatter on low-exposure Alpine worlds crushes to pitch black after
 *   scene toneMappingExposure (~0.1425 at noon) and ACES filmic tone mapping.
 * - Tropic ocean or night underwater exposure scaling drifts away from 1.0.
 * - Elevated pond causticLevel falls back to sea level (0 or -1e9) when straddling the surface.
 * - PostChain `graph base` drops waterline meniscus blur / evalPostWaterSurface when shed.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { afterAll, afterEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { vec3 } from 'three/tsl'
import { undersideLighting } from '../../src/world/water/underside'
import { sumOf } from '../lib/shaderSum'
import { applyPlanet } from '../../src/world/planets'
import '../../src/world/terrain/settings'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import {
  GLACIAL_SCATTER,
  TROPICAL_SCATTER,
  UNDERWATER_REF_EXPOSURE,
  luminance,
  underwaterExposureScale,
  underwaterLook,
} from '../../src/world/water/waterEffectsMath'
import {
  lensCockpitDryNow,
  lensCoverNow,
  lensNearSeaNow,
  resetDrawnSea,
  setLensCamera,
  setLensCockpitDry,
  updateDrawnSea,
} from '../../src/world/water/drawnSurface'
import { Underwater, waterUnderwater } from '../../src/world/water/underwater'
import { COCKPIT_VOLUMES, setCutoutSubject, syncCutout } from '../../src/world/water/vehicleCutout'
import { waterVehicleCutout } from '../../src/world/water/params'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

function acesFilmic(x: number): number {
  const v = Math.max(0, x)
  return Math.min(1, Math.max(0, (v * (2.51 * v + 0.03)) / (v * (2.43 * v + 0.59) + 0.14)))
}

function linearToSrgb(v: number): number {
  const c = Math.min(1, Math.max(0, v))
  return c <= 0.0031308 ? c * 12.92 : 1.055 * Math.pow(c, 1 / 2.4) - 0.055
}

function makeVehicleAt(x: number, y: number, z: number): THREE.Object3D {
  const o = new THREE.Object3D()
  o.position.set(x, y, z)
  o.updateMatrixWorld(true)
  return o
}

function makeAlpinePondTerrain(pondY: number, groundY: number) {
  applyPlanet('alpine', 105754, { nameSeed: 1, fresh: true })
  const settings = currentTerrainSettings()
  const data = {
    size: 2048,
    settings,
    lava: {
      lake: null,
      rivers: [],
      pools: [{ x: 180, z: 0, radius: 30, surface: pondY, floor: groundY }],
    },
  }
  return {
    data,
    heightAt: () => groundY,
    liquidKindAt: () => 'water' as const,
    liquidHeightAt: () => pondY,
    liquidLevelAt: () => pondY,
  } as unknown as Terrain
}

function makeTropicOceanTerrain(seaY = 0, groundY = -8) {
  applyPlanet('archipelago', 1, { nameSeed: 1, fresh: true })
  const settings = currentTerrainSettings()
  const data = {
    size: 2048,
    settings,
    lava: { lake: null, rivers: [], pools: [] },
  }
  return {
    data,
    heightAt: () => groundY,
    liquidKindAt: () => 'water' as const,
    liquidHeightAt: () => seaY,
    liquidLevelAt: () => seaY,
  } as unknown as Terrain
}

afterEach(() => {
  setCutoutSubject(null)
  setLensCockpitDry(false)
  resetDrawnSea()
  waterVehicleCutout.value = waterVehicleCutout.def.default
  waterUnderwater.value = true
})

afterAll(() => {
  applyPlanet('volcanic', 1, { nameSeed: 0 })
})

describe('issue #1328: Alpine elevated pond & Ride camera per-pixel underwater optics', () => {
  it('keeps per-pixel waterline splitting and causticLevel active on elevated Alpine ponds in BOTH Orbit and Ride cameras', () => {
    const POND_Y = 9.02
    const GROUND_Y = 6.2
    const terrain = makeAlpinePondTerrain(POND_Y, GROUND_Y)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 10, 0.1, 500)
    const sky = Object.assign(new THREE.Object3D(), {
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      betaR: {},
      underwaterTint: { value: new THREE.Vector3() },
      underwaterAmount: 0,
      underwaterCamera: null as THREE.Camera | null,
      underwaterShaftState: { value: new THREE.Vector2() },
    })
    scene.add(sky)
    const renderer = { toneMappingExposure: 0.1425 }
    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      setLensCamera(camera)

      // 1. Orbit camera straddling the elevated Alpine pond surface (y = 9.02 m)
      camera.position.set(178.1, POND_Y, 4.5)
      camera.lookAt(180.7, POND_Y, -12)
      camera.updateMatrixWorld(true)
      underwater.update(1 / 60, 0, 'water', POND_Y)
      expect(lensCockpitDryNow()).toBe(false)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')
      expect(sky.underwaterShaftState.value.x).toBeCloseTo(POND_Y, 2)
      expect(sky.underwaterShaftState.value.y).toBeGreaterThan(0.5)

      // 2. Ride camera inside Buggy cockpit straddling the same elevated Alpine pond surface
      const buggyObj = makeVehicleAt(178.1, POND_Y - 0.94, 4.5)
      setCutoutSubject(() => ({ kind: 'buggy', object: buggyObj, cockpitCutout: () => COCKPIT_VOLUMES.buggy }))
      waterVehicleCutout.value = 1
      camera.position.set(178.1, POND_Y, 4.5)
      camera.lookAt(180.7, POND_Y, -12)
      camera.updateMatrixWorld(true)
      expect(syncCutout()).toBe(true)

      underwater.update(1 / 60, 0, 'water', POND_Y)
      expect(lensCockpitDryNow()).toBe(true)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')
      expect(sky.underwaterShaftState.value.x).toBeCloseTo(POND_Y, 2)
      expect(sky.underwaterShaftState.value.y).toBeGreaterThan(0.5)
    } finally {
      underwater.dispose()
    }
  })

  it('keeps Tropic ocean per-pixel waterline splitting and tint invariant in BOTH Orbit and Ride cameras', () => {
    const SEA_Y = 0
    const terrain = makeTropicOceanTerrain(SEA_Y, -8)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 10, 0.1, 500)
    const sky = Object.assign(new THREE.Object3D(), {
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      betaR: {},
      underwaterTint: { value: new THREE.Vector3() },
      underwaterAmount: 0,
      underwaterCamera: null as THREE.Camera | null,
      underwaterShaftState: { value: new THREE.Vector2() },
    })
    scene.add(sky)
    const renderer = { toneMappingExposure: 0.2103 }
    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      setLensCamera(camera)
      updateDrawnSea({ level: SEA_Y, components: [], shoal: 0, cell: 1, near: true })

      // Orbit split
      camera.position.set(0, SEA_Y, 0)
      camera.lookAt(0, SEA_Y, -20)
      camera.updateMatrixWorld(true)
      underwater.update(1 / 60, 0, 'water', SEA_Y)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')
      expect(underwaterExposureScale(renderer.toneMappingExposure)).toBe(1)

      // Ride split on Tropic ocean
      const buggyObj = makeVehicleAt(0, SEA_Y - 0.94, 0)
      setCutoutSubject(() => ({ kind: 'buggy', object: buggyObj, cockpitCutout: () => COCKPIT_VOLUMES.buggy }))
      camera.position.set(0, SEA_Y, 0)
      camera.lookAt(0, SEA_Y, -20)
      camera.updateMatrixWorld(true)
      underwater.update(1 / 60, 0, 'water', SEA_Y)
      expect(lensCockpitDryNow()).toBe(true)
      expect(lensNearSeaNow()).toBe(true)
      expect(lensCoverNow(camera)).toBe('split')

      // Tropic noon underwater tint matches TROPICAL_SCATTER with zero unintended exposure distortion
      const expected = underwaterLook(0, {
        brightness: 1, visibility: 38, daylight: 1,
        shallow: [0.028, 0.55, 0.51], deep: [0.003, 0.035, 0.12],
        scatter: TROPICAL_SCATTER,
      }, undefined, 1)
      expect(underwater.tintColour.g).toBeCloseTo(expected.green, 1)
    } finally {
      underwater.dispose()
    }
  })

  it('keeps high-noon Alpine underwater tint bright and glacial (never pitch-black) after scene exposure and ACES', () => {
    // Verify exposure scale invariants: lifts low daytime exposure, leaves Tropic (~0.21) and night (>0.21) at 1.
    expect(underwaterExposureScale(0.1425)).toBeCloseTo(UNDERWATER_REF_EXPOSURE / 0.1425, 3)
    expect(underwaterExposureScale(0.2103)).toBe(1)
    expect(underwaterExposureScale(1.2)).toBe(1)
    expect(underwaterExposureScale(undefined)).toBe(1)

    const POND_Y = 9.02
    const terrain = makeAlpinePondTerrain(POND_Y, 5.8)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 16 / 10, 0.1, 500)
    const sky = Object.assign(new THREE.Object3D(), {
      sunDirection: { value: new THREE.Vector3(0, 1, 0) },
      betaR: {},
      underwaterTint: { value: new THREE.Vector3() },
      underwaterAmount: 0,
      underwaterCamera: null as THREE.Camera | null,
      underwaterShaftState: { value: new THREE.Vector2() },
    })
    scene.add(sky)
    const alpineNoonExposure = 0.1425
    const renderer = { toneMappingExposure: alpineNoonExposure }
    const underwater = new Underwater({ scene, camera, renderer } as unknown as Game, terrain)
    try {
      setLensCamera(camera)
      camera.position.set(180.7, POND_Y - 1.5, -7.7)
      camera.lookAt(180.7, POND_Y - 1.5, -20)
      camera.updateMatrixWorld(true)
      for (let i = 0; i < 30; i++) underwater.update(1 / 60, 0, 'water', POND_Y)

      const c = underwater.tintColour
      const exposedR = c.r * alpineNoonExposure
      const exposedG = c.g * alpineNoonExposure
      const exposedB = c.b * alpineNoonExposure
      const srgbR = linearToSrgb(acesFilmic(exposedR))
      const srgbG = linearToSrgb(acesFilmic(exposedG))
      const srgbB = linearToSrgb(acesFilmic(exposedB))
      const srgbLuma = luminance(srgbR, srgbG, srgbB)

      // Previously crushed to sRGB ~(0.02, 0.12, 0.11) (luma ~0.10 -> pitch black).
      // Must stay clearly sunlit glacial emerald-teal (sRGB luma >= 0.25, green >= 0.28),
      // while staying distinctly cooler/less neon-cyan than Tropic's shallow scatter.
      expect(srgbG).toBeGreaterThanOrEqual(0.28)
      expect(srgbB).toBeGreaterThanOrEqual(0.26)
      expect(srgbLuma).toBeGreaterThanOrEqual(0.25)
      expect(GLACIAL_SCATTER.shallow[1]).toBeLessThan(TROPICAL_SCATTER.shallow[1])
      expect(sky.underwaterTint.value.y).toBeCloseTo(c.g, 4)
    } finally {
      underwater.dispose()
    }
  })

  it('keeps waterline meniscus blur and evalPostWaterSurface active in PostChain graph base and calm pond underside lifted', () => {
    const postSrc = readFileSync(resolve('src/fx/post/PostChain.ts'), 'utf8')
    expect(postSrc).toContain("const needsPw = Boolean(needsSharedVis || focusOn || tier !== 'off' || sunProbeOn)")
    expect(postSrc).toContain("if (tier !== 'off')")
    expect(postSrc).toContain("(u.meniscus.value as THREE.Vector2).set(cover === 'split' ? waterMeniscusBlur.value : 0, meniscusWidth)")

    const dark = vec3(0.001, 0.002, 0.003)
    const pond = undersideLighting(dark, dark, true)
    const sea = undersideLighting(dark, dark, false)
    for (const channel of ['shallow', 'deep'] as const) {
      expect(sumOf(sea[channel])).toEqual(sumOf(dark))
      expect(sumOf(pond[channel])[1]).toBeGreaterThan(sumOf(dark)[1])
    }
  })
})
