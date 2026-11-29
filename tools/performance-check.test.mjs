import { test } from 'node:test'
import assert from 'node:assert/strict'
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import {
  MATRIX_SCENES,
  MATRIX_TIERS,
  checkMatrixTimeout,
  installRawCollector,
  judgePacing,
  mergeMatrixResults,
  parseShard,
  selectMatrixCells,
  summarizeFrames,
} from './performance-check.mjs'
import { runVehicleLifetimeProbe } from './vehicle-lifetime-probe.mjs'

test('summarizeFrames and judgePacing handle clean and missed intervals', () => {
  const clean = summarizeFrames([
    { frameMs: 16.5, targetBudgetMs: 16.67, hidden: false },
    { frameMs: 16.7, targetBudgetMs: 16.67, hidden: false },
  ])
  assert.equal(clean.frames, 2)
  assert.equal(clean.noFrameOver2x, true)

  const over = summarizeFrames([
    { frameMs: 16.5, targetBudgetMs: 16.67, hidden: false },
    { frameMs: 40.0, targetBudgetMs: 16.67, hidden: false },
  ])
  assert.equal(over.over2x, 1)
  assert.equal(over.noFrameOver2x, false)

  const gaps = Array.from({ length: 180 }, () => 16.67)
  const paced = judgePacing(gaps, 16.67, 3000)
  assert.equal(paced.valid, true)
  const slow = judgePacing(gaps.map(() => 40), 16.67, 3000)
  assert.equal(slow.valid, false)
})

test('installRawCollector tracks node builds, shader stages, and resets per-frame counters cleanly', () => {
  const prevWindow = globalThis.window
  const prevDocument = globalThis.document
  const prevInnerWidth = globalThis.innerWidth
  const prevInnerHeight = globalThis.innerHeight
  const prevDpr = globalThis.devicePixelRatio
  const prevLocalStorage = globalThis.localStorage

  const mockWindow = {}
  const listeners = new Map()
  const mockDocument = {
    hidden: false,
    addEventListener(name, fn) { listeners.set(name, fn) },
  }
  globalThis.window = mockWindow
  globalThis.document = mockDocument
  globalThis.innerWidth = 1280
  globalThis.innerHeight = 720
  globalThis.devicePixelRatio = 1
  globalThis.localStorage = { getItem: () => null }

  try {
    installRawCollector()
    assert.ok(mockWindow.performanceMatrix)
    assert.equal(mockWindow.performanceMatrix.gpuTiming.enabled, false)

    // Pre-renderer lobby assignment (main.ts assigns window.mira twice) must not throw or hook prematurely.
    mockWindow.mira = { game: { quality: {} } }
    assert.equal(mockWindow.performanceMatrix.initial, null)

    const backend = {
      device: { adapterInfo: null, limits: { maxTextureDimension2D: 8192 } },
      createNodeBuilder() {
        return {
          material: { id: 7, name: 'SeaWater', type: 'MeshStandardNodeMaterial' },
          object: { name: 'sea' },
          build() { return 'built' },
        }
      },
      createProgram() { return 'prog' },
      createRenderPipeline() { return 'pipe' },
      updateTexture() {},
    }
    const renderer = {
      backend,
      info: { frame: 10, render: { frameCalls: 42 } },
      render() {},
    }
    const quality = {
      governor: { level: 3, rung: 0, auto: false, levelPinned: true, settings: { a: 1 }, targetMs: 16.67 },
      adapterProbe: 'ok',
      getQualityState: () => ({ level: 3 }),
      frame() {},
    }
    const game = {
      backend: 'webgpu',
      frames: 100,
      canvas: { width: 1280, height: 720 },
      camera: { position: { x: 1, y: 2, z: 3 } },
      scene: {},
      renderer,
      quality,
      performance: { firstFrameMs: 420 },
      input: { external: { y: 0, x: 0 } },
    }
    const mira = {
      game,
      terrain: { liquidKindAt: () => null },
      player: { body: { translation: () => ({ x: 0, y: 0, z: 0 }) } },
      bots: { vehicles: [] },
    }
    mockWindow.mira = mira

    const raw = mockWindow.performanceMatrix
    assert.equal(raw.initial.nodeBuildTracking, true)
    assert.equal(listeners.has('visibilitychange'), true)

    // Frame 1: trigger node build, program, pipeline
    const builder = backend.createNodeBuilder()
    assert.equal(builder.build(), 'built')
    backend.createProgram()
    backend.createRenderPipeline()
    quality.frame({ frameMs: 16.2 }, false)

    assert.equal(raw.frames.length, 1)
    assert.equal(raw.frames[0].gameFrame, 100)
    assert.equal(raw.frames[0].rendererFrame, 10)
    assert.equal(raw.frames[0].rendererCalls, 42)
    assert.equal(raw.frames[0].shaderStageCalls, 1)
    assert.equal(raw.frames[0].pipelines, 1)
    assert.equal(raw.frames[0].nodeBuilds.length, 1)
    assert.equal(raw.frames[0].nodeBuilds[0].material, 'SeaWater')
    assert.ok(raw.frames[0].nodeBuildMs >= 0)

    // Frame 2: counters reset cleanly
    game.frames = 101
    renderer.info.frame = 11
    renderer.info.render.frameCalls = 30
    quality.frame({ frameMs: 15.8 }, true)

    assert.equal(raw.frames.length, 2)
    assert.equal(raw.frames[1].gameFrame, 101)
    assert.equal(raw.frames[1].shaderStageCalls, 0)
    assert.equal(raw.frames[1].pipelines, 0)
    assert.equal(raw.frames[1].nodeBuilds.length, 0)
    assert.equal(raw.frames[1].nodeBuildMs, 0)
  } finally {
    globalThis.window = prevWindow
    globalThis.document = prevDocument
    globalThis.innerWidth = prevInnerWidth
    globalThis.innerHeight = prevInnerHeight
    globalThis.devicePixelRatio = prevDpr
    globalThis.localStorage = prevLocalStorage
  }
})

test('vehicle-lifetime-probe exports runVehicleLifetimeProbe', () => {
  assert.equal(typeof runVehicleLifetimeProbe, 'function')
})

test('parseShard and selectMatrixCells partition 30 cells disjointly across shards', () => {
  assert.deepEqual(parseShard('2/3'), { index: 2, total: 3 })
  assert.throws(() => parseShard('0/3'))
  assert.throws(() => parseShard('4/3'))
  assert.throws(() => parseShard('bad'))

  const all = selectMatrixCells(MATRIX_TIERS, MATRIX_SCENES)
  assert.equal(all.length, 30)
  const sharded = [1, 2, 3].flatMap((i) => selectMatrixCells(MATRIX_TIERS, MATRIX_SCENES, { index: i, total: 3 }))
  assert.deepEqual(sharded.map((c) => c.id), all.map((c) => c.id))
  assert.equal(new Set(sharded.map((c) => c.id)).size, 30)
})

test('checkMatrixTimeout blocks short limits for full matrices and accepts 7200 or 10-cell shards', () => {
  assert.equal(checkMatrixTimeout(30, {}).ok, false)
  assert.equal(checkMatrixTimeout(30, { MIRA_HEAVY_TIMEOUT_S: '1800' }).ok, false)
  assert.equal(checkMatrixTimeout(30, { MIRA_HEAVY_TIMEOUT_S: '7200' }).ok, true)
  assert.equal(checkMatrixTimeout(30, { MIRA_HEAVY_TIMEOUT_S: '0' }).ok, true)
  assert.equal(checkMatrixTimeout(30, { MIRA_HEAVY_TIMEOUT_S: '1800' }, { allowShortTimeout: true }).ok, true)
  assert.equal(checkMatrixTimeout(10, {}).ok, true)
})

test('mergeMatrixResults preserves completed cells atomically and strips raw samples', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-matrix-merge-'))
  try {
    const allCells = selectMatrixCells([0, 1], ['lobby', 'spawn'])
    writeFileSync(join(dir, 'lobby-tier0.json'), JSON.stringify({
      id: 'lobby-tier0',
      scene: 'lobby',
      tier: 0,
      intervalsQualified: true,
      gate: true,
      errors: [],
      raw: { frames: [1, 2, 3] },
      pacing: { valid: true, before: { p50: 16.6, gaps: [16, 17] }, after: { p50: 16.7, gaps: [16, 17] } },
    }))
    writeFileSync(join(dir, 'spawn-tier0.json'), JSON.stringify({
      id: 'spawn-tier0',
      scene: 'spawn',
      tier: 0,
      intervalsQualified: false,
      gate: false,
      errors: [{ type: 'harness', message: 'timeout' }],
      pacing: { valid: false, before: { gaps: [30] }, after: { gaps: [30] } },
    }))
    const summary = mergeMatrixResults(dir, allCells, { source: 'abc123', driveSeconds: 3 })
    assert.equal(summary.expected, 4)
    assert.equal(summary.completed, 2)
    assert.equal(summary.gatePassed, 1)
    assert.equal(summary.failedCells, 1)
    assert.equal(summary.unqualifiedCells, 1)
    assert.equal(summary.results[0].raw, undefined)
    assert.equal(summary.results[0].pacing.before.gaps, undefined)
    const onDisk = JSON.parse(readFileSync(join(dir, 'results.json'), 'utf8'))
    assert.equal(onDisk.completed, 2)
    assert.equal(onDisk.errors.length, 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

