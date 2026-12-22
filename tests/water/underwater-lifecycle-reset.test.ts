import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import {
  Underwater,
  cameraMedium,
  cameraMediumFor,
  underwaterAmountForCamera,
  waterUnderwater,
} from '../../src/world/water/underwater'
import {
  drawnSeaNearNow,
  lensBlend,
  lensCoverNow,
  lensNearSeaNow,
  resetDrawnSea,
  updateDrawnSea,
} from '../../src/world/water/drawnSurface'
import { mireGlowUniforms } from '../../src/world/water/mireGlow'
import { waterSight } from '../../src/world/water/sight'
import { cameraInLava, cameraInWater } from '../../src/world/water/daylight'
import { Waterline, waterLensDrops } from '../../src/world/water/waterline'
import { Motes } from '../../src/world/water/motes'
import { Spray, waterSpray } from '../../src/world/water/spray'
import { Ripples } from '../../src/world/water/ripples'

afterEach(() => {
  resetDrawnSea()
  mireGlowUniforms.strength.value = 0
  waterUnderwater.value = true
})

describe('Underwater dunk-to-dry teleport and world-teardown lifecycle', () => {
  it('clears underwater blend, sky seam, lights, and lensBlend on the very first dry frame after a dunk-to-dry teleport', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const sun = new T.DirectionalLight(0xffffff, 2)
    const hemi = new T.HemisphereLight(0xffffff, 0x334455, 0.8)
    const sky = Object.assign(new T.Object3D(), {
      sunDirection: { value: new T.Vector3(0, 1, 0) },
      betaR: {},
      underwaterTint: { value: new T.Vector3() },
      underwaterAmount: 0,
      underwaterCamera: null as T.Camera | null,
    })
    scene.add(sun, hemi, sky)
    scene.environmentIntensity = 0.7

    let currentKind: 'water' | 'lava' | null = 'water'
    const terrain = {
      wrapSize: 2048,
      heightAt: () => -20,
      liquidKindAt: () => currentKind,
      liquidHeightAt: () => (currentKind ? 0 : -Infinity),
    } as unknown as Terrain

    const effect = new Underwater({ scene, camera } as Game, terrain)
    waterUnderwater.value = true
    try {
      camera.position.set(0, -6, 0)
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      expect(effect.amount).toBe(1)
      expect(underwaterAmountForCamera(camera)).toBe(1)
      expect(lensBlend.value).toBe(1)
      expect(sky.underwaterAmount).toBe(1)
      expect(sun.intensity).toBeLessThan(2)

      // Teleport straight from deep ocean to a dry hilltop 150 m away.
      currentKind = null
      camera.position.set(120, 45, -80)
      effect.update(1 / 60, 0)

      expect(effect.amount).toBe(0)
      expect(underwaterAmountForCamera(camera)).toBe(0)
      expect(cameraMedium().kind).toBe(null)
      expect(cameraMedium().amount).toBe(0)
      expect(cameraMediumFor(camera)?.kind).toBe(null)
      expect(cameraMediumFor(camera)?.amount).toBe(0)
      expect(lensBlend.value).toBe(0)
      expect(sky.underwaterAmount).toBe(0)
      expect(sun.intensity).toBe(2)
      expect(hemi.intensity).toBe(0.8)
      expect(scene.environmentIntensity).toBe(0.7)
      expect(cameraInWater.value).toBe(0)
    } finally {
      effect.dispose()
    }
  })

  it('clears lava state, orange light tint, and waterSight.lava on the very first dry frame after a lava-to-dry teleport and after smooth exit', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const sun = new T.DirectionalLight(0xffffff, 2)
    scene.add(sun)

    let currentKind: 'water' | 'lava' | null = 'lava'
    const terrain = {
      wrapSize: 2048,
      heightAt: () => -10,
      liquidKindAt: () => currentKind,
      liquidHeightAt: () => (currentKind ? 0 : -Infinity),
    } as unknown as Terrain

    const effect = new Underwater({ scene, camera } as Game, terrain)
    waterUnderwater.value = true
    try {
      camera.position.set(10, -4, 10)
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      expect(effect.amount).toBe(1)
      expect(waterSight.lava).toBe(1)
      expect(sun.color.b).toBeLessThan(0.5)

      // Teleport straight to dry high ground.
      currentKind = null
      camera.position.set(10, 60, 10)
      effect.update(1 / 60, 0)

      expect(effect.amount).toBe(0)
      expect(waterSight.lava).toBe(0)
      expect(cameraInLava.value).toBe(0)
      expect(sun.color.r).toBeCloseTo(1, 5)
      expect(sun.color.g).toBeCloseTo(1, 5)
      expect(sun.color.b).toBeCloseTo(1, 5)
      expect(sun.intensity).toBe(2)

      // Re-submerge in lava, then smoothly rise out (< 8 m) onto dry land and verify waterSight.lava clears once settled.
      currentKind = 'lava'
      camera.position.set(10, -3, 10)
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      expect(waterSight.lava).toBe(1)

      currentKind = null
      camera.position.set(10, 2, 10)
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      expect(effect.amount).toBe(0)
      expect(waterSight.lava).toBe(0)
    } finally {
      effect.dispose()
    }
  })

  it('does not treat a toroidal tile-wrap crossing as a camera teleport', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const terrain = {
      wrapSize: 2048,
      heightAt: () => -20,
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => 0,
    } as unknown as Terrain

    const effect = new Underwater({ scene, camera } as Game, terrain)
    waterUnderwater.value = true
    try {
      camera.position.set(1023.5, -2, 0)
      for (let i = 0; i < 30; i++) effect.update(1 / 60, 0)
      expect(effect.amount).toBe(1)

      // Cross the +/-1024 m world tile seam while gently breaching just above the surface.
      camera.position.set(-1023.5, 0.3, 0)
      effect.update(1 / 60, 0)
      // Must ease smoothly rather than snapping to 0 on a 2 m wrapped step.
      expect(effect.amount).toBeGreaterThan(0.8)
    } finally {
      effect.dispose()
    }
  })

  it('clears drawn-sea waterline state, lensBlend, and mireGlowUniforms on Underwater.dispose()', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    camera.position.set(0, -0.2, 0)
    camera.updateMatrixWorld()

    const terrain = {
      wrapSize: 2048,
      heightAt: () => -20,
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => 0,
    } as unknown as Terrain

    const effect = new Underwater({ scene, camera } as Game, terrain)
    waterUnderwater.value = true
    try {
      updateDrawnSea({
        level: 0,
        components: [],
        shoal: 1,
        lensDepth: 20,
        cell: 1,
        near: true,
        liquid: 'water',
        camX: 0,
        camZ: 0,
      })
      for (let i = 0; i < 15; i++) effect.update(1 / 60, 0)
      mireGlowUniforms.strength.value = 0.85

      expect(lensNearSeaNow()).toBe(true)
      expect(drawnSeaNearNow()).toBe(true)
      expect(lensBlend.value).toBeGreaterThan(0)
      expect(lensCoverNow(camera)).not.toBeNull()

      effect.dispose()

      expect(lensNearSeaNow()).toBe(false)
      expect(drawnSeaNearNow()).toBe(false)
      expect(lensCoverNow(camera)).toBeNull()
      expect(lensBlend.value).toBe(0)
      expect(mireGlowUniforms.strength.value).toBe(0)
      expect(cameraMedium().amount).toBe(0)
      expect(cameraMedium().kind).toBeNull()
      expect(underwaterAmountForCamera(camera)).toBe(0)
    } finally {
      effect.dispose()
    }
  })

  it('clears underwater, waterline, motes, and spray state on in-page world reset without discarding compiled batches', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera(60, 16 / 9, 0.1, 1000)
    const terrain = {
      wrapSize: 2048,
      heightAt: () => -20,
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => 0,
    } as unknown as Terrain

    const prevDrops = waterLensDrops.value
    const prevSpray = waterSpray.value
    waterUnderwater.value = true
    waterLensDrops.value = 1
    waterSpray.value = true

    const effect = new Underwater({ scene, camera } as Game, terrain)
    const waterline = new Waterline(scene)
    const motes = new Motes(scene)
    const ripples = new Ripples()
    const spray = new Spray(scene, ripples, terrain)
    try {
      camera.position.set(0, -4, 0)
      for (let i = 0; i < 20; i++) effect.update(1 / 60, 0)
      waterline.update(camera, 0, 'water', new T.Color(0.1, 0.4, 0.5), 1 / 60, 0)
      motes.update('water', 1, new T.Color(0.1, 0.4, 0.5))
      spray.impact(new T.Vector3(0, 0, 0), 12)
      expect(effect.amount).toBe(1)
      expect(motes.count).toBeGreaterThan(0)
      expect(spray.state!.dropletCount).toBeGreaterThan(0)
      expect(spray.state!.ringCount).toBeGreaterThan(0)

      // Simulate terrain.onRegenerate world switch.
      effect.reset()
      waterline.reset()
      motes.clear()
      spray.clear()
      ripples.clear()

      expect(effect.amount).toBe(0)
      expect(underwaterAmountForCamera(camera)).toBe(0)
      expect(lensBlend.value).toBe(0)
      expect(lensNearSeaNow()).toBe(false)
      expect(motes.count).toBe(0)
      expect(spray.state!.dropletCount).toBe(0)
      expect(spray.state!.ringCount).toBe(0)
      expect(spray.meshes.length).toBe(2)

      // After reset, entering a dry world must not trigger stale surfacing droplets from the previous world.
      camera.position.set(0, 20, 0)
      waterline.update(camera, -Infinity, null, new T.Color(0.1, 0.4, 0.5), 1 / 60, 0)
      expect(waterline.mesh.visible).toBe(false)
    } finally {
      waterLensDrops.value = prevDrops
      waterSpray.value = prevSpray
      spray.dispose()
      ripples.dispose()
      motes.dispose()
      waterline.dispose()
      effect.dispose()
    }
  })
})
