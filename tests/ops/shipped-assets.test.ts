/**
 * The release check behind the owner's rule of 15 November 2026: no recorded audio and no
 * unrequired bitmaps ship (tools/check-shipped-assets.mjs). The Orchestrator runs the script
 * against the built site in the release gate; this keeps the script honest and keeps audio
 * files out of the static folder between releases.
 */
import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { afterAll, expect, it } from 'vitest'
// @ts-expect-error A plain Node script, shared with the release gate.
import { AUDIO, findForbidden } from '../../tools/check-shipped-assets.mjs'

const dir = mkdtempSync(join(tmpdir(), 'mira-shipped-'))
afterAll(() => rmSync(dir, { recursive: true, force: true }))
const put = (path: string) => { mkdirSync(join(dir, path, '..'), { recursive: true }); writeFileSync(join(dir, path), 'x') }
const run = (...args: string[]) => spawnSync(process.execPath, ['tools/check-shipped-assets.mjs', ...args], { encoding: 'utf8' })

// A built page's share tags and the card the build emits (tools/brand/share-card.mjs): a PNG
// header is all the check reads.
const PAGE = '<meta property="og:image" content="https://mira.cc/brand/share-0123abcd.png" /><meta property="og:image:width" content="1200" /><meta property="og:image:height" content="630" /><meta name="twitter:image" content="https://mira.cc/brand/share-0123abcd.png" />'
const pngHeader = (w: number, h: number) => { const b = Buffer.alloc(33); Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(b); b.write('IHDR', 12); b.writeUInt32BE(w, 16); b.writeUInt32BE(h, 20); return b }
const glbWithJson = (gltf: Record<string, unknown>, binBytes = 0) => {
  const raw = Buffer.from(JSON.stringify(gltf), 'utf8')
  const pad = (4 - (raw.length % 4)) % 4
  const chunk = Buffer.concat([raw, Buffer.alloc(pad, 0x20)])
  const bin = 20 + chunk.length
  const buf = Buffer.alloc(bin + (binBytes ? 8 + binBytes : 0))
  buf.writeUInt32LE(0x46546c67, 0); buf.writeUInt32LE(2, 4); buf.writeUInt32LE(buf.length, 8)
  buf.writeUInt32LE(chunk.length, 12); buf.writeUInt32LE(0x4e4f534a, 16)
  chunk.copy(buf, 20)
  if (binBytes) {
    buf.writeUInt32LE(binBytes, bin)
    buf.writeUInt32LE(0x004e4942, bin + 4) // BIN
  }
  return buf
}
const ktx2Header = ({ w = 512, h = 512, layers = 8, faces = 1, levels = 10, supercomp = 1 } = {}) => {
  const buf = Buffer.alloc(64)
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32LE(w, 20); buf.writeUInt32LE(h, 24); buf.writeUInt32LE(0, 28)
  buf.writeUInt32LE(layers, 32); buf.writeUInt32LE(faces, 36); buf.writeUInt32LE(levels, 40)
  buf.writeUInt32LE(supercomp, 44)
  return buf
}

it('passes a site that ships only code, vectors, fonts and the required bitmaps', () => {
  for (const path of ['assets/app.js', 'brand/mira3-favicon.svg', 'brand/mira3-install1-icon-192.png', 'fonts/barlow-400-latin.woff2', 'v/26.11.1503/models/jet.glb']) put(path)
  writeFileSync(join(dir, 'index.html'), PAGE); writeFileSync(join(dir, 'brand/share-0123abcd.png'), pngHeader(1200, 630))
  expect(findForbidden(dir)).toEqual({ audio: [], images: [], models: [], waived: [] })
  expect(run(dir).status).toBe(0)
})

it.each(['assets/models/unused.glb', 'assets/lab/models/unused.GLB'])('rejects the unrequested model %s', (path) => {
  const site = mkdtempSync(join(tmpdir(), 'mira-model-'))
  try {
    mkdirSync(join(site, path, '..'), { recursive: true })
    writeFileSync(join(site, path), 'x')
    const result = run(site)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain(path)
  } finally { rmSync(site, { recursive: true, force: true }) }
})

it('allows texture-free meshopt vehicle GLBs under hashed assets/vehicles/ and rejects textured or raw ones', () => {
  const site = mkdtempSync(join(tmpdir(), 'mira-vehicle-glb-'))
  try {
    mkdirSync(join(site, 'assets/vehicles'), { recursive: true })
    // Keep the approved path fixed so each rejection tests the contents.
    const path = 'assets/vehicles/omega-base.a1b2c3d4.glb'
    const file = join(site, path)
    const byteLength = 64
    const extensions = ['KHR_mesh_quantization', 'EXT_meshopt_compression']
    const raw = { asset: { version: '2.0' }, buffers: [{ byteLength }], bufferViews: [{ buffer: 0, byteLength }] }
    const packed = {
      ...raw,
      extensionsUsed: extensions,
      extensionsRequired: extensions,
      bufferViews: [{ extensions: { EXT_meshopt_compression: { buffer: 0, byteLength } } }],
    }
    writeFileSync(file, glbWithJson(packed, byteLength))
    expect(findForbidden(site).models).toEqual([])
    expect(run(site).status).toBe(0)

    writeFileSync(file, glbWithJson({ ...packed, images: [{ mimeType: 'image/webp' }] }, byteLength))
    expect(findForbidden(site).models).toMatchObject([{ path, reason: expect.stringContaining('texture-free') }])
    const result = run(site)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('texture-free')

    writeFileSync(file, glbWithJson(raw, byteLength))
    expect(findForbidden(site).models).toMatchObject([{ path, reason: expect.stringContaining('EXT_meshopt_compression') }])
  } finally { rmSync(site, { recursive: true, force: true }) }
})

it('allows valid hashed 8-layer KTX2 terrain packs under assets/terrain/ and rejects invalid or unhashed ones', () => {
  const site = mkdtempSync(join(tmpdir(), 'mira-terrain-ktx2-'))
  try {
    mkdirSync(join(site, 'assets/terrain/basis'), { recursive: true })
    writeFileSync(join(site, 'assets/terrain/alpine-512.Blg9-wQT.ktx2'), ktx2Header({ w: 512, h: 512, layers: 8, levels: 10, supercomp: 1 }))
    writeFileSync(join(site, 'assets/terrain/alpine-1k.Dk_0Vk7_.ktx2'), ktx2Header({ w: 1024, h: 1024, layers: 8, levels: 11, supercomp: 2 }))
    writeFileSync(join(site, 'assets/terrain/basis/basis_transcoder.js'), '// js')
    writeFileSync(join(site, 'assets/terrain/basis/basis_transcoder.wasm'), 'wasm')
    expect(findForbidden(site).images).toEqual([])
    expect(run(site).status).toBe(0)

    writeFileSync(join(site, 'assets/terrain/alpine-unhashed.ktx2'), ktx2Header())
    writeFileSync(join(site, 'assets/terrain/alpine-bad.a1b2c3d4.ktx2'), ktx2Header({ w: 2048, h: 2048, layers: 4, levels: 1, supercomp: 0 }))
    const found = findForbidden(site)
    expect(found.images.map((f: { path: string }) => f.path).sort()).toEqual([
      'assets/terrain/alpine-bad.a1b2c3d4.ktx2',
      'assets/terrain/alpine-unhashed.ktx2',
    ])
    const result = run(site)
    expect(result.status).toBe(1)
    expect(result.stderr).toContain('layerCount 4')
  } finally { rmSync(site, { recursive: true, force: true }) }
})

it('rejects cliff GLBs and KTX2 arrays under assets/terrain/cliffs/ now that the hero cliff kit is gone (#957)', () => {
  const site = mkdtempSync(join(tmpdir(), 'mira-cliff-kit-'))
  try {
    mkdirSync(join(site, 'assets/terrain/cliffs'), { recursive: true })
    writeFileSync(
      join(site, 'assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb'),
      glbWithJson({ asset: { version: '2.0' }, extensionsUsed: ['KHR_mesh_quantization', 'EXT_meshopt_compression'] }),
    )
    writeFileSync(
      join(site, 'assets/terrain/cliffs/alpine-cliff-maps.a1b2c3d4.ktx2'),
      ktx2Header({ w: 1024, h: 1024, layers: 2, levels: 11, supercomp: 1 }),
    )
    const found = findForbidden(site)
    expect(found.models.map((f: { path: string }) => f.path)).toEqual(['assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb'])
    expect(found.images.map((f: { path: string }) => f.path)).toEqual(['assets/terrain/cliffs/alpine-cliff-maps.a1b2c3d4.ktx2'])
    expect(run(site).status).toBe(1)
  } finally { rmSync(site, { recursive: true, force: true }) }
})

it('fails a built site whose share tags name a card it does not ship, or one of another size', () => {
  const site = mkdtempSync(join(tmpdir(), 'mira-card-'))
  try {
    writeFileSync(join(site, 'index.html'), PAGE)
    expect(run(site).status).toBe(1)
    mkdirSync(join(site, 'brand')); writeFileSync(join(site, 'brand/share-0123abcd.png'), pngHeader(1200, 600))
    const result = run(site)
    expect(result.status).toBe(1); expect(result.stderr).toContain('share-0123abcd.png')
  } finally { rmSync(site, { recursive: true, force: true }) }
})

it('fails on any audio file and any bitmap no platform requires, and names them', () => {
  put('audio/SpaceStation.mp3'); put('assets/Wind.WAV'); put('models/textures/armor-scales.jpg')
  const found = findForbidden(dir)
  expect(found.audio.map((f: { path: string }) => f.path).sort()).toEqual(['assets/Wind.WAV', 'audio/SpaceStation.mp3'])
  expect(found.images.map((f: { path: string }) => f.path)).toEqual(['models/textures/armor-scales.jpg'])
  const result = run(dir)
  expect(result.status).toBe(1)
  expect(result.stderr).toContain('audio/SpaceStation.mp3'); expect(result.stderr).toContain('models/textures/armor-scales.jpg')
})

it('lets the Welcome pictures through, and nothing else in their folder', () => {
  const pictures = mkdtempSync(join(tmpdir(), 'mira-welcome-'))
  try {
    for (const path of ['welcome/lava-night-640.webp', 'welcome/lava-night-1280.webp', 'welcome/lava-night.jpg', 'welcome/big-3840.webp', 'other/lava-night-1280.webp']) {
      mkdirSync(join(pictures, path, '..'), { recursive: true }); writeFileSync(join(pictures, path), 'x')
    }
    expect(findForbidden(pictures).images.map((f: { path: string }) => f.path).sort()).toEqual(['other/lava-night-1280.webp', 'welcome/big-3840.webp', 'welcome/lava-night-640.webp', 'welcome/lava-night.jpg'])
  } finally { rmSync(pictures, { recursive: true, force: true }) }
})

it('a waiver lets one named file through and says so; audio still fails', () => {
  const result = run(dir, '--allow', 'models/textures/armor-scales.jpg')
  expect(result.status).toBe(1)
  expect(result.stdout).toContain('waived by --allow'); expect(result.stderr).not.toContain('armor-scales.jpg')
})

it('no audio file is tracked anywhere in the repository', () => {
  const tracked = execFileSync('git', ['ls-files', '-z'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 }).split('\0').filter((f) => AUDIO.test(f))
  expect(tracked, `Recorded audio does not ship. Synthesise it (src/audio):\n${tracked.join('\n')}`).toEqual([])
})

it('no audio data is embedded in source either', () => {
  let sources: string[] = []
  try {
    sources = execFileSync('git', ['grep', '-lIE', 'data:audio/[a-z0-9.+-]+;base64,', '--', 'src', 'shared', 'server', 'index.html'], { encoding: 'utf8' }).split('\n').filter(Boolean)
  } catch (error) {
    // git grep exits 1 when nothing matches, which is the passing case.
    if ((error as { status?: number }).status !== 1) throw error
  }
  expect(sources).toEqual([])
})
