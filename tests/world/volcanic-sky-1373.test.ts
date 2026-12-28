import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, VOLCANIC_SKIES, VOLCANIC_SKY_SETTINGS, volcanicSkyRegime, volcanicStormRate } from '../../shared/params'
import { skyVolcanicSteps } from '../../src/world/sky/skyParams'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyStartWorld } from '../../src/core/startWorld'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { discharge, ringAxis, seedShift, skySeed, volcanicLight, volcanicSky } from '../../src/world/weather/volcanicSky'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

const initial = params.snapshot('all')
afterEach(() => params.applySnapshot(initial, 'preset'))

describe('Obsidian skies (#1373)', () => {
  it('shares a stable selection and a finite room-clock flash across clients', () => {
    const seen = new Set<number>()
    for (let seed = 1; seed < 100; seed++) {
      const mode = volcanicSky(5, seed, 0)
      expect(volcanicSky(5, seed, 0)).toBe(mode)
      seen.add(mode)
      expect([3, 4]).toContain(volcanicSky(0, seed, 0))
    }
    expect(seen).toEqual(new Set([1, 2, 3, 4]))
    let lit = false, quiet = false
    for (let i = 0; i < 720; i++) {
      const t = 1798307700 + i / 60
      const event = discharge(t, 47)
      expect(event).toEqual(discharge(t, 47))
      expect(Object.values(event).every(Number.isFinite)).toBe(true)
      if (event.flash > 0) lit = true
      if (event.age < 0 && !event.flash) quiet = true
    }
    expect(lit && quiet).toBe(true)
  })

  it('takes named links, resets the previous choice on travel and ignores it off-world', () => {
    expect(volcanicSkyRegime.def.scope).toBe('world')
    for (const [index, name] of VOLCANIC_SKIES.entries()) {
      applyStartWorld(new URLSearchParams({ planet: 'obsidian', seed: '47', 'weather.volcanicSkyRegime': name }), null)
      expect(volcanicSkyRegime.value).toBe(index)
      if (index) expect(volcanicSky()).toBe(index)
      for (const look of [1, 2, 3, 4, 6, 7, 8, 9]) expect(volcanicSky(look)).toBe(0)
      applyPlanet('volcanic', 47)
      expect(volcanicSkyRegime.value).toBe(0)
    }
  })

  it('lights the sky with finite values whatever the lights and the exposure are', () => {
    // A non-finite light here would paint the whole dome black or white on every client.
    const vec = () => ({ v: [0, 0, 0, 0], set(x: number, y: number, z: number, w: number) { this.v = [x, y, z, w] } })
    const out = { key: vec(), fill: vec(), bounce: vec() }
    const dark = { r: 0, g: 0, b: 0 }, noon = { r: 4, g: 3.8, b: 3.5 }, bad = { r: NaN, g: Infinity, b: -2 }
    for (const key of [dark, noon, bad]) for (const exposure of [0, 0.05, 0.6, 40, NaN]) for (const inspect of [0, 1, 2]) {
      volcanicLight(out, key, noon, bad, exposure, 1, 1, 1, inspect)
      for (const v of [...out.key.v, ...out.fill.v, ...out.bounce.v]) expect(Number.isFinite(v) && v >= 0).toBe(true)
      // Light only shows no glow; glow only shows no reflected light.
      if (inspect === 1) expect(out.key.v[3]).toBe(0)
      if (inspect === 2) expect(out.fill.v.slice(0, 3)).toEqual([0, 0, 0])
    }
    // Noon is brighter on the cloud than no light at all: the colours are not fixed.
    volcanicLight(out, noon, noon, dark, 0.6, 1, 1, 1)
    const lit = out.key.v[0]
    volcanicLight(out, dark, dark, dark, 0.6, 1, 1, 1)
    expect(lit).toBeGreaterThan(out.key.v[0])
  })

  it('keeps the first ring and storm until a setting is touched, and thunder inside its stroke window', () => {
    const axis = { v: [0, 0, 0, 0], set(x: number, y: number, z: number, w: number) { this.v = [x, y, z, w] } }
    ringAxis(axis, 0, 0)
    for (const [i, v] of [0.25, 0.84, 0.51, 0].entries()) expect(axis.v[i]).toBeCloseTo(v, 6)
    ringAxis(axis, 20, 812)
    expect(axis.v.every(Number.isFinite)).toBe(true)
    expect(Math.hypot(axis.v[0], axis.v[1], axis.v[2])).toBeCloseTo(Math.hypot(0.25, 0.84, 0.51), 6)
    expect(seedShift(0)).toBe(0)
    // A sky seed moves the shapes and never the choice of sky.
    expect(skySeed(0, 47)).toBe(47)
    expect(skySeed(812, 47)).toBe(812)
    // The audio starts thunder up to 2.1 s after a stroke begins and reads the same window.
    for (const rate of [volcanicStormRate.def.min!, 1, volcanicStormRate.def.max!, 99, NaN]) {
      const window = 12 / Math.min(volcanicStormRate.def.max!, Math.max(volcanicStormRate.def.min!, Number.isFinite(rate) ? rate : 1))
      for (let cycle = 0; cycle < 200; cycle++) {
        const end = discharge((cycle + 1) * window - 1e-6, 47, rate)
        expect(end.cycle).toBe(cycle)
        expect(end.age).toBeGreaterThan(2.1 + 0.25)
      }
    }
  })

  it('draws the flat sky at Minimal and Low, never more on a phone, and resets its settings on travel', () => {
    for (const profile of ['desktop', 'mobile'] as const) {
      const steps = [0, 1, 2, 3, 4, 5].map(level => Number(presetFor(level as 0, profile)[skyVolcanicSteps.def.id]))
      expect(steps.slice(0, 2)).toEqual([0, 0])
      for (let i = 1; i < 6; i++) expect(steps[i]).toBeGreaterThanOrEqual(steps[i - 1])
      expect(Math.max(...steps)).toBeLessThanOrEqual(profile === 'mobile' ? 8 : 12)
    }
    applyPlanet('obsidian', 47)
    for (const id of VOLCANIC_SKY_SETTINGS) {
      const def = params.get(id)!.def
      params.set(id, def.max as number)
    }
    applyPlanet('volcanic', 47)
    for (const id of VOLCANIC_SKY_SETTINGS) expect(params.get(id)!.value, id).toBe(params.get(id)!.def.default)
  })

  it('changes the cached graph on travel and keeps every volcanic node out of other skies', () => {
    params.set(qualityProfile.def.id, 1)
    params.set(qualityLevel.def.id, 2)
    params.applySnapshot(presetFor(2, 'mobile'), 'preset')
    const sky = new AlienSkyMesh()
    try {
      const mat = sky.material as T.NodeMaterial
      const keys = new Set<string>()
      for (const id of ['alpine', 'obsidian', 'swamp', 'volcanic', 'ice', 'alpine']) {
        applyPlanet(id, 47)
        const modes = id === 'obsidian' ? [1, 2, 3, 4] : [0]
        for (const mode of modes) {
          params.set(volcanicSkyRegime.def.id, mode)
          sky.syncShaderFeatures()
          const active = id === 'obsidian' || id === 'volcanic'
          if (mode) keys.add(mat.customProgramCacheKey())
          for (const backend of mode ? ['f16', 'f32', 'glsl'] : ['f16']) {
            const lang = backend === 'glsl' ? 'glsl' : 'wgsl'
            const { vertex, fragment } = buildStages(sky, lang === 'wgsl' ? T.WGSLNodeBuilder : T.GLSLNodeBuilder,
              [], backend === 'f16' ? ['shader-f16'] : [])
            // The shared lint also reserves GLSL's "out" in WGSL. Only the existing
            // ice halo uses that spelling (as in sky-auto-drop-latch-wave45a).
            const errors = shaderScopeErrors(vertex, fragment, lang)
            const relevant = backend === 'f16' ? errors.filter(e => !e.includes("reserved keyword 'out'")) : errors
            expect(relevant, id + ' ' + backend + ' ' + mode).toEqual([])
            expect(fragment.includes('volcanicRadiance')).toBe(active)
          }
        }
      }
      expect(keys.size).toBe(4)
    } finally {
      sky.geometry.dispose()
      ;(sky.material as T.Material).dispose()
    }
  })
})
