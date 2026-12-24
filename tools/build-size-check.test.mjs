import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import * as shippedAssets from './check-shipped-assets.mjs'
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
  buffers: [{ byteLength: 64 }],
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

  it('rejects oversized (>250 KiB) vehicle GLBs and >1.2 MiB total vehicle GLBs', () => {
    const oversized = makeGlb(VALID_VEHICLE_GLTF, LIMITS.maxVehicleGlbBytes + 64)
    const dirSingle = makeDist({ 'assets/vehicles/omega-huge.a1b2c3d4.glb': oversized })
    try {
      const res = checkBuildSize(dirSingle)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('vehicle GLB exceeds')))
    } finally {
      rmSync(dirSingle, { recursive: true, force: true })
    }

    // 6 files x 220 KiB = 1.32 MiB > 1.2 MiB total vehicle GLB ceiling (each individually <= 250 KiB).
    const chunk = makeGlb(VALID_VEHICLE_GLTF, 220 * 1024)
    const files = {}
    for (let i = 0; i < 6; i++) files[`assets/vehicles/omega-part${i}.a1b2c3d${i}.glb`] = chunk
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
      'assets/vehicles/omega-tex.a1b2c3d4.glb': makeGlb({
        ...VALID_VEHICLE_GLTF,
        images: [{ mimeType: 'image/png', bufferView: 0 }],
        textures: [{ source: 0 }],
      }, 64),
      'assets/vehicles/omega-raw.a1b2c3d4.glb': makeGlb({ asset: { version: '2.0' } }, 64),
      'assets/vehicles/omega-draco.a1b2c3d4.glb': makeGlb({
        asset: { version: '2.0' },
        extensionsUsed: ['KHR_draco_mesh_compression'],
      }, 64),
      'assets/vehicles/omega-unhashed.glb': makeGlb(VALID_VEHICLE_GLTF, 64),
    })
    try {
      const res = checkBuildSize(dir)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('omega-tex.a1b2c3d4.glb') && v.includes('embedded image')))
      assert.ok(res.violations.some(v => v.includes('omega-tex.a1b2c3d4.glb') && v.includes('texture')))
      assert.ok(res.violations.some(v => v.includes('omega-raw.a1b2c3d4.glb') && v.includes('EXT_meshopt_compression')))
      assert.ok(res.violations.some(v => v.includes('omega-draco.a1b2c3d4.glb') && v.includes('KHR_draco_mesh_compression')))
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

  it('allows valid hashed terrain cliff kit GLBs and KTX2 arrays under assets/terrain/cliffs/ and enforces ceilings', () => {
    const faceGlb = makeGlb(VALID_VEHICLE_GLTF, 32 * 1024)
    const wingGlb = makeGlb(VALID_VEHICLE_GLTF, 22 * 1024)
    const mapsKtx2 = makeKtx2({ width: 1024, height: 1024, layers: 2, levels: 11, supercomp: 1, totalBytes: 500 * 1024 })
    const okDir = makeDist({
      'index.html': '<!doctype html><title>Mira</title>',
      'assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb': faceGlb,
      'assets/terrain/cliffs/alpine-cliff-wing.e5f6g7h8.glb': wingGlb,
      'assets/terrain/cliffs/alpine-cliff-maps.i9j0k1l2.ktx2': mapsKtx2,
      'assets/cliffs.x1y2z3w4.js': 'const urls = ["/assets/terrain/cliffs/alpine-cliff-face.a1b2c3d4.glb", "/assets/terrain/cliffs/alpine-cliff-wing.e5f6g7h8.glb"]',
    })
    try {
      const res = checkBuildSize(okDir)
      assert.equal(res.ok, true, formatReport(res))
      assert.equal(res.categories.terrain.files, 3)
    } finally {
      rmSync(okDir, { recursive: true, force: true })
    }

    const badDir = makeDist({
      'assets/terrain/cliffs/alpine-unhashed.glb': faceGlb,
      'assets/terrain/cliffs/alpine-big.a1b2c3d4.glb': makeGlb(VALID_VEHICLE_GLTF, LIMITS.maxTerrainCliffGlbBytes + 64),
      'assets/terrain/cliffs/alpine-bad.a1b2c3d4.ktx2': makeKtx2({ width: 1024, height: 1024, layers: 1, levels: 11, supercomp: 1 }),
      'assets/terrain/cliffs/alpine-huge.a1b2c3d4.ktx2': makeKtx2({ width: 1024, height: 1024, layers: 2, levels: 11, supercomp: 1, totalBytes: LIMITS.maxTerrainCliffKtx2Bytes + 64 }),
    })
    try {
      const res = checkBuildSize(badDir)
      assert.equal(res.ok, false)
      assert.ok(res.violations.some(v => v.includes('forbidden GLB in dist/: assets/terrain/cliffs/alpine-unhashed.glb')))
      assert.ok(res.violations.some(v => v.includes('terrain cliff GLB exceeds')))
      assert.ok(res.violations.some(v => v.includes('layerCount 1 outside allowed 2..8')))
      assert.ok(res.violations.some(v => v.includes('terrain cliff KTX2 exceeds')))
    } finally {
      rmSync(badDir, { recursive: true, force: true })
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
// reader plans to a number that is wrong. On 24 December 2026 the gate printed 23.50 and 10.50 MiB
// while a copy of AGENTS.md still said 21.0 and 8.2.
describe('the stated limits are the enforced ones', () => {
  const root = join(fileURLToPath(import.meta.url), '..', '..')
  const text = rel => readFileSync(join(root, rel), 'utf8')
  const s = key => statedSize(LIMITS[key])

  it('every limit has a row in the table the standard carries', () => {
    const table = limitsTable()
    for (const key of Object.keys(LIMITS)) assert.ok(table.includes(`\`LIMITS.${key}\``), `no row for ${key}`)
    assert.match(table, /\| Everything deployed, raw \| `<= 23\.5 MiB` \|/)
    assert.match(table, /`\.mp4`, `\.mov`, `\.webm`, `\.avi`, `\.gif`\) \| `0` \|/)
    assert.throws(() => limitsTable({ maxNewThingBytes: 1 }), /no entry in LIMIT_LABELS/)
    assert.ok(text('docs/PERFORMANCE-STANDARDS.md').includes(table), 'the standard does not carry the current table: run node tools/living-docs.mjs sync')
  })

  it('the agent files state each limit as the gate enforces it', () => {
    const stated = {
      'AGENTS.md': [
        `\`<= ${s('maxTotalRawBytes')}\` raw / \`<= ${s('maxTotalGzipBytes')}\` gzip`,
        '`0` videos',
        `\`<= ${s('maxImageBytes')}\`/image`,
        `at most ${s('maxVehicleGlbBytes')} a file and ${s('maxTotalVehicleGlbBytes')} together`,
        `\`<= ${s('maxTerrainKtx2MobileBytes')}\` mobile / \`<= ${s('maxTerrainKtx2DesktopBytes')}\` desktop, \`<= ${s('maxTotalTerrainKtx2Bytes')}\` total`,
      ],
      'src/vehicles/AGENTS.md': [`\`<= ${s('maxVehicleGlbBytes')}\` raw per file, \`<= ${s('maxTotalVehicleGlbBytes')}\` total`],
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
    const importsModel = /from\s+['"][^'"]+\.glb(\?url)?['"]|import\.meta\.glob[^)]*\.glb|new URL\([^)]*\.glb/
    const found = []
    const visit = dir => {
      for (const entry of readdirSync(join(root, dir), { withFileTypes: true })) {
        const rel = `${dir}/${entry.name}`
        if (entry.isDirectory()) visit(rel)
        else if (/\.(ts|tsx|js|mjs)$/.test(entry.name) && importsModel.test(text(rel))) found.push(rel)
      }
    }
    visit('src')
    // The cliff kit's loader goes with the kit (#957). Until then the gates still allow its files,
    // and this test allows its loader; once that allowance is gone, so is this one.
    const allowed = [...MODEL_LOADERS, ...('TERRAIN_CLIFF_GLB' in shippedAssets ? ['src/world/terrain/heroCliffKitLoad.ts'] : [])]
    assert.deepEqual(found.sort(), allowed.filter(rel => found.includes(rel) || MODEL_LOADERS.includes(rel)).sort())
  })
})
