/**
 * The ripple field ping-pongs between two targets. A step must never sample the texture it
 * is rendering into: WebGPU rejects that bind group and WebGL reads undefined data. Resuming a field must preserve the ping-pong order at either parity.
 */
import { describe, it, expect } from 'vitest'
import * as T from 'three/webgpu'
import { Ripples, waterRipples, waterRippleSize } from '../../src/world/water/ripples'
import { waterRippleIsotropic } from '../../shared/params'
import { presetFor, type QualityLevel } from '../../src/core/quality'

/** Records, for every simulation draw, whether the bound target is also the sampled source. */
function harness() {
  const field = new Ripples()
  let target: T.RenderTarget | null = null
  const draws: boolean[] = []
  const cleared: T.RenderTarget[] = []
  const materials: T.Material[] = []
  const renderer = {
    getRenderTarget: () => target,
    setRenderTarget: (t: T.RenderTarget | null) => { target = t },
    getClearColor: (c: T.Color) => c, getClearAlpha: () => 1, setClearColor: () => {}, clear: () => { if(target) cleared.push(target) },
    render: (quad: T.QuadMesh) => { materials.push(quad.material as T.Material); draws.push(!!target && (field as any).source.value === target.texture) },
  }
  field.attach(renderer as unknown as T.WebGPURenderer)
  // The field sleeps until something disturbs the water, and a sleeping field draws nothing.
  // This test is about the awake field, so every step makes a splash first.
  const step = (count: number) => { for (let i = 0; i < count; i++) { field.disturb(0, 0, 2, 1); field.update(1 / 60, 0, 0) } }
  return { field, draws, step, cleared, materials }
}

const transitions: Record<string, (h: ReturnType<typeof harness>) => void> = {
  configure: h => h.field.configure(1024),
  'window resize': () => { waterRippleSize.value = ((waterRippleSize.value as number) === 128 ? 96 : 128) as typeof waterRippleSize.value },
  'disable then re-enable': h => { waterRipples.value = false; h.step(1); waterRipples.value = true },
}

describe('ripple buffer lifecycle', () => {
  it('keeps desktop water polish out of all phone presets and lower desktop levels', () => {
    for (const level of [0, 1, 2, 3, 4, 5] as QualityLevel[]) {
      for (const id of ['water.rippleIsotropic', 'water.meniscus', 'water.splashSheets']) {
        expect(Boolean(presetFor(level, 'mobile')[id])).toBe(false)
        expect(Boolean(presetFor(level, 'desktop')[id])).toBe(level >= 3)
      }
    }
  })
  it('changing the stencil does not wake the water, rebuild the solver or add passes', () => {
    const enabled = waterRipples.value, original = waterRippleIsotropic.value
    waterRipples.value = true
    const h = harness()
    try {
      h.field.prepareCovered()
      for (const active of [false, true]) {
        waterRippleIsotropic.value = active
        h.field.update(1 / 60, 0, 0)
      }
      expect(h.field.stats.passes).toBe(0)
      h.step(1)
      const passes = h.field.stats.passes
      waterRippleIsotropic.value = false
      h.step(1)
      expect(passes).toBeGreaterThan(0)
      expect(h.field.stats.passes).toBe(2 * passes)
      expect(new Set(h.materials).size).toBe(1)
    } finally {
      h.field.dispose()
      waterRipples.value = enabled
      waterRippleIsotropic.value = original
    }
  })
  it('initializes the placeholder ripple texture with LinearFilter so WebGPU never caches a Nearest sampler', () => {
    const field = new Ripples()
    const tex = (field as unknown as { source: { value: T.Texture } }).source.value
    expect(tex.minFilter).toBe(T.LinearFilter)
    expect(tex.magFilter).toBe(T.LinearFilter)
    expect(tex.wrapS).toBe(T.ClampToEdgeWrapping)
    expect(tex.wrapT).toBe(T.ClampToEdgeWrapping)
    expect(tex.generateMipmaps).toBe(false)
    field.dispose()
  })
  it('keeps the prepared solver asleep until the first wake and reuses it for that wake', () => {
    const enabled = waterRipples.value
    waterRipples.value = false
    const h = harness()
    try {
      h.field.prepareCovered()
      h.field.prepareCovered()
      h.field.update(1 / 60, 0, 0)
      expect(h.draws).toEqual([false])
      expect(h.field.stats.passes).toBe(0)
      waterRipples.value = true
      h.step(1)
      expect(h.field.stats.passes).toBeGreaterThan(0)
      expect(new Set(h.materials).size).toBe(1)
      expect(h.draws).not.toContain(true)
    } finally { h.field.dispose(); waterRipples.value = enabled }
  })
  for (const [name, change] of Object.entries(transitions)) for (const prior of [0, 1, 2, 3]) {
    it(`never samples its own render target after ${name}, ${prior} prior steps`, () => {
      const enabled = waterRipples.value, size = waterRippleSize.value
      waterRipples.value = true
      const h = harness()
      try {
        h.step(prior)
        const originalTargets = h.cleared.slice()
        h.cleared.length = 0
        change(h)
        h.step(4)
        expect(h.draws.length).toBeGreaterThanOrEqual(prior + 4)
        expect(h.draws).not.toContain(true)
        if (prior) {
          expect(new Set(h.materials).size).toBe(1)
          expect(h.cleared).toHaveLength(2)
          expect(h.cleared[0]).toBe(originalTargets[0])
          expect(h.cleared[1]).toBe(originalTargets[1])
        }
      } finally { h.field.dispose(); waterRipples.value = enabled; waterRippleSize.value = size }
    })
  }
})
