import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type Param, type ParamValue } from '../../shared/params'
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
  it('warms vehicle colour, velocity, normals and depth on the live passes without presenting a post frame', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const chain = new LivePostChain({ quality: { postTier: 'full' } }, { sunDirection: sun.position })
    const settings: [Param<ParamValue>, ParamValue][] = [[P.postOn, true], [P.postTemporal, true], [P.postAAMode, 0], [P.postContact, 1]]
    const saved = settings.map(([p]) => p.value)
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      settings.forEach(([p, value]) => { p.value = value })
      expect(chain.drawCoveredVehicle(renderer, scene, camera)).toBe(false)
      chain.render(renderer, scene, camera)
      const graph = chain['built']!
      expect(graph.scenePass.getMRT()).toBeTruthy()
      const outerContext = renderer.contextNode, outerLighting = renderer.lighting
      const outerTarget = new THREE.RenderTarget()
      renderer.setRenderTarget(outerTarget, 2, 1)
      const targets: (THREE.RenderTarget | null)[] = []
      const geometry = vi.spyOn(renderer, 'render').mockImplementation(() => {
        const target = renderer.getRenderTarget()
        targets.push(target)
        expect(renderer.getMRT()).toBe((target === graph.prePass!.renderTarget ? graph.prePass : graph.scenePass)!.getMRT())
        expect(renderer.contextNode).not.toBe(outerContext)
        expect(renderer.toneMapping).toBe(THREE.NoToneMapping)
        expect(graph.sssNode.updateBefore({ renderer })).toBe(false)
      })
      expect(chain.drawCoveredVehicle(renderer, scene, camera)).toBe(true)
      expect(targets).toEqual([graph.prePass!.renderTarget, graph.scenePass.renderTarget])
      expect(pipeline).toHaveBeenCalledOnce()
      expect(renderer.getRenderTarget()).toBe(outerTarget)
      expect(renderer.getActiveCubeFace()).toBe(2)
      expect(renderer.getActiveMipmapLevel()).toBe(1)
      geometry.mockImplementationOnce(() => { throw new Error('device failure') })
      expect(() => chain.drawCoveredVehicle(renderer, scene, camera)).toThrow('device failure')
      expect(renderer.getRenderTarget()).toBe(outerTarget)
      expect(renderer.lighting).toBe(outerLighting)
      expect(renderer.contextNode).toBe(outerContext)
      expect(renderer.getMRT()).toBeNull()
      outerTarget.dispose()
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      settings.forEach(([p], i) => { p.value = saved[i] })
    }
  })

  it('uses the alternate scene target for every fleet pose and parks it once after the sweep', async () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const chain = new LivePostChain({ quality: { postTier: 'full', getQualityState: () => ({ level: 2 }) } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const draw = () => chain.render(renderer, scene, camera)
    const pose = () => chain.drawCoveredVehicle(renderer, scene, camera)
    const saved = P.postOn.value
    try {
      P.postOn.value = true
      draw()
      const live = chain['built']!
      const targets: (THREE.RenderTarget | null)[] = []
      vi.spyOn(renderer, 'render').mockImplementation(() => { targets.push(renderer.getRenderTarget()) })
      const base: PostGraphPreset = { level: 2, tier: 'lite', shed: true, value: () => undefined }
      let shrinkCount = 0
      await expect(chain.warmCovered({ yieldFrame: async () => {}, draw: () => {
        expect(pose()).toBe(false)
        draw()
        const target = chain['warmGraph']!.scenePass.renderTarget
        target.addEventListener('dispose', () => { if (target.width === 1 && target.height === 1) shrinkCount++ })
        expect(target).not.toBe(live.scenePass.renderTarget)
        for (let i = 0; i < 2; i++) {
          expect(pose()).toBe(true)
          expect(targets.at(-1)).toBe(target)
          expect(target.width).toBeGreaterThan(1)
        }
        expect(shrinkCount).toBe(0)
        throw new Error('entry cancelled')
      } }, base)).rejects.toThrow('entry cancelled')
      expect(shrinkCount).toBe(1)
      expect(targets.at(-1)!.width).toBe(1)
      expect(pipeline).toHaveBeenCalledTimes(2)
      expect(chain.activeGraphKey).toBe(live.key)
      expect(chain.vehicleWarmContext).toBe(live.scenePass)
      const direct: PostGraphPreset = { level: 0, tier: 'off', value: () => undefined }
      await chain.warmCovered({ yieldFrame: async () => {}, draw: () => {
        draw()
        expect(pose()).toBe(true)
        expect(targets.at(-1)).toBeNull()
      } }, direct)
      expect(chain.activeGraphKey).toBe(live.key)
    } finally {
      chain.dispose()
      P.postOn.value = saved
      pipeline.mockRestore()
    }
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

  it.each([false, true])('retains the lit scene pass across Alpine, Volcanic and Moon (cloud history: %s)', (temporal) => {
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as THREE.WebGPURenderer
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const light = new THREE.DirectionalLight()
    light.castShadow = true
    scene.add(light)
    const clouds = { coverage: 0.45, density: 1, atmosphere: 1, scale: 1, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048 }
    const chain = new LivePostChain({ quality: { postTier: 'full' } }, { sunDirection: light.position, clouds })
    const settings: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postDebug, 0], [P.postAAMode, 0], [P.postTemporal, true], [P.postContact, 1],
      [P.postClouds, 1], [P.postCloudLook, 1], [P.postCloudTemporal, temporal],
    ]
    const saved = settings.map(([p]) => p.value)
    const seed = params.get('world.seed')!.value
    const draw = () => chain.render(renderer, scene, camera)
    const render = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      settings.forEach(([p, v]) => { p.value = v })
      params.set('world.seed', 373048)
      draw()
      const graph = chain['built']!
      const pass = graph.scenePass as ReturnType<typeof import('three/tsl').pass>
      const mrt = pass.getMRT(), context = pass.contextNode
      expect(mrt).toBeTruthy()
      expect(context).toBeTruthy()
      const resetCloud = graph.cloudHistory && vi.spyOn(graph.cloudHistory, 'resetHistory')
      expect(Boolean(resetCloud)).toBe(temporal)
      expect(graph.cloudPasses.length).toBeGreaterThan(0)
      const resetAA = vi.spyOn(graph.temporalNode, 'resetHistory')
      const resizeAA = vi.spyOn(graph.temporalNode, 'setSize')
      // A room snapshot may replace the seed more than once before the next draw.
      params.set('world.seed', 1)
      params.set('world.seed', 373048)
      draw()
      if (resetCloud) expect(resetCloud).toHaveBeenCalledOnce()
      expect(resetAA).toHaveBeenCalledOnce()
      for (const [nextSeed, atmosphere] of [[1, 0.8], [42, 0], [373048, 1]]) {
        resetCloud?.mockClear()
        resetAA.mockClear()
        params.set('world.seed', nextSeed)
        clouds.atmosphere = atmosphere
        expect(chain.needsLiveBuild()).toBe(false)
        draw()
        expect(chain.vehicleWarmContext).toBe(pass)
        expect(pass.getMRT()).toBe(mrt)
        expect(pass.contextNode).toBe(context)
        if (resetCloud) expect(resetCloud).toHaveBeenCalledOnce()
        expect(resetAA).toHaveBeenCalledOnce()
        if (graph.cloudHistory) expect(graph.cloudHistory.enabled).toBe(atmosphere > 0)
        for (const target of graph.cloudPasses) expect(target.autoUpdate).toBe(atmosphere > 0)
        if (!atmosphere) {
          // Invoke Three's actual update hooks. Any attempted GPU work would require a renderer.
          for (const target of graph.cloudPasses) {
            (target as unknown as { updateBefore(frame: object): void }).updateBefore({})
          }
          graph.cloudHistory?.updateBefore({})
        }
      }
      // A clear sky or a density change can park the same cloud graph without a planet switch.
      for (const [coverage, density] of [[0, 1], [0.45, 1], [0.45, 0], [0.45, 1]]) {
        resetAA.mockClear()
        resetCloud?.mockClear()
        Object.assign(clouds, { coverage, density })
        draw()
        expect(graph.clouds).toBe(coverage > 0 && density > 0)
        expect(resetAA).toHaveBeenCalledOnce()
        if (resetCloud) expect(resetCloud).toHaveBeenCalledOnce()
      }
      expect(chain.builds).toBe(1)
      expect(resizeAA).not.toHaveBeenCalled()
    } finally {
      chain.dispose()
      settings.forEach(([p], i) => { p.value = saved[i] })
      params.set('world.seed', seed)
      render.mockRestore()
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
