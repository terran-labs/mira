/**
 * The Mire's mud surface (#919) is in the ground's shader on the Mire with its look on, and nowhere else.
 *
 * The bugs this catches: a phone that enters Alpine, the Tropics or Mars waits on, and then pays for,
 * mud it can never see; a player who travels from the Mire takes the mud along, or comes back to a
 * shore without it; and turning the look off leaves its cost behind. The grass, whose roots take the ground's
 * colour, is held to the same: no other world's grass carries a word of the Mire's shore.
 *
 * The ground is built as texture-budget-772.test.ts builds it, in the real lit scene, and its fragment
 * shader is read as text. The mud's two loops name their counters, so its text can be told by name.
 *
 * A right shader is not enough: three keeps drawing a rebuilt material's old one unless the material's cache
 * key changed too. The first film of this gate showed the Mire's colours on the beta's ground for that reason.
 */
import { afterAll, describe, expect, it } from 'vitest'
import * as T from 'three/webgpu'
import { params } from '../../shared/params'
import '../../src/world/terrain/settings'
import { mireWetland } from '../../shared/previewParams'
import { presetFor, qualityLevel, qualityProfile, type QualityLevel } from '../../src/core/quality'
import { BASELINE_SAMPLED_TEXTURES, noteGrantedSampledTextures } from '../../src/core/textureBudget'
import { ClipmapField } from '../../src/world/terrain/clipmapField'
import { createTerrainMaterial } from '../../src/world/terrain/material'
import { createEnvironment } from '../../src/world/Environment'
import { GroundCover } from '../../src/world/terrain/groundcover'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { sharedTerrain } from './sharedTerrain'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'

const saved = params.snapshot('all')
afterAll(() => { params.applySnapshot(saved) })

function fragment(mesh: T.Mesh, scene: T.Scene, camera: T.Camera): string {
  const renderer = new T.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = () => false
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  renderer.shadowMap.enabled = true
  mesh.receiveShadow = true
  scene.add(mesh)
  try {
    const lights = scene.children.filter(o => (o as T.Light).isLight) as T.Light[]
    const b = new T.WGSLNodeBuilder(mesh, renderer) as unknown as { scene: T.Scene; camera: T.Camera; lightsNode: unknown; build(): void; fragmentShader: string }
    b.scene = scene; b.camera = camera; b.lightsNode = new T.LightsNode().setLights(lights)
    b.build()
    return b.fragmentShader
  } finally { scene.remove(mesh) }
}

type Ground = ReturnType<typeof createTerrainMaterial>
type World = { name: string; look: number; snow?: number; ascent?: boolean; relief?: number }
const MIRE: World = { name: 'Mire', look: 8 }
const OTHERS: World[] = [
  { name: 'Alpine', look: 2, snow: 50, ascent: true, relief: 4 }, { name: 'Tropic', look: 3 }, { name: 'Mars', look: 9 },
]
const go = (g: Ground, w: World) => g.setLook(w.look, false, false, w.snow ?? 1e6, false, !!w.ascent, w.relief ?? 0)
const muddy = (src: string) => /mireCell/.test(src) && /mireStem/.test(src)
const anyMud = (src: string) => /mireCell|mireStem/.test(src)

describe('the Mire mud surface in the ground shader (#919)', () => {
  it.each([['phone', 1, 2], ['desktop', 2, 3]] as [string, 1 | 2, QualityLevel][])('is built on the Mire with its look on, and nowhere else: %s', (_size, prof, level) => {
    noteGrantedSampledTextures({ backend: { isWebGPUBackend: true, device: { limits: { maxSampledTexturesPerShaderStage: BASELINE_SAMPLED_TEXTURES } } } })
    params.set(qualityProfile.def.id, prof); params.set(qualityLevel.def.id, level)
    for (const [id, v] of Object.entries(presetFor(level))) params.set(id, v)
    const scene = new T.Scene(), camera = new T.PerspectiveCamera()
    const env = createEnvironment({ scene, camera, renderer: {}, worldDrawDue: () => false } as unknown as Game, { size: 2048, heightAt: () => 0 } as unknown as Terrain)
    const geo = new T.PlaneGeometry(4, 4, 2, 2), n = geo.getAttribute('position').count
    geo.setAttribute('volcanic', new T.BufferAttribute(new Float32Array(n), 1))
    geo.setAttribute('road', new T.BufferAttribute(new Float32Array(n), 1))
    const read = (g: Ground) => fragment(new T.Mesh(geo, g.material), scene, camera)
    const fresh = (w: World, look: 0 | 1): string => {
      params.set(mireWetland.def.id, look)
      const g = createTerrainMaterial(new ClipmapField().nodes())
      try { go(g, w); return read(g) } finally { g.dispose() }
    }
    try {
      const on = fresh(MIRE, 1), off = fresh(MIRE, 0)
      expect(muddy(on)).toBe(true)
      expect(anyMud(off)).toBe(false)
      const plain = new Map(OTHERS.map((w) => [w.name, fresh(w, 0)]))
      for (const w of OTHERS) {
        expect(anyMud(plain.get(w.name)!), w.name).toBe(false)
        // Compared as a flag: a failure should name the world, not print two shaders.
        expect(fresh(w, 1) === plain.get(w.name), `${w.name} has the same ground with the Mire's look on and off`).toBe(true)
      }
      // One traveller's ground: each stop has what a fresh ground there has, coming and going.
      params.set(mireWetland.def.id, 1)
      const g = createTerrainMaterial(new ClipmapField().nodes())
      const key = () => g.material.customProgramCacheKey()
      let muddyKey = ''
      for (const w of OTHERS) {
        go(g, MIRE); expect(read(g) === on, `the Mire before ${w.name}`).toBe(true); muddyKey = key()
        go(g, w); expect(read(g) === plain.get(w.name), `${w.name} after the Mire`).toBe(true)
        expect(key(), `${w.name} is drawn anew after the Mire`).not.toBe(muddyKey)
      }
      go(g, MIRE)
      // The setting moved while standing there.
      params.set(mireWetland.def.id, 0); expect(read(g) === off, 'the look turned off on the Mire').toBe(true)
      expect(key(), 'the Mire is drawn anew when the look is turned off').not.toBe(muddyKey)
      params.set(mireWetland.def.id, 1); expect(read(g) === on, 'the look turned on again').toBe(true)
      expect(key()).toBe(muddyKey)
      g.dispose()
    } finally { geo.dispose(); env.dispose?.() }
  }, 60_000) // One real shader build per stop, about a quarter second each on a quiet machine.

  it('is in the grass on the Mire with its look on, and in no other grass', () => {
    const data = sharedTerrain(1, currentTerrainSettings(), { resolution: 33 }), sampler = new HeightSampler(data)
    const grass = (g: Ground) => {
      const cover = new GroundCover(new T.Scene(), sampler, new T.PerspectiveCamera(), () => 1, g)
      const layers = (cover as unknown as { layers: { kind: string; allBatches: { mesh: T.Mesh }[] }[] }).layers
      const { mesh } = layers.find((l) => l.kind !== 'motes')!.allBatches[0], material = mesh.material as T.Material
      const read = () => ({ ...buildStages(mesh, T.WGSLNodeBuilder), key: material.customProgramCacheKey(), version: material.version })
      return { read, dispose: () => cover.dispose() }
    }
    const fresh = (w: World, look: 0 | 1) => {
      params.set(mireWetland.def.id, look)
      const g = createTerrainMaterial()
      go(g, w)
      const cover = grass(g)
      try { return cover.read() } finally { cover.dispose(); g.dispose() }
    }
    const same = (a: ReturnType<typeof fresh>, b: ReturnType<typeof fresh>) => a.vertex === b.vertex && a.fragment === b.fragment && a.key === b.key
    const on = fresh(MIRE, 1), off = fresh(MIRE, 0)
    expect(on.vertex.length).toBeGreaterThan(off.vertex.length)
    expect(on.key).not.toBe(off.key)
    expect(shaderScopeErrors(on.vertex, on.fragment, 'wgsl')).toEqual([])
    params.set(mireWetland.def.id, 1)
    const g = createTerrainMaterial()
    go(g, MIRE)
    const cover = grass(g)
    try {
      expect(same(cover.read(), on), 'the Mire at the start').toBe(true)
      for (const w of OTHERS) {
        const plain = fresh(w, 0)
        expect(same(fresh(w, 1), plain), `${w.name} has the same grass with the Mire's look on and off`).toBe(true)
        params.set(mireWetland.def.id, 1)
        const before = cover.read().version
        go(g, w)
        expect(same(cover.read(), plain), `${w.name} after the Mire`).toBe(true)
        expect(cover.read().version, `${w.name}'s grass is drawn anew`).toBeGreaterThan(before)
        go(g, MIRE)
        expect(same(cover.read(), on), `the Mire after ${w.name}`).toBe(true)
      }
      params.set(mireWetland.def.id, 0)
      expect(same(cover.read(), off), 'the look turned off on the Mire').toBe(true)
    } finally { cover.dispose(); g.dispose() }
  }, 60_000)
})
