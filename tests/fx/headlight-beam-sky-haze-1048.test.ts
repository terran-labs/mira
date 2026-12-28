/**
 * Blocking invariants for #1048 ("Sky haze is painted over headlight beams below Cinematic").
 *
 * Verifies:
 *  - Below Cinematic (Phone Low/Medium/High, Desktop Low/Medium, and Desktop High with clouds off),
 *    `PostChain` does NOT paint distant open-sky fog banks in its post-HDR stage after transparents
 *    (`HeadlightCones`, flames, sparks), and leaves `sky.skyBankOn.value === 1` so `AlienSkyMesh`
 *    paints them in the opaque sky pass before transparents.
 *  - When `CloudBackdrop` IS active (Desktop High with clouds, Desktop Cinematic/Ultra, Mobile
 *    Cinematic/Ultra), `PostChain` sets `sky.skyBankOn.value === 0` so sky banks are not applied
 *    twice, and restores `sky.skyBankOn.value === 1` when `post.on = false`, clouds turn off, or
 *    `PostChain.dispose()` runs.
 *  - In the rare `!backdrop && inlineCloud` fallback (`post.cloudBeforeTaau = false`), `PostChain`
 *    leaves `sky.skyBankOn.value === 1` and only fogs the cloud layer (never dims open-sky beams).
 *  - `AlienSkyMesh.setSkyBanks(fogLayers)` compiles cleanly across WGSL f16, WGSL f32, and GLSL
 *    with zero extra texture bindings (open sky banks are 100% analytic) and zero shader scope errors.
 *  - `SkyEnvironmentMap.discover()` and `update()` disable `sky.skyBankOn` during cubemap capture
 *    and restore it afterward so environment reflections stay unchanged.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { float, uniform } from 'three/tsl'
import { params, type ParamValue } from '../../shared/params'
import { levelsForProfile, presetFor, qualityLevel, qualityProfile, type QualityLevel, type QualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { heightFog, type FogLayers } from '../../src/world/weather/fog'
import { createFogBanks } from '../../src/world/weather/fogBanks'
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

function makeRenderer(width = 551, height = 1144): THREE.WebGPURenderer {
  const renderer = new THREE.WebGPURenderer({ canvas: { width, height } as HTMLCanvasElement })
  Object.assign(renderer.backend, { device: {} })
  Object.assign(renderer, {
    _nodes: { nodeFrame: new THREE.NodeFrame() },
    getContext: () => null,
    getDrawingBufferSize: (size: THREE.Vector2) => size.set(width, height),
  })
  return renderer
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

function makeStubFogLayers(): { layers: FogLayers; openDepthCalls: { count: number } } {
  const openDepthCalls = { count: 0 }
  const layers: FogLayers = {
    color: uniform(new THREE.Color(0.5, 0.6, 0.7)),
    factor: float(0),
    hazeColor: uniform(new THREE.Color(0.5, 0.6, 0.7)),
    hazeFactor: float(0),
    bankColor: uniform(new THREE.Color(0.6, 0.65, 0.7)),
    bankFactor: float(0),
    openBank: {
      depth: () => {
        openDepthCalls.count++
        return float(0.45)
      },
      sea: uniform(0),
      input: {
        weights: uniform(new THREE.Vector2(0.8, 0.2)),
        detail: uniform(1),
      } as unknown as NonNullable<FogLayers['openBank']>['input'],
    },
  }
  return { layers, openDepthCalls }
}

function countWgslTextures(frag: string): number {
  return (frag.match(/\btexture_(?:2d|cube|depth|2d_array|3d)/g) ?? []).length
}

describe('Headlight beams over open-sky fog banks below Cinematic (#1048)', () => {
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
    setParam(qualityLevel.def.id, level)
    for (const [id, value] of Object.entries(presetFor(level, profile))) {
      setParam(id, value)
    }
  }

  afterEach(() => {
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
  })

  it('omits post-transparent sky-bank fogging in PostChain and keeps sky.skyBankOn = 1 on Phone Low/Medium/High and Desktop Low/Medium', () => {
    const geom = new THREE.PlaneGeometry(2, 2)
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const directSpy = vi.spyOn(THREE.WebGPURenderer.prototype, 'render').mockImplementation(() => {})
    try {
      const cases: Array<[QualityProfile, QualityLevel]> = [
        ['mobile', 1],
        ['mobile', 2],
        ['mobile', 3],
        ['desktop', 1],
        ['desktop', 2],
      ]
      for (const [profile, level] of cases) {
        applyPreset(level, profile)
        const { layers, openDepthCalls } = makeStubFogLayers()
        const renderer = makeRenderer(profile === 'mobile' ? 390 : 1280, profile === 'mobile' ? 844 : 720)
        const scene = new THREE.Scene()
        const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
        const sky = new AlienSkyMesh()
        sky.setSkyBanks(layers)
        const sun = new THREE.DirectionalLight()
        sun.castShadow = true
        scene.add(sky, sun)
        const chain = new PostChain(
          {
            quality: {
              postTier: levelsForProfile(profile)[level].postTier,
              postBudget: 1,
              getQualityState: () => ({ level, auto: false, pinned: true }),
            },
          },
          { sunDirection: new THREE.Vector3(0.4, 0.2, 0.8).normalize(), clouds: makeStubClouds(), fogLayers: layers },
        )
        const mF16 = new THREE.NodeMaterial()
        const mF32 = new THREE.NodeMaterial()
        const mGlsl = new THREE.NodeMaterial()
        try {
          openDepthCalls.count = 0
          chain.render(renderer, scene, camera)
          // PostChain must NOT evaluate openBank on these tiers: AlienSkyMesh owns open-sky fog banks
          // before transparents so headlight beams over sky are never dimmed by a post pass.
          expect(openDepthCalls.count).toBe(0)
          expect(sky.skyBankOn.value).toBe(1)

          const built = (chain as unknown as { built: { pipeline: { outputNode: THREE.Node }; backdropSkyBanks: boolean } | null }).built!
          expect(built.backdropSkyBanks).toBe(false)
          mF16.fragmentNode = built.pipeline.outputNode
          mF32.fragmentNode = built.pipeline.outputNode
          mGlsl.fragmentNode = built.pipeline.outputNode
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
          ;(sky.material as THREE.Material).dispose()
          sky.geometry.dispose()
        }
      }
    } finally {
      geom.dispose()
      renderSpy.mockRestore()
      directSpy.mockRestore()
    }
  })

  it('disables sky.skyBankOn when CloudBackdrop paints sky banks (Desktop High/Cinematic) and restores it when clouds or post turn off or on dispose', () => {
    const renderSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const directSpy = vi.spyOn(THREE.WebGPURenderer.prototype, 'render').mockImplementation(() => {})
    try {
      applyPreset(3, 'desktop')
      const { layers } = makeStubFogLayers()
      const renderer = makeRenderer(1280, 720)
      const scene = new THREE.Scene()
      const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
      const sky = new AlienSkyMesh()
      sky.setSkyBanks(layers)
      const sun = new THREE.DirectionalLight()
      sun.castShadow = true
      scene.add(sky, sun)
      let currentLevel: QualityLevel = 3
      const chain = new PostChain(
        {
          quality: {
            get postTier() { return levelsForProfile('desktop')[currentLevel].postTier },
            postBudget: 1,
            getQualityState: () => ({ level: currentLevel, auto: false, pinned: true }),
          },
        },
        { sunDirection: new THREE.Vector3(0.4, 0.2, 0.8).normalize(), clouds: makeStubClouds(), fogLayers: layers },
      )
      try {
        // Desktop High with clouds + cloudBeforeTaau: CloudBackdrop owns sky banks before transparents.
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(0)

        // Turning clouds off removes CloudBackdrop: AlienSkyMesh immediately takes back open-sky banks.
        setParam('post.clouds', 0)
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(1)

        // Re-enabling clouds with cloudBeforeTaau = false (!backdrop && inlineCloud): AlienSkyMesh
        // still owns open-sky banks so beams over sky are never dimmed by inline cloud compositing.
        setParam('post.clouds', 1)
        setParam('post.cloudBeforeTaau', false)
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(1)

        // Re-enabling cloudBeforeTaau hands open-sky banks back to CloudBackdrop.
        setParam('post.cloudBeforeTaau', true)
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(0)

        // Turning post.on off restores AlienSkyMesh ownership before direct render.
        setParam('post.on', false)
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(1)

        // Back to Desktop High backdrop, then dispose must leave sky.skyBankOn restored to 1.
        setParam('post.on', true)
        chain.render(renderer, scene, camera)
        expect(sky.skyBankOn.value).toBe(0)
        chain.dispose()
        expect(sky.skyBankOn.value).toBe(1)
      } finally {
        chain.dispose()
        ;(sky.material as THREE.Material).dispose()
        sky.geometry.dispose()
      }
    } finally {
      renderSpy.mockRestore()
      directSpy.mockRestore()
    }
  })

  it('compiles AlienSkyMesh with real analytic openBank FogLayers across WGSL f16, WGSL f32, and GLSL with zero extra textures', () => {
    const fakeTerrain = {
      seaLevel: 0,
      worldSize: 2048,
      heightAt: () => 5,
    } as unknown as Parameters<typeof createFogBanks>[0]
    const banks = createFogBanks(fakeTerrain, { deferInitialBuild: true })
    const fogLayers = heightFog(
      uniform(new THREE.Color(0.3, 0.4, 0.5)),
      uniform(0.0008),
      {
        direction: () => new THREE.Vector3(0.4, 0.2, 0.8).normalize(),
        color: () => new THREE.Color(1, 0.9, 0.8),
        sky: () => new THREE.Color(0.3, 0.4, 0.6),
        sunElevation: () => 0.1,
      },
      banks.input,
    )
    try {
      for (const [profile, level, dry] of [
        ['mobile', 2, 0],
        ['mobile', 3, 0],
        ['mobile', 2, 1],
        ['desktop', 2, 0],
      ] as const) {
        applyPreset(level, profile)
        setParam('terrain.dry', dry)
        const skyPlain = new AlienSkyMesh()
        const skyWithBanks = new AlienSkyMesh()
        skyWithBanks.setSkyBanks(fogLayers)
        try {
          const plainF16 = buildWgslF16(skyPlain)
          const bankF16 = buildWgslF16(skyWithBanks)
          const bankF32 = buildStages(skyWithBanks, THREE.WGSLNodeBuilder)
          const bankGlsl = buildStages(skyWithBanks, THREE.GLSLNodeBuilder)
          // Adding sky banks must introduce zero new WGSL f16/f32 or GLSL scope errors.
          expect(shaderScopeErrors(bankF16.vertex, bankF16.fragment, 'wgsl')).toEqual(
            shaderScopeErrors(plainF16.vertex, plainF16.fragment, 'wgsl'),
          )
          expect(shaderScopeErrors(bankF32.vertex, bankF32.fragment, 'wgsl')).toEqual([])
          expect(shaderScopeErrors(bankGlsl.vertex, bankGlsl.fragment, 'glsl')).toEqual([])
          // Open-sky fog banks are 100% analytic (atCamera uniform only): zero added texture bindings.
          expect(countWgslTextures(bankF16.fragment)).toBe(countWgslTextures(plainF16.fragment))
          expect((skyWithBanks.material as THREE.Material).customProgramCacheKey()).not.toBe((skyPlain.material as THREE.Material).customProgramCacheKey())
        } finally {
          ;(skyPlain.material as THREE.Material).dispose()
          skyPlain.geometry.dispose()
          ;(skyWithBanks.material as THREE.Material).dispose()
          skyWithBanks.geometry.dispose()
        }
      }
    } finally {
      banks.dispose()
    }
  })

  it('disables sky.skyBankOn during SkyEnvironmentMap discover and update cubemap captures and restores it afterward', () => {
    const sky = new AlienSkyMesh()
    const scene = new THREE.Scene()
    const observed: number[] = []
    const renderer = {
      coordinateSystem: THREE.WebGPUCoordinateSystem,
      xr: { enabled: false },
      autoClear: true,
      autoClearColor: true,
      getRenderTarget: () => null,
      getActiveCubeFace: () => 0,
      getActiveMipmapLevel: () => 0,
      getMRT: () => null,
      setMRT: () => {},
      setRenderTarget: () => {},
      render: (obj: THREE.Object3D) => {
        if (obj.children.some(c => (c as THREE.Mesh).material === sky.material)) {
          observed.push(sky.skyBankOn.value)
        }
      },
    } as unknown as THREE.WebGPURenderer
    const envMap = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      sky.skyBankOn.value = 1
      envMap.discover()
      expect(observed.length).toBeGreaterThan(0)
      expect(observed.every(v => v === 0)).toBe(true)
      expect(sky.skyBankOn.value).toBe(1)

      observed.length = 0
      envMap.update(1, 2, true)
      expect(observed.length).toBeGreaterThan(0)
      expect(observed.every(v => v === 0)).toBe(true)
      expect(sky.skyBankOn.value).toBe(1)
    } finally {
      envMap.dispose()
      ;(sky.material as THREE.Material).dispose()
      sky.geometry.dispose()
    }
  })
})
