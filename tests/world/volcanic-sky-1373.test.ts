import { afterEach, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params, VOLCANIC_SKIES, volcanicSkyRegime } from '../../shared/params'
import { presetFor, qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyStartWorld } from '../../src/core/startWorld'
import { applyPlanet } from '../../src/world/planets'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { discharge, volcanicSky } from '../../src/world/weather/volcanicSky'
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
