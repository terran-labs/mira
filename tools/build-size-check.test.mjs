import assert from 'node:assert/strict'
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { describe, it } from 'node:test'
import { LIMITS, checkBuildSize, formatReport } from './build-size-check.mjs'

function makeDist(files) {
  const dir = mkdtempSync(join(tmpdir(), 'mira-build-size-'))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    mkdirSync(join(full, '..'), { recursive: true })
    writeFileSync(full, content)
  }
  return dir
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
