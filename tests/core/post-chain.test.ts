import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { vec3 } from 'three/tsl'
// Three does not ship a declaration for the r187 nested render-context cache.
// @ts-expect-error internal renderer module
import RenderContexts from 'three/src/renderers/common/RenderContexts.js'
import { params, type Param, type ParamValue } from '../../shared/params'
import type { QualityLevel } from '../../src/core/quality'
import { FOCUS_BILINEAR_OFFSET, FOCUS_FULL, PostChain as LivePostChain, postDisplayMapping, type PostGraphPreset, updateFocusPass } from '../../src/fx/post/PostChain'
import { addFroxelLamp, beginFroxelLamps, froxelLampsActive } from '../../src/fx/post/froxelLamps'
import * as P from '../../src/fx/post/params'
import { drawFrame, type PostChain } from '../../src/core/renderOptions'
import type { Game } from '../../src/core/Game'
import type { Terrain } from '../../src/world/Terrain'
import { liveGrade, liveTone } from '../../src/world/terrain/caves/skyAccessParams'
import { Underwater } from '../../src/world/water/underwater'

describe('post chain hook', () => {
  it('encodes AgX output for an sRGB display even when the post pipeline builds with linear output', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
    renderer.outputColorSpace = THREE.SRGBColorSpace
    renderer.toneMapping = THREE.AgXToneMapping
    Object.assign(renderer, { _bindings: undefined })
    const material = new THREE.MeshBasicNodeMaterial()
    material.fragmentNode = postDisplayMapping(vec3(0.018), THREE.AgXToneMapping, renderer)
    const mesh = new THREE.Mesh(new THREE.PlaneGeometry(), material)
    const pipeline = new THREE.RenderPipeline(renderer, material.fragmentNode!)
    pipeline.outputColorTransform = false
    const draw = vi.spyOn(renderer, 'render').mockImplementation(() => {
      expect.soft(renderer.outputColorSpace).toBe(THREE.LinearSRGBColorSpace)
      const builder = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
        camera: THREE.Camera
        scene: THREE.Scene
        build(): void
        fragmentShader: string
      }
      builder.camera = new THREE.PerspectiveCamera()
      builder.scene = new THREE.Scene()
      builder.build()
      expect.soft(builder.fragmentShader).toContain('12.92')
    })
    try {
      pipeline.render()
      expect(draw).toHaveBeenCalledOnce()
    } finally {
      draw.mockRestore()
      pipeline.dispose()
      mesh.geometry.dispose()
      material.dispose()
    }
  })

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
  it('prepares vehicle materials on the same nested render contexts as an ordinary frame', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const chain = new LivePostChain({ quality: { postTier: 'full' } }, { sunDirection: sun.position })
    const settings: [Param<ParamValue>, ParamValue][] = [[P.postOn, true], [P.postTemporal, true], [P.postAAMode, 0], [P.postContact, 1]]
    const saved = settings.map(([p]) => p.value)
    const contexts = new RenderContexts(renderer)
    const frame = new THREE.NodeFrame()
    frame.renderer = renderer
    const seen: number[] = []
    let depth = 0
    // Substitute only the GPU submission. The real output quad and real PassNodes
    // call back into the renderer, whose nesting is part of the r187 cache key.
    vi.spyOn(renderer, 'render').mockImplementation((object, view) => {
      depth++
      try {
        if (object === scene) seen.push(contexts.get(renderer.getRenderTarget(), renderer.getMRT(), depth, view).id)
        else {
          expect.soft(object).toBeInstanceOf(THREE.QuadMesh)
          for (const node of chain['built']!.disposables) {
            if (node instanceof THREE.PassNode) node.updateBefore(frame)
          }
        }
      } finally { depth-- }
    })
    try {
      settings.forEach(([p, value]) => { p.value = value })
      expect(chain.drawCoveredVehicle(renderer, scene, camera)).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain['built']!.scenePass.getMRT()).toBeTruthy()
      const ordinary = seen.splice(0)
      expect(new Set(ordinary).size).toBe(2)
      for (let i = 0; i < 2; i++) {
        expect(chain.drawCoveredVehicle(renderer, scene, camera)).toBe(true)
        expect(seen.splice(0)).toEqual(ordinary)
      }
    } finally {
      chain.dispose()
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
    const frame = new THREE.NodeFrame()
    const froxelBeams = () => { froxelLampsActive.update(frame); return froxelLampsActive.value }
    const saved = [P.postOn.value, P.postFroxelFog.value, P.postFroxelSlices.value, P.postFroxelLampGain.value] as const
    try {
      P.postOn.value = true
      P.postFroxelFog.value = 1
      P.postFroxelSlices.value = 48
      beginFroxelLamps(0, 0, 0)
      draw()
      expect(froxelBeams()).toBe(0)
      addFroxelLamp(0, 1, 0, 0, 0, 1, 40, 0.5, 1, 1, 1)
      P.postFroxelLampGain.value = 0
      draw()
      expect(froxelBeams()).toBe(0)
      P.postFroxelLampGain.value = 1
      draw()
      expect(froxelBeams()).toBe(1)
      const live = chain['built']!
      const targets: (THREE.RenderTarget | null)[] = []
      vi.spyOn(renderer, 'render').mockImplementation(() => {
        expect.soft(froxelBeams()).toBe(0)
        targets.push(renderer.getRenderTarget())
      })
      const base: PostGraphPreset = { level: 2, tier: 'lite', shed: true, value: () => undefined }
      let shrinkCount = 0
      await expect(chain.warmCovered({ yieldFrame: async () => {}, draw: () => {
        expect(pose()).toBe(false)
        draw()
        const alternate = chain['warmGraph']!
        const target = alternate.scenePass.renderTarget
        // The GPU draw is mocked; size the attachment as the full frame does.
        target.setSize(640, 360)
        target.addEventListener('dispose', () => { if (target.width === 1 && target.height === 1) shrinkCount++ })
        expect(target).not.toBe(live.scenePass.renderTarget)
        for (let i = 0; i < 2; i++) {
          expect(pose()).toBe(true)
          expect(pipeline.mock.contexts.at(-1)).toBe(alternate.pipeline)
          expect(target.width).toBeGreaterThan(1)
        }
        expect(shrinkCount).toBe(0)
        throw new Error('entry cancelled')
      } }, base)).rejects.toThrow('entry cancelled')
      expect(shrinkCount).toBe(1)
      expect(pipeline).toHaveBeenCalledTimes(6)
      expect(chain.activeGraphKey).toBe(live.key)
      expect(chain.vehicleWarmContext).toBe(live.scenePass)
      expect(froxelBeams()).toBe(1)
      const direct: PostGraphPreset = { level: 0, tier: 'off', value: () => undefined }
      await chain.warmCovered({ yieldFrame: async () => {}, draw: () => {
        draw()
        expect(pose()).toBe(true)
        expect(targets.at(-1)).toBeNull()
      } }, direct)
      expect(chain.activeGraphKey).toBe(live.key)
      expect(froxelBeams()).toBe(1)

      const next: PostGraphPreset = { level: 3, tier: 'full', value: id => id === 'post.froxelSlices' ? 64 : undefined }
      let atlasTargets: THREE.RenderTarget[] = []
      for (let i = 0; i < 2; i++) {
        await chain.warmCovered({ yieldFrame: async () => {}, draw: () => {
          draw()
          const volume = chain['warmGraph']!.froxelFog!
          if (i === 0) atlasTargets = volume.renderTargets
          expect(volume.renderTargets[0]).toBe(atlasTargets[0])
          for (const target of atlasTargets) {
            expect([target.width, target.height]).toEqual([volume.grid.atlasWidth, volume.grid.atlasHeight])
          }
        } }, next)
        for (const target of atlasTargets) expect(target.width).toBe(1)
      }
    } finally {
      chain.dispose()
      beginFroxelLamps(0, 0, 0)
      ;[P.postOn.value, P.postFroxelFog.value, P.postFroxelSlices.value, P.postFroxelLampGain.value] = saved
      pipeline.mockRestore()
    }
  })

  it('keeps Low (base tier) single-sample (samples = 0) even when renderer has antialias/MSAA enabled (#408)', () => {
    const renderer = new THREE.WebGPURenderer({ antialias: true, canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    expect(renderer.samples).toBe(4)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const chain = new LivePostChain({ quality: { postTier: 'base' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const saved = [P.postOn.value, P.postTemporal.value, P.postAAMode.value] as const
    try {
      params.set(P.postOn.def.id, true)
      params.set(P.postTemporal.def.id, false)
      params.set(P.postAAMode.def.id, 0)
      chain.render(renderer, scene, camera)
      expect(chain['built']!.tier).toBe('base')
      expect(chain['built']!.scenePass.options.samples).toBe(0)
      expect(chain['built']!.scenePass.renderTarget.samples).toBe(0)
      expect(chain.sceneSamples()).toBe(0)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      params.set(P.postOn.def.id, saved[0])
      params.set(P.postTemporal.def.id, saved[1])
      params.set(P.postAAMode.def.id, saved[2])
    }
  })

  it('tells the night minimum which tone curve is on screen, through a drop to Minimal and back (#1156)', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let postTier: 'base' | 'off' = 'base'
    const chain = new LivePostChain({ quality: { get postTier() { return postTier } } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    // Minimal has no post graph: the chain draws straight through the renderer, which is never started here.
    const direct = vi.spyOn(renderer, 'render').mockImplementation(() => {})
    const saved = P.postOn.value
    try {
      params.set(P.postOn.def.id, true)
      chain.render(renderer, scene, camera)
      expect(liveTone.map).toBe(Number(P.postToneMap.value))
      const graded = { ...liveGrade }
      postTier = 'off'
      chain.render(renderer, scene, camera)
      expect(direct).toHaveBeenCalledWith(scene, camera)
      expect(liveTone.map).toBe(0)
      expect(liveGrade).toEqual({ gain: 1, lift: 0, contrast: 0, toe: 0 })
      postTier = 'base'
      chain.render(renderer, scene, camera)
      expect(liveTone.map).toBe(Number(P.postToneMap.value))
      expect(liveGrade).toEqual(graded)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      direct.mockRestore()
      params.set(P.postOn.def.id, saved)
    }
  })

  it('keeps ao/contact/velocity latches off when starting at High (zero stubs and no velocity MRT) (#408)', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const chain = new LivePostChain({ quality: { postTier: 'lite', getQualityState: () => ({ level: 3 }) } }, { sunDirection: sun.position })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const pairs: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postAO, 0], [P.postContact, 0], [P.postGI, 0],
      [P.postTemporal, true], [P.postAAMode, 3], [P.postTaauPreset, false],
    ]
    const saved = pairs.map(([p]) => p.value)
    try {
      pairs.forEach(([p, v]) => params.set(p.def.id, v))
      chain.render(renderer, scene, camera)
      const built = chain['built']!
      expect(chain['aoStubEverOn']).toBe(false)
      expect(chain['contactStubEverOn']).toBe(false)
      expect(chain['velocityMrtEverOn']).toBe(false)
      expect(built.hasVelocityMrt).toBe(false)
      expect(built.scenePass.getMRT()).toBeFalsy()
      expect(built.scenePass.contextNode).toBeNull()
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      pairs.forEach(([p], i) => params.set(p.def.id, saved[i]))
    }
  })

  it('keeps the scene context after a climb into Cinematic with effects already shed (#1932)', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    let level: QualityLevel = 4, postBudget = 0
    const chain = new LivePostChain({ quality: {
      get postTier() { return level === 4 ? 'full' as const : 'lite' as const },
      get postBudget() { return postBudget },
      getQualityState: () => ({ level }),
    } }, { sunDirection: sun.position })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const pairs: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postAO, 1], [P.postContact, 1], [P.postGI, 0],
      [P.postTemporal, true], [P.postAAMode, 0], [P.postTaauPreset, false],
    ]
    const saved = pairs.map(([p]) => p.value)
    try {
      pairs.forEach(([p, v]) => params.set(p.def.id, v))
      chain.render(renderer, scene, camera)
      const pass = chain['built']!.scenePass
      expect(pass.contextNode).toBeTruthy()
      level = 3
      params.set(P.postAO.def.id, 0)
      params.set(P.postContact.def.id, 0)
      params.set(P.postAAMode.def.id, 3)
      for (postBudget of [0, 1]) {
        chain.render(renderer, scene, camera)
        const high = chain['built']!
        expect(high.scenePass.contextNode).toBe(pass.contextNode)
        expect(high.scenePass.getMRT()).toBe(pass.getMRT())
        expect(high.aoNode).toBeNull()
        expect(high.sssNode).toBeNull()
      }
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      pairs.forEach(([p], i) => params.set(p.def.id, saved[i]))
    }
  })

  it('latches aoStub, contactStubLight, and velocityMrt from Cinematic down through High/Medium/Low with identical ContextNode identity and resets on dispose (#408)', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    let postTier: 'full' | 'lite' | 'base' = 'full'
    let level: QualityLevel = 4
    const chain = new LivePostChain({
      quality: { get postTier() { return postTier }, getQualityState: () => ({ level }) },
    }, { sunDirection: sun.position })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const pairs: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postAO, 1], [P.postContact, 1], [P.postGI, 0],
      [P.postTemporal, true], [P.postAAMode, 0], [P.postTaauPreset, false],
    ]
    const saved = pairs.map(([p]) => p.value)
    try {
      // 1. Cinematic (lvl 4): AO + Contact + Velocity MRT active
      pairs.forEach(([p, v]) => params.set(p.def.id, v))
      chain.render(renderer, scene, camera)
      const cinBuilt = chain['built']!
      expect(chain['aoStubEverOn']).toBe(true)
      expect(chain['contactStubEverOn']).toBe(true)
      expect(chain['velocityMrtEverOn']).toBe(true)
      expect(cinBuilt.hasVelocityMrt).toBe(true)
      expect(cinBuilt.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      const cinMergedCtx = (cinBuilt.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)
      expect(cinMergedCtx).toBeTruthy()

      // 2. Drop to High (lvl 3, lite, ao=0, contact=0, Zero-MRT aaMode=3): reuses compiled Cinematic graph (0 rebuilds).
      postTier = 'lite'; level = 3
      params.set(P.postAO.def.id, 0)
      params.set(P.postContact.def.id, 0)
      params.set(P.postAAMode.def.id, 3)
      chain.render(renderer, scene, camera)
      const highBuilt = chain['built']!
      expect(highBuilt).toBe(cinBuilt)
      expect(highBuilt.hasVelocityMrt).toBe(true)
      expect(highBuilt.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      expect(chain['u'].aoActive.value).toBe(0)
      expect(chain['u'].contactActive.value).toBe(0)
      expect((highBuilt.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)).toBe(cinMergedCtx)

      // 3. Drop to Medium (lvl 2, lite, ao=0, contact=0, aaMode=3): still reuses compiled Cinematic graph (0 rebuilds).
      level = 2
      chain.render(renderer, scene, camera)
      const medBuilt = chain['built']!
      expect(medBuilt).toBe(cinBuilt)
      expect(medBuilt.hasVelocityMrt).toBe(true)
      expect(medBuilt.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      expect((medBuilt.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)).toBe(cinMergedCtx)

      // 4. Drop to Low (lvl 1, base, temporal=false, aaMode=0): still reuses compiled Cinematic graph (0 rebuilds).
      postTier = 'base'; level = 1
      params.set(P.postTemporal.def.id, false)
      params.set(P.postAAMode.def.id, 0)
      chain.render(renderer, scene, camera)
      const lowBuilt = chain['built']!
      expect(lowBuilt).toBe(cinBuilt)
      expect(chain.builds).toBe(1)
      expect(lowBuilt.hasVelocityMrt).toBe(true)
      expect(lowBuilt.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      expect(lowBuilt.scenePass.renderTarget.textures).toHaveLength(2)
      expect((lowBuilt.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)).toBe(cinMergedCtx)

      // 5. Same-level manual toggles still latch aoStub, contactStubLight, and velocityMrt ('aa3v' / 'aa0v').
      postTier = 'lite'; level = 4
      params.set(P.postTemporal.def.id, true)
      params.set(P.postAAMode.def.id, 3)
      chain.render(renderer, scene, camera)
      const manualAa3Built = chain['built']!
      expect(manualAa3Built.hasVelocityMrt).toBe(true)
      expect(manualAa3Built.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      expect(manualAa3Built.key).toContain('aa3v')
      expect((manualAa3Built.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)).toBe(cinMergedCtx)

      postTier = 'base'; level = 4
      params.set(P.postTemporal.def.id, false)
      params.set(P.postAAMode.def.id, 0)
      chain.render(renderer, scene, camera)
      const manualBaseBuilt = chain['built']!
      expect(manualBaseBuilt.hasVelocityMrt).toBe(true)
      expect(manualBaseBuilt.scenePass.getMRT()).toBe(chain['sharedVelocityMrt'])
      expect(manualBaseBuilt.scenePass.renderTarget.textures).toHaveLength(2)
      expect(manualBaseBuilt.key).toContain('aa0v')
      expect((manualBaseBuilt.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)).toBe(cinMergedCtx)

      // 6. dispose() resets all latches
      chain.dispose()
      expect(chain['aoStubEverOn']).toBe(false)
      expect(chain['contactStubEverOn']).toBe(false)
      expect(chain['velocityMrtEverOn']).toBe(false)
      expect(chain['latchedDropSpec']).toBeNull()
      expect(chain['latchedDropLevel']).toBe(-1)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      pairs.forEach(([p], i) => params.set(p.def.id, saved[i]))
    }
  })

  // Three throws a lit shader away when its context changes on the same target, so a shed that swapped
  // Ultra's indirect light for nothing rebuilt all the scenery in view, and again on the way back (#882).
  it.each([0, 1])('keeps one lit shader context at Ultra while the effects are shed and restored, contact shadows %i (#882)', (contact) => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    let postBudget = 1
    const chain = new LivePostChain({
      quality: { postTier: 'full', get postBudget() { return postBudget }, getQualityState: () => ({ level: 5 as QualityLevel }) },
    }, { sunDirection: sun.position })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const pairs: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postAO, 1], [P.postContact, contact], [P.postGI, 1],
      [P.postTemporal, true], [P.postAAMode, 0], [P.postTaauPreset, false],
    ]
    const saved = pairs.map(([p]) => p.value)
    const contextOf = () => (chain['built']!.scenePass as unknown as { _getContextNode(r: unknown): unknown })._getContextNode(renderer)
    try {
      pairs.forEach(([p, v]) => params.set(p.def.id, v))
      chain.render(renderer, scene, camera)
      const full = chain['built']!, lit = contextOf()
      expect(full.giNode).toBeTruthy()
      expect(lit).toBeTruthy()

      postBudget = 0
      chain.render(renderer, scene, camera)
      const shed = chain['built']!
      expect(shed).not.toBe(full)
      // Shed means the passes are gone, not only hidden.
      expect(shed.giNode).toBeNull()
      expect(shed.aoNode).toBeNull()
      expect(chain['u'].giActive.value).toBe(0)
      expect(contextOf()).toBe(lit)

      postBudget = 1
      chain.render(renderer, scene, camera)
      expect(chain['built']!.giNode).toBeTruthy()
      expect(chain['u'].giActive.value).toBe(1)
      expect(contextOf()).toBe(lit)
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      pairs.forEach(([p], i) => params.set(p.def.id, saved[i]))
    }
  })

  it('sets WebGPU scenePass colorSpace to LinearSRGBColorSpace across full, lite, and base tiers (#408)', () => {
    const renderer = new THREE.WebGPURenderer({ canvas: { width: 640, height: 360 } as HTMLCanvasElement })
    Object.assign(renderer, { _nodes: { nodeFrame: new THREE.NodeFrame() }, backend: { device: {} }, getContext: () => null })
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    let postTier: 'full' | 'lite' | 'base' = 'full'
    let level: QualityLevel = 4
    const chain = new LivePostChain({
      quality: { get postTier() { return postTier }, getQualityState: () => ({ level }) },
    }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const pipeline = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const saved = [P.postOn.value, P.postTemporal.value, P.postAAMode.value] as const
    try {
      params.set(P.postOn.def.id, true)
      for (const [t, l, temp, aa] of [
        ['full', 4, true, 0],
        ['lite', 3, true, 3],
        ['base', 1, false, 0],
      ] as const) {
        postTier = t; level = l
        params.set(P.postTemporal.def.id, temp)
        params.set(P.postAAMode.def.id, aa)
        chain.render(renderer, scene, camera)
        expect(chain['built']!.scenePass.renderTarget.texture.colorSpace).toBe(THREE.LinearSRGBColorSpace)
      }
    } finally {
      chain.dispose()
      pipeline.mockRestore()
      params.set(P.postOn.def.id, saved[0])
      params.set(P.postTemporal.def.id, saved[1])
      params.set(P.postAAMode.def.id, saved[2])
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
      // The live level has bloom off. The destination must still draw its
      // bloom pyramid under cover, then restore the live strength (#1932).
      pipelineDraw.mockImplementationOnce(function (this: THREE.RenderPipeline) {
        expect(chain['u'].bloom.value).toBeGreaterThan(0)
        rendered.push(this)
      })
      await chain.warmCovered(warm, medium)
      expect(chain['u'].bloom.value).toBe(0)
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
    const clouds = { coverage: 0.45, density: 1, atmosphere: 1, scale: 1, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, fairDomeShare: 0 }
    const chain = new LivePostChain({ quality: { postTier: 'full' } }, { sunDirection: light.position, clouds })
    const settings: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postDebug, 0], [P.postAAMode, 0], [P.postTemporal, true], [P.postContact, 1],
      [P.postClouds, 1], [P.postCloudLook, 1], [P.postCloudTemporal, temporal],
      [P.postFroxelFog, 1], [P.postFroxelSlices, 48], [P.postCloudHandover, 0],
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
      const resetVolume = vi.spyOn(graph.froxelFog!, 'resetHistory')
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
        resetVolume.mockClear()
        params.set('world.seed', nextSeed)
        clouds.atmosphere = atmosphere
        expect(chain.needsLiveBuild()).toBe(false)
        draw()
        expect(chain.vehicleWarmContext).toBe(pass)
        expect(resetVolume).toHaveBeenCalledOnce()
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
      // Leave the sunny valley with the same graph and a fresh volume history.
      for (const [domeShare, historyReset] of [[0.5, false], [1, true], [0.5, true], [0, false]] as const) {
        resetCloud?.mockClear()
        clouds.fairDomeShare = domeShare
        expect(chain.needsLiveBuild()).toBe(false)
        draw()
        expect(chain['built']).toBe(graph)
        expect(chain['u'].cloudActive.value).toBe(1 - domeShare)
        expect(graph.clouds).toBe(domeShare < 1)
        for (const target of graph.cloudPasses) expect(target.autoUpdate).toBe(domeShare < 1)
        if (graph.cloudHistory) expect(graph.cloudHistory.enabled).toBe(domeShare < 1)
        if (resetCloud && historyReset) expect(resetCloud).toHaveBeenCalledOnce()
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

  // The case above sets the handover length to 0, where cloud that returns clears every history. At the length
  // that ships it is drawn unseen first and fades in over the dome's. Bugs this catches: a picture that blinks when
  // cloud comes back, and cloud passes left drawing once a fade out is over.
  it.each([false, true])('brings cloud back without clearing the picture with a handover length set, and lets its passes sleep once a fade ends (cloud history: %s, #954)', (temporal) => {
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping, outputColorSpace: THREE.SRGBColorSpace, toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as THREE.WebGPURenderer
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const light = new THREE.DirectionalLight()
    light.castShadow = true
    scene.add(light)
    const clouds = { coverage: 0.45, density: 1, atmosphere: 1, scale: 1, elevation: 0.5, speed: 0, offset: { x: 0, y: 0 }, worldSize: 2048, fairDomeShare: 0 }
    const chain = new LivePostChain({ quality: { postTier: 'full' } }, { sunDirection: light.position, clouds })
    const settings: [Param<ParamValue>, ParamValue][] = [
      [P.postOn, true], [P.postDebug, 0], [P.postAAMode, 0], [P.postTemporal, true], [P.postContact, 1],
      [P.postClouds, 1], [P.postCloudLook, 1], [P.postCloudTemporal, temporal],
      [P.postFroxelFog, 1], [P.postFroxelSlices, 48], [P.postCloudHandover, P.postCloudHandover.def.default],
    ]
    const saved = settings.map(([p]) => p.value)
    const seed = params.get('world.seed')!.value
    // One clock for the whole test, a sixtieth of a second a frame: the handover runs on frame time, and a clock
    // that jumped back between draws would hold a fade where it stood.
    let now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    const draw = () => { now += 1000 / 60; chain.render(renderer, scene, camera) }
    const finishHandover = () => {
      for (let i = 0; i < 600 && chain.cloudHandover.fading; i++) draw()
      expect(chain.cloudHandover.fading).toBe(false)
    }
    const render = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      settings.forEach(([p, v]) => { p.value = v })
      params.set('world.seed', 373048)
      draw()
      const graph = chain['built']!
      const resetCloud = graph.cloudHistory && vi.spyOn(graph.cloudHistory, 'resetHistory')
      expect(Boolean(resetCloud)).toBe(temporal)
      expect(graph.cloudPasses.length).toBeGreaterThan(0)
      const resetAA = vi.spyOn(graph.temporalNode, 'resetHistory')
      // A new world has no picture to be continuous with: every history starts again at once, fade or no fade.
      params.set('world.seed', 1)
      draw()
      expect(resetAA).toHaveBeenCalledOnce()
      if (resetCloud) expect(resetCloud).toHaveBeenCalledOnce()
      for (const [coverage, density] of [[0, 1], [0.45, 1], [0.45, 0], [0.45, 1]]) {
        resetAA.mockClear()
        resetCloud?.mockClear()
        Object.assign(clouds, { coverage, density })
        draw()
        expect(graph.clouds).toBe(coverage > 0 && density > 0)
        // Cloud that leaves the world takes every history with it. Cloud that returns starts only its own again.
        if (coverage > 0 && density > 0) expect(resetAA).not.toHaveBeenCalled()
        else expect(resetAA).toHaveBeenCalledOnce()
        if (resetCloud) expect(resetCloud).toHaveBeenCalledOnce()
      }
      for (const [domeShare, historyReset] of [[0.5, false], [1, true], [0.5, true], [0, false]] as const) {
        resetCloud?.mockClear()
        clouds.fairDomeShare = domeShare
        expect(chain.needsLiveBuild()).toBe(false)
        draw()
        // A dome share of 1 fades the march out and anything less fades it back: the passes sleep once the fade ends.
        finishHandover()
        expect(chain['built']).toBe(graph)
        expect(chain['u'].cloudActive.value).toBe(1 - domeShare)
        expect(graph.clouds).toBe(domeShare < 1)
        for (const target of graph.cloudPasses) expect(target.autoUpdate).toBe(domeShare < 1)
        if (graph.cloudHistory) expect(graph.cloudHistory.enabled).toBe(domeShare < 1)
        if (resetCloud && historyReset) expect(resetCloud).toHaveBeenCalledOnce()
      }
      expect(chain.builds).toBe(1)
    } finally {
      chain.dispose()
      settings.forEach(([p], i) => { p.value = saved[i] })
      params.set('world.seed', seed)
      render.mockRestore()
      clock.mockRestore()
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

  it('keeps underwater focus off in air and lava, obeys the post budget and off control, and crosses the water surface with no graph rebuild', () => {
    const pipelineDraw = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
    const renderer = {
      toneMapping: THREE.ACESFilmicToneMapping,
      outputColorSpace: THREE.SRGBColorSpace,
      toneMappingExposure: 1,
      getDrawingBufferSize: (size: THREE.Vector2) => size.set(640, 360),
    } as unknown as THREE.WebGPURenderer
    const prevFocus = P.postUnderwaterFocus.value, prevOn = P.postOn.value
    let budget = 1
    let liquidKind: 'water' | 'lava' | null = 'water'
    const underwater = new Underwater(
      { scene, camera } as unknown as Game,
      { liquidKindAt: () => liquidKind, liquidHeightAt: () => 0 } as unknown as Terrain,
    )
    const chain = new LivePostChain({
      quality: { postTier: 'full', get postBudget() { return budget }, getQualityState: () => ({ level: 3 }) },
    }, {
      sunDirection: new THREE.Vector3(0, 1, -1).normalize(),
    })
    const step = (y: number, kind: 'water' | 'lava' | null, dt = 1) => {
      liquidKind = kind
      camera.position.set(0, y, 0)
      camera.updateMatrixWorld()
      underwater.update(dt)
      chain.render(renderer, scene, camera)
    }
    try {
      P.postOn.value = true
      P.postUnderwaterFocus.value = 0.55

      // In air: focus stays off and both blur passes stay parked.
      step(5, 'water')
      const built = chain['built']!
      const focusH = built.focusHorizontal, focusV = built.focusTex
      expect(focusH).toBeTruthy()
      expect(focusV).toBeTruthy()
      expect(chain['u'].focus.value).toBe(0)
      expect(focusH!.autoUpdate).toBe(false)
      expect(focusV!.autoUpdate).toBe(false)
      expect(chain.builds).toBe(1)

      // Crossing into water: activates blur with no new graph build and retains pass targets.
      liquidKind = 'water'
      camera.position.set(0, -4, 0)
      camera.updateMatrixWorld()
      underwater.update(1)
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain['u'].focus.value).toBeCloseTo(0.55, 6)
      expect(focusH!.autoUpdate).toBe(true)
      expect(focusV!.autoUpdate).toBe(true)
      expect(chain.builds).toBe(1)
      expect(chain['built']!.focusHorizontal).toBe(focusH)
      expect(chain['built']!.focusTex).toBe(focusV)

      // Crossing back to air: parks blur again with no graph rebuild.
      step(5, 'water')
      expect(chain.needsLiveBuild()).toBe(false)
      expect(chain['u'].focus.value).toBe(0)
      expect(focusH!.autoUpdate).toBe(false)
      expect(focusV!.autoUpdate).toBe(false)
      expect(chain.builds).toBe(1)

      // In lava (and during eased exit from lava): focus stays 0 and blur passes stay parked.
      step(-4, 'lava')
      expect(chain['u'].focus.value).toBe(0)
      expect(focusH!.autoUpdate).toBe(false)
      expect(focusV!.autoUpdate).toBe(false)
      step(5, 'lava', 0.1)
      expect(chain['u'].focus.value).toBe(0)
      expect(focusH!.autoUpdate).toBe(false)
      expect(focusV!.autoUpdate).toBe(false)
      expect(chain.builds).toBe(1)

      // Obeys post budget scaling and full shed (budget 0).
      step(-4, 'water')
      expect(chain['u'].focus.value).toBeCloseTo(0.55, 6)
      budget = 0.5
      step(-4, 'water')
      expect(chain['u'].focus.value).toBeCloseTo(0.275, 6)
      budget = 0
      step(-4, 'water')
      expect(chain['u'].focus.value).toBe(0)
      expect(chain['built']?.focusTex).toBeNull()

      // Off control (post.underwaterFocus = 0) omits the focus blur passes even in water with full budget.
      budget = 1
      P.postUnderwaterFocus.value = 0
      step(-4, 'water')
      expect(chain['u'].focus.value).toBe(0)
      expect(chain['built']?.focusHorizontal).toBeNull()
      expect(chain['built']?.focusTex).toBeNull()
    } finally {
      underwater.dispose()
      P.postUnderwaterFocus.value = prevFocus
      P.postOn.value = prevOn
      chain.dispose()
      pipelineDraw.mockRestore()
    }
  })
})
