import { afterEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { pass, rtt, texture, uniform, vec4 } from 'three/tsl'
import { PostChain } from '../../src/fx/post/PostChain'
import { PreparedGTAONode } from '../../src/fx/post/PreparedGTAONode'
import { lowSunAmount, rayDryness, sunHeightFactor, sunScreenFade } from '../../src/fx/post/gate'
import { addFroxelLamp, beginFroxelLamps, froxelLampsNow } from '../../src/fx/post/froxelLamps'
import { FROXEL_NEAR, froxelDistance, froxelFade, froxelGridSized } from '../../src/fx/post/froxelGrid'
import { buildRibbonGeometry, traceDownhill } from '../../src/fx/LavaFlow'
import { LavaSurface } from '../../src/fx/LavaSurface'
import { GlassButton } from '../../src/fx/post/GlassButton'

describe('fx, post-chain, and liquid-glass edge-case and disposal invariants', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    vi.unstubAllGlobals()
  })

  it('PostChain.disposeGraph defers Three.js PassNode, RTTNode, and PreparedGTAONode GPU disposal by two animation frames', () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const flushFrame = () => {
      const batch = rafQueue.splice(0, rafQueue.length)
      for (const cb of batch) cb(16)
    }

    const scene = new THREE.Scene()
    const camera = new THREE.PerspectiveCamera()
    const dummyTex = new THREE.DataTexture(new Uint8Array(4), 1, 1)
    const scenePass = pass(scene, camera)
    const rttPass = rtt(vec4(0, 0, 0, 1), 2, 1, { depthBuffer: false })
    const gtao = new PreparedGTAONode(texture(dummyTex), texture(dummyTex), camera)
    const nonGpuDisposable = { dispose: vi.fn() }
    const pipelineDispose = vi.fn()

    const scenePassDispose = vi.spyOn(scenePass, 'dispose')
    const rttDispose = vi.spyOn(rttPass, 'dispose')
    const gtaoDispose = vi.spyOn(gtao, 'dispose')

    const chain = new PostChain({ quality: { postTier: 'full' } }, { sunDirection: new THREE.Vector3(0, 1, 0) })
    const priv = chain as unknown as { disposeGraph(graph: unknown): void }

    priv.disposeGraph({
      pipeline: { dispose: pipelineDispose },
      disposables: [scenePass, rttPass, gtao, nonGpuDisposable],
    })

    // Non-GPU disposables and pipeline clean up synchronously; GPU-owning Three.js nodes wait 2 frames.
    expect(pipelineDispose).toHaveBeenCalledTimes(1)
    expect(nonGpuDisposable.dispose).toHaveBeenCalledTimes(1)
    expect(scenePassDispose).toHaveBeenCalledTimes(0)
    expect(rttDispose).toHaveBeenCalledTimes(0)
    expect(gtaoDispose).toHaveBeenCalledTimes(0)

    flushFrame()
    expect(scenePassDispose).toHaveBeenCalledTimes(0)
    expect(rttDispose).toHaveBeenCalledTimes(0)
    expect(gtaoDispose).toHaveBeenCalledTimes(0)

    flushFrame()
    expect(scenePassDispose).toHaveBeenCalledTimes(1)
    expect(rttDispose).toHaveBeenCalledTimes(1)
    expect(gtaoDispose).toHaveBeenCalledTimes(1)

    chain.dispose()
    dummyTex.dispose()
  })

  it('post gate helpers return finite bounded values for non-finite inputs', () => {
    expect(sunScreenFade(Number.NaN, 0.5, true)).toBe(0)
    expect(sunScreenFade(0.5, Number.POSITIVE_INFINITY, true)).toBe(0)
    expect(sunHeightFactor(Number.NaN, 0.6)).toBe(0)
    expect(sunHeightFactor(0.2, Number.NaN)).toBe(1)
    expect(rayDryness(Number.NaN)).toBe(1)
    expect(rayDryness(0.25, Number.NaN)).toBeGreaterThan(0)
    expect(rayDryness(0.25, 0)).toBeGreaterThan(0)
    expect(lowSunAmount(Number.NaN)).toBe(0)
    expect(lowSunAmount(Number.POSITIVE_INFINITY)).toBe(0)
  })

  it('froxelLamps and froxelGrid stay finite under non-finite camera coords, slices, and distances', () => {
    beginFroxelLamps(Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY)
    for (let i = 0; i < 12; i++) {
      addFroxelLamp(i * 5, 1, 0, 0, 0, 1, 20, 0.4, 1, 1, 1)
    }
    const { lamps, count } = froxelLampsNow()
    expect(count).toBe(8)
    for (let i = 0; i < count; i++) {
      expect(Number.isFinite(lamps[i].x)).toBe(true)
      expect(lamps[i].x).toBeLessThan(40)
    }

    const g = froxelGridSized(0, -10, Number.NaN)
    expect(g.width).toBe(1)
    expect(g.height).toBe(1)
    expect(g.slices).toBe(1)
    expect(g.atlasWidth).toBeGreaterThan(0)
    expect(g.atlasHeight).toBeGreaterThan(0)

    expect(froxelDistance(Number.NaN)).toBe(FROXEL_NEAR)
    expect(froxelFade(Number.NaN)).toBe(0)
  })

  it('LavaFlow and LavaSurface produce finite vertices when terrain.heightAt returns non-finite values', () => {
    const flakyTerrain = {
      size: 64,
      heightAt(x: number, z: number) {
        if (Math.abs(x) < 1 && Math.abs(z) < 1) return Number.NaN
        return 10 - x * 0.2
      },
    }

    const traced = traceDownhill(flakyTerrain, { x: 0, z: 0 }, { step: 2, maxSteps: 8 })
    expect(traced.length).toBeGreaterThanOrEqual(1)
    for (const pt of traced) {
      expect(Number.isFinite(pt.x)).toBe(true)
      expect(Number.isFinite(pt.y)).toBe(true)
      expect(Number.isFinite(pt.z)).toBe(true)
    }

    const geom = buildRibbonGeometry(flakyTerrain, [{ x: 0, z: 0 }, { x: 4, z: 0 }], 3)
    const pos = geom.attributes.position.array as Float32Array
    for (let i = 0; i < pos.length; i++) expect(Number.isFinite(pos[i])).toBe(true)
    expect(Number.isFinite(geom.boundingSphere?.radius ?? Number.NaN)).toBe(true)
    geom.dispose()

    const scene = new THREE.Scene()
    const surface = new LavaSurface(scene, flakyTerrain)
    const ground = surface.mesh.geometry.attributes.groundHeight.array as Float32Array
    for (let i = 0; i < ground.length; i++) expect(Number.isFinite(ground[i])).toBe(true)
    surface.dispose()
  })

  it('GlassButton guards unparseable radii, empty opacity, and zero-scale transforms without writing NaN uniforms', () => {
    const stubMatchMedia = () => ({
      matches: false,
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    class FakeObserver {
      observe() {}
      disconnect() {}
    }
    class FakeDOMMatrixReadOnly {
      a: number
      constructor(transform: string) {
        this.a = transform.includes('scale(0)') ? 0 : 1
      }
    }

    const btn = {
      hidden: false,
      isConnected: true,
      ownerDocument: { body: null },
      parentElement: null as unknown,
      dataset: { action: 'zorb' } as Record<string, string>,
      classList: { contains: () => false, [Symbol.iterator]: function* () {} },
      getBoundingClientRect: () => ({ left: 10, top: 20, right: 70, bottom: 80, width: 60, height: 60 }),
      checkVisibility: () => true,
      closest: () => null,
      matches: () => false,
      getAttribute: () => null,
      toggleAttribute: vi.fn(),
      getAnimations: () => [],
    } as unknown as HTMLElement

    const canvas = {
      getBoundingClientRect: () => ({ left: 0, top: 0, right: 1280, bottom: 720, width: 1280, height: 720 }),
      closest: () => null,
    } as unknown as HTMLCanvasElement

    vi.stubGlobal('location', { search: '?glassMerge=zorb-brake' })
    vi.stubGlobal('matchMedia', stubMatchMedia)
    vi.stubGlobal('ResizeObserver', FakeObserver)
    vi.stubGlobal('MutationObserver', FakeObserver)
    vi.stubGlobal('DOMMatrixReadOnly', FakeDOMMatrixReadOnly)
    vi.stubGlobal('window', {
      addEventListener: vi.fn(),
      removeEventListener: vi.fn(),
    })
    vi.stubGlobal('visualViewport', undefined)
    vi.stubGlobal('document', {
      documentElement: { dataset: { driveGlass: 'on' }, toggleAttribute: vi.fn() },
      querySelectorAll: (sel: string) => (sel === '.gear-actions, .rail-foot' ? [] : [btn]),
      querySelector: () => null,
    })
    vi.stubGlobal('getComputedStyle', () => ({
      opacity: '',
      clipPath: 'none',
      width: '60px',
      height: '60px',
      transform: 'scale(0)',
      borderTopLeftRadius: '',
      borderTopRightRadius: 'auto',
      borderBottomLeftRadius: '12px',
      borderBottomRightRadius: '50%',
      overflowX: 'visible',
      overflowY: 'visible',
      getPropertyValue: (prop: string) => (prop === '--glass-frost' ? 'blur(12px) saturate(1.4) brightness(1.0)' : '#ffffff22'),
    }))

    const gb = new GlassButton(canvas, 4)
    gb.update()

    const radii = gb.radii.array[0] as THREE.Vector4
    const box = gb.boxes.array[0] as THREE.Vector4
    const pres = gb.presentation.array[0] as THREE.Vector4
    expect(Number.isFinite(radii.x)).toBe(true)
    expect(Number.isFinite(radii.y)).toBe(true)
    expect(Number.isFinite(radii.z)).toBe(true)
    expect(Number.isFinite(radii.w)).toBe(true)
    expect(radii.x).toBe(0)
    expect(radii.y).toBe(0)
    expect(radii.z).toBe(12)
    expect(radii.w).toBe(30)
    expect(Number.isFinite(box.x) && Number.isFinite(box.y) && Number.isFinite(box.z) && Number.isFinite(box.w)).toBe(true)
    expect(pres.x).toBe(1)

    gb.dispose()
  })
})
