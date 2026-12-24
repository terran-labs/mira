/**
 * The runtime asset gate (tools/runtime-assets-check.mjs) enforces the owner's rule of 15
 * November 2026: binary assets may sit in the repository, but the running game must not load
 * them. The browser session itself is too heavy for the unit suite; this keeps its
 * classification and allowlist honest.
 */
import { describe, expect, it } from 'vitest'
// @ts-expect-error A plain Node script, shared with the release gate.
import { ALLOWLIST, INSTRUMENT, allowed, attributeStreams, classify, violations } from '../../tools/runtime-assets-check.mjs'

type Entry = { kind: string; type?: string; pattern: RegExp; why: string; term: string }

describe('classify', () => {
  it('sorts loads by MIME type, then by extension', () => {
    expect(classify('audio/mpeg', '/audio/x')).toBe('audio')
    expect(classify('', '/music/Theme.MP3')).toBe('audio')
    expect(classify('image/png', '/brand/share.png')).toBe('image')
    expect(classify('', '/models/textures/armor.jpg')).toBe('image')
    expect(classify('video/mp4', '/intro')).toBe('video')
    expect(classify('model/gltf-binary', '/models/jet.glb')).toBe('model')
    expect(classify('', '/models/jet.bin')).toBe('model')
    expect(classify('font/woff2', '/fonts/barlow-400-latin.woff2')).toBe('font')
    expect(classify('application/font-woff', '/x')).toBe('font')
  })
  it('treats SVG as a vector and WebAssembly as code, never as binary assets', () => {
    expect(classify('image/svg+xml', '/brand/favicon.svg')).toBe('vector')
    expect(classify('application/wasm', '')).toBe('wasm')
    expect(classify('text/javascript', '/assets/index.js')).toBe('script')
  })
})

describe('allowlist', () => {
  it('gives every entry a reason and a term, permanent or dated', () => {
    for (const entry of ALLOWLIST as Entry[]) {
      expect(entry.why.length).toBeGreaterThan(10)
      expect(entry.term).toMatch(/^(permanent|dated)/)
      expect(entry.pattern).toBeInstanceOf(RegExp)
    }
  })
  it('rejects font downloads and vehicle models', () => {
    expect(allowed({ kind: 'font', path: '/fonts/barlow-400-latin.woff2' })).toBeNull()
    expect(allowed({ kind: 'font', path: '/fonts/barlow-condensed-600-latin.woff2' })).toBeNull()
    expect(allowed({ kind: 'font', path: '/fonts/lato-thin.woff2' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/cyber-wheel-track.glb' })).toBeNull()
    for (const build of ['behemoth', 'tracks', 'leviathan']) expect(allowed({ kind: 'model', path: `/models/vehicles/cyber-delta-${build}.glb` })).toBeNull()
    for (const build of ['offroad', 'tracks', '6x6']) expect(allowed({ kind: 'model', path: `/models/vehicles/omega-delta-${build}.glb` })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/cyber-base.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/omega-base.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/buggy.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/jet.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/textures/jet.bin' })).toBeNull()
  })
  it('allows hashed Option C vehicle GLBs under /assets/vehicles/ while rejecting legacy or unhashed models', () => {
    expect(allowed({ kind: 'model', path: '/assets/vehicles/omega-base.a1b2c3d4.glb' })).toBeTruthy()
    expect(allowed({ kind: 'model', path: '/assets/vehicles/omega-delta-6x6.C9SGhNfu.glb' })).toBeTruthy()
    expect(allowed({ kind: 'model', path: '/assets/vehicles/omega-base.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/assets/vehicles/omega-unhashed.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/assets/omega-base.a1b2c3d4.glb' })).toBeNull()
  })
  it('allows hashed biome KTX2 terrain packs, Hero Cliff Kit assets, and the Basis transcoder under /assets/terrain/', () => {
    expect(allowed({ kind: 'image', path: '/assets/terrain/alpine-512.Blg9-wQT.ktx2' })).toBeTruthy()
    expect(allowed({ kind: 'image', path: '/assets/terrain/alpine-1k.Dk_0Vk7_.ktx2' })).toBeTruthy()
    expect(allowed({ kind: 'model', path: '/assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb' })).toBeTruthy()
    expect(allowed({ kind: 'image', path: '/assets/terrain/cliffs/alpine-cliff-maps.a1b2c3d4.ktx2' })).toBeTruthy()
    expect(allowed({ kind: 'wasm', path: '/assets/terrain/basis/basis_transcoder.wasm' })).toBeTruthy()
    expect(allowed({ kind: 'image', path: '/assets/terrain/alpine-512.ktx2' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/assets/terrain/cliffs/alpine-cliff-face.glb' })).toBeNull()
    expect(allowed({ kind: 'image', path: '/assets/terrain/cliffs/alpine-cliff-maps.ktx2' })).toBeNull()
    expect(allowed({ kind: 'image', path: '/terrain/alpine-512.Blg9-wQT.ktx2' })).toBeNull()
    expect(allowed({ kind: 'wasm', path: '/assets/terrain/basis/other.wasm' })).toBeNull()
  })
  it('lets the browser fetch an icon from the link tag, but not game code', () => {
    expect(allowed({ kind: 'image', type: 'other', path: '/brand/mira3-install1-apple-touch-icon.png' })).toBeTruthy()
    expect(allowed({ kind: 'image', type: 'image', path: '/brand/mira3-install1-apple-touch-icon.png' })).toBeNull()
    expect(allowed({ kind: 'image', type: 'other', path: '/brand/mira3-share.png' })).toBeNull()
  })
})

describe('violations', () => {
  it('fails any request for the older Updates history, which only Show more may fetch', () => {
    expect(violations([{ kind: 'data', path: '/releases-older.json' }])).toHaveLength(1)
    expect(violations([{ kind: 'data', path: '/releases.json' }])).toEqual([])
  })
  it('fails audio, images, video, any model, unlisted fonts, and inlined bitmaps', () => {
    const records = [
      { kind: 'audio', path: '/audio/SpaceStation.mp3' },
      { kind: 'image', path: '', url: 'data:image/png;base64,iVBOR' },
      { kind: 'video', path: '/intro.mp4' },
      { kind: 'font', path: '/fonts/other.woff2' },
      { kind: 'model', path: '/models/jet.glb' },
      { kind: 'font', path: '/fonts/barlow-500-latin.woff2' },
      { kind: 'wasm', path: '', source: 'module' },
      { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm', source: 'stream' },
      { kind: 'vector', path: '/brand/favicon.svg' },
      { kind: 'image', path: '', generated: true },
    ]
    expect(violations(records).map((r: { kind: string }) => r.kind)).toEqual(['audio', 'image', 'video', 'font', 'model', 'font'])
  })
  it('accepts WebAssembly as Rapier from its own file or the tiny inline meshopt decoder kernel', () => {
    const fine = [
      { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm' },
      { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm', source: 'stream' },
      { kind: 'wasm', path: '', source: 'module' },
      // Tiny meshopt_decoder.module.js inline kernel (8,475 B base / 12,273 B SIMD; zero .wasm file shipped).
      { kind: 'wasm', path: '', source: 'buffer', bytes: 8475 },
      { kind: 'wasm', path: '', source: 'buffer', bytes: 12273 },
    ]
    expect(violations(fine)).toEqual([])
    const bad = [
      // Large binaries compiled from a buffer (Rapier 3 MB, Draco 285 KB) remain forbidden.
      { kind: 'wasm', path: '', source: 'buffer', bytes: 3082103 },
      { kind: 'wasm', path: '', source: 'buffer', bytes: 285747 },
      { kind: 'wasm', path: '/assets/other-abc.wasm' },
      { kind: 'wasm', path: '/rapier_wasm3d_bg.wasm', source: 'stream' },
    ]
    expect(violations(bad)).toEqual(bad)
  })
})

describe('counted WebAssembly streams', () => {
  const engine = { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm', bytes: 3082103 }
  it('judges a pathless stream by the allowed fetch whose bytes it carries', () => {
    const decodes = attributeStreams([{ kind: 'wasm', source: 'stream', path: '', bytes: 3082103 }], [engine])
    expect(violations(decodes)).toEqual([])
  })
  it('still fails a pathless stream that matches no allowed fetch', () => {
    const decodes = attributeStreams([{ kind: 'wasm', source: 'stream', path: '', bytes: 1234 }], [engine])
    expect(violations(decodes)).toHaveLength(1)
  })
})

describe('worker OffscreenCanvas blob tracking (#747)', () => {
  it('credits OffscreenCanvas.convertToBlob blobs from module workers while rejecting forged blobs', () => {
    expect(() => new Function(INSTRUMENT)).not.toThrow()
    const records: Array<{ api: string; mime?: string; bytes?: number; generated?: boolean }> = []
    const createdBlobs = new Map<string, Blob>()
    let urlSeq = 0
    const listeners: Array<(e: { data: unknown; stopImmediatePropagation(): void }) => void> = []
    let wrappedEntry = ''

    class FakeWorker {
      constructor(url: string, _opts?: { type?: string }) { wrappedEntry = url }
      addEventListener(type: string, fn: (e: { data: unknown; stopImmediatePropagation(): void }) => void) {
        if (type === 'message') listeners.push(fn)
      }
      dispatch(data: unknown) {
        let stopped = false
        for (const fn of listeners) {
          fn({ data, stopImmediatePropagation() { stopped = true } })
          if (stopped) break
        }
      }
    }

    class FakeURL extends URL {
      static override createObjectURL(obj: Blob) {
        const u = `blob:http://127.0.0.1/${++urlSeq}`
        createdBlobs.set(u, obj)
        return u
      }
    }
    const fakeWindow: Record<string, unknown> = {
      __assetGateRecord: (r: { api: string; mime?: string; bytes?: number; generated?: boolean }) => records.push(r),
      Worker: FakeWorker,
      fetch: () => Promise.resolve({ headers: { get: () => '' } }),
      createImageBitmap: () => Promise.resolve({}),
    }
    const fakeProto = () => ({ prototype: { toBlob() {}, toDataURL() { return '' }, open() {}, setAttribute() {} } })
    const fakeImg = { prototype: {} }
    Object.defineProperty(fakeImg.prototype, 'src', { configurable: true, get() { return '' }, set() {} })
    const fakeMedia = { prototype: {} }
    Object.defineProperty(fakeMedia.prototype, 'src', { configurable: true, get() { return '' }, set() {} })

    const run = new Function(
      'window', 'location', 'URL', 'Blob', 'HTMLCanvasElement', 'XMLHttpRequest',
      'HTMLImageElement', 'HTMLMediaElement', 'Element', 'SVGImageElement', 'WebAssembly', 'setInterval',
      INSTRUMENT,
    )
    run(
      fakeWindow,
      { origin: 'http://127.0.0.1', href: 'http://127.0.0.1/' },
      FakeURL,
      Blob,
      fakeProto(),
      fakeProto(),
      fakeImg,
      fakeMedia,
      fakeProto(),
      class {},
      { Module: class {} },
      () => 0,
    )

    const WrappedWorker = fakeWindow.Worker as typeof FakeWorker
    const w = new WrappedWorker('http://127.0.0.1/assets/hologramBand.worker-abc.js', { type: 'module' } as never)
    expect(wrappedEntry).toMatch(/^blob:http:\/\/127\.0\.0\.1\//)

    // Credited OffscreenCanvas PNG blobs from the worker are marked generated; control message is hidden.
    const mask = new Blob([new Uint8Array(128)], { type: 'image/png' })
    const forged = new Blob([new Uint8Array(64)], { type: 'image/png' })
    const appSeen: unknown[] = []
    w.addEventListener('message', (e) => appSeen.push(e.data))

    w.dispatch({ __miraAssetGateBlobs: [['image/png', 128]] })
    w.dispatch({ mask, forged })
    expect(appSeen).toEqual([{ mask, forged }])

    FakeURL.createObjectURL(mask)
    FakeURL.createObjectURL(forged)
    const blobRecs = records.filter((r) => r.api === 'URL.createObjectURL')
    expect(blobRecs.map((r) => ({ bytes: r.bytes, generated: r.generated }))).toEqual([
      { bytes: 128, generated: true },
      { bytes: 64, generated: false },
    ])
  })
})
