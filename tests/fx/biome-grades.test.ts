import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { applyChannelDefaults, params } from '../../shared/params'
import { RECIPE_IDS } from '../../shared/recipes'
import { PostChain } from '../../src/fx/post/PostChain'
import { gradeFor, lookForScene } from '../../src/fx/post/looks'
import { postBiomeLooks, postToneMap } from '../../src/fx/post/params'
import { planetById } from '../../src/world/planetRecipes'
import { terrainKind, terrainLook } from '../../src/world/terrain/settings'

// Saved worlds must reproduce the three shipped grades when biome looks are off.
const shipped = [
  { gain: [1.05, .99, .93], lift: [0, .008, .02], contrast: .22, saturation: 1.1 },
  { gain: [1.05, 1.01, .9], lift: [.022, .014, 0], contrast: .12, saturation: .92 },
  { gain: [.97, 1, 1.04], lift: [0, .006, .018], contrast: .18, saturation: 1.04 },
]

describe('planet display grades', () => {
  it('preserves the shipped grade for disabled looks and unknown recipe numbers', () => {
    for (const kind of [0, 1, 2, 8, undefined, null, '1', NaN]) {
      const legacy = shipped[kind === 1 ? 1 : kind === 2 ? 2 : 0]
      for (const look of RECIPE_IDS.keys()) expect(lookForScene(kind, look, 0)).toEqual(legacy)
      for (const look of [undefined, null, -1, RECIPE_IDS.length, 1.5, NaN, Infinity, '2', 'moon']) {
        expect(lookForScene(kind, look, 1)).toEqual(legacy)
      }
    }
  })

  it('updates grade uniforms for every recipe and selects the channel tone map once', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { getContext: () => null, _nodes: { nodeFrame: new THREE.NodeFrame() } })
    renderer.toneMapping = THREE.ACESFilmicToneMapping
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const chain = new PostChain({ quality: { postTier: 'base' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const submit = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const saved = [terrainKind.value, terrainLook.value] as const
    const draw = () => chain.render(renderer, scene, camera)
    const grade = () => {
      const u = chain['u']
      return { gain: u.gain.value.toArray(), lift: u.lift.value.toArray(), contrast: u.contrast.value, saturation: u.saturation.value }
    }
    try {
      applyChannelDefaults('production')
      expect([postBiomeLooks.value, postToneMap.value]).toEqual([1, 1])
      postBiomeLooks.value = 0
      postToneMap.value = 0
      params.set('terrain.kind', 1)
      params.set('terrain.look', 8)
      draw()
      expect(grade()).toEqual(shipped[1])
      expect(chain['liveSpec'].toneMap).toBe(THREE.ACESFilmicToneMapping)
      postBiomeLooks.value = 1
      postToneMap.value = 1
      applyChannelDefaults('beta')
      expect([postBiomeLooks.value, postToneMap.value]).toEqual([1, 1])
      draw()
      const graph = chain['built']!
      expect(graph.pipeline.outputColorTransform).toBe(false)
      expect(chain['liveSpec'].toneMap).toBe(THREE.AgXToneMapping)
      const seen = new Set<string>()
      for (const [index, id] of RECIPE_IDS.entries()) {
        const { values } = planetById(id)!
        params.set('terrain.kind', values['terrain.kind'])
        params.set('terrain.look', values['terrain.look'])
        draw()
        const preview = lookForScene(values['terrain.kind'], index, 1)
        expect(grade()).toEqual(gradeFor(preview, 1, { contrast: 0, saturation: 1, warmth: 0 }))
        seen.add(JSON.stringify(grade()))
        expect(chain['built']).toBe(graph)
      }
      expect(seen.size).toBe(RECIPE_IDS.length)
      // Mire and Desert share the same terrain kind. A live gate change must
      // refresh the uniforms even when the world and render graph stay put.
      const mire = planetById('swamp')!.values
      params.set('terrain.kind', mire['terrain.kind'])
      params.set('terrain.look', mire['terrain.look'])
      draw()
      postBiomeLooks.value = 0
      draw()
      expect(grade()).toEqual(shipped[1])
      expect(chain['built']).toBe(graph)
      postToneMap.value = 2
      draw()
      expect(chain['liveSpec'].toneMap).toBe(THREE.NeutralToneMapping)
      expect(chain['built']!.pipeline.outputColorTransform).toBe(false)
    } finally {
      postToneMap.value = postToneMap.def.default
      postBiomeLooks.value = postBiomeLooks.def.default
      applyChannelDefaults('production')
      ;[terrainKind.value, terrainLook.value] = saved
      chain.dispose()
      submit.mockRestore()
    }
  })
})
