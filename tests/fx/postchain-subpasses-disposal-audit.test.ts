import { describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { texture, uniform } from 'three/tsl'
import { FastBloomNode } from '../../src/fx/post/FastBloomNode'
import { CloudTemporal } from '../../src/fx/post/cloudTemporal'
import { CloudBackdrop } from '../../src/fx/post/CloudBackdrop'
import { FroxelFogNode } from '../../src/fx/post/froxelFog'
import { froxelGrid } from '../../src/fx/post/froxelGrid'
import { PreparedGTAONode } from '../../src/fx/post/PreparedGTAONode'
import { BilateralAONode } from '../../src/fx/post/aoFilter'
import { ContactShadowNode } from '../../src/fx/post/ContactShadowNode'
import { TAAUNode } from '../../src/fx/post/TAAUNode'
import { PostChain } from '../../src/fx/post/PostChain'
import { RideHullOverlayPass } from '../../src/fx/post/rideHullOverlay'
import { createGlassGaussian } from '../../src/liquid-glass/gaussian'

describe('post-processing sub-passes GPU disposal & park reactivation invariants', () => {
  it('FastBloomNode.setSize restores all targets after PostChain.park shrinks them to 1x1 at the same viewport', () => {
    const bloom = new FastBloomNode(uniform(new THREE.Vector4(0, 0, 0, 1)), 0.5, 0.5, 0.8)
    bloom.setResolutionScale(0.35)
    bloom.setMaxBaseSize(512)
    bloom.setSize(1280, 720)

    const downTargets = (bloom as unknown as { _downTargets: THREE.RenderTarget[] })._downTargets
    const upTargets = (bloom as unknown as { _upTargets: THREE.RenderTarget[] })._upTargets
    const expectedW = downTargets[0].width
    const expectedH = downTargets[0].height
    expect(expectedW).toBeGreaterThan(100)
    expect(expectedH).toBeGreaterThan(100)
    expect(upTargets[0].width).toBe(expectedW)
    expect(upTargets[0].height).toBe(expectedH)

    // Simulate PostChain.park(graph) shrinking every owned RenderTarget to 1x1.
    for (const rt of [...downTargets, ...upTargets]) rt.setSize(1, 1)
    expect(downTargets[0].width).toBe(1)
    expect(upTargets[0].width).toBe(1)

    // Reactivating at the exact same viewport size must restore every mip target.
    bloom.setSize(1280, 720)
    expect(downTargets[0].width).toBe(expectedW)
    expect(downTargets[0].height).toBe(expectedH)
    expect(upTargets[0].width).toBe(expectedW)
    expect(upTargets[0].height).toBe(expectedH)
    expect(downTargets[1].width).toBeGreaterThan(1)
    bloom.dispose()
  })

  it('CloudTemporal.dispose disposes both DepthTextures, both RenderTargets, quad, and material', () => {
    const dummyTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const ct = new CloudTemporal(
      texture(dummyTex),
      texture(dummyTex),
      {
        projInv: uniform(new THREE.Matrix4()),
        prevClipFromView: uniform(new THREE.Matrix4()),
        camWorld: uniform(new THREE.Matrix4()),
        camPos: uniform(new THREE.Vector3()),
      },
      0.5,
      {
        coverage: 0.4,
        density: 0.6,
        scale: 0.0002,
        elevation: 0.5,
        speed: 0.01,
        worldSize: 2048,
        atmosphere: 1,
        offset: new THREE.Vector2(),
      },
    )

    const priv = ct as unknown as {
      targets: [THREE.RenderTarget, THREE.RenderTarget]
      quad: THREE.QuadMesh
      material: THREE.NodeMaterial
    }
    const depth0Spy = vi.spyOn(priv.targets[0].depthTexture!, 'dispose')
    const depth1Spy = vi.spyOn(priv.targets[1].depthTexture!, 'dispose')
    const rt0Spy = vi.spyOn(priv.targets[0], 'dispose')
    const rt1Spy = vi.spyOn(priv.targets[1], 'dispose')
    const quadSpy = vi.spyOn(priv.quad, 'dispose')
    const matSpy = vi.spyOn(priv.material, 'dispose')

    ct.dispose()

    expect(depth0Spy).toHaveBeenCalledTimes(1)
    expect(depth1Spy).toHaveBeenCalledTimes(1)
    expect(rt0Spy).toHaveBeenCalledTimes(1)
    expect(rt1Spy).toHaveBeenCalledTimes(1)
    expect(quadSpy).toHaveBeenCalledTimes(1)
    expect(matSpy).toHaveBeenCalledTimes(1)
    dummyTex.dispose()
  })

  it('CloudBackdrop.dispose disposes quad, msaaBlit, materials, and scratch target', () => {
    const rt = new THREE.RenderTarget(16, 16)
    const fakeScenePass = {
      renderTarget: rt,
      getTexture: () => rt.texture,
      getTextureNode: () => texture(rt.texture),
      updateBefore: () => undefined,
    }
    const backdrop = new CloudBackdrop(fakeScenePass as never, null, true, undefined, false, true)
    const priv = backdrop as unknown as {
      quad: THREE.QuadMesh
      msaaBlit?: THREE.QuadMesh
      material: THREE.NodeMaterial
      msaaMaterial?: THREE.NodeMaterial
      scratch?: THREE.RenderTarget
    }
    const quadSpy = vi.spyOn(priv.quad, 'dispose')
    const blitSpy = vi.spyOn(priv.msaaBlit!, 'dispose')
    const matSpy = vi.spyOn(priv.material, 'dispose')
    const msaaMatSpy = vi.spyOn(priv.msaaMaterial!, 'dispose')
    const scratchSpy = vi.spyOn(priv.scratch!, 'dispose')

    backdrop.dispose()

    expect(quadSpy).toHaveBeenCalledTimes(1)
    expect(blitSpy).toHaveBeenCalledTimes(1)
    expect(matSpy).toHaveBeenCalledTimes(1)
    expect(msaaMatSpy).toHaveBeenCalledTimes(1)
    expect(scratchSpy).toHaveBeenCalledTimes(1)
    fakeScenePass.renderTarget.dispose()
  })

  it('FroxelFogNode restores all parked targets and disposes all GPU resources including gatherCompute', () => {
    const grid = froxelGrid(32)!
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2000)
    const froxel = new FroxelFogNode(grid, camera, undefined)

    // Shrink only one ping-pong target to 1x1 and ensure restoreTargets catches it.
    froxel.renderTargets[0].setSize(1, 1)
    froxel.restoreTargets()
    for (const rt of froxel.renderTargets) {
      expect(rt.width).toBe(grid.atlasWidth)
      expect(rt.height).toBe(grid.atlasHeight)
    }

    const priv = froxel as unknown as {
      targets: [THREE.RenderTarget, THREE.RenderTarget]
      gathered: THREE.RenderTarget
      gatheredStorage: THREE.StorageTexture
      injectMaterial: THREE.NodeMaterial
      gatherMaterial: THREE.NodeMaterial
      gatherCompute: { dispose?: () => void }
    }
    const t0Spy = vi.spyOn(priv.targets[0], 'dispose')
    const t1Spy = vi.spyOn(priv.targets[1], 'dispose')
    const gSpy = vi.spyOn(priv.gathered, 'dispose')
    const stSpy = vi.spyOn(priv.gatheredStorage, 'dispose')
    const injSpy = vi.spyOn(priv.injectMaterial, 'dispose')
    const gatSpy = vi.spyOn(priv.gatherMaterial, 'dispose')
    const compSpy = priv.gatherCompute.dispose ? vi.spyOn(priv.gatherCompute, 'dispose') : null

    froxel.dispose()

    expect(t0Spy).toHaveBeenCalledTimes(1)
    expect(t1Spy).toHaveBeenCalledTimes(1)
    expect(gSpy).toHaveBeenCalledTimes(1)
    expect(stSpy).toHaveBeenCalledTimes(1)
    expect(injSpy).toHaveBeenCalledTimes(1)
    expect(gatSpy).toHaveBeenCalledTimes(1)
    if (compSpy) expect(compSpy).toHaveBeenCalledTimes(1)
  })

  it('PreparedGTAONode, BilateralAONode, ContactShadowNode, and TAAUNode clear caches and dispose cleanly', () => {
    const dummyTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2000)
    const light = new THREE.DirectionalLight()

    const gtao = new PreparedGTAONode(texture(dummyTex), texture(dummyTex), camera)
    ;(gtao as unknown as { _prepared?: object })._prepared = { renderer: {} }
    gtao.dispose()
    expect((gtao as unknown as { _prepared?: object })._prepared).toBeUndefined()

    const aoFilter = new BilateralAONode(
      texture(dummyTex),
      texture(dummyTex),
      texture(dummyTex),
      camera,
      uniform(new THREE.Vector2(1 / 1280, 1 / 720)),
      uniform(1),
    )
    ;(aoFilter as unknown as { built?: object }).built = { renderer: {}, reversed: false }
    aoFilter.dispose()
    expect((aoFilter as unknown as { built?: object }).built).toBeUndefined()

    const contact = new ContactShadowNode(texture(dummyTex), texture(dummyTex), camera, light, { temporal: false })
    ;(contact as unknown as { built?: object }).built = { renderer: {}, reversed: false, log: false, system: 0 }
    contact.dispose()
    expect((contact as unknown as { built?: object }).built).toBeUndefined()

    const taau = new TAAUNode(texture(dummyTex), texture(dummyTex), null, camera, 0.75)
    const tPriv = taau as unknown as { _targets: [THREE.RenderTarget, THREE.RenderTarget]; _resolveMaterial: THREE.NodeMaterial }
    const aSpy = vi.spyOn(tPriv._targets[0], 'dispose')
    const bSpy = vi.spyOn(tPriv._targets[1], 'dispose')
    const mSpy = vi.spyOn(tPriv._resolveMaterial, 'dispose')
    taau.dispose()
    expect(aSpy).toHaveBeenCalledTimes(1)
    expect(bSpy).toHaveBeenCalledTimes(1)
    expect(mSpy).toHaveBeenCalledTimes(1)

    dummyTex.dispose()
  })

  it('PostChain.clearGraphs disposes orphaned warmGraph and bindScope change clears stale context caches and froxelFog userData', () => {
    const chain = new PostChain(
      {
        quality: { postTier: 'full', getQualityState: () => ({ level: 4, pinned: false }) },
      },
      { sunDirection: new THREE.Vector3(0, 1, 0) },
    )
    const priv = chain as unknown as {
      scope: { renderer: unknown; backend: unknown; context: unknown; device: unknown; scene: THREE.Scene; camera: THREE.Camera } | null
      warmGraph: unknown
      sharedSceneContextCache: Map<string, unknown>
      sharedMergedContextCache: Map<string, unknown>
      aoStubEverOn: boolean
      contactStubEverOn: boolean
      velocityMrtEverOn: boolean
      cachedSunLight: THREE.DirectionalLight | null
      cachedSunScene: THREE.Scene | null
      bindScope(renderer: unknown, scene: THREE.Scene, camera: THREE.Camera): void
      clearGraphs(): void
      disposeGraph(graph: unknown): void
    }

    const sceneA = new THREE.Scene()
    const sceneB = new THREE.Scene()
    const cam = new THREE.PerspectiveCamera()
    const renderer = { backend: { device: {} }, getContext: () => ({}) }
    const sun = new THREE.DirectionalLight()
    sun.castShadow = true
    sceneA.add(sun)

    priv.bindScope(renderer, sceneA, cam)
    const warmDispose = vi.fn()
    const froxelStats = { lamps: 0, draws: 1, first: [0, 0, 0, 0, 0, 0, 0] }
    sceneA.userData.froxelFog = froxelStats
    priv.warmGraph = {
      key: 'warm-only',
      pipeline: { dispose: warmDispose },
      disposables: [],
      froxelFog: { stats: froxelStats },
    }
    priv.sharedSceneContextCache.set('k', {})
    priv.sharedMergedContextCache.set('m', {})
    priv.aoStubEverOn = true
    priv.contactStubEverOn = true
    priv.velocityMrtEverOn = true
    priv.cachedSunLight = sun
    priv.cachedSunScene = sceneA

    // Switching to a new scene must dispose the orphaned warmGraph, clear sceneA.userData.froxelFog,
    // and clear stale scene-scoped context caches and sun references.
    priv.bindScope(renderer, sceneB, cam)

    expect(warmDispose).toHaveBeenCalledTimes(1)
    expect(priv.warmGraph).toBeUndefined()
    expect(sceneA.userData.froxelFog).toBeUndefined()
    expect(priv.sharedSceneContextCache.size).toBe(0)
    expect(priv.sharedMergedContextCache.size).toBe(0)
    expect(priv.aoStubEverOn).toBe(false)
    expect(priv.contactStubEverOn).toBe(false)
    expect(priv.velocityMrtEverOn).toBe(false)
    expect(priv.cachedSunLight).toBeNull()
    expect(priv.cachedSunScene).toBeNull()

    chain.dispose()
  })

  it('defers GPU texture and render-target disposal by two animation frames across post/glass passes in browser contexts', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const flushFrame = () => {
      const batch = rafQueue.splice(0, rafQueue.length)
      for (const cb of batch) cb(16)
    }

    const dummyTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const camera = new THREE.PerspectiveCamera(60, 16 / 9, 0.5, 2000)
    const light = new THREE.DirectionalLight()
    try {
      const aoFilter = new BilateralAONode(
        texture(dummyTex),
        texture(dummyTex),
        texture(dummyTex),
        camera,
        uniform(new THREE.Vector2(1 / 1280, 1 / 720)),
        uniform(1),
      )
      const contact = new ContactShadowNode(texture(dummyTex), texture(dummyTex), camera, light, { temporal: false })
      const bloom = new FastBloomNode(uniform(new THREE.Vector4(0, 0, 0, 1)), 0.5, 0.5, 0.8)
      const ct = new CloudTemporal(
        texture(dummyTex),
        texture(dummyTex),
        {
          projInv: uniform(new THREE.Matrix4()),
          prevClipFromView: uniform(new THREE.Matrix4()),
          camWorld: uniform(new THREE.Matrix4()),
          camPos: uniform(new THREE.Vector3()),
        },
        0.5,
        {
          coverage: 0.4, density: 0.6, scale: 0.0002, elevation: 0.5,
          speed: 0.01, worldSize: 2048, atmosphere: 1, offset: new THREE.Vector2(),
        },
      )
      const hull = new RideHullOverlayPass()
      const src = texture(dummyTex)
      const blur = createGlassGaussian(at => src.sample(at).rgb, uniform(new THREE.Vector4(1280, 720, 1, 0)))

      const spies = [
        vi.spyOn((aoFilter as unknown as { target: THREE.RenderTarget }).target, 'dispose'),
        vi.spyOn((contact as unknown as { target: THREE.RenderTarget }).target, 'dispose'),
        vi.spyOn((bloom as unknown as { _downTargets: THREE.RenderTarget[] })._downTargets[0], 'dispose'),
        vi.spyOn((ct as unknown as { targets: THREE.RenderTarget[] }).targets[0], 'dispose'),
        vi.spyOn((ct as unknown as { targets: THREE.RenderTarget[] }).targets[0].depthTexture!, 'dispose'),
        vi.spyOn((hull as unknown as { dummyColor: THREE.DataTexture }).dummyColor, 'dispose'),
        vi.spyOn((hull as unknown as { dummyDepthTarget: THREE.RenderTarget }).dummyDepthTarget, 'dispose'),
        vi.spyOn(blur.passes[0], 'dispose'),
        vi.spyOn(blur.passes[1], 'dispose'),
      ]

      aoFilter.dispose()
      contact.dispose()
      bloom.dispose()
      ct.dispose()
      hull.dispose()
      blur.dispose()

      // Frame 0 (synchronous) and after 1 frame: GPU textures/targets remain alive for in-flight submits.
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      flushFrame()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(0)
      // Frame 2: every deferred GPU resource disposes exactly once.
      flushFrame()
      for (const spy of spies) expect(spy).toHaveBeenCalledTimes(1)
    } finally {
      vi.unstubAllGlobals()
      dummyTex.dispose()
    }
  })
})
