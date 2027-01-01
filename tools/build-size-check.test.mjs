import assert from 'node:assert/strict'
import { randomFillSync } from 'node:crypto'
import { gzipSync } from 'node:zlib'
import { findForbidden } from './check-shipped-assets.mjs'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { LIMITS, MODEL_LOADERS, checkBuildSize, formatReport, limitsTable, statedSize } from './build-size-check.mjs'

function makeDist(files) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-build-size-'))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
}

/** Build a valid GLB v2 binary buffer with the given glTF JSON root and optional BIN payload. */
function makeGlb(gltf, binBytes = 0) {
  const rawJson = Buffer.from(JSON.stringify(gltf), 'utf8')
  const jsonPad = (4 - (rawJson.length % 4)) % 4
  const jsonChunk = Buffer.concat([rawJson, Buffer.alloc(jsonPad, 0x20)])
  const binPad = binBytes > 0 ? (4 - (binBytes % 4)) % 4 : 0
  const hasBin = binBytes > 0
  const totalLen = 12 + 8 + jsonChunk.length + (hasBin ? 8 + binBytes + binPad : 0)
  const buf = Buffer.alloc(totalLen)
  buf.writeUInt32LE(0x46546c67, 0) // "glTF"
  buf.writeUInt32LE(2, 4)
  buf.writeUInt32LE(totalLen, 8)
  buf.writeUInt32LE(jsonChunk.length, 12)
  buf.writeUInt32LE(0x4e4f534a, 16) // "JSON"
  jsonChunk.copy(buf, 20)
  if (hasBin) {
    const off = 20 + jsonChunk.length
    buf.writeUInt32LE(binBytes + binPad, off)
    buf.writeUInt32LE(0x004e4942, off + 4) // "BIN\0"
    buf.fill(0x55, off + 8, off + 8 + binBytes)
  }
  return buf
}

const VALID_VEHICLE_GLTF = {
  asset: { version: '2.0' },
  extensionsUsed: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
  extensionsRequired: ['KHR_mesh_quantization', 'EXT_meshopt_compression'],
  buffers: [{ byteLength: 64 }],
  bufferViews: [{ extensions: { EXT_meshopt_compression: { buffer: 0, byteLength: 64 } } }],
}

/** Build a minimal KTX2 header + payload buffer for terrain PBR pack gate tests. */
function makeKtx2({ width = 512, height = 512, layers = 8, faces = 1, levels = 10, supercomp = 1, totalBytes = 64 } = {}) {
  const buf = Buffer.alloc(Math.max(64, totalBytes))
  Buffer.from([0xab, 0x4b, 0x54, 0x58, 0x20, 0x32, 0x30, 0xbb, 0x0d, 0x0a, 0x1a, 0x0a]).copy(buf, 0)
  buf.writeUInt32LE(width, 20)
  buf.writeUInt32LE(height, 24)
  buf.writeUInt32LE(0, 28)
  buf.writeUInt32LE(layers, 32)
  buf.writeUInt32LE(faces, 36)
  buf.writeUInt32LE(levels, 40)
  buf.writeUInt32LE(supercomp, 44)
  return buf
}

describe('build-size-check (#476)', () => {
  it('passes a clean lightweight dist/ and ignores .map and v/', () => {
    const dir = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/index.js': 'console.log("ok")',
      'assets/index.js.map': Buffer.alloc(40 * 1024 * 1024, 0x41),
      'v/26.11.1503/assets/old.mp4': Buffer.alloc(1024, 0x42),
      'welcome/jet-formation-anim-1280.webp': Buffer.alloc(32 * 1024, 0x11),
      'brand/share-1234abcd.png': Buffer.alloc(280 * 1024, 0x22),
      'v/26.11.1503/models/vehicles/cyber-standard.glb': Buffer.alloc(512 * 1024, 0x33),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, true, formatReport(res))
      assert.equal(res.files, 4)
      assert.match(formatReport(res), /BUILD SIZE OK/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects any embedded video or gif binary in dist/', () => {
    const dir = makeDist({
      'assets/clip-1234.mp4': Buffer.alloc(4096, 0x01),
      'assets/preview.webm': Buffer.alloc(1024, 0x02),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.equal(res.violations.length, 2)
      assert.match(res.violations[0], /forbidden video\/animation binary/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports even tiny GLBs in nested game and laboratory assets', () => {
    const game = 'assets/models/unreferenced.glb'
    const lab = 'assets/lab/models/unreferenced.GLB'
    const dir = makeDist({ [game]: 'x', [lab]: 'x' })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.deepEqual(res.violations.sort(), [game, lab].map(path => `forbidden GLB in dist/: ${path} (1 B)`).sort())
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows a small texture-free meshopt vehicle GLB under assets/vehicles/', () => {
    const glb = makeGlb(VALID_VEHICLE_GLTF, 16 * 1024)
    const dir = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/vehicles/omega-base.a1b2c3d4.glb': glb,
      'assets/omega-base.x1y2z3w4.js': 'export default "/assets/vehicles/omega-base.a1b2c3d4.glb"',
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, true, formatReport(res))
      assert.equal(res.categories.glb.files, 1)
      assert.equal(res.categories.glb.raw, glb.length)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('checks the raw and gzip caps independently in both asset gates', () => {
    const path = 'assets/vehicles/cyber-base.a1b2c3d4.glb'
    const overhead = makeGlb(VALID_VEHICLE_GLTF, 64).length - 64
    const atLimit = makeGlb(VALID_VEHICLE_GLTF, LIMITS.maxVehicleGlbBytes - overhead)
    const noisy = makeGlb(VALID_VEHICLE_GLTF, 300 * 1024)
    randomFillSync(noisy, overhead)
    for (const [glb, failure] of [
      [atLimit, null],
      [makeGlb(VALID_VEHICLE_GLTF, LIMITS.maxVehicleGlbBytes - overhead + 4), 'raw ceiling'],
      [noisy, 'gzip ceiling'],
    ]) {
      const dir = makeDist({ [path]: glb, 'assets/loader.js': `export default "/${path}"` })
      try {
        const result = checkBuildSize(dir)
        assert.equal(result.ok, !failure, formatReport(result))
        assert.equal(findForbidden(dir).models.length, failure ? 1 : 0)
        if (failure) assert.ok(result.violations.some(v => v.includes(failure)))
        if (glb === noisy) {
          const gzip = gzipSync(glb, { level: 6 }).length
          assert.ok(checkBuildSize(dir, { ...LIMITS, maxVehicleGlbGzipBytes: gzip }).ok)
          assert.equal(checkBuildSize(dir, { ...LIMITS, maxVehicleGlbGzipBytes: gzip - 1 }).ok, false)
        }
      } finally {
        rmSync(dir, { recursive: true, force: true })
      }
    }
  })

  it('rejects other names and declarations without compressed buffer views', () => {
    const dir = makeDist({
      'assets/vehicles/jet-base.a1b2c3d4.glb': makeGlb(VALID_VEHICLE_GLTF, 64),
      'assets/vehicles/cyber-base.a1b2c3d4.glb': makeGlb({ ...VALID_VEHICLE_GLTF, bufferViews: [] }, 64),
      'assets/loader.js': 'export default ["jet-base.a1b2c3d4.glb", "cyber-base.a1b2c3d4.glb"]',
    })
    try {
      assert.equal(findForbidden(dir).models.length, 2)
      const { violations } = checkBuildSize(dir)
      assert.ok(violations.some(v => v.includes('forbidden GLB') && v.includes('jet-base')))
      assert.ok(violations.some(v => v.includes('cyber-base') && v.includes('buffer view')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('retains the 1.2 MiB aggregate raw cap', () => {
    const chunk = makeGlb(VALID_VEHICLE_GLTF, 220 * 1024)
    const files = {}
    for (const name of ['omega-base', 'omega-standard', 'omega-behemoth', 'omega-tracks', 'omega-leviathan', 'cyber-base']) {
      files[`assets/vehicles/${name}.a1b2c3d4.glb`] = chunk
    }
    files['assets/loader.js'] = JSON.stringify(Object.keys(files))
    const dirTotal = makeDist(files)
    try {
      const res = checkBuildSize(dirTotal)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('total vehicle GLBs')))
    } finally {
      rmSync(dirTotal, { recursive: true, force: true })
    }
  })

  it('rejects textured, uncompressed, Draco, or unhashed vehicle GLBs', () => {
    const dir = makeDist({
      'assets/vehicles/omega-base.a1b2c3d4.glb': makeGlb({
        ...VALID_VEHICLE_GLTF,
        images: [{ mimeType: 'image/png', bufferView: 0 }],
        textures: [{ source: 0 }],
      }, 64),
      'assets/vehicles/omega-standard.a1b2c3d4.glb': makeGlb({ asset: { version: '2.0' } }, 64),
      'assets/vehicles/omega-tracks.a1b2c3d4.glb': makeGlb({
        asset: { version: '2.0' },
        extensionsUsed: ['KHR_draco_mesh_compression'],
      }, 64),
      'assets/vehicles/omega-unhashed.glb': makeGlb(VALID_VEHICLE_GLTF, 64),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('omega-base.a1b2c3d4.glb') && v.includes('embedded image')))
      assert.ok(res.violations.some(v => v.includes('omega-base.a1b2c3d4.glb') && v.includes('texture')))
      assert.ok(res.violations.some(v => v.includes('omega-standard.a1b2c3d4.glb') && v.includes('EXT_meshopt_compression')))
      assert.ok(res.violations.some(v => v.includes('omega-tracks.a1b2c3d4.glb') && v.includes('KHR_draco_mesh_compression')))
      assert.ok(res.violations.some(v => v.includes('forbidden GLB in dist/: assets/vehicles/omega-unhashed.glb')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('allows valid hashed terrain KTX2 packs and Basis transcoder under assets/terrain/', () => {
    const mobile = makeKtx2({ width: 512, height: 512, layers: 8, levels: 10, supercomp: 1, totalBytes: 400 * 1024 })
    const desktop = makeKtx2({ width: 1024, height: 1024, layers: 8, levels: 11, supercomp: 1, totalBytes: 1200 * 1024 })
    const dir = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/terrain/alpine-512.Blg9-wQT.ktx2': mobile,
      'assets/terrain/alpine-1k.Dk_0Vk7_.ktx2': desktop,
      'assets/terrain/basis/basis_transcoder.js': '// transcoder',
      'assets/terrain/basis/basis_transcoder.wasm': Buffer.alloc(1024, 0x42),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, true, formatReport(res))
      assert.equal(res.categories.terrain.files, 4)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('reports the ground packs total without a ceiling and leaves packs out of the build total (#926)', () => {
    // Five biomes at the per-download ceilings: 10.4 MiB of packs, far over the old 2.5 MiB total.
    const files = { 'index.html': '<!doctype html><title>Mira</title>' }
    for (const biome of ['alpine', 'tropic', 'ember', 'dune', 'frost']) {
      files[`assets/terrain/${biome}-512.a1b2c3d4.ktx2`] = makeKtx2({ width: 512, height: 512, layers: 8, levels: 10, supercomp: 1, totalBytes: LIMITS.maxTerrainKtx2MobileBytes })
      files[`assets/terrain/${biome}-1k.a1b2c3d4.ktx2`] = makeKtx2({ width: 1024, height: 1024, layers: 8, levels: 11, supercomp: 1, totalBytes: LIMITS.maxTerrainKtx2DesktopBytes })
    }
    const dir = makeDist(files)
    try {
      const packBytes = 5 * (LIMITS.maxTerrainKtx2MobileBytes + LIMITS.maxTerrainKtx2DesktopBytes)
      // A build ceiling far below the packs alone still passes: packs are not counted against it.
      const res = checkBuildSize(dir, { ...LIMITS, maxTotalRawBytes: 64 * 1024, maxTotalGzipBytes: 64 * 1024 })
      assert.equal(res.ok, true, formatReport(res))
      assert.equal(res.terrainPacks.raw, packBytes)
      assert.equal(res.totalRaw - res.gatedRaw, packBytes)
      assert.match(formatReport(res), /TERRAIN PACKS: 5 packs \(10 files\), 10\.43 MiB total \(reported, no ceiling\) \| largest phone download 600\.0 KiB \(limit 600\.0 KiB\) \| largest desktop download 1\.50 MiB \(limit 1\.50 MiB\)/)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects stray, malformed, or oversized terrain KTX2 packs', () => {
    const dir = makeDist({
      'assets/terrain/alpine-unhashed.ktx2': makeKtx2(),
      'assets/terrain/alpine-bad.a1b2c3d4.ktx2': makeKtx2({ width: 2048, height: 2048, layers: 4, levels: 1, supercomp: 0 }),
      'assets/terrain/alpine-512-big.a1b2c3d4.ktx2': makeKtx2({ width: 512, height: 512, totalBytes: LIMITS.maxTerrainKtx2MobileBytes + 64 }),
      'assets/terrain/alpine-1k-big.a1b2c3d4.ktx2': makeKtx2({ width: 1024, height: 1024, totalBytes: LIMITS.maxTerrainKtx2DesktopBytes + 64 }),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('forbidden KTX2 in dist/: assets/terrain/alpine-unhashed.ktx2')))
      assert.ok(res.violations.some(v => v.includes('alpine-bad.a1b2c3d4.ktx2') && v.includes('layerCount 4')))
      assert.ok(res.violations.some(v => v.includes('terrain mobile KTX2 exceeds')))
      assert.ok(res.violations.some(v => v.includes('terrain desktop KTX2 exceeds')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('rejects every GLB and KTX2 under assets/terrain/cliffs/ now that the hero cliff kit is gone (#957)', () => {
    const dir = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb': makeGlb(VALID_VEHICLE_GLTF, 32 * 1024),
      'assets/terrain/cliffs/alpine-cliff-maps.i9j0k1l2.ktx2': makeKtx2({ width: 1024, height: 1024, layers: 2, levels: 11, supercomp: 1 }),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('forbidden GLB in dist/: assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb')))
      assert.ok(res.violations.some(v => v.includes('forbidden KTX2 in dist/: assets/terrain/cliffs/alpine-cliff-maps.i9j0k1l2.ktx2')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  // The bug this catches (#1025): a model file rides in every build and no player can ever load it,
  // as four cliff meshes did until #957, or the first page fetches one before the lobby is up.
  it('rejects a model file no deployed script names, and a page that names one', () => {
    const glb = makeGlb(VALID_VEHICLE_GLTF, 16 * 1024)
    const orphan = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/vehicles/omega-base.a1b2c3d4.glb': glb,
      'assets/main.x1y2z3w4.js': 'console.log("no model here")',
    })
    const preloaded = makeDist({
      'index.html': '<!doctype html><link rel="preload" href="/assets/vehicles/omega-base.a1b2c3d4.glb" as="fetch">',
      'assets/vehicles/omega-base.a1b2c3d4.glb': glb,
      'assets/omega-base.x1y2z3w4.js': 'export default "/assets/vehicles/omega-base.a1b2c3d4.glb"',
    })
    try {
      const lost = checkBuildSize(orphan)
      assert.equal(lost.ok, false)
      assert.deepEqual(lost.violations, ['model file nothing requests in dist/: assets/vehicles/omega-base.a1b2c3d4.glb (no deployed script names it; remove it or load it)'])
      const early = checkBuildSize(preloaded)
      assert.equal(early.ok, false)
      assert.deepEqual(early.violations, ['index.html names a model file (/assets/vehicles/omega-base.a1b2c3d4.glb); the first download must request none'])
    } finally {
      rmSync(orphan, { recursive: true, force: true })
      rmSync(preloaded, { recursive: true, force: true })
    }
  })

  it('rejects oversized images and oversized total raw/gzip', () => {
    const dir = makeDist({
      'welcome/huge.webp': Buffer.alloc(LIMITS.maxImageBytes + 64, 0x66),
      'brand/share-abcdef01.png': Buffer.alloc(LIMITS.maxShareCardBytes + 64, 0x77),
    })
    try {
      const res = checkBuildSize(dir, {
        ...LIMITS,
        maxTotalRawBytes: 512 * 1024,
        maxTotalGzipBytes: 512,
      })
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('image exceeds')))
      assert.ok(res.violations.some(v => v.includes('share card exceeds')))
      assert.ok(res.violations.some(v => v.includes('total deployed raw size')))
      assert.ok(res.violations.some(v => v.includes('total deployed gzip size')))
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

// The bug this catches: an agent file or the standard states a limit the gate does not enforce, so a
// reader plans to a number that is wrong. On 24 December 2026 the gate printed 23.50 and 10.50 MiB (10.00 since #1000)
// while a copy of AGENTS.md still said 21.0 and 8.2.
describe('the stated limits are the enforced ones', () => {
  const root = join(fileURLToPath(import.meta.url), '..', '..')
  const text = rel => readFileSync(join(root, rel), 'utf8')
  const s = key => statedSize(LIMITS[key])

  it('every limit has a row in the table the standard carries', () => {
    const table = limitsTable()
    for (const key of Object.keys(LIMITS)) {
      const cells = `| \`<= ${s(key)}\` | \`LIMITS.${key}\` |`
      assert.ok(table.includes(cells), `missing or incorrect limit for ${key}`)
    }
    assert.match(table, /\| Everything deployed except biome ground packs, raw \| `<= 23\.5 MiB` \|/)
    assert.match(table, /`\.mp4`, `\.mov`, `\.webm`, `\.avi`, `\.gif`\) \| `0` \|/)
    assert.throws(() => limitsTable({ maxNewThingBytes: 1 }), /no entry in LIMIT_LABELS/)
    assert.ok(text('docs/PERFORMANCE-STANDARDS.md').includes(table), 'the standard does not carry the current table: run node tools/living-docs.mjs sync')
  })

  it('the scoped guides quote the enforced vehicle and terrain limits', () => {
    const stated = {
      'src/vehicles/AGENTS.md': [`\`<= ${s('maxVehicleGlbGzipBytes')}\` gzip and \`<= ${s('maxVehicleGlbBytes')}\` raw per file, \`<= ${s('maxTotalVehicleGlbBytes')}\` total`],
      'src/world/AGENTS.md': [`(\`<= ${s('maxTerrainKtx2MobileBytes')}\`) vs desktop \`1024\` (\`<= ${s('maxTerrainKtx2DesktopBytes')}\`)`],
    }
    for (const [rel, phrases] of Object.entries(stated)) {
      for (const phrase of phrases) assert.ok(text(rel).includes(phrase), `${rel} does not say: ${phrase}`)
    }
  })

  it('no document states a different total', () => {
    const totals = { raw: s('maxTotalRawBytes'), gzip: s('maxTotalGzipBytes') }
    for (const rel of ['AGENTS.md', 'docs/PERFORMANCE-STANDARDS.md', 'ops/DECISIONS.md', 'ops/RELEASE.md', 'ops/RELEASE-PERFORMANCE.md', 'README.md', '.claude/skills/mira-performance/SKILL.md']) {
      for (const [, size, kind] of text(rel).matchAll(/<= ?([\d.]+ MiB)`? (raw|gzip)\b/g)) {
        assert.equal(size, totals[kind], `${rel} states a ${kind} total of ${size}; the gate enforces ${totals[kind]}`)
      }
    }
  })

  // The bug this catches (#1025): a new source file starts loading a model file nobody approved.
  it('only the approved loaders import a model file', () => {
    const importsModel = /(?:from\s+|import\s*\(?\s*)['"][^'"]+\.glb(\?url)?['"]|import\.meta\.glob[^)]*\.glb|new URL\([^)]*\.glb/
    const found = []
    const visit = dir => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`
        if (entry.isDirectory()) visit(rel)
        else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && importsModel.test(text(rel))) found.push(rel)
      }
    }
    visit('src')
    assert.deepEqual(found.filter(path => !MODEL_LOADERS.includes(path)), [])
    assert.deepEqual(found, ['src/vehicles/omega/stockBase.ts'], 'Cyber is still staged for review')
  })
})
