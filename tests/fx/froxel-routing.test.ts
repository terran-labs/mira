import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { defaultForChannel, params } from '../../shared/params'
import { PostChain, type PostGraphPreset, type SunSource } from '../../src/fx/post/PostChain'
import { beginFroxelLamps } from '../../src/fx/post/froxelLamps'
import * as P from '../../src/fx/post/params'
import { worldAtmosphere } from '../../src/world/terrain/settings'
import { createTerrainShade, landShadow } from '../../src/world/weather/terrainShade'

describe('sun fog through the post chain', () => {
  const originals = [P.postFroxelFog, P.postFroxelSun, P.postFroxelSlices, P.postVolumetricFog,
    P.postVolumetricFogSteps, worldAtmosphere, landShadow].map(p => [p.def.id, p.value] as const)
  const seed = params.get('world.seed')!.value
  afterEach(() => {
    for (const [id, value] of originals) params.set(id, value)
    params.set('world.seed', seed)
    vi.restoreAllMocks()
  })

  function fixture(sun: SunSource = { sunDirection: new THREE.Vector3(0, 1, 0) }) {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { getContext: () => null, _nodes: { nodeFrame: new THREE.NodeFrame() } })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const chain = new PostChain({ quality: { postTier: 'full' } }, sun)
    const draw = () => chain.render(renderer, scene, camera)
    beginFroxelLamps(0, 0, 0)
    return { renderer, chain, draw }
  }

  it('selects one sun volume and falls back to the march without a supported atlas', () => {
    const { chain, draw } = fixture()
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    expect(defaultForChannel(P.postFroxelSun.def, 'production')).toBe(1)
    expect(defaultForChannel(P.postFroxelSun.def, 'beta')).toBe(1)
    params.set('post.volumetricFog', 1)
    params.set('post.volumetricFogSteps', 12)
    try {
      for (const [atlas, sun, slices, march, volume] of [
        [1, 1, 48, false, true], [1, 0, 48, true, true],
        [0, 1, 48, true, false], [1, 1, 0, true, false],
      ] as const) {
        params.set('post.froxelFog', atlas)
        params.set('post.froxelSun', sun)
        params.set('post.froxelSlices', slices)
        draw()
        const graph = chain['built']!
        const legacyTarget = graph.targets.some(target => target.texture.name === 'Fog radiance and opacity')
        expect(legacyTarget).toBe(march)
        expect(!!graph.froxelFog).toBe(volume)
      }
    } finally { chain.dispose() }
  })

  it('submits the empty atlas under cover and reuses its graph from vacuum into air', async () => {
    const terrainShade = createTerrainShade({ size: 2048, heightAt: x => Math.abs(x) < 15 ? 100 : 0 })
    const sunDirection = new THREE.Vector3(1, 0.002, 0).normalize()
    const { renderer, chain, draw } = fixture({ sunDirection, sunColor: new THREE.Color(1, 0.5, 0.2), terrainShade })
    params.set('post.froxelFog', 1)
    params.set('post.froxelSun', 1)
    params.set('post.froxelSlices', 48)
    params.set('post.volumetricFog', 0)
    params.set('light.landShadow', 0)
    params.set('world.atmosphere', 0)
    const draws: string[] = []
    vi.spyOn(renderer, 'render').mockImplementation(object => { draws.push(object.name) })
    // Drive the node's normal frame hook, substituting only the actual GPU submission.
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {
      chain['activeFroxelFog']?.updateBefore({ renderer })
    })
    try {
      chain.setCovered(true)
      draw()
      expect(draws).toEqual(['Froxel inject', 'Froxel gather'])
      chain.setCovered(false)
      const graph = chain['built']!
      draws.length = 0
      draw()
      expect(draws).toEqual([])
      const reset = vi.spyOn(graph.froxelFog!, 'resetHistory')
      const ultra: PostGraphPreset = { level: 5, tier: 'full', value: id => id === 'post.froxelSlices' ? 64 : undefined }
      draws.length = 0
      await chain.warmCovered({ draw, yieldFrame: async () => {} }, ultra)
      expect(draws).toEqual(['Froxel inject', 'Froxel gather'])
      draws.length = 0
      terrainShade.cast(sunDirection)
      expect(terrainShade.sweeps).toBe(0)
      params.set('world.seed', Number(seed) + 1)
      params.set('world.atmosphere', 1)
      expect(chain.needsLiveBuild()).toBe(false)
      draw()
      expect(chain['built']).toBe(graph)
      expect(reset).toHaveBeenCalled()
      expect(draws).toEqual(['Froxel inject', 'Froxel gather'])
      // With the sky shafts below their sunrise threshold and land shading off,
      // the active volume must still refresh the ridge shadow for its own light.
      expect(terrainShade.sweeps).toBeGreaterThan(0)
    } finally { chain.dispose(); terrainShade.dispose() }
  })
})
