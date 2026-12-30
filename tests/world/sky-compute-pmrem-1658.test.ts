import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { flashSwitches, readFlashSwitches } from '../../src/core/flashSwitches'
import type { AlienSkyMesh } from '../../src/world/sky/AlienSkyMesh'
import { COMPUTE_CAPTURE_COOLDOWN_FRAMES, IBL_GROUND_BOUNCE_GAIN, SkyEnvironmentMap } from '../../src/world/sky/SkyEnvironmentMap'
import { SkyComputePmrem, cubeFaceDirection, isWebGpuComputeCapable } from '../../src/world/sky/skyComputePmrem'
import { wgslReservedKeywordErrors, wgslSyntaxErrors } from '../lib/shaderScope'

function makeSky(): AlienSkyMesh {
  const sky = new THREE.Mesh(
    new THREE.BoxGeometry(),
    new THREE.MeshBasicNodeMaterial(),
  ) as unknown as AlienSkyMesh
  Object.assign(sky, {
    sunDirection: { value: new THREE.Vector3(1, 0.05, 0).normalize() },
    cloudLayerVisible: true,
    showSunDisc: { value: 1 },
    skyBankOn: { value: 1 },
  })
  return sky
}

function makeRenderer(webgpu: boolean) {
  let activeRt: THREE.RenderTarget | null = null
  let activeFace = 0
  let activeMip = 0
  let activeMrt: object | null = null
  const renderCalls: { object: THREE.Object3D; rt: THREE.RenderTarget | null; face: number; mip: number }[] = []
  const computeCalls: unknown[] = []
  const copyCalls: {
    src: THREE.Texture
    dst: THREE.Texture
    region: THREE.Box3 | null
    dstLevel: number
  }[] = []
  const initTargets: THREE.RenderTarget[] = []

  const renderer = {
    backend: { isWebGPUBackend: webgpu },
    coordinateSystem: webgpu ? THREE.WebGPUCoordinateSystem : THREE.WebGLCoordinateSystem,
    xr: { enabled: false },
    autoClear: false,
    autoClearColor: false,
    getMRT: () => activeMrt,
    setMRT: (m: object | null) => { activeMrt = m },
    getRenderTarget: () => activeRt,
    getActiveCubeFace: () => activeFace,
    getActiveMipmapLevel: () => activeMip,
    setRenderTarget: (rt: THREE.RenderTarget | null, face = 0, mip = 0) => {
      activeRt = rt
      activeFace = face
      activeMip = mip
    },
    render: vi.fn((object: THREE.Object3D) => {
      renderCalls.push({ object, rt: activeRt, face: activeFace, mip: activeMip })
    }),
    compute: webgpu
      ? vi.fn((node: unknown) => { computeCalls.push(node) })
      : undefined,
    copyTextureToTexture: webgpu
      ? vi.fn((src: THREE.Texture, dst: THREE.Texture, region: THREE.Box3 | null, _dstPos: unknown, _srcLevel: number, dstLevel: number) => {
          copyCalls.push({ src, dst, region, dstLevel })
        })
      : undefined,
    initRenderTarget: webgpu
      ? vi.fn((rt: THREE.RenderTarget) => { initTargets.push(rt) })
      : undefined,
  }
  return {
    renderer: renderer as unknown as THREE.WebGPURenderer,
    raw: renderer,
    renderCalls,
    computeCalls,
    copyCalls,
    initTargets,
  }
}

/**
 * Invert the WebGPU `texture_cube` lookup (composed with Three r188 `CubeTextureNode.setupUV`
 * negating x) to verify `cubeFaceDirection` maps every `(face, s, t)` to the exact world ray.
 */
function webgpuCubeLookup(dir: [number, number, number]): { face: number; s: number; t: number } {
  const px = -dir[0]
  const py = dir[1]
  const pz = dir[2]
  const ax = Math.abs(px), ay = Math.abs(py), az = Math.abs(pz)
  if (ax >= ay && ax >= az) {
    return px > 0
      ? { face: 0, s: -pz / ax, t: -py / ax }
      : { face: 1, s: pz / ax, t: -py / ax }
  }
  if (ay >= ax && ay >= az) {
    return py > 0
      ? { face: 2, s: px / ay, t: pz / ay }
      : { face: 3, s: px / ay, t: -pz / ay }
  }
  return pz > 0
    ? { face: 4, s: px / az, t: -py / az }
    : { face: 5, s: -px / az, t: -py / az }
}

describe('SkyEnvironmentMap WebGPU compute PMREM (#1658)', () => {
  const origSwitch = flashSwitches.skyComputePmrem1

  afterEach(() => {
    flashSwitches.skyComputePmrem1 = origSwitch
  })

  it('defaults off with zero compute allocations and keeps the fragment path untouched', () => {
    expect(readFlashSwitches('').skyComputePmrem1).toBe(false)
    expect(readFlashSwitches('?skyComputePmrem=1').skyComputePmrem1).toBe(true)
    flashSwitches.skyComputePmrem1 = false

    const scene = new THREE.Scene()
    const sky = makeSky()
    const { renderer, renderCalls, computeCalls, copyCalls } = makeRenderer(true)
    const map = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      expect(map.stats.mode).toBe('fragment')
      expect((map as unknown as { computePmrem: unknown }).computePmrem).toBeNull()
      map.update(0, 2)
      expect(computeCalls).toHaveLength(0)
      expect(copyCalls).toHaveLength(0)
      // 6 sky capture faces + 4 mips * 6 fragment filter faces = 30 draws.
      expect(renderCalls).toHaveLength(30)
      expect(map.stats.captures).toBe(1)
      expect(map.stats.computeDispatches).toBe(0)
    } finally {
      map.dispose()
    }
  })

  it('falls back cleanly to the fragment path on WebGL 2 even when ?skyComputePmrem=1 is set', () => {
    flashSwitches.skyComputePmrem1 = true
    const scene = new THREE.Scene()
    const sky = makeSky()
    const { renderer, renderCalls } = makeRenderer(false)
    expect(isWebGpuComputeCapable(renderer)).toBe(false)
    const map = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      expect(map.stats.mode).toBe('fragment')
      expect((map as unknown as { computePmrem: unknown }).computePmrem).toBeNull()
      map.update(0, 2)
      expect(renderCalls).toHaveLength(30)
      expect(map.stats.captures).toBe(1)
    } finally {
      map.dispose()
    }
  })

  it('prefilters all 4 mips in a single WebGPU compute pass per refresh, eliminates 5-frame twilight lag, preserves persistent texture identity and #549 ground bounce, and disposes cleanly', () => {
    flashSwitches.skyComputePmrem1 = true
    const scene = new THREE.Scene()
    const sky = makeSky()
    const { renderer, renderCalls, computeCalls, copyCalls, initTargets } = makeRenderer(true)
    expect(isWebGpuComputeCapable(renderer)).toBe(true)

    const map = new SkyEnvironmentMap(scene, renderer, sky)
    const computePmrem = (map as unknown as { computePmrem: SkyComputePmrem }).computePmrem
    expect(map.stats.mode).toBe('compute')
    expect(computePmrem).toBeInstanceOf(SkyComputePmrem)
    expect(computePmrem.storageMips).toHaveLength(4)
    expect(computePmrem.dispatchSize).toEqual([8, 8, 6])
    // 64^2 + 32^2 + 16^2 + 8^2 = 5440 texels * 6 faces * 8 B (RGBA16F) = 261,120 B (255 KiB).
    expect(computePmrem.vramBytes).toBe(261120)

    const storageDisposeSpies = computePmrem.storageMips.map(t => vi.spyOn(t, 'dispose'))
    const computeNodeDisposeSpy = vi.spyOn(computePmrem.computeNode, 'dispose')

    // Covered discovery binds scene.environment up front, renders 1 sky face, and warms compute once.
    map.discover()
    const envTex = scene.environment as THREE.CubeTexture
    expect(envTex).toBeTruthy()
    expect((envTex as unknown as { isPMREMTexture?: boolean }).isPMREMTexture).toBe(true)
    expect(map.ready).toBe(false)
    expect(renderCalls).toHaveLength(1)
    expect(computeCalls).toHaveLength(1)
    expect(initTargets).toHaveLength(1)
    expect(copyCalls).toHaveLength(0)

    // Initial full update: 6 sky capture faces + 1 compute dispatch + 4 mip copies (zero fragment filter draws).
    renderCalls.length = 0
    computeCalls.length = 0
    copyCalls.length = 0
    map.update(0, 2)
    expect(map.ready).toBe(true)
    expect(map.stats.captures).toBe(1)
    expect(map.stats.computeDispatches).toBe(1)
    expect(scene.environment).toBe(envTex)
    expect(renderCalls).toHaveLength(6)
    expect(computeCalls).toHaveLength(1)
    expect(copyCalls).toHaveLength(4)
    expect(initTargets).toHaveLength(1)
    for (let lod = 0; lod < 4; lod++) {
      const w = 64 >> lod
      expect(copyCalls[lod].dst).toBe(envTex)
      expect(copyCalls[lod].dstLevel).toBe(lod)
      expect(copyCalls[lod].region?.max.x).toBe(w)
      expect(copyCalls[lod].region?.max.y).toBe(w)
      expect(copyCalls[lod].region?.max.z).toBe(6)
    }

    // Twilight sun motion: capped to at most 1 capture every 5 frames (preserving fragment cadence),
    // while each capture finishes all 4 mips atomically in a single frame (zero 5-frame slice lag).
    for (let frame = 1; frame <= COMPUTE_CAPTURE_COOLDOWN_FRAMES * 3; frame++) {
      renderCalls.length = 0
      computeCalls.length = 0
      copyCalls.length = 0
      const angle = 0.05 + frame * 0.01
      sky.sunDirection.value.set(Math.cos(angle), Math.sin(angle), 0).normalize()
      map.update(1 / 60, 2)
      const due = frame % COMPUTE_CAPTURE_COOLDOWN_FRAMES === 0
      expect(renderCalls, `frame ${frame}`).toHaveLength(due ? 6 : 0)
      expect(computeCalls, `frame ${frame}`).toHaveLength(due ? 1 : 0)
      expect(copyCalls, `frame ${frame}`).toHaveLength(due ? 4 : 0)
      expect(map.stats.captures).toBe(1 + Math.floor(frame / COMPUTE_CAPTURE_COOLDOWN_FRAMES))
      expect(scene.environment).toBe(envTex)
      expect(sky.showSunDisc.value).toBe(1)
      expect(sky.skyBankOn?.value).toBe(1)
    }

    // Dragging the time slider / calling invalidate() during cooldown waits until frame 5, while
    // `immediate = true` bypasses the cooldown right away.
    renderCalls.length = 0
    computeCalls.length = 0
    copyCalls.length = 0
    map.invalidate()
    for (let f = 1; f < COMPUTE_CAPTURE_COOLDOWN_FRAMES; f++) {
      map.update(1 / 60, 2)
      expect(renderCalls).toHaveLength(0)
      expect(computeCalls).toHaveLength(0)
    }
    map.update(1 / 60, 2)
    expect(renderCalls).toHaveLength(6)
    expect(computeCalls).toHaveLength(1)
    expect(copyCalls).toHaveLength(4)
    expect(map.stats.captures).toBe(5)

    // `immediate = true` bypasses the 5-frame cooldown on demand.
    renderCalls.length = 0
    computeCalls.length = 0
    copyCalls.length = 0
    map.update(1 / 60, 2, true)
    expect(renderCalls).toHaveLength(6)
    expect(computeCalls).toHaveLength(1)
    expect(copyCalls).toHaveLength(4)
    expect(map.stats.captures).toBe(6)

    // #549 lower-hemisphere ground bounce shift triggers a single-frame compute refresh once cooldown elapses.
    renderCalls.length = 0
    computeCalls.length = 0
    copyCalls.length = 0
    map.setGroundBounce(new THREE.Color(0.55, 0.25, 0.12), IBL_GROUND_BOUNCE_GAIN, 0.85)
    for (let f = 1; f <= COMPUTE_CAPTURE_COOLDOWN_FRAMES; f++) map.update(0.2, 2)
    expect(renderCalls).toHaveLength(6)
    expect(computeCalls).toHaveLength(1)
    expect(copyCalls).toHaveLength(4)
    expect(map.stats.captures).toBe(7)
    expect(scene.environment).toBe(envTex)

    // Clean disposal releases the computeNode and every owned StorageArrayTexture exactly once.
    map.dispose()
    map.dispose()
    expect(scene.environment).toBeNull()
    expect(computeNodeDisposeSpy).toHaveBeenCalledTimes(1)
    for (const spy of storageDisposeSpies) expect(spy).toHaveBeenCalledTimes(1)
    expect(computePmrem.storageMips).toHaveLength(0)
  })

  it('eases cloud handovers across frames in compute mode without re-capturing a still sky', () => {
    flashSwitches.skyComputePmrem1 = true
    const scene = new THREE.Scene()
    const sky = makeSky()
    Object.assign(sky, {
      cloudScale: { value: 0.0002 },
      cloudSpeed: { value: 0.00001 },
      cloudOffset: { value: new THREE.Vector2(0.3, 0.7) },
      cloudCoverage: { value: 0.45 },
      cloudDensity: { value: 0.5 },
      cloudGlacialSheets: { value: 0.2 },
      paintedDeck: { mode: { value: 0 } },
      cloudDomeBlend: 1,
    })
    const { renderer, renderCalls, computeCalls, copyCalls } = makeRenderer(true)
    const map = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      map.update(0, 2)
      expect(map.stats.captures).toBe(1)

      // Hide painted clouds under a still sun -> starts 0.6 s handover ease.
      renderCalls.length = 0
      computeCalls.length = 0
      copyCalls.length = 0
      Object.assign(sky, { cloudLayerVisible: false, cloudDomeBlend: 0 })
      const shareUniform = (map as unknown as { share: { value: number } }).share
      let old = 1
      for (let frame = 0; frame < 80 && map.stats.captures < 2; frame++) {
        const beforeDispatches = computeCalls.length
        map.update(1 / 60, 2)
        if (computeCalls.length > beforeDispatches) {
          const next = old * (1 - shareUniform.value)
          expect(old - next).toBeLessThan(0.15)
          old = next
        }
      }
      expect(old).toBe(0)
      expect(map.stats.captures).toBe(2)
      // Sky was captured once (6 faces); every subsequent ease step ran compute only.
      expect(renderCalls).toHaveLength(6)
      expect(computeCalls.length).toBeGreaterThan(20)
      expect(copyCalls.length).toBe(computeCalls.length * 4)
    } finally {
      map.dispose()
    }
  })

  it('compiles a valid camera-less WGSL compute shader with 4 storage array textures and 4-arg textureStore calls', () => {
    flashSwitches.skyComputePmrem1 = true
    const scene = new THREE.Scene()
    const sky = makeSky()
    const { renderer } = makeRenderer(true)
    const map = new SkyEnvironmentMap(scene, renderer, sky)
    try {
      const computePmrem = (map as unknown as { computePmrem: SkyComputePmrem }).computePmrem
      const wgslRenderer = new THREE.WebGPURenderer({ canvas: {} as HTMLCanvasElement })
      Object.assign(wgslRenderer, { _bindings: undefined })
      Object.assign(wgslRenderer.backend, {
        renderer: wgslRenderer,
        device: { limits: { maxUniformBufferBindingSize: 65536 }, features: new Set<string>() },
      })
      wgslRenderer.hasFeature = () => false
      ;(wgslRenderer as unknown as { hasCompatibility: () => boolean }).hasCompatibility = () => false
      const builder = new THREE.WGSLNodeBuilder(computePmrem.computeNode as unknown as THREE.Object3D, wgslRenderer) as unknown as {
        compute: unknown
        computeShader: string
        getUniformBufferLimit: () => number
        build: () => void
      }
      builder.getUniformBufferLimit = () => 65536
      builder.compute = computePmrem.computeNode
      builder.build()
      const wgsl = builder.computeShader
      expect(wgsl).toContain('@compute @workgroup_size( 8, 8, 1 )')
      expect((wgsl.match(/texture_storage_2d_array<rgba16float, write>/g) ?? []).length).toBe(4)
      expect((wgsl.match(/textureStore\([^;]+,\s*i32\(\s*globalId\.z\s*\)/g) ?? []).length).toBe(4)
      expect(wgsl).toContain('textureSampleLevel(')
      expect(wgsl).not.toContain('isArrayCamera')
      expect(wgslSyntaxErrors(wgsl, 'compute')).toEqual([])
      expect(wgslReservedKeywordErrors(wgsl, 'compute')).toEqual([])
    } finally {
      map.dispose()
    }
  })

  it('inverts WebGPU cube face lookup + Three CubeTextureNode.setupUV exactly across all 6 faces', () => {
    const coords = [-0.85, -0.35, 0, 0.35, 0.85]
    for (let face = 0; face < 6; face++) {
      for (const s of coords) {
        for (const t of coords) {
          const dir = cubeFaceDirection(face, s, t)
          expect(Math.hypot(dir[0], dir[1], dir[2])).toBeCloseTo(1, 6)
          const back = webgpuCubeLookup(dir)
          expect(back.face).toBe(face)
          expect(back.s).toBeCloseTo(s, 6)
          expect(back.t).toBeCloseTo(t, 6)
        }
      }
    }
  })
})
