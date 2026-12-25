/**
 * Shared KTX2Loader singleton invariants (#762):
 *  - Concurrent terrain PBR pack loads (`pbrTerrainPackLoad.ts`, both tiers at once) share strictly
 *    ONE KTX2Loader instance per renderer, never trigger Three.js's
 *    "Multiple active KTX2 loaders" warning, and never dispose the shared loader mid-session.
 *  - Switching to a new renderer disposes the previous loader before creating the replacement so
 *    active loader count stays <= 1 at all times.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'

const tracker = vi.hoisted(() => ({
  constructed: 0,
  active: 0,
  maxActive: 0,
  transcoderPaths: [] as string[],
  detectSupportCalls: 0,
  parseCalls: 0,
  disposeCalls: 0,
  unpackerFails: false,
}))

vi.mock('three/addons/loaders/KTX2Loader.js', () => {
  class FakeKTX2Loader {
    private disposed = false
    private inited = false
    constructor() {
      tracker.constructed++
    }
    setTranscoderPath(path: string) {
      tracker.transcoderPaths.push(path)
      return this
    }
    setPriority() { return this }
    init() {
      if (!this.inited) {
        this.inited = true
        if (tracker.active > 0) {
          console.warn('THREE.KTX2Loader: Multiple active KTX2 loaders may cause performance issues. Use a single KTX2Loader instance.')
        }
        tracker.active++
        if (tracker.active > tracker.maxActive) tracker.maxActive = tracker.active
      }
      return tracker.unpackerFails ? Promise.reject(new Error('no unpacker')) : Promise.resolve()
    }
    detectSupport() {
      tracker.detectSupportCalls++
      return this
    }
    parse(_buf: ArrayBuffer, onLoad: (tex: THREE.CompressedArrayTexture) => void) {
      tracker.parseCalls++
      void this.init()
      queueMicrotask(() => {
        const tex = new THREE.DataArrayTexture(new Uint8Array(4 * 4 * 2 * 4), 4, 4, 2)
        onLoad(tex as unknown as THREE.CompressedArrayTexture)
      })
    }
    dispose() {
      if (this.disposed) return
      this.disposed = true
      tracker.disposeCalls++
      if (this.inited) tracker.active--
    }
  }
  return { KTX2Loader: FakeKTX2Loader }
})

import { disposeSharedKtx2Loader, getSharedKtx2Loader, startSharedUnpacker } from '../../src/world/terrain/sharedKtx2Loader'
import { fetchAndTranscodeTerrainPack } from '../../src/world/terrain/pbrTerrainPackLoad'

describe('Shared KTX2Loader singleton (#762)', () => {
  const prevWindow = (globalThis as { window?: unknown }).window
  const prevFetch = globalThis.fetch

  beforeEach(() => {
    disposeSharedKtx2Loader()
    tracker.constructed = 0
    tracker.active = 0
    tracker.maxActive = 0
    tracker.transcoderPaths.length = 0
    tracker.detectSupportCalls = 0
    tracker.parseCalls = 0
    tracker.disposeCalls = 0
    tracker.unpackerFails = false
    ;(globalThis as { window?: unknown }).window = { location: { origin: 'https://mira.test' } }
    globalThis.fetch = vi.fn(async () => ({
      ok: true,
      status: 200,
      arrayBuffer: async () => new ArrayBuffer(64),
    })) as unknown as typeof fetch
  })

  afterEach(() => {
    disposeSharedKtx2Loader()
    ;(globalThis as { window?: unknown }).window = prevWindow
    globalThis.fetch = prevFetch
    vi.restoreAllMocks()
  })

  it('constructs strictly 1 KTX2Loader across concurrent terrain pack loads with 0 warnings', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const renderer = { isWebGPURenderer: true, hasFeature: () => true } as unknown as THREE.WebGPURenderer

    const [pack, other] = await Promise.all([
      fetchAndTranscodeTerrainPack('alpine', 'mobile', renderer),
      fetchAndTranscodeTerrainPack('alpine', 'desktop', renderer),
    ])

    expect(pack.texture).toBeDefined()
    expect(other.texture).toBeDefined()
    expect(tracker.constructed).toBe(1)
    expect(tracker.detectSupportCalls).toBe(1)
    expect(tracker.transcoderPaths).toEqual(['https://mira.test/assets/terrain/basis/'])
    expect(tracker.parseCalls).toBe(2)
    expect(tracker.disposeCalls).toBe(0)
    expect(tracker.maxActive).toBe(1)
    expect(warnSpy).not.toHaveBeenCalled()

    // Subsequent loads on the same renderer continue reusing the exact same singleton.
    await fetchAndTranscodeTerrainPack('alpine', 'desktop', renderer)
    expect(tracker.constructed).toBe(1)
    expect(tracker.parseCalls).toBe(3)
    expect(warnSpy).not.toHaveBeenCalled()
  })

  it('fetches the unpacker beside the pack, before there is a renderer, and unpacks once there is one (#926)', async () => {
    let attach!: (renderer: THREE.WebGPURenderer) => void
    const pack = fetchAndTranscodeTerrainPack('mars', 'mobile', new Promise(resolve => { attach = resolve }), undefined, 'low')
    expect(tracker.active).toBe(1)
    expect(globalThis.fetch).toHaveBeenCalledOnce()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tracker.parseCalls).toBe(0)
    attach({ id: 'late' } as unknown as THREE.WebGPURenderer)
    expect((await pack).texture).toBeDefined()
    expect(tracker).toMatchObject({ constructed: 1, detectSupportCalls: 1, parseCalls: 1 })
  })

  it('asks for the unpacker again after its download failed (#926)', async () => {
    tracker.unpackerFails = true
    startSharedUnpacker()
    await new Promise(resolve => setTimeout(resolve, 0))
    expect(tracker.active).toBe(0)
    tracker.unpackerFails = false
    startSharedUnpacker()
    expect(tracker).toMatchObject({ constructed: 2, active: 1, maxActive: 1 })
  })

  it('disposes the previous loader before creating a replacement when the renderer changes', () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    const rendererA = { id: 'A' } as unknown as THREE.WebGPURenderer
    const rendererB = { id: 'B' } as unknown as THREE.WebGPURenderer

    const a1 = getSharedKtx2Loader(rendererA)
    const a2 = getSharedKtx2Loader(rendererA)
    expect(a1).toBe(a2)
    expect(tracker.constructed).toBe(1)

    const b1 = getSharedKtx2Loader(rendererB)
    expect(b1).not.toBe(a1)
    expect(tracker.constructed).toBe(2)
    expect(tracker.disposeCalls).toBe(1)
    expect(tracker.maxActive).toBeLessThanOrEqual(1)
    expect(warnSpy).not.toHaveBeenCalled()
  })
})
