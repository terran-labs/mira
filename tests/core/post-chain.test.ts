import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import type { Param, ParamValue } from '../../shared/params'
import type { QualityLevel } from '../../src/core/quality'
import { FOCUS_BILINEAR_OFFSET, FOCUS_FULL, PostChain as LivePostChain, type PostGraphPreset, updateFocusPass } from '../../src/fx/post/PostChain'
import * as P from '../../src/fx/post/params'
import { drawFrame, type PostChain } from '../../src/core/renderOptions'

describe('post chain hook', () => {
  it('keeps bilinear lobes contiguous and some sharp detail halfway through the focal range', () => {
    // Beyond two texels a bright point can skip the adjacent lobe entirely.
    expect(FOCUS_BILINEAR_OFFSET).toBeGreaterThan(0)
    expect(FOCUS_BILINEAR_OFFSET).toBeLessThan(2)
    expect(THREE.MathUtils.smoothstep(0.5, 0, FOCUS_FULL)).toBeLessThan(1)
  })
  it('parks underwater focus after resizing in air and resumes on the next dive', () => {
    const pass = { autoUpdate: true, textureNeedsUpdate: true }
    updateFocusPass(pass, 0)
    expect(pass).toEqual({ autoUpdate: false, textureNeedsUpdate: false })
    updateFocusPass(pass, 1)
    expect(pass.autoUpdate).toBe(true)
  })
  const scene = { name: 'scene' }, camera = { name: 'camera' }
  const fakeRenderer = () => { const calls: unknown[][] = []; return { calls, render(...args: unknown[]) { calls.push(args) } } }
  it('draws straight through the renderer, once, when no chain is registered', () => {
    const renderer = fakeRenderer()
    drawFrame(renderer, scene, camera, null, 16.7)
    expect(renderer.calls).toEqual([[scene, camera]])
  })
  it('hands the frame to the chain alone when one is registered', () => {
    const renderer = fakeRenderer(), seen: unknown[][] = []
    const chain: PostChain<typeof renderer, typeof scene, typeof camera> = { render: (...args) => { seen.push(args) } }
    drawFrame(renderer, scene, camera, chain, 16.7)
    // Game itself asks the renderer for nothing: what reaches the screen is the chain's business.
    expect(renderer.calls).toEqual([])
    expect(seen).toEqual([[renderer, scene, camera, 16.7]])
  })
})

describe('covered post graphs', () => {
  it('fades bloom to zero on the live target and switches to the exact reduced target after a covered draw', async () => {
    const quality = { postTier: 'full' as const, postBudget: 1, holdFullPost: false }
    const chain = new LivePostChain({ quality }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const renderer = { toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360) } as THREE.WebGPURenderer
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const build = vi.spyOn(chain as never, 'build')
    const draw = () => chain.render(renderer, scene, camera)
    const reduced: PostGraphPreset = { level: 4, tier: 'full', shed: true, value: () => undefined }
    try {
      draw()
      const full = chain['built']
      quality.holdFullPost = true
      quality.postBudget = 0
      draw()
      expect(chain['built']).toBe(full)
      expect(chain['u'].bloom.value).toBe(0)
      expect(chain.reducedTarget(reduced)).toBeUndefined()
      expect(build).toHaveBeenCalledTimes(1)
      quality.postBudget = 0.25
      draw()
      expect(chain['built']).toBe(full)
      expect(build).toHaveBeenCalledTimes(1)
      quality.postBudget = 0
      await chain.warmCovered({ draw, yieldFrame: async () => {} }, reduced)
      const prepared = chain.reducedTarget(reduced)
      expect(prepared).toBeDefined()
      expect(prepared).not.toBe(full)
      quality.holdFullPost = false
      draw()
      expect(chain['built']).toBe(prepared)
      expect(build).toHaveBeenCalledTimes(2)
    } finally { chain.dispose(); pipeline.mockRestore() }
  })

  it('draws both underwater focus passes under the veil even when the camera is dry', () => {
    const previous = P.postUnderwaterFocus.value
    const chain = new LivePostChain({ quality: { postTier: 'lite' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const renderer = {
      toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as THREE.WebGPURenderer
    const draws: boolean[][] = []
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {
      const graph = chain['built']!
      draws.push([graph.focusHorizontal.autoUpdate, graph.focusTex.autoUpdate])
    })
    try {
      P.postUnderwaterFocus.value = 1
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      chain.setCovered(true)
      chain.render(renderer, scene, camera)
      chain.setCovered(false)
      chain.render(renderer, scene, camera)
      expect(draws).toEqual([[true, true], [false, false]])
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      P.postUnderwaterFocus.value = previous
    }
  })

  it('retains both distinct neighbors, reuses the selected graph, and evicts a distant neighbor', async () => {
    const patched = [
      [P.postOn, true], [P.postBloom, 0], [P.postShafts, 0], [P.postFlare, 0],
      [P.postAO, 0], [P.postGI, 0], [P.postContact, 0], [P.postClouds, 0],
      [P.postDebug, 0], [P.postMotionBlur, 0], [P.postHeat, 0], [P.postTemporal, false],
    ] as const
    const original = patched.map(([param]) => param.value)
    const rendered: THREE.RenderPipeline[] = []
    const pipelineDraw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(function (this: THREE.RenderPipeline) {
      rendered.push(this)
    })
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(800, 450),
    } as unknown as THREE.WebGPURenderer
    let level: QualityLevel = 3
    const setPostActive = vi.fn()
    const chain = new LivePostChain({
      quality: { postTier: 'lite', getQualityState: () => ({ level }), setPostActive },
    }, { sunDirection: new THREE.Vector3(0, 1, -1).normalize() })
    const medium: PostGraphPreset = { level: 2, tier: 'lite', value: id => id === 'post.bloom' ? 0.4 : undefined }
    const ultra: PostGraphPreset = { level: 4, tier: 'full', value: () => undefined }
    const draw = () => chain.render(renderer, scene, camera)
    const yieldFrame = vi.fn(async () => {})
    const warm = { yieldFrame, draw: vi.fn(draw) }

    try {
      for (const [param, value] of patched) (param as Param<ParamValue>).value = value
      draw()
      const highGraph = rendered[0]
      setPostActive.mockClear() // Only covered warm-up must leave the live state alone.
      expect(chain.coveredVariantKey(medium)).not.toBe(chain.coveredVariantKey(ultra))
      await chain.warmCovered(warm, medium)
      const mediumGraph = rendered[1]
      await chain.warmCovered(warm, ultra)
      await chain.warmCovered(warm, medium)

      expect(warm.draw).toHaveBeenCalledTimes(3)
      expect(yieldFrame).toHaveBeenCalledTimes(3)
      expect(rendered[3]).toBe(mediumGraph)
      expect(chain.builds).toBe(3)
      expect(chain.tier).toBe('lite')
      expect(P.postBloom.value).toBe(0)
      expect(setPostActive).not.toHaveBeenCalled()
      expect(chain.reuseStats.dormantGraphs).toBe(2)

      draw()
      expect(rendered[4]).toBe(highGraph)
      level = 2
      P.postBloom.value = 0.4
      draw()
      expect(rendered[5]).toBe(mediumGraph)
      expect(chain.builds).toBe(3)
      expect(chain.reuseStats).toMatchObject({ activations: 1, dormantGraphs: 1 })

      level = 3
      P.postBloom.value = 0
      draw()
      expect(rendered[6]).toBe(highGraph)
      expect(chain.builds).toBe(3)

      chain.render({ ...renderer } as THREE.WebGPURenderer, scene, camera)
      expect(chain.builds).toBe(4)
      expect(chain.reuseStats.dormantGraphs).toBe(0)

      const pending = chain.warmCovered(warm, medium)
      chain.dispose()
      await pending
      expect(warm.draw).toHaveBeenCalledTimes(3)
      expect(chain.reuseStats.dormantTargets).toBe(0)
    } finally {
      chain.dispose()
      pipelineDraw.mockRestore()
      patched.forEach(([param], i) => { (param as Param<ParamValue>).value = original[i] })
    }
  })

  it('reports whether the live post settings require a cold graph build via needsLiveBuild', () => {
    const pipelineDraw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as unknown as THREE.WebGPURenderer
    const prevClouds = P.postClouds.value, prevOn = P.postOn.value
    let tier: 'off' | 'base' | 'lite' | 'full' = 'lite'
    const chain = new LivePostChain({
      quality: { get postTier() { return tier }, postBudget: 1, getQualityState: () => ({ level: 3 }) },
    }, {
      sunDirection: new THREE.Vector3(0, 1, -1).normalize(),
      clouds: { coverage: 0.5, density: 1, atmosphere: 1, scale: 1, elevation: 0, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048 },
    })
    try {
      const clouds = P.postClouds as Param<number>
      P.postOn.value = true
      clouds.value = 0
      chain.render(renderer, scene, camera)
      expect(chain.needsLiveBuild()).toBe(false)
      clouds.value = 1
      expect(chain.needsLiveBuild()).toBe(true)
      chain.render(renderer, scene, camera)
      expect(chain.needsLiveBuild()).toBe(false)
      clouds.value = 0.5
      expect(chain.needsLiveBuild()).toBe(false)
      clouds.value = 0
      expect(chain.needsLiveBuild()).toBe(true)
    } finally {
      P.postClouds.value = prevClouds
      P.postOn.value = prevOn
      chain.dispose()
      pipelineDraw.mockRestore()
    }
  })
})
