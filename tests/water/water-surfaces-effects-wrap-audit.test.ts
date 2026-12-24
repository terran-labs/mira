import * as T from 'three/webgpu'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { UnderwaterBubbles } from '../../src/world/water/bubbles'
import { Ripples, waterRipples } from '../../src/world/water/ripples'
import { SpraySim, sprayCapacity } from '../../src/world/water/spraySim'
import { newLensState, stepLens } from '../../src/world/water/underwaterCamera'
import { easeWake, underwaterLighting } from '../../src/world/water/waterEffectsMath'

describe('water surfaces & effects wrap-seam, deferred disposal, and non-finite guards', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('Ripples stamps swappable RenderTarget textures and defers target disposal across two rAFs in browser', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const prev = waterRipples.value
    waterRipples.value = true
    const field = new Ripples()
    let target: T.RenderTarget | null = null
    const renderer = {
      getRenderTarget: () => target,
      setRenderTarget: (t: T.RenderTarget | null) => { target = t },
      getClearColor: (c: T.Color) => c,
      getClearAlpha: () => 1,
      setClearColor: () => {},
      clear: () => {},
      render: () => {},
    }
    try {
      field.attach(renderer as unknown as T.WebGPURenderer)
      field.disturb(0, 0, 2, 1)
      field.update(1 / 60, 0, 0)
      const targets = (field as unknown as { targets: T.RenderTarget[] }).targets.slice()
      expect(targets).toHaveLength(2)
      expect(targets[0].texture.version).toBeGreaterThan(100)
      expect(targets[1].texture.version).toBeGreaterThan(targets[0].texture.version)
      const spies = targets.map(t => vi.spyOn(t, 'dispose'))

      field.dispose()
      // Disposal must not fire synchronously while a browser command buffer may still reference the texture.
      expect(spies[0]).not.toHaveBeenCalled()
      expect(spies[1]).not.toHaveBeenCalled()
      while (rafQueue.length) rafQueue.shift()!(16)
      expect(spies[0]).toHaveBeenCalledOnce()
      expect(spies[1]).toHaveBeenCalledOnce()
    } finally {
      waterRipples.value = prev
    }
  })

  it('Ripples ignores non-finite disturbances, splashes, dt, and camera coordinates without poisoning accumulator', () => {
    const prev = waterRipples.value
    waterRipples.value = true
    const field = new Ripples()
    let target: T.RenderTarget | null = null
    const renderer = {
      getRenderTarget: () => target,
      setRenderTarget: (t: T.RenderTarget | null) => { target = t },
      getClearColor: (c: T.Color) => c,
      getClearAlpha: () => 1,
      setClearColor: () => {},
      clear: () => {},
      render: () => {},
    }
    try {
      field.attach(renderer as unknown as T.WebGPURenderer)
      field.disturb(0, 0, 2, Number.NaN)
      field.disturb(Number.NaN, 0, 2, 1)
      field.splash(Number.NaN, 0, 2, 1)
      field.update(Number.NaN, 0, 0)
      field.update(1 / 60, Number.NaN, 0)
      expect(field.stats.passes).toBe(0)

      field.disturb(0, 0, 2, 1)
      field.update(1 / 60, 0, 0)
      expect(field.stats.passes).toBeGreaterThan(0)
    } finally {
      field.dispose()
      waterRipples.value = prev
    }
  })

  it('UnderwaterBubbles.breath wraps across the +-1024 m seam and ignores non-finite dt/inputs', () => {
    const scene = new T.Scene()
    const camera = new T.PerspectiveCamera()
    camera.position.set(-1023, -3, 1023)
    const terrain = {
      size: 2048,
      wrapSize: 2048,
      heightAt: () => -20,
      liquidKindAt: () => 'water' as const,
      liquidHeightAt: () => 0,
    }
    const bubbles = new UnderwaterBubbles(scene, terrain, camera)
    try {
      // 2.8 m across the toroidal seam from camera (-1023, 1023).
      bubbles.breath(1023, -3, -1023, 4)
      expect(bubbles.field.particles.length).toBeGreaterThan(0)
      for (const p of bubbles.field.particles) {
        expect(Math.hypot(p.x - camera.position.x, p.z - camera.position.z)).toBeLessThan(6)
      }
      // Non-finite dt must not poison bubble positions or carry accumulators.
      bubbles.trail(0, -3, 0, Number.NaN, Number.NaN)
      bubbles.jet(0, -3, 0, 0, 1, 0, 4, Number.NaN, Number.NaN)
      bubbles.fissures(Number.NaN)
      bubbles.update(Number.NaN, true, false, 0)
      for (const p of bubbles.field.particles) {
        expect(Number.isFinite(p.x + p.y + p.z + p.age)).toBe(true)
      }
    } finally {
      bubbles.dispose()
    }
  })

  it('stepLens, easeWake, underwaterLighting, and SpraySim stay finite on NaN inputs', () => {
    const lens = newLensState()
    expect(Number.isFinite(stepLens(lens, 1, 0, 1 / 60))).toBe(true)
    expect(Number.isFinite(stepLens(lens, -0.5, 0, Number.NaN))).toBe(true)
    expect(Number.isFinite(stepLens(lens, Number.NaN, 0, 1 / 60))).toBe(true)

    expect(easeWake(0.5, 1, Number.NaN)).toBe(0.5)
    expect(easeWake(Number.NaN, 1, 1 / 60)).toBeGreaterThanOrEqual(0)
    const light = underwaterLighting(Number.NaN, Number.NaN)
    expect(Number.isFinite(light.ambient)).toBe(true)
    expect(Number.isFinite(light.direct)).toBe(true)

    const sim = new SpraySim(sprayCapacity(1))
    sim.vehicle('v1', 0, 0, 0, 10, 0, 0, 0.5, 1 / 60, Number.NaN)
    sim.step(Number.NaN)
    const a = new Float32Array(256)
    const b = new Float32Array(256)
    const n = sim.packDroplets(a, b)
    for (let i = 0; i < n * 4; i++) {
      expect(Number.isFinite(a[i])).toBe(true)
      expect(Number.isFinite(b[i])).toBe(true)
    }
  })
})
