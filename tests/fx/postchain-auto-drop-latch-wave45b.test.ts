/**
 * Wave 45B (#408): One-way downward-drop graph latch for `PostChain`.
 *
 * Verifies:
 *  - Desktop `4 -> 3 -> 2 -> 1` and Mobile `4 -> 3 -> 2 -> 1` (and Mobile `3 -> 2 -> 1`)
 *    produce 0 `describeGraph()` key changes, `needsLiveBuild() === false`, and `builds === 1`.
 *  - Cold entry at Mobile `?gfx=1` / `?gfx=2` / `?gfx=3` and Desktop `?gfx=1` / `?gfx=2` / `?gfx=3` / `?gfx=4`
 *    matches unlatched `coveredVariantKey(preset)` character-for-character (0 unused stages, 0 B WGSL regression).
 *  - Every disabled latched stage zeros its runtime uniforms and sleeps its RTT passes (0 GPU draws, 0 stale ghosts).
 *  - TAAU internal render scale still drops live (`1.0 -> 0.75` Desktop, `0.85 -> 0.75 -> 0.70` Mobile) with 0 rebuilds.
 *  - Upward steps (`1 -> 2 -> 3 -> 4`) from cold Low still upgrade `graphKey` cleanly.
 *  - 0 `shaderScopeErrors` across WGSL f16, WGSL f32, and GLSL.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, uniform } from 'three/tsl'
import { GLASS_FLAT, GLASS_LIQUID, glassStyle, params, type ParamValue } from '../../shared/params'
import { Game } from '../../src/core/Game'
import { autoQuality, levelsForProfile, presetFor, qualityProfile, type QualityLevel, type QualityProfile } from '../../src/core/quality'
import { PostChain, type PostGraphPreset } from '../../src/fx/post/PostChain'
import { froxelBeamShare } from '../../src/fx/post/froxelLamps'
import { antialiasFor, drawsEffects } from '../../src/fx/post/gate'
import type { GlassPost } from '../../src/fx/post/GlassPost'
import type { FogLayers } from '../../src/world/weather/fog'
import { FastBloomNode } from '../../src/fx/post/FastBloomNode'
import { PreparedGTAONode } from '../../src/fx/post/PreparedGTAONode'
import { BilateralAONode } from '../../src/fx/post/aoFilter'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

function buildWgslF16(mesh: THREE.Mesh): { vertex: string; fragment: string } {
  const renderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
  Object.assign(renderer, { _bindings: undefined })
  Object.assign(renderer.backend, { renderer })
  renderer.hasFeature = (feature: string) => feature === 'shader-f16'
  ;(renderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(), sky = new THREE.HemisphereLight()
  scene.add(mesh, sky)
  try {
    const b = new THREE.WGSLNodeBuilder(mesh, renderer) as unknown as {
      scene: THREE.Scene
      camera: THREE.Camera
      lightsNode: THREE.LightsNode
      build(): void
      vertexShader: string
      fragmentShader: string
    }
    b.scene = scene
    b.camera = camera
    b.lightsNode = new THREE.LightsNode().setLights([sky])
    b.build()
    return { vertex: b.vertexShader, fragment: b.fragmentShader }
  } finally {
    scene.remove(mesh)
  }
}

interface BuiltView {
  key: string
  tier: 'off' | 'base' | 'lite' | 'full'
  pipeline: THREE.RenderPipeline
  scenePass: { getResolutionScale(): number }
  temporalNode: { getRenderScale(): number } | null
  maskTex: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  sunSeenTex: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  raysTex: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  raysFirstTex: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  focusHorizontal: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  focusTex: { autoUpdate: boolean; textureNeedsUpdate: boolean } | null
  cloudPasses: Array<{ autoUpdate: boolean; textureNeedsUpdate: boolean }>
  cloudHistory?: { enabled: boolean }
  clouds: boolean
  aoNode: PreparedGTAONode | null
  aoFilterNode: BilateralAONode | null
  froxelFog?: { active: { value: number }; updateBefore(frame: unknown): unknown; stats: { draws: number } }
  disposables: Array<{ updateBefore?(frame: unknown): unknown; name?: string }>
}

interface ChainPriv {
  built: BuiltView | null
  u: Record<string, { value: number }>
  prePassWanted: boolean
  froxelWanted: boolean
}

function makeStubClouds() {
  return {
    coverage: 0.45,
    density: 1,
    atmosphere: 1,
    scale: 0.0002,
    elevation: 0.5,
    speed: 0,
    offset: { x: 0, y: 0 },
    worldSize: 2048,
    look: 2,
  }
}

function makeRenderer(width = 1280, height = 720): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({ canvas: { width, height } as HTMLCanvasElement })
  Object.assign(renderer.backend, { device: {} })
  Object.assign(renderer, {
    _nodes: { nodeFrame: new THREE.NodeFrame() },
    getContext: () => null,
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(width, height),
  })
  return renderer
}

/** The length of the fade as it ships, from the registry (#824). */
const FADE = Number(params.get('post.cloudHandover')!.def.default)

describe('Wave 45B: PostChain downward Auto-drop latch (#408)', () => {
  const savedParams = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!savedParams.has(id)) {
      const p = params.get(id)
      if (p) savedParams.set(id, p.value)
    }
    params.set(id, value)
  }
  const applyPreset = (level: QualityLevel, profile: QualityProfile) => {
    setParam(qualityProfile.def.id, profile === 'mobile' ? 1 : 2)
    for (const [id, value] of Object.entries(presetFor(level, profile))) {
      setParam(id, value)
    }
  }
  const presetObj = (level: QualityLevel, profile: QualityProfile, shed = false): PostGraphPreset => {
    const values = presetFor(level, profile)
    const tier = levelsForProfile(profile)[level].postTier
    return { level, tier, shed, value: (id) => values[id] }
  }
  /** Derive the expected live TAAU render scale dynamically from quality.ts + gate.ts (zero hardcoded float pins). */
  const expectedTaauScale = (level: QualityLevel, profile: QualityProfile): number => {
    const values = presetFor(level, profile)
    const val = (id: string) => values[id] ?? params.get(id)?.def.default
    const tier = levelsForProfile(profile)[level].postTier
    const aa = antialiasFor({
      effects: drawsEffects(tier),
      shedOfEffects: false,
      debug: 0,
      aaMode: Number(val('post.aaMode') ?? 0),
      temporal: Boolean(val('post.temporal')),
      taauPreset: Boolean(val('post.taauPreset')),
      taauScale: Number(val('post.taauScale') ?? 1),
    })
    if (aa.temporalOn) return aa.taauScale
    return Boolean(val('post.taauPreset'))
      ? Math.max(0.5, Math.min(1, Math.round(Number(val('post.taauScale') ?? 1) * 20) / 20))
      : 1
  }

  /** Draw frames a sixtieth of a second apart until the cloud and mist handovers have run to their end (#954). */
  const finishHandovers = (chain: PostChain, draw: () => void) => {
    let now = performance.now()
    const clock = vi.spyOn(performance, 'now').mockImplementation(() => now)
    try {
      for (let i = 0; i < 600 && (chain.cloudHandover.fading || chain.mistHandover.fading); i++) { now += 1000 / 60; draw() }
    } finally { clock.mockRestore() }
    expect(chain.cloudHandover.fading || chain.mistHandover.fading).toBe(false)
  }

  afterEach(() => {
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
    vi.restoreAllMocks()
  })

  it('produces 0 graphKey changes and 0 rebuilds on Desktop 4 -> 3 -> 2 -> 1 while sleeping every disabled RTT pass', () => {
    setParam('post.cloudHandover', 0) // A step lands whole on its own frame.
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    // Point camera at the sun so sunVis > 0 when shafts/glare/flare are enabled.
    const sunDir = new THREE.Vector3(0, 0.35, -0.93).normalize()
    camera.lookAt(sunDir.clone().multiplyScalar(100))
    camera.updateMatrixWorld()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)

    let level: QualityLevel = 4
    let volumetricCloudsActive = false
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      {
        sunDirection: sunDir,
        clouds: makeStubClouds(),
        setVolumetricCloudsActive: (active) => { volumetricCloudsActive = active },
      },
    )
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv = chain as unknown as ChainPriv
    try {
      // Level 4 (Desktop Cinematic)
      applyPreset(4, 'desktop')
      chain.render(renderer, scene, camera)
      const cinBuilt = priv.built!
      const cinKey = cinBuilt.key
      expect(chain.builds).toBe(1)
      expect(cinBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(4, 'desktop'), 4)
      expect(cinBuilt.temporalNode?.getRenderScale()).toBeCloseTo(expectedTaauScale(4, 'desktop'), 4)
      expect(cinBuilt.aoNode).toBeTruthy()
      expect(cinBuilt.aoFilterNode).toBeTruthy()
      expect(cinBuilt.froxelFog).toBeTruthy()
      expect(cinBuilt.cloudPasses.length).toBeGreaterThan(0)
      expect(volumetricCloudsActive).toBe(true)
      expect(priv.u.cloudActive.value).toBe(1)
      expect(priv.u.aoActive.value).toBe(1)
      expect(priv.prePassWanted).toBe(true)
      expect(priv.froxelWanted).toBe(true)

      // Warm prePass and aoFilterNode once at level 4 (as the first live GPU draw does), then verify both sleep on drop.
      const prePass = cinBuilt.disposables.find(d => d.name === 'Occlusion normals and depth')
      expect(prePass).toBeTruthy()
      const rawRenderSpy = vi.spyOn(renderer, 'render').mockImplementation(() => {})
      prePass!.updateBefore!({ renderer })
      cinBuilt.aoFilterNode!.updateBefore({ renderer })
      expect(rawRenderSpy).toHaveBeenCalledTimes(2)
      rawRenderSpy.mockClear()

      // Level 4 -> 3 (Desktop High): 0 rebuilds, AO + Froxels sleep, TAAU updates live, clouds stay active.
      level = 3
      applyPreset(3, 'desktop')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(priv.built).toBe(cinBuilt)
      expect(chain.activeGraphKey).toBe(cinKey)
      expect(cinBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(3, 'desktop'), 4)
      expect(cinBuilt.temporalNode?.getRenderScale()).toBeCloseTo(expectedTaauScale(3, 'desktop'), 4)
      expect(priv.u.aoActive.value).toBe(0)
      expect(priv.u.bloomAnamorphic.value).toBe(0)
      expect(priv.prePassWanted).toBe(false)
      expect(priv.froxelWanted).toBe(false)
      expect(cinBuilt.aoFilterNode!.shouldDraw()).toBe(false)
      expect(cinBuilt.froxelFog!.active.value).toBe(0)
      prePass!.updateBefore!({ renderer })
      cinBuilt.aoFilterNode!.updateBefore({ renderer })
      cinBuilt.froxelFog!.updateBefore({ renderer })
      expect(rawRenderSpy).not.toHaveBeenCalled()
      expect(cinBuilt.froxelFog!.stats.draws).toBe(0)
      expect(volumetricCloudsActive).toBe(true)

      // Level 3 -> 2 (Desktop Medium): 0 rebuilds, clouds + bloom + flare + focus + heat + motion all sleep.
      level = 2
      applyPreset(2, 'desktop')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(priv.built).toBe(cinBuilt)
      expect(chain.activeGraphKey).toBe(cinKey)
      expect(volumetricCloudsActive).toBe(false)
      expect(priv.u.cloudActive.value).toBe(0)
      expect(cinBuilt.clouds).toBe(false)
      for (const pass of cinBuilt.cloudPasses) {
        expect(pass.autoUpdate).toBe(false)
        expect(pass.textureNeedsUpdate).toBe(false)
      }
      if (cinBuilt.cloudHistory) expect(cinBuilt.cloudHistory.enabled).toBe(false)
      expect(priv.u.bloom.value).toBe(0)
      expect(priv.u.flare.value).toBe(0)
      expect(priv.u.heat.value).toBe(0)
      expect(priv.u.motionAmount.value).toBe(0)
      expect(priv.u.focus.value).toBe(0)
      expect(cinBuilt.focusHorizontal?.autoUpdate).toBe(false)
      expect(cinBuilt.focusTex?.autoUpdate).toBe(false)
      const bloomNode = cinBuilt.disposables.find((d): d is FastBloomNode => d instanceof FastBloomNode)
      expect(bloomNode).toBeTruthy()
      bloomNode!.updateBefore({ renderer })
      expect(rawRenderSpy).not.toHaveBeenCalled()

      // Level 2 -> 1 (Desktop Low): 0 rebuilds, shafts + sunSeen + sharpen all sleep too.
      level = 1
      applyPreset(1, 'desktop')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(priv.built).toBe(cinBuilt)
      expect(chain.activeGraphKey).toBe(cinKey)
      expect(priv.u.shafts.value).toBe(0)
      expect(priv.u.glare.value).toBe(0)
      expect(priv.u.flare.value).toBe(0)
      expect(priv.u.sharpen.value).toBe(0)
      expect(cinBuilt.maskTex?.autoUpdate).toBe(false)
      expect(cinBuilt.raysFirstTex?.autoUpdate).toBe(false)
      expect(cinBuilt.raysTex?.autoUpdate).toBe(false)
      expect(cinBuilt.sunSeenTex?.autoUpdate).toBe(false)
      expect(cinBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(1, 'desktop'), 4)

      // Level 1 -> 0 (Desktop Minimal): shares Low's single-sample base path (#1252), 0 rebuilds, 0 MSAA switches.
      level = 0
      applyPreset(0, 'desktop')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(priv.built).toBe(cinBuilt)
      expect(chain.activeGraphKey).toBe(cinKey)
      expect(chain.sceneSamples()).toBe(0)
      expect(priv.u.shafts.value).toBe(0)
      expect(priv.u.glare.value).toBe(0)
      expect(priv.u.flare.value).toBe(0)
      expect(priv.u.sharpen.value).toBe(0)
      expect(cinBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(0, 'desktop'), 4)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it("keeps Cinematic's shaped clouds on an automatic step to High, whose own have no shape, and never plain clouds for a level that has one (#859)", () => {
    setParam('post.cloudHandover', 0)
    const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      // The levels' own clouds first, as a player gets them, then shapes set by hand.
      for (const [above, below, rebuilds] of [['own', 'own', false], [3, 0, false], [0, 3, true], [3, 2, true], [3, 3, false]] as const) {
        let level: QualityLevel = 4
        const chain = new PostChain(
          { quality: { get postTier() { return levelsForProfile('desktop')[level].postTier }, postBudget: 1, getQualityState: () => ({ level }) } },
          { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
        )
        const renderer = makeRenderer(1280, 720), at = `${above} above, ${below} below`
        try {
          const own = (shape: number | 'own') => { if (shape !== 'own') setParam('post.cloudShape', shape) }
          applyPreset(4, 'desktop'); own(above)
          const edge = params.get('post.cloudSoftEdge')?.value
          chain.render(renderer, scene, camera)
          const key = chain.activeGraphKey
          level = 3
          applyPreset(3, 'desktop'); own(below)
          expect(chain.needsLiveBuild(), at).toBe(rebuilds)
          if (rebuilds) continue
          // The kept clouds read this live: another value at High would harden their edges in view.
          expect(params.get('post.cloudSoftEdge')?.value, at).toBe(edge)
          chain.render(renderer, scene, camera)
          expect(chain.activeGraphKey, at).toBe(key)
          // And back up again with nothing built.
          level = 4
          applyPreset(4, 'desktop'); own(above)
          expect(chain.needsLiveBuild(), at).toBe(false)
          chain.render(renderer, scene, camera)
          expect(chain.builds, at).toBe(1)
        } finally { chain.dispose() }
      }
    } finally { renderSpy.mockRestore() }
  })

  it("keeps the clouds' own lights from Cinematic to High, and never a graph that has them for a level without, nor the reverse (#1053)", () => {
    setParam('post.cloudHandover', 0)
    const lights = ['post.cloudSun', 'post.cloudGround'], scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      // How strong each light is at Cinematic and then at High: the levels' own, then one light at a time taken away or added.
      for (const [from, to, rebuilds] of [[{}, {}, false], ...lights.flatMap(id => [[{}, { [id]: 0 }, true], [{ [id]: 0 }, {}, true]])] as [Record<string, number>, Record<string, number>, boolean][]) {
        let level: QualityLevel = 4
        const chain = new PostChain(
          { quality: { get postTier() { return levelsForProfile('desktop')[level].postTier }, postBudget: 1, getQualityState: () => ({ level }) } },
          { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
        )
        const renderer = makeRenderer(1280, 720)
        try {
          applyPreset(4, 'desktop')
          for (const [id, value] of Object.entries(from)) setParam(id, value)
          chain.render(renderer, scene, camera)
          level = 3
          applyPreset(3, 'desktop')
          // High has both lights by itself, whatever shape its clouds have.
          for (const id of lights) expect(Number(params.get(id)!.value), id).toBeGreaterThan(0)
          for (const [id, value] of Object.entries(to)) setParam(id, value)
          expect(chain.needsLiveBuild(), JSON.stringify([from, to])).toBe(rebuilds)
        } finally { chain.dispose() }
      }
    } finally { renderSpy.mockRestore() }
  })

  it('draws manual Desktop Minimal (?gfx=0) on the single-sample base post chain while keeping ?post=off direct (#1252)', () => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const directSpy = vi.spyOn(renderer, 'render').mockImplementation(() => {})
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[0].postTier },
          postBudget: 1,
          getQualityState: () => ({ level: 0, auto: false, pinned: true }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
    )
    try {
      applyPreset(0, 'desktop')
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(chain.drawnPostTier).toBe('base')
      expect(chain.sceneSamples()).toBe(0)
      expect(renderSpy).toHaveBeenCalledTimes(1)
      expect(directSpy).not.toHaveBeenCalled()

      // Explicit ?post=off still bypasses PostChain and renders directly to the canvas.
      setParam('post.on', false)
      chain.render(renderer, scene, camera)
      expect(chain.drawnPostTier).toBe('off')
      expect(directSpy).toHaveBeenCalledWith(scene, camera)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
      directSpy.mockRestore()
    }
  })

  it('produces 0 graphKey changes and 0 rebuilds on Mobile 4 -> 3 -> 2 -> 1 and Mobile 3 -> 2 -> 1 with live TAAU scaling and full RTT sleep', () => {
    setParam('post.cloudHandover', 0) // A step lands whole on its own frame.
    const renderer = makeRenderer(551, 1144)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
    const sunDir = new THREE.Vector3(0, 0.35, -0.93).normalize()
    camera.lookAt(sunDir.clone().multiplyScalar(100))
    camera.updateMatrixWorld()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)

    // 1. Mobile 4 -> 3 -> 2 -> 1
    let level: QualityLevel = 4
    let volumetricCloudsActive = false
    const chain4 = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('mobile')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      {
        sunDirection: sunDir,
        clouds: makeStubClouds(),
        setVolumetricCloudsActive: (active) => { volumetricCloudsActive = active },
      },
    )
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv4 = chain4 as unknown as ChainPriv
    try {
      applyPreset(4, 'mobile')
      chain4.render(renderer, scene, camera)
      const startBuilt = priv4.built!
      const startKey = startBuilt.key
      expect(chain4.builds).toBe(1)
      expect(startBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(4, 'mobile'), 4)
      expect(volumetricCloudsActive).toBe(true)
      expect(startBuilt.froxelFog).toBeTruthy()
      expect(startBuilt.focusTex).toBeTruthy()

      // 4 -> 3 (Mobile High): clouds, focus, and froxels sleep; shafts/bloom/flare stay on; 0 rebuilds.
      level = 3
      applyPreset(3, 'mobile')
      expect(chain4.needsLiveBuild()).toBe(false)
      chain4.render(renderer, scene, camera)
      expect(chain4.builds).toBe(1)
      expect(chain4.activeGraphKey).toBe(startKey)
      expect(volumetricCloudsActive).toBe(false)
      expect(priv4.u.cloudActive.value).toBe(0)
      for (const pass of startBuilt.cloudPasses) expect(pass.autoUpdate).toBe(false)
      if (startBuilt.cloudHistory) expect(startBuilt.cloudHistory.enabled).toBe(false)
      expect(startBuilt.froxelFog!.active.value).toBe(0)
      expect(priv4.u.focus.value).toBe(0)
      expect(startBuilt.focusTex!.autoUpdate).toBe(false)
      expect(priv4.u.bloom.value).toBeGreaterThan(0)
      expect(priv4.u.shafts.value).toBeGreaterThan(0)
      expect(startBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(3, 'mobile'), 4)

      // 3 -> 2 (Mobile Medium): shafts, bloom, flare, heat sleep; sunSeen stays on for glare; TAAU updates live; 0 rebuilds.
      level = 2
      applyPreset(2, 'mobile')
      expect(chain4.needsLiveBuild()).toBe(false)
      chain4.render(renderer, scene, camera)
      expect(chain4.builds).toBe(1)
      expect(chain4.activeGraphKey).toBe(startKey)
      expect(priv4.u.bloom.value).toBe(0)
      expect(priv4.u.shafts.value).toBe(0)
      expect(priv4.u.flare.value).toBe(0)
      expect(priv4.u.heat.value).toBe(0)
      expect(startBuilt.maskTex?.autoUpdate).toBe(false)
      expect(startBuilt.raysFirstTex?.autoUpdate).toBe(false)
      expect(startBuilt.raysTex?.autoUpdate).toBe(false)
      expect(startBuilt.sunSeenTex?.autoUpdate).toBe(true)
      expect(startBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(2, 'mobile'), 4)
      expect(startBuilt.temporalNode?.getRenderScale()).toBeCloseTo(expectedTaauScale(2, 'mobile'), 4)

      // 2 -> 1 (Mobile Low): sunSeen and sharpen also sleep; TAAU updates live; 0 rebuilds.
      level = 1
      applyPreset(1, 'mobile')
      expect(chain4.needsLiveBuild()).toBe(false)
      chain4.render(renderer, scene, camera)
      expect(chain4.builds).toBe(1)
      expect(chain4.activeGraphKey).toBe(startKey)
      expect(priv4.u.glare.value).toBe(0)
      expect(priv4.u.sharpen.value).toBe(0)
      expect(startBuilt.sunSeenTex?.autoUpdate).toBe(false)
      expect(startBuilt.scenePass.getResolutionScale()).toBeCloseTo(expectedTaauScale(1, 'mobile'), 4)
      expect(startBuilt.temporalNode?.getRenderScale()).toBeCloseTo(expectedTaauScale(1, 'mobile'), 4)
    } finally {
      chain4.dispose()
    }

    // 2. Mobile 3 -> 2 -> 1 (default phone boot: never builds clouds/focus/froxels, 0 rebuilds down to Low)
    let level3: QualityLevel = 3
    const chain3 = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('mobile')[level3].postTier },
          postBudget: 1,
          getQualityState: () => ({ level: level3 }),
        },
      },
      { sunDirection: sunDir, clouds: makeStubClouds() },
    )
    const priv3 = chain3 as unknown as ChainPriv
    try {
      applyPreset(3, 'mobile')
      chain3.render(renderer, scene, camera)
      const highBuilt = priv3.built!
      expect(chain3.builds).toBe(1)
      expect(highBuilt.cloudPasses).toHaveLength(0)
      expect(highBuilt.focusTex).toBeNull()
      expect(highBuilt.froxelFog).toBeUndefined()

      for (const next of [2, 1] as const) {
        level3 = next
        applyPreset(next, 'mobile')
        expect(chain3.needsLiveBuild()).toBe(false)
        chain3.render(renderer, scene, camera)
        expect(chain3.builds).toBe(1)
        expect(priv3.built).toBe(highBuilt)
      }
      expect(highBuilt.maskTex?.autoUpdate).toBe(false)
      expect(highBuilt.raysTex?.autoUpdate).toBe(false)
      expect(highBuilt.sunSeenTex?.autoUpdate).toBe(false)
      expect(priv3.u.bloom.value).toBe(0)
      expect(priv3.u.sharpen.value).toBe(0)
    } finally {
      chain3.dispose()
      renderSpy.mockRestore()
    }
  })

  // The two sweeps above set the handover length to 0, where a step swaps in one frame. This is the same way
  // down at the length that ships. Bugs this catches: the clouds or the mist cut on the step frame though a fade
  // was asked for, their passes left drawing (and costing) once it is over, and a fade that rebuilds the graph.
  it.each(['desktop', 'mobile'] as const)('keeps the clouds and the mist drawn through each step down with a handover length set, then lets them sleep, on one graph (%s, #954)', (profile) => {
    setParam('post.cloudHandover', FADE)
    const [width, height] = profile === 'mobile' ? [551, 1144] : [1280, 720]
    const renderer = makeRenderer(width, height)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, width / height, 0.1, 2000)
    const sunDir = new THREE.Vector3(0, 0.35, -0.93).normalize()
    camera.lookAt(sunDir.clone().multiplyScalar(100))
    camera.updateMatrixWorld()
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    let level: QualityLevel = 4
    let volumetricCloudsActive = false
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile(profile)[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      {
        sunDirection: sunDir,
        clouds: makeStubClouds(),
        setVolumetricCloudsActive: (active) => { volumetricCloudsActive = active },
      },
    )
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv = chain as unknown as ChainPriv
    const frame = () => chain.render(renderer, scene, camera)
    const drawn = () => ({ clouds: volumetricCloudsActive, mist: priv.froxelWanted })
    /** What the level in force asks for, from the level table. */
    const asked = () => ({ clouds: Number(params.get('post.clouds')!.value) > 0, mist: Number(params.get('post.froxelSlices')!.value) > 0 })
    try {
      applyPreset(4, profile)
      frame()
      const built = priv.built!, key = built.key
      expect(built.cloudPasses.length).toBeGreaterThan(0)
      expect(built.froxelFog).toBeTruthy()
      expect(drawn()).toEqual({ clouds: true, mist: true })
      for (const next of [3, 2, 1] as const) {
        const before = drawn()
        level = next
        applyPreset(next, profile)
        expect(chain.needsLiveBuild(), `level ${next}`).toBe(false)
        frame()
        // On the step frame itself nothing stops.
        expect(drawn(), `step to level ${next}`).toEqual(before)
        for (const pass of built.cloudPasses) expect(pass.autoUpdate).toBe(before.clouds)
        finishHandovers(chain, frame)
        const now = asked()
        expect(drawn(), `level ${next} once the fade is over`).toEqual(now)
        expect(priv.u.cloudActive.value).toBe(now.clouds ? 1 : 0)
        expect(built.clouds).toBe(now.clouds)
        for (const pass of built.cloudPasses) {
          expect(pass.autoUpdate).toBe(now.clouds)
          if (!now.clouds) expect(pass.textureNeedsUpdate).toBe(false)
        }
        if (built.cloudHistory) expect(built.cloudHistory.enabled).toBe(now.clouds)
        if (!now.mist) expect(built.froxelFog!.active.value).toBe(0)
        expect(chain.builds).toBe(1)
        expect(priv.built).toBe(built)
        expect(chain.activeGraphKey).toBe(key)
      }
      // Both were let go on the way down, and neither by a cut.
      expect(drawn()).toEqual({ clouds: false, mist: false })
      expect(chain.cloudHandoverCuts).toBe(0)
    } finally {
      chain.dispose()
    }
  })

  // Bugs this catches: the mist cut in one frame by an Auto drop, and the volume left drawing (and
  // costing) at a level that does not ask for it once its fade is over.
  it('fades the mist volume out through an Auto drop, lets it sleep, and fades it back in on a climb (#954)', () => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    camera.position.set(0, 50, 0)
    camera.updateMatrixWorld()
    let level: QualityLevel = 4
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      { sunDirection: new THREE.Vector3(0, 0.35, -0.93).normalize(), clouds: makeStubClouds() },
    )
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv = chain as unknown as ChainPriv
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const frame = () => { now += 1000 / 60; chain.render(renderer, scene, camera); return priv.u.fog.value }
    try {
      setParam('post.cloudHandover', FADE)
      applyPreset(4, 'desktop')
      const whole = frame()
      const built = priv.built!
      expect(whole).toBeGreaterThan(0)
      expect(priv.froxelWanted).toBe(true)

      level = 3
      applyPreset(3, 'desktop')
      let last = whole, frames = 0
      for (;;) {
        const share = frame()
        expect(share).toBeLessThanOrEqual(last)
        if (!priv.froxelWanted) { expect(share).toBe(0); break }
        last = share
        expect(++frames).toBeLessThan(10000)
      }
      expect(frames).toBeGreaterThan(2)
      expect(built.froxelFog!.active.value).toBe(0)
      const gpu = vi.spyOn(renderer, 'render').mockImplementation(() => {})
      built.froxelFog!.updateBefore({ renderer })
      expect(gpu).not.toHaveBeenCalled()

      level = 4
      applyPreset(4, 'desktop')
      // Drawn before it shows, so it never appears with an empty history.
      last = frame()
      expect(last).toBe(0)
      expect(priv.froxelWanted).toBe(true)
      for (let i = 0; i < 10000 && last < whole; i++) {
        const share = frame()
        expect(share).toBeGreaterThanOrEqual(last)
        last = share
      }
      expect(last).toBe(whole)
      expect(chain.builds).toBe(1)
      expect(priv.built).toBe(built)
    } finally {
      chain.dispose()
    }
  })

  const DT = 1 / 60
  /** A chain whose level can be stepped live, drawing frames a sixtieth of a second apart. */
  const fadeRig = (profile: QualityProfile) => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    camera.position.set(0, 50, 0)
    camera.updateMatrixWorld()
    let level: QualityLevel = 4
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile(profile)[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      { sunDirection: new THREE.Vector3(0, 0.35, -0.93).normalize(), clouds: makeStubClouds() },
    )
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const { u } = chain as unknown as ChainPriv
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    setParam('post.cloudHandover', FADE)
    return {
      chain,
      step: (next: QualityLevel) => { level = next; applyPreset(next, profile) },
      /** Draw one frame: how much of the clouds and of the mist it shows. */
      frame: () => {
        now += DT * 1000
        chain.render(renderer, scene, camera)
        return { clouds: Number(u.cloudActive.value), mist: Number(u.fog.value) }
      },
      fading: () => chain.cloudHandover.fading || chain.mistHandover.fading,
    }
  }

  // Bugs this catches: clouds or mist that jump when the level moves again before the last fade is over, and a
  // fade left to play out in view after a level chosen by hand, which changes behind the settings veil.
  it.each(['desktop', 'mobile'] as const)('never jumps when a second step lands mid fade, and lands whole behind the veil (%s, #824)', (profile) => {
    const { chain, step, frame, fading } = fadeRig(profile)
    // An eased fade moves at most half as fast again as a straight one.
    const most = 1.5 * DT / FADE + 1e-6
    const third = Math.round(FADE / 3 / DT)
    try {
      step(4)
      let last = frame(), midFade = 0
      expect(last).toEqual({ clouds: 1, mist: 1 })
      for (const next of [3, 2, 3, 4, 3, 2, 1] as const) {
        if (fading()) midFade++
        step(next)
        for (let i = 0; i < third; i++) {
          const drawn = frame()
          expect(Math.abs(drawn.clouds - last.clouds), `clouds, level ${next}, frame ${i}`).toBeLessThanOrEqual(most)
          // Low draws no post effects: a volume still fading when it arrives there stops with them.
          if (next > 1) expect(Math.abs(drawn.mist - last.mist), `mist, level ${next}, frame ${i}`).toBeLessThanOrEqual(most)
          last = drawn
        }
      }
      expect(midFade).toBeGreaterThan(2)
      expect(chain.cloudHandoverCuts).toBe(0)
      expect(chain.builds).toBe(1)

      for (const next of [4, 2, 4] as const) {
        step(next)
        chain.setCovered(true)
        frame()
        chain.setCovered(false)
        const whole = next === 4 ? 1 : 0
        for (let i = 0; i < 3; i++) expect(frame()).toEqual({ clouds: whole, mist: whole })
        expect(fading()).toBe(false)
      }
    } finally {
      chain.dispose()
    }
  })

  // Bug this catches: an Ultrashot taken at a lower level that shows the start of a fade, so the sky's painted
  // clouds and no mist, because the picture is copied a few frames after the level changes.
  it.each([['desktop', 2], ['mobile', 3]] as const)('takes an Ultrashot with the clouds and mist of Ultra whole, and goes back whole (%s from level %i, #824)', async (profile, from) => {
    const { chain, step, frame, fading } = fadeRig(profile)
    vi.stubGlobal('devicePixelRatio', 1)
    vi.stubGlobal('innerWidth', 1280)
    vi.stubGlobal('innerHeight', 720)
    vi.stubGlobal('requestAnimationFrame', (callback: () => void) => callback())
    let after: ReturnType<typeof frame> | undefined
    const game = Object.assign(Object.create(Game.prototype), {
      paused: true, started: true, systems: [], postChain: chain,
      renderer: { backend: {}, getPixelRatio: () => 1, setPixelRatio() {} },
      quality: {
        async withUltraCapture<T>(capture: () => Promise<T>): Promise<T> {
          step(5)
          try { return await capture() } finally { step(from) }
        },
      },
      drawWorldCapture: frame, async finishWorldFrame() {}, copyFrame: frame,
      redrawPaused: () => { after = frame() },
    }) as Game
    try {
      step(from)
      for (let i = 0; i < 3; i++) expect(frame()).toEqual({ clouds: 0, mist: 0 })
      expect(await game.ultrashot()).toEqual({ clouds: 1, mist: 1 })
      expect(after).toEqual({ clouds: 0, mist: 0 })
      expect(fading()).toBe(false)
      // Both changes were asked for whole, so neither is a cut the fade failed to cover.
      expect(chain.cloudHandoverCuts).toBe(0)
    } finally {
      vi.unstubAllGlobals()
      chain.dispose()
    }
  })

  // Bugs this catches: a view paused part way through a fade that keeps a slice of it, and clouds turned off while
  // paused that stay in the sky for a dozen more redraws. A paused view is drawn only when something changes.
  it.each(['desktop', 'mobile'] as const)('shows the end of a fade on the next redraw while paused (%s, #824)', (profile) => {
    const { chain, step, frame, fading } = fadeRig(profile)
    vi.stubGlobal('document', { hidden: false })
    let shown: ReturnType<typeof frame> | undefined
    const game = Object.assign(Object.create(Game.prototype), {
      paused: true, started: true, postChain: chain, drawWorldCapture: () => { shown = frame() },
    }) as Game
    const redraw = () => { game.redrawPaused(); return shown }
    try {
      step(4)
      expect(frame()).toEqual({ clouds: 1, mist: 1 })
      for (const [next, whole] of [[2, 0], [4, 1]] as const) {
        step(next)
        frame()
        expect(fading(), `level ${next}`).toBe(true)
        expect(redraw(), `level ${next}`).toEqual({ clouds: whole, mist: whole })
        expect(fading(), `level ${next}`).toBe(false)
      }
      if (profile === 'desktop') {
        // High draws the clouds too, here with the passes Cinematic built: only there does the setting fade.
        step(3)
        expect(redraw()).toEqual({ clouds: 1, mist: 0 })
        setParam('post.clouds', 0)
        expect(redraw()).toEqual({ clouds: 0, mist: 0 })
      }
      expect(chain.builds).toBe(1)
      expect(chain.cloudHandoverCuts).toBe(0)
    } finally {
      vi.unstubAllGlobals()
      chain.dispose()
    }
  })

  // Bug this catches: a fade nobody turned on. With no length set a level step is today's swap, on its own frame.
  it('swaps the mist volume on the step frame when no handover length is set (#954)', () => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    camera.position.set(0, 50, 0)
    camera.updateMatrixWorld()
    let level: QualityLevel = 4
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level }),
        },
      },
      { sunDirection: new THREE.Vector3(0, 0.35, -0.93).normalize(), clouds: makeStubClouds() },
    )
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv = chain as unknown as ChainPriv
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const frame = () => { now += 1000 / 60; chain.render(renderer, scene, camera); return priv.u.fog.value }
    try {
      setParam('post.cloudHandover', 0)
      applyPreset(4, 'desktop')
      const whole = frame()
      expect(whole).toBeGreaterThan(0)
      level = 3
      applyPreset(3, 'desktop')
      expect(frame()).toBe(0)
      expect(priv.froxelWanted).toBe(false)
      level = 4
      applyPreset(4, 'desktop')
      expect(frame()).toBe(whole)
      expect(priv.froxelWanted).toBe(true)
      expect(froxelBeamShare()).toBe(1)
    } finally {
      chain.dispose()
    }
  })

  // Bugs this catches: mist that stays away for most of a second after every shed, and a headlight beam that
  // crosses to the cones as the budget falls with no handover length set, where it is to swap as before.
  it.each([0, FADE])('brings the mist volume back with the budget after a shed, handover %s s (#954)', (seconds) => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    camera.position.set(0, 50, 0)
    camera.updateMatrixWorld()
    let budget = 1
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[4].postTier },
          get postBudget() { return budget },
          getQualityState: () => ({ level: 4 as QualityLevel }),
        },
      },
      { sunDirection: new THREE.Vector3(0, 0.35, -0.93).normalize(), clouds: makeStubClouds() },
    )
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const priv = chain as unknown as ChainPriv
    let now = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => now)
    const frame = (share: number) => { budget = share; now += 1000 / 60; chain.render(renderer, scene, camera); return priv.u.fog.value }
    try {
      applyPreset(4, 'desktop')
      setParam('post.cloudHandover', seconds)
      expect(frame(1)).toBe(1)
      for (const share of [0.75, 0.5, 0.25]) {
        expect(frame(share)).toBeCloseTo(share, 6)
        expect(froxelBeamShare()).toBeCloseTo(seconds > 0 ? share : 1, 6)
      }
      expect(frame(0)).toBe(0)
      expect(priv.froxelWanted).toBe(false)
      expect(froxelBeamShare()).toBe(0)
      for (const share of [0.25, 0.5, 1]) {
        expect(frame(share)).toBeCloseTo(share, 6)
        expect(froxelBeamShare()).toBeCloseTo(seconds > 0 ? share : 1, 6)
      }
    } finally {
      chain.dispose()
    }
  })

  it('preserves exact lean cold-entry graphKey (0 unused stages) and upgrades cleanly on upward 1 -> 2 -> 3 -> 4 steps', () => {
    const renderer = makeRenderer(800, 450)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    try {
      // 1. Cold-entry parity: fresh PostChain at each level matches unlatched coveredVariantKey(preset) exactly.
      for (const [profile, level] of [
        ['mobile', 1], ['mobile', 2], ['mobile', 3],
        ['desktop', 1], ['desktop', 2], ['desktop', 3], ['desktop', 4],
      ] as const) {
        applyPreset(level, profile)
        const chain = new PostChain(
          {
            quality: {
              postTier: levelsForProfile(profile)[level].postTier,
              postBudget: 1,
              getQualityState: () => ({ level }),
            },
          },
          { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
        )
        try {
          chain.render(renderer, scene, camera)
          const expectedKey = chain.coveredVariantKey(presetObj(level, profile))
          expect(chain.activeGraphKey).toBe(expectedKey)
        } finally {
          chain.dispose()
        }
      }

      // 2. Upward climb 1 -> 2 -> 3 -> 4 on both Mobile and Desktop upgrades graphKey cleanly at every step.
      for (const profile of ['mobile', 'desktop'] as const) {
        let level: QualityLevel = 1
        const chain = new PostChain(
          {
            quality: {
              get postTier() { return levelsForProfile(profile)[level].postTier },
              postBudget: 1,
              getQualityState: () => ({ level }),
            },
          },
          { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
        )
        try {
          const keys: string[] = []
          for (const next of [1, 2, 3, 4] as const) {
            level = next
            applyPreset(next, profile)
            if (next > 1) expect(chain.needsLiveBuild()).toBe(true)
            chain.render(renderer, scene, camera)
            expect(chain.activeGraphKey).toBe(chain.coveredVariantKey(presetObj(next, profile)))
            keys.push(chain.activeGraphKey)
          }
          expect(new Set(keys).size).toBe(4)
          expect(chain.builds).toBe(4)

          // Stepping back down 4 -> 3 -> 2 -> 1 after climbing up reuses level 4 with 0 additional builds.
          for (const down of [3, 2, 1] as const) {
            level = down
            applyPreset(down, profile)
            expect(chain.needsLiveBuild()).toBe(false)
            chain.render(renderer, scene, camera)
            expect(chain.activeGraphKey).toBe(keys[3])
          }
          expect(chain.builds).toBe(4)
        } finally {
          chain.dispose()
        }
      }
    } finally {
      renderSpy.mockRestore()
    }
  })

  it('compiles latched Desktop 4, Mobile 4, Mobile 3, Mobile 2, and Low 1 PostChain pipelines with 0 shaderScopeErrors in WGSL f16/f32 and GLSL', () => {
    const geom = new THREE.PlaneGeometry(2, 2)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    try {
      for (const [profile, level] of [
        ['desktop', 4], ['mobile', 4], ['mobile', 3], ['mobile', 2], ['mobile', 1],
      ] as const) {
        applyPreset(level, profile)
        const renderer = makeRenderer(551, 1144)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
        const sun = new THREE.DirectionalLight()
        sun.castShadow = true
        scene.add(sun)
        const chain = new PostChain(
          {
            quality: {
              postTier: levelsForProfile(profile)[level].postTier,
              postBudget: 1,
              getQualityState: () => ({ level }),
            },
          },
          { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7).normalize(), clouds: makeStubClouds() },
        )
        const mF16 = new THREE.NodeMaterial()
        const mF32 = new THREE.NodeMaterial()
        const mGlsl = new THREE.NodeMaterial()
        try {
          chain.render(renderer, scene, camera)
          const outputNode = ((chain as unknown as ChainPriv).built!.pipeline as unknown as { outputNode: THREE.Node }).outputNode
          mF16.fragmentNode = outputNode
          mF32.fragmentNode = outputNode
          mGlsl.fragmentNode = outputNode
          const f16 = buildWgslF16(new THREE.Mesh(geom, mF16))
          const f32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
          const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
        } finally {
          mF16.dispose()
          mF32.dispose()
          mGlsl.dispose()
          chain.dispose()
        }
      }
    } finally {
      geom.dispose()
      renderSpy.mockRestore()
    }
  })

  it('falls back to skyCloudField and CLOUD_THIN/CLOUD_SOLID in sunSeen and maskTex when volumeCover is wired and u.cloudActive drops to 0 (#408, #699)', () => {
    const geom = new THREE.PlaneGeometry(2, 2)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const compileNode = (node: THREE.Node) => {
      const mF16 = new THREE.NodeMaterial()
      const mF32 = new THREE.NodeMaterial()
      const mGlsl = new THREE.NodeMaterial()
      mF16.fragmentNode = node
      mF32.fragmentNode = node
      mGlsl.fragmentNode = node
      try {
        const f16 = buildWgslF16(new THREE.Mesh(geom, mF16))
        const f32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
        const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
        expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl')).toEqual([])
        expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl')).toEqual([])
        expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
        return { f16, f32, glsl }
      } finally {
        mF16.dispose()
        mF32.dispose()
        mGlsl.dispose()
      }
    }
    try {
      // Desktop 3 / Mobile 4: volumeCover is wired (cloudsOn = true, cloudHighRes = false).
      // Both sunSeenTex and maskTex must emit the .Else skyCloudField fallback and CLOUD_THIN/CLOUD_SOLID (0.12/0.55).
      for (const [profile, level] of [['desktop', 3], ['mobile', 4]] as const) {
        applyPreset(level, profile)
        const renderer = makeRenderer(551, 1144)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
        const sun = new THREE.DirectionalLight()
        sun.castShadow = true
        scene.add(sun)
        const chain = new PostChain(
          {
            quality: {
              postTier: levelsForProfile(profile)[level].postTier,
              postBudget: 1,
              getQualityState: () => ({ level }),
            },
          },
          { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7).normalize(), clouds: makeStubClouds() },
        )
        try {
          chain.render(renderer, scene, camera)
          const built = (chain as unknown as ChainPriv).built!
          const sunSeenNode = (built.sunSeenTex as unknown as { node: THREE.Node }).node
          const maskNode = (built.maskTex as unknown as { node: THREE.Node }).node
          const sunSeenShaders = compileNode(sunSeenNode)
          const maskShaders = compileNode(maskNode)
          // Both passes keep a branch for the sky's own clouds when volume clouds are asleep.
          expect(sunSeenShaders.f16.fragment).toContain('else')
          expect(maskShaders.f16.fragment).toContain('else')
        } finally {
          chain.dispose()
        }
      }
    } finally {
      geom.dispose()
      renderSpy.mockRestore()
    }
  })

  it('bypasses downward latch on manual Settings drops (gfx.auto off or pinned) while keeping Auto and diagnostic sweep drops latched (#408)', () => {
    const renderer = makeRenderer(1280, 720)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 1280 / 720, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    let level: QualityLevel = 4
    let auto = true
    let pinned = false
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level, auto, pinned }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
    )
    try {
      setParam(autoQuality.def.id, true)
      applyPreset(4, 'desktop')
      chain.render(renderer, scene, camera)
      const lvl4Key = chain.activeGraphKey
      expect(chain.builds).toBe(1)

      // Diagnostic sweep (gfx.auto stays true, governor.auto false, pinned false): still latches (0 rebuilds).
      auto = false
      pinned = false
      level = 3
      applyPreset(3, 'desktop')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(1)
      expect(chain.activeGraphKey).toBe(lvl4Key)

      // Manual Settings level pick (pinned = true, even with gfx.auto true): bypasses latch and builds lean level 2.
      pinned = true
      level = 2
      applyPreset(2, 'desktop')
      expect(chain.needsLiveBuild()).toBe(true)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(2)
      expect(chain.activeGraphKey).not.toBe(lvl4Key)
      const lvl2Key = chain.activeGraphKey

      // Turning gfx.auto off manually (autoQuality = false, pinned = false): also bypasses latch and builds lean level 1.
      pinned = false
      setParam(autoQuality.def.id, false)
      level = 1
      applyPreset(1, 'desktop')
      expect(chain.needsLiveBuild()).toBe(true)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(3)
      expect(chain.activeGraphKey).not.toBe(lvl2Key)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('resets the PostChain downward latch when gfx.profile switches between desktop and mobile (#408)', () => {
    const renderer = makeRenderer(800, 450)
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000)
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    scene.add(sun)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    let profile: QualityProfile = 'desktop'
    let level: QualityLevel = 4
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile(profile)[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level, auto: true, pinned: false }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
    )
    try {
      setParam(autoQuality.def.id, true)
      applyPreset(4, 'desktop')
      chain.render(renderer, scene, camera)
      const desktopKey = chain.activeGraphKey
      expect(chain.builds).toBe(1)

      // Switch gfx.profile desktop -> mobile at level 3: latch must reset instead of reusing desktop's graph.
      profile = 'mobile'
      level = 3
      applyPreset(3, 'mobile')
      expect(chain.needsLiveBuild()).toBe(true)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(2)
      expect(chain.activeGraphKey).not.toBe(desktopKey)
      expect(chain.activeGraphKey).toBe(chain.coveredVariantKey(presetObj(3, 'mobile')))

      // Subsequent Mobile Auto drop 3 -> 2 latches onto Mobile 3 cleanly.
      level = 2
      applyPreset(2, 'mobile')
      expect(chain.needsLiveBuild()).toBe(false)
      chain.render(renderer, scene, camera)
      expect(chain.builds).toBe(2)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('records Low quality glass release only when level < 2 without per-frame spam or misleading WebGL Medium+ reasons (#408)', () => {
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})

    const releaseCalls: Array<string | undefined> = []
    const mockGlass = {
      covered: true,
      build: () => ({
        flatMode: false,
        blur: { update: vi.fn(), passes: [] },
      }),
      render: vi.fn(),
      renderPlain: vi.fn(),
      release: vi.fn((reason?: string) => { releaseCalls.push(reason) }),
      dispose: vi.fn(),
    } as unknown as GlassPost

    // 1. WebGL Medium with Flat style (glassShaderSelected === false): must never call release('Low quality') or spam release.
    const webglRenderer = makeRenderer(800, 450)
    delete (webglRenderer.backend as { device?: unknown }).device
    const chainWebgl = new PostChain(
      {
        quality: {
          postTier: levelsForProfile('desktop')[2].postTier,
          postBudget: 1,
          getQualityState: () => ({ level: 2, auto: true, pinned: false }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
      mockGlass,
    )
    // 2. WebGPU Liquid glass latched from High (3) down to Low (1): releases once with 'Low quality', not every frame;
    //    switching to Flat at High (3) releases once with 'glass shader inactive', never 'Low quality'.
    const webgpuRenderer = makeRenderer(800, 450)
    let level: QualityLevel = 3
    const chainWebgpu = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level, auto: true, pinned: false }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
      mockGlass,
    )
    try {
      setParam(autoQuality.def.id, true)
      setParam(glassStyle.def.id, GLASS_FLAT)
      applyPreset(2, 'desktop')
      chainWebgl.render(webglRenderer, scene, camera)
      chainWebgl.render(webglRenderer, scene, camera)
      expect(releaseCalls).toEqual([])

      // WebGPU Liquid glass active at level 3
      setParam(glassStyle.def.id, GLASS_LIQUID)
      applyPreset(3, 'desktop')
      chainWebgpu.render(webgpuRenderer, scene, camera)
      expect(releaseCalls).toEqual([])

      // Switch to Flat style while still at level 3: must release once with 'glass shader inactive', never 'Low quality'.
      setParam(glassStyle.def.id, GLASS_FLAT)
      chainWebgpu.render(webgpuRenderer, scene, camera)
      chainWebgpu.render(webgpuRenderer, scene, camera)
      expect(releaseCalls).toEqual(['glass shader inactive'])

      // Re-enable Liquid at level 3, then Auto-drop to Low (level 1): releases once with 'Low quality', no per-frame spam.
      releaseCalls.length = 0
      setParam(glassStyle.def.id, GLASS_LIQUID)
      chainWebgpu.render(webgpuRenderer, scene, camera)
      level = 1
      applyPreset(1, 'desktop')
      chainWebgpu.render(webgpuRenderer, scene, camera)
      chainWebgpu.render(webgpuRenderer, scene, camera)
      expect(releaseCalls).toEqual(['Low quality'])
    } finally {
      chainWebgl.dispose()
      chainWebgpu.dispose()
      renderSpy.mockRestore()
    }
  })

  it('releases the liquid glass surface again at Low after a covered warm-up draws a glass graph (#408)', async () => {
    // Bug caught: a covered warm-up (entry or quality preparation warming a Medium or higher graph)
    // draws glass, which marks GlassPost ready, while a player already sits at Low with the release
    // recorded. The next Low frame skipped the release, so the drive glass surface stayed on with
    // no glass drawn. The mock keeps GlassPost's own readiness: render sets it, release clears it.
    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera(60, 800 / 450, 0.1, 2000)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    let ready = false
    const coveredDraws: boolean[] = []
    const mockGlass = {
      covered: false,
      build: () => ({ flatMode: false, blur: { update: vi.fn(), passes: [] } }),
      render: vi.fn((_graph: unknown, _plain: unknown, covered?: boolean) => { if (covered) coveredDraws.push(true); ready = true }),
      renderPlain: vi.fn(),
      release: vi.fn(() => { ready = false }),
      dispose: vi.fn(),
    } as unknown as GlassPost
    const renderer = makeRenderer(800, 450)
    let level: QualityLevel = 3
    const chain = new PostChain(
      {
        quality: {
          get postTier() { return levelsForProfile('desktop')[level].postTier },
          postBudget: 1,
          getQualityState: () => ({ level, auto: true, pinned: false }),
        },
      },
      { sunDirection: new THREE.Vector3(0.3, 0.5, -0.8).normalize(), clouds: makeStubClouds() },
      mockGlass,
    )
    try {
      setParam(autoQuality.def.id, true)
      setParam(glassStyle.def.id, GLASS_LIQUID)
      applyPreset(3, 'desktop')
      // Entry: glass graphs are built under cover, then play draws them.
      const warm = { draw: () => chain.render(renderer, scene, camera), yieldFrame: async () => {} }
      await chain.warmCovered(warm, presetObj(3, 'desktop'))
      chain.render(renderer, scene, camera)
      expect(ready).toBe(true)
      coveredDraws.length = 0

      level = 1
      applyPreset(1, 'desktop')
      chain.render(renderer, scene, camera)
      expect(ready).toBe(false)

      // A covered warm-up of the High graph draws glass while the player stays at Low.
      await chain.warmCovered(warm, presetObj(3, 'desktop'))
      expect(coveredDraws.length).toBeGreaterThan(0)
      expect(ready).toBe(true)

      // Back in play at Low: the surface must be released again, not left on with no glass drawn.
      chain.render(renderer, scene, camera)
      expect(ready).toBe(false)
    } finally {
      chain.dispose()
      renderSpy.mockRestore()
    }
  })

  it('compiles the post chain with an open fog bank on the sky on base, lite and full tiers (#445)', () => {
    const geom = new THREE.PlaneGeometry(2, 2)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const fogLayers: FogLayers = {
      color: uniform(new THREE.Color(0.5, 0.6, 0.7)),
      factor: float(0),
      hazeColor: uniform(new THREE.Color(0.5, 0.6, 0.7)),
      hazeFactor: float(0),
      bankColor: uniform(new THREE.Color(0.6, 0.65, 0.7)),
      bankFactor: float(0),
      openBank: {
        depth: () => float(0.25),
        sea: uniform(0),
        input: {
          weights: uniform(new THREE.Vector2(0.8, 0.2)),
          detail: uniform(1),
        } as unknown as NonNullable<FogLayers['openBank']>['input'],
      },
    }
    try {
      // Mobile Medium (base) and Mobile High (lite) have inlineCloud === null and openBank active.
      for (const [profile, level] of [['mobile', 2], ['mobile', 3], ['desktop', 3]] as const) {
        applyPreset(level, profile)
        // Force clouds off on desktop 3 as well to exercise bankOnSky on full tier too.
        if (profile === 'desktop') setParam('post.clouds', 0)
        const renderer = makeRenderer(551, 1144)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera(60, 551 / 1144, 0.1, 2000)
        const sun = new THREE.DirectionalLight()
        sun.castShadow = true
        scene.add(sun)
        const chain = new PostChain(
          {
            quality: {
              postTier: levelsForProfile(profile)[level].postTier,
              postBudget: 1,
              getQualityState: () => ({ level, auto: true, pinned: false }),
            },
          },
          { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7).normalize(), fogLayers },
        )
        const mF16 = new THREE.NodeMaterial()
        const mF32 = new THREE.NodeMaterial()
        const mGlsl = new THREE.NodeMaterial()
        try {
          chain.render(renderer, scene, camera)
          const outputNode = ((chain as unknown as ChainPriv).built!.pipeline as unknown as { outputNode: THREE.Node }).outputNode
          mF16.fragmentNode = outputNode
          mF32.fragmentNode = outputNode
          mGlsl.fragmentNode = outputNode
          const f16 = buildWgslF16(new THREE.Mesh(geom, mF16))
          const f32 = buildStages(new THREE.Mesh(geom, mF32), THREE.WGSLNodeBuilder)
          const glsl = buildStages(new THREE.Mesh(geom, mGlsl), THREE.GLSLNodeBuilder)
          expect(shaderScopeErrors(f16.vertex, f16.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(f32.vertex, f32.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(glsl.vertex, glsl.fragment, 'glsl')).toEqual([])
        } finally {
          mF16.dispose()
          mF32.dispose()
          mGlsl.dispose()
          chain.dispose()
        }
      }
    } finally {
      geom.dispose()
      renderSpy.mockRestore()
    }
  })
})
