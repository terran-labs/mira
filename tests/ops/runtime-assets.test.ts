/**
 * The runtime asset gate (tools/runtime-assets-check.mjs) enforces the owner's rule of 15
 * November 2026: binary assets may sit in the repository, but the running game must not load
 * them. The browser session itself is too heavy for the unit suite; this keeps its
 * classification and allowlist honest.
 */
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'
// @ts-expect-error A plain Node script, shared with the release gate.
import { ALLOWLIST, allowed, attributeStreams, classify, violations } from '../../tools/runtime-assets-check.mjs'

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
  it('accepts the Barlow weights and the shared pod, and no other model', () => {
    expect(allowed({ kind: 'font', path: '/fonts/barlow-400-latin.woff2' })).toBeTruthy()
    expect(allowed({ kind: 'font', path: '/fonts/barlow-condensed-600-latin.woff2' })).toBeTruthy()
    expect(allowed({ kind: 'font', path: '/fonts/lato-thin.woff2' })).toBeNull()
    for (const build of ['behemoth', 'tracks', 'leviathan']) expect(allowed({ kind: 'model', path: `/models/vehicles/cyber-delta-${build}.glb` })).toBeNull()
    for (const build of ['offroad', 'tracks', '6x6']) expect(allowed({ kind: 'model', path: `/models/vehicles/omega-delta-${build}.glb` })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/cyber-base.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/omega-base.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/vehicles/buggy.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/jet.glb' })).toBeNull()
    expect(allowed({ kind: 'model', path: '/models/textures/jet.bin' })).toBeNull()
  })
  it('lets the browser fetch an icon from the link tag, but not game code', () => {
    expect(allowed({ kind: 'image', type: 'other', path: '/brand/mira3-apple-touch-icon.png' })).toBeTruthy()
    expect(allowed({ kind: 'image', type: 'image', path: '/brand/mira3-apple-touch-icon.png' })).toBeNull()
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
    expect(violations(records).map((r: { kind: string }) => r.kind)).toEqual(['audio', 'image', 'video', 'font', 'model'])
  })
  it('accepts WebAssembly only as the physics engine fetched from its own file', () => {
    const fine = [
      { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm' },
      { kind: 'wasm', path: '/assets/rapier_wasm3d_bg-C6GCbKVJ.wasm', source: 'stream' },
      { kind: 'wasm', path: '', source: 'module' },
    ]
    expect(violations(fine)).toEqual([])
    const bad = [
      // Bytes compiled from a buffer were held in the page: a binary inlined in a script.
      { kind: 'wasm', path: '', source: 'buffer', bytes: 3082103 },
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

describe('shipped vehicle GLBs contain strictly zero embedded images or textures', () => {
  it('every GLB under public/models/vehicles/ carries zero images and zero textures in its glTF JSON chunk', () => {
    const dir = new URL('../../public/models/vehicles', import.meta.url).pathname
    if (!existsSync(dir)) return
    const files = readdirSync(dir).filter(f => f.endsWith('.glb'))
    for (const file of files) {
      const buf = readFileSync(join(dir, file))
      expect(buf.subarray(0, 4).toString('ascii'), `${file} must be binary glTF`).toBe('glTF')
      const jsonLen = buf.readUInt32LE(12)
      expect(buf.readUInt32LE(16), `${file} first chunk must be JSON`).toBe(0x4e4f534a)
      const gltf = JSON.parse(buf.subarray(20, 20 + jsonLen).toString('utf8')) as {
        images?: unknown[]
        textures?: unknown[]
      }
      expect(gltf.images ?? [], `${file} must not embed bitmap images`).toHaveLength(0)
      expect(gltf.textures ?? [], `${file} must not reference bitmap textures`).toHaveLength(0)
    }
  })
})
