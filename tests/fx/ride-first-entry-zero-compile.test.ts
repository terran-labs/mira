import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { params, type ParamValue } from '../../shared/params'
import { presetFor, qualityProfile } from '../../src/core/quality'
import { PostChain } from '../../src/fx/post/PostChain'
import { RideHullOverlayPass, disposeSharedRideHullFallback, warmRideHullDirectFallback } from '../../src/fx/post/rideHullOverlay'
import { HeadlightSpot } from '../../src/vehicles/effects/headlightSpot'
import { RIDE_HULL_LAYER, resetRideOverlayState, rideOverlayState } from '../../src/vehicles/effects/rideOverlayState'
import { RideVehicleLook } from '../../src/vehicles/effects/rideVisibility'
import { applyShowroom, setRole } from '../../src/vehicles/skins/showroom'
import { buildStages, shaderScopeErrors } from '../lib/shaderScope'

interface BuiltInternals {
  pipeline: THREE.RenderPipeline
  scenePass: ReturnType<typeof import('three/tsl').pass> & {
    _getContextNode(r: THREE.WebGPURenderer): THREE.ContextNode<unknown>
  }
  disposables: unknown[]
}

interface RideLayerInternals {
  name?: string
  width: number | null
  height: number | null
  renderTarget: THREE.RenderTarget
  _quadMesh: THREE.QuadMesh
  updateBefore(frame: { renderer: THREE.WebGPURenderer }): unknown
}

function makeMockWebGPURenderer(width = 1920, height = 1080) {
  let activeTarget: THREE.RenderTarget | null = null
  let activeMrt: THREE.MRTNode | null = null
  const viewport = new THREE.Vector4(0, 0, width, height)
  const clearColor = new THREE.Color(0, 0, 0)
  let clearAlpha = 1
  const renderer = new THREE.WebGPURenderer({ canvas: { width, height } as HTMLCanvasElement })
  Object.assign(renderer, {
    _nodes: { nodeFrame: new THREE.NodeFrame() },
    getContext: () => null,
    backend: { device: {}, isWebGPUBackend: true, setScissorTest: () => {}, setScissor: () => {}, setViewport: () => {} },
    getDrawingBufferSize: (out: THREE.Vector2) => out.set(width, height),
    getOutputBufferType: () => THREE.HalfFloatType,
    getPixelRatio: () => 2,
    getRenderTarget: () => activeTarget,
    setRenderTarget: (rt: THREE.RenderTarget | null) => { activeTarget = rt },
    getMRT: () => activeMrt,
    setMRT: (mrt: THREE.MRTNode | null) => { activeMrt = mrt },
    getClearColor: (out: THREE.Color) => out.copy(clearColor),
    getClearAlpha: () => clearAlpha,
    setClearColor: (c: THREE.ColorRepresentation, a = 1) => { clearColor.set(c); clearAlpha = a },
    getViewport: (out: THREE.Vector4) => out.copy(viewport),
    setViewport: (x: number | THREE.Vector4, y?: number, w?: number, h?: number) => {
      if (x instanceof THREE.Vector4) viewport.copy(x)
      else viewport.set(x, y ?? 0, w ?? width, h ?? height)
    },
  })
  return renderer
}

function makeTestScene() {
  const scene = new THREE.Scene()
  const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.1, 2000)
  const sun = new THREE.DirectionalLight(0xffffff, 2)
  sun.castShadow = true
  sun.layers.enable(RIDE_HULL_LAYER)
  const hemi = new THREE.HemisphereLight(0xaaccff, 0x332211, 1)
  hemi.layers.enable(RIDE_HULL_LAYER)
  const spot = new HeadlightSpot(0xffffff, 1, 50, Math.PI / 6, 0.45, 2)
  const rig = new THREE.Group()
  rig.add(spot, spot.target)
  scene.add(sun, hemi, rig)
  return { scene, camera, sun, hemi, spot }
}

describe('Ride first-entry zero-compile invariants (#782)', () => {
  const savedParams = new Map<string, ParamValue>()
  const setParam = (id: string, value: ParamValue) => {
    if (!savedParams.has(id)) {
      const p = params.get(id)
      if (p) savedParams.set(id, p.value)
    }
    params.set(id, value)
  }

  afterEach(() => {
    resetRideOverlayState()
    for (const [id, value] of savedParams) params.set(id, value)
    savedParams.clear()
    vi.restoreAllMocks()
  })

  it('warms rideLayer at 1x1 behind cover with active=0, skips live non-Ride frames, and warms ?post=off fallback', () => {
    setParam(qualityProfile.def.id, 0) // desktop
    for (const [id, value] of Object.entries(presetFor(4, 'desktop'))) setParam(id, value)

    const renderer = makeMockWebGPURenderer(1920, 1080)
    const { scene, camera } = makeTestScene()
    const pipelineSpy = vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const quadSpy = vi.spyOn(THREE.QuadMesh.prototype, 'render').mockImplementation(() => {})
    const renderSpy = vi.spyOn(renderer, 'render').mockImplementation(() => {})

    const chain = new PostChain(
      { quality: { postTier: 'full', getQualityState: () => ({ level: 4 }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7), clouds: { coverage: 0.4, density: 0.5, scale: 1, elevation: 150, speed: 1, offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048 } },
    )
    try {
      chain.setCovered(true)
      chain.render(renderer, scene, camera)
      expect(pipelineSpy).toHaveBeenCalledTimes(1)

      const built = (chain as unknown as { built: BuiltInternals }).built
      const rideOverlay = (chain as unknown as { rideOverlay: RideHullOverlayPass }).rideOverlay
      const rideLayer = built.disposables.find(
        (d): d is RideLayerInternals => (d as RideLayerInternals).name === 'Ride hull, atmosphere and contour',
      )
      expect(rideLayer).toBeDefined()

      // Covered entry runs rideLayer at 1x1 with active = 0 and never renders the hull pass.
      quadSpy.mockClear()
      renderSpy.mockClear()
      rideLayer!.updateBefore({ renderer })
      expect(quadSpy).toHaveBeenCalledTimes(1)
      expect(renderSpy).toHaveBeenCalledTimes(0)
      expect(rideOverlay.uniforms.active.value).toBe(0)
      expect(rideLayer!.width).toBe(1)
      expect(rideLayer!.height).toBe(1)
      expect(rideLayer!.renderTarget.width).toBe(1)
      expect(rideLayer!.renderTarget.height).toBe(1)

      // Live non-Ride frame skips both hull render and rideLayer completely.
      chain.setCovered(false)
      resetRideOverlayState()
      quadSpy.mockClear()
      renderSpy.mockClear()
      rideLayer!.updateBefore({ renderer })
      expect(quadSpy).toHaveBeenCalledTimes(0)
      expect(renderSpy).toHaveBeenCalledTimes(0)
      expect(rideOverlay.uniforms.active.value).toBe(0)

      // ?post=off / Minimal covered draw warms the fallback quad at 1x1 viewport with active = 0.
      const offChain = new PostChain(
        { quality: { postTier: 'off', getQualityState: () => ({ level: 0 }) } },
        { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
      )
      try {
        quadSpy.mockClear()
        offChain.setCovered(true)
        offChain.render(renderer, scene, camera)
        expect(quadSpy).toHaveBeenCalledTimes(1)
        const offOverlay = (offChain as unknown as { rideOverlay: RideHullOverlayPass }).rideOverlay
        expect(offOverlay.uniforms.active.value).toBe(0)
      } finally {
        offChain.dispose()
      }
    } finally {
      chain.dispose()
    }
  })

  it('matches scenePass RenderContext, MRT, contextNode, colorSpace, depthType, and HeadlightSpot lightsNode during Ride hull render while gating AO/contact/GI to 0', () => {
    setParam(qualityProfile.def.id, 0) // desktop
    for (const [id, value] of Object.entries(presetFor(4, 'desktop'))) setParam(id, value)

    const renderer = makeMockWebGPURenderer(1920, 1080)
    const { scene, camera, spot } = makeTestScene()

    // HeadlightSpot must light RIDE_HULL_LAYER by default so lightsNode matches scenePass.
    expect(spot.layers.isEnabled(RIDE_HULL_LAYER)).toBe(true)

    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    vi.spyOn(THREE.QuadMesh.prototype, 'render').mockImplementation(() => {})

    const chain = new PostChain(
      { quality: { postTier: 'full', getQualityState: () => ({ level: 4 }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7), clouds: { coverage: 0.4, density: 0.5, scale: 1, elevation: 150, speed: 1, offset: { x: 0, y: 0 }, atmosphere: 1, worldSize: 2048 } },
    )
    try {
      chain.setCovered(false)
      chain.render(renderer, scene, camera)

      const built = (chain as unknown as { built: BuiltInternals }).built
      const u = (chain as unknown as {
        u: { aoActive: { value: number }; contactActive: { value: number }; giActive: { value: number } }
      }).u
      const rideLayer = built.disposables.find(
        (d): d is RideLayerInternals => (d as RideLayerInternals).name === 'Ride hull, atmosphere and contour',
      )!

      // Simulate active AO/contact/GI from scenePass before Ride hull draws.
      u.aoActive.value = 1
      u.contactActive.value = 1
      u.giActive.value = 1

      let capturedTarget: THREE.RenderTarget | null = null
      let capturedMrt: THREE.MRTNode | null = null
      let capturedContext: THREE.ContextNode<unknown> | null = null
      let capturedLayerMask = 0
      let capturedAo = -1
      let capturedContact = -1
      let capturedGi = -1

      const renderSpy = vi.spyOn(renderer, 'render').mockImplementation(() => {
        capturedTarget = renderer.getRenderTarget()
        capturedMrt = renderer.getMRT()
        capturedContext = renderer.contextNode
        capturedLayerMask = camera.layers.mask
        capturedAo = u.aoActive.value
        capturedContact = u.contactActive.value
        capturedGi = u.giActive.value
      })

      rideOverlayState.active = true
      rideOverlayState.solid = 0.74
      rideOverlayState.contour = 0
      rideOverlayState.centreClear = 0.35
      rideOverlayState.edgeClear = 0.05

      rideLayer.updateBefore({ renderer })

      expect(renderSpy).toHaveBeenCalledTimes(1)
      expect(capturedLayerMask).toBe(1 << RIDE_HULL_LAYER)
      expect(capturedTarget).not.toBeNull()

      const sceneRt = built.scenePass.renderTarget
      const rideRt = capturedTarget!
      // Exact RenderContext / attachment layout match with scenePass (velocity MRT = 2 textures).
      expect(rideRt.textures.length).toBe(sceneRt.textures.length)
      expect(rideRt.textures.length).toBe(2)
      for (let i = 0; i < sceneRt.textures.length; i++) {
        expect(rideRt.textures[i].name).toBe(sceneRt.textures[i].name)
        expect(rideRt.textures[i].format).toBe(sceneRt.textures[i].format)
        expect(rideRt.textures[i].type).toBe(sceneRt.textures[i].type)
        expect(rideRt.textures[i].colorSpace).toBe(sceneRt.textures[i].colorSpace)
      }
      expect(rideRt.samples).toBe(sceneRt.samples)
      expect(rideRt.depthTexture?.type).toBe(sceneRt.depthTexture?.type)
      expect(capturedMrt).toBe(built.scenePass.getMRT())
      expect(capturedContext).toBe(built.scenePass._getContextNode(renderer))

      // Screen-space AO/contact/GI were gated to 0 during hull render and restored after.
      expect(capturedAo).toBe(0)
      expect(capturedContact).toBe(0)
      expect(capturedGi).toBe(0)
      expect(u.aoActive.value).toBe(1)
      expect(u.contactActive.value).toBe(1)
      expect(u.giActive.value).toBe(1)

      // rideLayer restored auto-resize for live Ride rendering.
      expect(rideLayer.width).toBeNull()
      expect(rideLayer.height).toBeNull()
    } finally {
      chain.dispose()
    }
  })

  it('compiles Ultra sceneGIContext with giActive uniform gate cleanly to WGSL and GLSL', () => {
    setParam(qualityProfile.def.id, 0) // desktop
    for (const [id, value] of Object.entries(presetFor(5, 'desktop'))) setParam(id, value)

    const renderer = makeMockWebGPURenderer(1920, 1080)
    const { scene, camera } = makeTestScene()
    vi.spyOn(THREE.RenderPipeline.prototype, 'render').mockImplementation(() => {})
    const chain = new PostChain(
      { quality: { postTier: 'full', getQualityState: () => ({ level: 5 }) } },
      { sunDirection: new THREE.Vector3(0.4, 0.5, 0.7) },
    )
    const geom = new THREE.BoxGeometry(1, 1, 1)
    const mat = new THREE.MeshStandardNodeMaterial({ color: 0x8899aa })
    const mesh = new THREE.Mesh(geom, mat)
    try {
      chain.render(renderer, scene, camera)
      const built = (chain as unknown as { built: BuiltInternals }).built
      expect(built.scenePass.contextNode).not.toBeNull()
      mat.contextNode = built.scenePass.contextNode
      for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
        const st = buildStages(mesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `Ultra giActive (${lang})`).toEqual([])
      }
    } finally {
      mat.dispose()
      geom.dispose()
      chain.dispose()
    }
  })

  it('marks showroom glow materials with rideFadeInline so RideVehicleLook clones zero fallback shaders', () => {
    const root = new THREE.Group()
    const glowSrc = setRole(
      new THREE.MeshStandardMaterial({
        color: 0x33aaff,
        emissive: 0x33aaff,
        emissiveIntensity: 2,
        transparent: true,
        depthWrite: false,
        side: THREE.DoubleSide,
        blending: THREE.AdditiveBlending,
      }),
      'glow',
    )
    const glowMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.2, 0.4), glowSrc)
    root.add(glowMesh)

    root.userData.vehicleColors = { accent: new THREE.Color(0x33aaff) }
    setParam('gfx.vehicleShading', 2)
    const detachShowroom = applyShowroom(root, () => {})
    const look = new RideVehicleLook()
    try {
      const mat = glowMesh.material as THREE.Material
      expect(mat.userData.rideFadeInline).toBe(true)

      look.select({ object: root, colors: { accent: 0x33aaff, body: 0x222222 } })
      expect(Array.from(look.precompileMeshes())).toHaveLength(0)

      // Applying Ride fade keeps the shared inline material untouched and sets per-object rideFade.
      look.apply(50)
      expect(glowMesh.material).toBe(mat)
      expect(glowMesh.userData.rideFade).toBeInstanceOf(THREE.Vector3)
      look.restore()
      expect(glowMesh.userData.rideFade).toBeUndefined()

      for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
        const st = buildStages(glowMesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `showroom glow inlineRideFade (${lang})`).toEqual([])
      }
    } finally {
      look.dispose()
      detachShowroom()
      glowMesh.geometry.dispose()
      glowSrc.dispose()
    }
  })

  it('inlines Ride fade on transparent showroom PBR materials (Jet ribbon windows) and warms direct ?post=off fallback behind cover (#749)', () => {
    const root = new THREE.Group()
    const ribbonGlassSrc = new THREE.MeshPhysicalMaterial({
      color: 0x98c9de, metalness: 0.1, roughness: 0.04, clearcoat: 1,
      transparent: true, opacity: 0.115, depthWrite: false,
    })
    const ribbonMesh = new THREE.Mesh(new THREE.BoxGeometry(0.4, 0.1, 0.2), ribbonGlassSrc)
    ribbonMesh.name = 'Jet ribbon windows'
    root.add(ribbonMesh)

    setParam('gfx.vehicleShading', 2)
    const detachShowroom = applyShowroom(root, () => {})
    const look = new RideVehicleLook()
    const renderer = makeMockWebGPURenderer(1280, 720)
    const quadSpy = vi.spyOn(THREE.QuadMesh.prototype, 'render').mockImplementation(() => {})
    try {
      const mat = ribbonMesh.material as THREE.Material
      expect(mat.userData.rideFadeInline).toBe(true)

      look.select({ object: root, colors: { accent: 0x33aaff, body: 0x222222 } })
      expect(Array.from(look.precompileMeshes())).toHaveLength(0)

      look.apply(80)
      expect(ribbonMesh.material).toBe(mat)
      expect(ribbonMesh.userData.rideFade).toBeInstanceOf(THREE.Vector3)
      look.restore()

      for (const [Builder, lang] of [[THREE.WGSLNodeBuilder, 'wgsl'], [THREE.GLSLNodeBuilder, 'glsl']] as const) {
        const st = buildStages(ribbonMesh, Builder)
        expect(shaderScopeErrors(st.vertex, st.fragment, lang), `transparent showroom inlineRideFade (${lang})`).toEqual([])
      }

      quadSpy.mockClear()
      warmRideHullDirectFallback(renderer)
      expect(quadSpy).toHaveBeenCalledTimes(1)

      // Regression guard (#749): dummyDepth must stay bound to a single-sample RenderTarget
      // (samples === 0) so warming directly on an MSAA WebGPU canvas compiles texture_depth_2d
      // (sampleCount 1) matching ride-hull-depth instead of texture_depth_multisampled_2d.
      const pass = new RideHullOverlayPass()
      try {
        const dummyDepth = pass.uniforms.depthTex.value as THREE.DepthTexture & {
          renderTarget: THREE.RenderTarget | null
        }
        expect(dummyDepth.renderTarget).not.toBeNull()
        expect(dummyDepth.renderTarget!.samples).toBe(0)
      } finally {
        pass.dispose()
      }
    } finally {
      disposeSharedRideHullFallback()
      look.dispose()
      detachShowroom()
      ribbonMesh.geometry.dispose()
      ribbonGlassSrc.dispose()
    }
  })
})
