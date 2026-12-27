// #685 Fire history in Fire's terrain shader. What must stay true: with the history loaded, Fire's
// terrain material compiles cleanly (no scope errors) on WGSL f16, WGSL f32 and GLSL, at the mobile
// and desktop profiles; it shares the lava-bank DataArrayTexture binding (zero extra sampled
// textures on Volcanic Ultra, #772); and its fragment stage stays within WebGPU's default limits of
// sampled textures and samplers.
import * as T from 'three/webgpu'
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { qualityLevel, qualityProfile } from '../../src/core/quality'
import { applyPlanet } from '../../src/world/planets'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { fireHistoryTexture, setFireHistory, terrainFireHistory } from '../../src/world/terrain/fireHistoryShading'
import type { FireHistory } from '../../src/world/terrain/fireHistory'
import { shaderScopeErrors } from '../lib/shaderScope'

/** WebGPU's guaranteed per-stage limits (maxSampledTexturesPerShaderStage, maxSamplersPerShaderStage). */
const WEBGPU_MIN_SAMPLED_TEXTURES = 16
const WEBGPU_MIN_SAMPLERS = 16

type Built = { vs: string; fs: string; historyBindings: number; historyNames: string[]; fragmentTextures: number; fragmentSamplers: number }

function build(mesh: T.Mesh, Builder: typeof T.WGSLNodeBuilder | typeof T.GLSLNodeBuilder, f16: boolean, history: T.Texture): Built {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (name: string) => f16 && name === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new T.Scene()
  const camera = new T.PerspectiveCamera()
  const sky = new T.HemisphereLight()
  scene.add(mesh, sky)
  try {
    type Binding = { name?: string; texture?: T.Texture; isSampler?: boolean; isSampledTexture?: boolean; visibility?: number }
    const b = new Builder(mesh, renderer) as unknown as {
      getBindings(): Array<{ bindings: Binding[] }>
      scene: T.Scene; camera: T.Camera; lightsNode: T.LightsNode; build(): void; vertexShader: string; fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new T.LightsNode().setLights([sky])
    b.build()
    const all = b.getBindings().flatMap(g => g.bindings)
    const FRAGMENT = 2 // GPUShaderStage.FRAGMENT
    const inFragment = (x: Binding) => x.visibility === undefined || (x.visibility & FRAGMENT) !== 0
    return {
      vs: b.vertexShader, fs: b.fragmentShader,
      historyBindings: all.filter(x => x.texture === history && x.isSampledTexture).length,
      historyNames: all.filter(x => x.texture === history && x.isSampledTexture && x.name).map(x => x.name!),
      fragmentTextures: all.filter(x => x.isSampledTexture && inFragment(x)).length,
      // A combined texture binding counts as its sampler too; a separate sampler binding counts once.
      fragmentSamplers: all.filter(x => (x.isSampler || x.isSampledTexture) && inFragment(x)).length,
    }
  } finally {
    scene.remove(mesh)
  }
}

/** How many times the fragment stage reads the history texture: by the bound name, not a pinned one. */
function historySamples(fs: string, lang: 'wgsl' | 'glsl', names: string[]): number {
  let n = 0
  for (const name of names) {
    const re = lang === 'wgsl'
      ? new RegExp(`(?:textureSample\\w*|sharedReadLayer)\\(\\s*${name}\\b`, 'g')
      : new RegExp(`texture\\w*\\(\\s*${name}\\b`, 'g')
    n += (fs.match(re) ?? []).length
  }
  return n
}

const fake = (n: number): FireHistory => {
  const texels = new Uint8Array(n * n * 4)
  for (let i = 0; i < texels.length; i += 4) { texels[i] = 120; texels[i + 1] = 60; texels[i + 2] = 30; texels[i + 3] = 200 }
  return { n, cell: 8, size: n * 8, texels, sources: [] }
}

afterEach(() => {
  setFireHistory(null)
  params.set(terrainFireHistory.def.id, 0)
  params.set(qualityProfile.def.id, qualityProfile.def.default)
  params.set(qualityLevel.def.id, qualityLevel.def.default)
})

describe('Fire history in the terrain shader', () => {
  it.each([['mobile', 1], ['desktop', 2]] as const)('compiles on %s within the binding limits, sharing one array binding with lava banks', (_label, profile) => {
    params.set(qualityProfile.def.id, profile)
    params.set(qualityLevel.def.id, 3)
    applyPlanet('volcanic', 569795)
    const ts = currentTerrainSettings()
    setFireHistory(fake(32))
    params.set(terrainFireHistory.def.id, 1)
    const history = fireHistoryTexture()
    const tm = createTerrainMaterial()
    tm.setLook(ts.look, true, true, 99999)
    tm.setLavaBanks()
    const g = new T.PlaneGeometry(10, 10)
    const count = g.attributes.position.count
    for (const a of ['road', 'cavity', 'volcanic']) g.setAttribute(a, new T.BufferAttribute(new Float32Array(count), 1))
    const mesh = new T.Mesh(g, tm.material)
    try {
      const report: Record<string, unknown> = {}
      for (const [label, Builder, f16, lang] of [
        ['wgsl-f16', T.WGSLNodeBuilder, true, 'wgsl'],
        ['wgsl-f32', T.WGSLNodeBuilder, false, 'wgsl'],
        ['glsl', T.GLSLNodeBuilder, false, 'glsl'],
      ] as const) {
        const r = build(mesh, Builder, f16, history)
        expect(shaderScopeErrors(r.vs, r.fs, lang), `${_label} ${label}`).toEqual([])
        // Shared bankMap DataArrayTexture binding: exactly 1 binding serves both lavaBanks and fireHistory.
        expect(r.historyBindings, `${_label} ${label} shares one bank/history binding`).toBe(1)
        expect(r.fragmentTextures, `${_label} ${label} sampled textures`).toBeLessThanOrEqual(WEBGPU_MIN_SAMPLED_TEXTURES)
        expect(r.fragmentSamplers, `${_label} ${label} samplers`).toBeLessThanOrEqual(WEBGPU_MIN_SAMPLERS)
        const reads = historySamples(r.fs, lang, r.historyNames)
        expect(reads, `${_label} ${label} reads the bank/history array`).toBeGreaterThanOrEqual(1)
        report[label] = { historyBindings: r.historyBindings, historySampleCalls: reads, fragmentTextures: r.fragmentTextures, fragmentSamplers: r.fragmentSamplers }
      }
      console.log(`[fire-history-shader] ${_label}`, JSON.stringify(report))
    } finally {
      g.dispose()
      tm.dispose()
    }
  })
})
