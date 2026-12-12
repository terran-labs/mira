import test from 'node:test'
import assert from 'node:assert/strict'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { compare, drawnDecisions, driveWindow, entryWarmth, identifyBuild, installPipelineTrace, missingReadiness, options, ordinaryDrops, runExitCode, summarize, travel, validDisplay, webglLobby } from './hitch-bench.mjs'

test('default fixture and explicit single-renderer controls', () => {
  const defaults = options([])
  assert.deepEqual(defaults.backends, ['webgpu', 'webgl'])
  assert.deepEqual([defaults.seconds, defaults.gfx, defaults.seed, defaults.auto], [75, 4, 4, false])
  assert.equal(defaults.dpr, 1)
  assert.equal(options(['--dpr', '1.25']).dpr, 1.25)
  assert.equal(defaults.channel, 'production')
  assert.equal(defaults.drawnEffects, false)
  assert.equal(options(['--drawn-effects']).drawnEffects, true)
  const explicit = options(['--channel', 'beta', '--backend', 'webgl', '--gfx', '0', '--seconds', '90', '--seed', '123', '--auto'])
  assert.equal(explicit.channel, 'beta')
  assert.deepEqual(explicit.backends, ['webgl'])
  assert.deepEqual([explicit.seconds, explicit.gfx, explicit.seed, explicit.auto], [90, 0, 123, true])
  for (const args of [['--seconds', '59'], ['--seconds', '91'], ['--seed', '0'], ['--gfx', '5.5'], ['--backend', 'fallback'], ['--channel', 'public'], ['--out'], ['--dpr', '0'], ['--dpr', 'Infinity'], ['--dpr', 'bad'], ['--fail-on-periodic=false'], ['--unknown']]) {
    assert.throws(() => options(args))
  }
})

test('all frames determine percentiles and thresholds, long rows carry separate synchronous and correlated evidence', () => {
  const intervals = [8, 12, 16, 100, 101, 150, 151].map((intervalMs, i) => ({ intervalMs, frame: i + 1 }))
  const prior = { frame: 5, events: ['capture'], spans: [{ name: 'sky.pmrem', ms: 19 }], gpuQueueMs: 42, gpuQueueFrame: 5 }
  const entry = { type: 'long-animation-frame', startMs: 111, durationMs: 151 }
  const rows = intervals.slice(-2).map(f => ({ ...f, browserEntries: [entry], breadcrumbs: [prior], events: [],
    spans: [{ name: 'outer', ms: 8 }, { name: 'inner', ms: 6 }], unaccountedMs: 100 }))
  const result = summarize(intervals, rows)
  assert.deepEqual(result.percentilesMs, { p50: 100, p95: 151, p99: 151, max: 151 })
  assert.equal(result.countsOverMs[100], 3)
  assert.equal(result.countsOverMs[150], 1)
  assert.equal(result.hitches[0].cause, 'unknown')
  assert.deepEqual(result.hitches[0].breadcrumbs, [prior])
  assert.deepEqual(result.hitches[0].evidence.synchronous[0], { frame: 5, relation: 'preceding', name: 'sky.pmrem', ms: 19 })
  assert.equal(result.hitches[0].evidence.events[0].name, 'capture')
  assert.equal(result.hitches[2].missingDetail, true)
  assert.equal(result.rankedInclusiveSpans[0].inclusiveMs, 16)
  assert.deepEqual(result.browserEntriesOnLongFrames, [entry])
  assert.deepEqual(result.gpuQueueSamplesOnLongFramesAndBreadcrumbs, [{ frame: 5, latencyMs: 42 }])
  assert.equal(summarize([], []).percentilesMs.p99, null)
  const boundary = summarize([200, 201, 500, 501].map((intervalMs, frame) => ({ frame, intervalMs })), [])
  assert.equal(boundary.countsOverMs[200], 3)
  assert.equal(boundary.countsOverMs[500], 1)
})

test('comparison uses matched fixtures and complete renderer runs', () => {
  const base = { config: options([]), chrome: 'x', viewport: { width: 1440, height: 900 }, runs: [
    { backend: 'webgl', complete: true, display: { dpr: 1, cssWidth: 1440, cssHeight: 900, width: 1440, height: 900, rendererRatio: 1, governorRatio: 1 }, percentilesMs: { p99: 54 }, countsOverMs: { 100: 4 }, elapsedMs: 75000, driveMeters: 20 },
  ] }
  const after = structuredClone(base)
  after.runs[0].countsOverMs[100] = 1
  assert.equal(compare(base, after)[0].countDeltas[100], -3)
  assert.match(compare(base, after)[0].entryWarmth.warning, /unavailable/)
  base.runs[0].entry = { warmComplete: false, warmReasons: ['Entry warm-up timed out x1'] }
  after.runs[0].entry = { warmComplete: true, warmReasons: [] }
  assert.deepEqual(compare(base, after)[0].entryWarmth, { before: false, after: true, beforeReasons: ['Entry warm-up timed out x1'],
    afterReasons: [], warning: 'Entry warmth differs between drives' })
  after.config.dpr = 2
  assert.throws(() => compare(base, after), /dpr/)
  after.config.dpr = 1
  const display = after.runs[0].display
  after.runs[0].display = { ...display, width: 720, height: 450, rendererRatio: 0.5, governorRatio: 0.5 }
  assert.throws(() => compare(base, after), /backing/)
  after.runs[0].display = undefined
  assert.throws(() => compare(base, after), /backing/)
  after.runs[0].display = display
  after.config.auto = true
  assert.throws(() => compare(base, after), /auto/)
  after.config.auto = false
  after.config.drawnEffects = true
  assert.throws(() => compare(base, after), /drawn-effects/)
  delete after.config.drawnEffects
  after.runs[0].complete = false
  assert.throws(() => compare(base, after), /complete/)
})

test('identifies ordinary dist by its index and preserves optional release metadata', async t => {
  const dir = await mkdtemp(join(tmpdir(), 'mira-bench-dist-'))
  t.after(() => rm(dir, { recursive: true, force: true }))
  await mkdir(join(dir, 'dist'))
  const index = join(dir, 'dist/index.html')
  await writeFile(index, '<script src="/assets/main-a.js"></script>')
  const first = await identifyBuild(dir)
  assert.match(first.indexSha256, /^[a-f0-9]{64}$/)
  assert.equal(first.release, null)
  await writeFile(index, '<script src="/assets/main-b.js"></script>')
  const second = await identifyBuild(dir)
  assert.notEqual(first.indexSha256, second.indexSha256)
  const metadata = join(dir, 'dist/build.json')
  await writeFile(metadata, '{"id":"release"}')
  assert.deepEqual(await identifyBuild(dir), { ...second, release: { id: 'release' } })
  await writeFile(metadata, 'invalid')
  await assert.rejects(identifyBuild(dir), SyntaxError)
})

test('recurrence groups adjacent spikes and uses successive episode onsets with inclusive gap boundaries', () => {
  const rows = [
    [1, 0, 200], [2, 200, 201], [3, 401, 550], [4, 951, 16],
    [100, 10200, 250], [101, 10450, 16], [200, 40200, 300], [201, 40500, 16],
    [300, 70200.1, 201], [301, 70401.1, 16], [400, 80200, 201],
  ].map(([frame, startMs, intervalMs]) => ({ frame, startMs, intervalMs }))
  const { periodicStalls: finding, hitches } = summarize(rows, [])
  assert.equal(finding.detected, true)
  assert.equal(finding.episodes.length, 5)
  assert.deepEqual(finding.episodes[0], { firstFrame: 2, lastFrame: 3, startMs: 200, peakMs: 550 })
  assert.deepEqual(finding.matchingGaps.map(g => g.gapMs), [10000, 30000])
  assert.equal(finding.longestRunEpisodes, 3)
  assert.ok(hitches.every(h => h.cause === 'unknown'))
  assert.equal(summarize(rows.slice(0, 4), []).periodicStalls.detected, false)
  assert.equal(summarize([], []).periodicStalls.longestRunEpisodes, 0)
})

test('recurrence exits only on request, after completeness is checked across renderers', () => {
  const repeat = { complete: true, periodicStalls: { detected: true } }
  const clean = { complete: true, periodicStalls: { detected: false } }
  assert.equal(runExitCode([repeat], options([]).failOnPeriodic), 0)
  assert.equal(runExitCode([repeat, clean], options(['--fail-on-periodic']).failOnPeriodic), 2)
  assert.equal(runExitCode([clean], true), 0)
  assert.equal(runExitCode([repeat, { complete: false }], true), 1)
  assert.equal(runExitCode([], true), 1)
})

test('checks the actual Retina canvas against the renderer and the requested display', () => {
  const retina = { dpr: 2, cssWidth: 1440, cssHeight: 900, width: 2160, height: 1350, rendererRatio: 1.5, governorRatio: 1.5 }
  assert.equal(validDisplay(retina, 2), true)
  assert.equal(validDisplay(retina, 1), false)
  assert.equal(validDisplay({ ...retina, height: 1800 }, 2), false)
  assert.equal(validDisplay({ ...retina, governorRatio: 1 }, 2), false)
  assert.equal(validDisplay({ ...retina, governorRatio: 1 }, 2, false), true)
})

test('apparent sun travel normalizes each direction and stays separate from room clock rotation', () => {
  const state = { player: [0, 0, 0], bots: [], anchorSeconds: 10, anchorHour: 9, dayLength: 360 }
  const states = [[10, [3, 0, 0]], [15, [0, 4, 0]], [20, [2, 0, 0]]]
    .map(([roomSeconds, sun]) => ({ ...state, roomSeconds, sun }))
  assert.ok(Math.abs(travel(states).sunDegrees - 180) < 1e-10)
  assert.equal(travel(states).clockRotationDegrees, 10)
  assert.equal(travel(states).roomElapsedSeconds, 10)
  states[1].anchorSeconds++
  assert.equal(travel(states).clockRotationDegrees, null)
})

test('WebGL can select a preset before Play only when a deferred lobby is live or preload finished', () => {
  const canvas = {}
  const gl = { canvas, isContextLost: () => false }
  const game = { backend: 'webgl', started: true, isPaused: false, holdDraws: false, applyingQuality: false,
    renderer: { initialized: true, domElement: canvas, backend: { isWebGLBackend: true, gl } },
    quality: { governor: {}, manualChange() {}, isLoading: true }, startupFrames: 0,
    isPreEntry: () => true, view: () => 'covered', worldDrawDue: () => false }
  const shell = { hasEnteredWorld: false, playing: false, transitioning: false }
  const preload = { value: false }
  const lobby = { game, shell, materialize: {}, params: { get: id => id === 'gfx.lobbyWorldPreload' && preload } }
  assert.equal(webglLobby(lobby), 'deferred')
  assert.equal(webglLobby({ ...lobby, materialize: undefined }), false)
  assert.equal(webglLobby({ ...lobby, params: undefined }), false)
  assert.equal(webglLobby({ ...lobby, shell: { ...shell, transitioning: true } }), false)
  for (const change of [{ isPreEntry: () => false }, { view: () => 'playing' }, { worldDrawDue: () => true },
    { holdDraws: true }, { startupWarm: {} }, { started: false }, { backend: 'webgpu' }, { renderer: undefined }]) {
    assert.equal(webglLobby({ ...lobby, game: { ...game, ...change } }), false)
  }
  gl.isContextLost = () => true
  assert.equal(webglLobby(lobby), false)
  gl.isContextLost = () => false
  preload.value = true
  assert.equal(webglLobby(lobby), false)
  game.startupFrames = 3
  assert.equal(webglLobby(lobby), false)
  game.quality.isLoading = false
  assert.equal(webglLobby(lobby), 'preloaded')
})

test('readiness separates the selected preset, veil, host and materialized driven bot', () => {
  const playing = { level: 4, ceiling: 2, auto: false, applying: false, veil: null, transitioning: false,
    playing: true, host: true, readyBots: 0, brains: 4, vehicles: 4 }
  const fixed = { gfx: 4, auto: false, playing: true }
  assert.deepEqual(missingReadiness(playing, fixed), [])
  assert.deepEqual(missingReadiness({ ...playing, auto: true, pinned: true }, { ...fixed, auto: true }), ['unpinned level'])
  assert.deepEqual(missingReadiness({ ...playing, auto: true, pinned: false }, { ...fixed, auto: true }), [])
  assert.deepEqual(missingReadiness(playing, { ...fixed, bots: true }), ['materialized bot with its own brain'])
  assert.deepEqual(missingReadiness({ ...playing, readyBots: 1 }, { ...fixed, bots: true }), [])
  assert.deepEqual(missingReadiness({ ...playing, readyBots: 1, remoteBots: true }, { ...fixed, bots: true }), ['materialized bot with its own brain'])
  assert.deepEqual(missingReadiness({ ...playing, level: 2, auto: true, applying: true, host: false }, fixed),
    ['requested level', 'governor setting', 'graphics preparation', 'room host'])
  assert.deepEqual(missingReadiness({ ...playing, veil: '' }, fixed), ['graphics preparation'])
  assert.deepEqual(missingReadiness({ ...playing, playing: false, host: false }, { ...fixed, playing: false }), [])
})

test('stock warm-up status survives a qualified live drive', () => {
  const start = 'Covered entry precompile (elapsed) 90001 ms', end = 'Covered vehicle draws (synchronous) unavailable'
  const reason = 'Entry warm-up timed out x1'
  const timeout = entryWarmth(4, 4, [start, reason, end].join('\n'))
  assert.deepEqual(timeout, { warmComplete: false, warmReasons: [reason] })
  assert.equal(runExitCode([{ complete: true, entry: timeout, periodicStalls: { detected: false } }], true), 0)
  assert.deepEqual(entryWarmth(4, undefined, [start, end].join('\n')), { warmComplete: true, warmReasons: [] })
  assert.equal(entryWarmth(4, 4, '').warmComplete, false)
  assert.equal(entryWarmth(4, undefined, '').warmComplete, null)
})

test('pipeline trace forwards backend calls and records bounded measured-frame identities', () => {
  const object = { id: 10, type: 'Mesh', isQuadMesh: true, name: 'TAAU', parent: { id: 1, type: 'Scene' } }
  const material = { id: 24, type: 'NodeMaterial', name: 'resolve' }
  const ro = { object, material, context: { id: 7, renderTarget: { id: 8 }, textures: [{ id: 9, name: 'history' }] },
    pipeline: { cacheKey: '12,13,', fragmentProgram: { id: 13, name: 'resolve fragment' } } }
  const promises = [], token = Promise.resolve(), failure = Error('compile failed')
  const backend = { createRenderPipeline(actual, arg) {
    assert.equal(this, backend)
    assert.equal(arg, promises)
    if (actual === null) throw failure
    return token
  } }
  const game = { frames: 10, renderer: { backend } }
  const trace = installPipelineTrace({ game, limit: 2 })
  assert.equal(backend.createRenderPipeline(ro, promises), token)
  assert.equal(trace.total, 0)
  trace.active = true
  game.frames = 11
  assert.equal(backend.createRenderPipeline(ro, promises), token)
  assert.throws(() => backend.createRenderPipeline(null, promises), err => err === failure)
  const rows = trace.entries.splice(0)
  assert.deepEqual(rows.map(r => [r.sequence, r.frame, r.returned]), [[1, 11, true], [2, 11, false]])
  assert.deepEqual(rows[0].parents[0], { id: 1, type: 'Scene', name: null })
  assert.equal(rows[0].object.name, 'TAAU')
  assert.equal(rows[0].material.name, 'resolve')
  assert.equal(rows[0].pass.quad, 'TAAU')
  assert.equal(rows[0].pass.contextId, 7)
  assert.equal(rows[0].pass.textures[0].name, 'history')
  assert.equal(rows[0].fragment.id, 13)
  assert.equal(rows[0].pipelineKey, '12,13,')
  assert.ok(rows[0].syncMs >= 0)
  assert.equal(rows[1].object, null)
  game.frames++
  backend.createRenderPipeline(ro, promises)
  trace.active = false
  backend.createRenderPipeline(ro, promises)
  assert.deepEqual([trace.total, trace.omitted, trace.entries.length], [3, 1, 0])
})

test('measured window keeps both real edge frames, full hitch durations and their evidence', () => {
  const rows = [[1, 1000, 1000], [2, 2000, 6000], [3, 8000, 100], [4, 8100, 400], [5, 8500, 10]]
    .map(([frame, startMs, intervalMs]) => ({ frame, startMs, intervalMs }))
  const details = rows.map(row => ({ ...row, focus: 'foreground', view: 'playing', spans: [], breadcrumbs: [{ frame: row.frame - 1 }] }))
  const result = driveWindow(rows, details, 2490, 8300)
  assert.deepEqual(result.intervals.map(f => f.frame), [2, 3, 4])
  assert.deepEqual(result.coverage.edges, [
    { frame: 2, beforeMs: 490, insideMs: 5510, afterMs: 0 },
    { frame: 4, beforeMs: 0, insideMs: 200, afterMs: 200 },
  ])
  assert.equal(result.coverage.coveredMs, 5810)
  assert.deepEqual(result.coverage.gaps, [])
  const stats = summarize(result.intervals, result.longFrames)
  assert.deepEqual(stats.hitches.map(f => [f.frame, f.intervalMs, f.edge.insideMs, f.breadcrumbs[0].frame]), [[2, 6000, 5510, 1], [4, 400, 200, 3]])
  const single = driveWindow(rows, details, 3000, 4000)
  assert.deepEqual(single.coverage.edges, [{ frame: 2, beforeMs: 1000, insideMs: 1000, afterMs: 4000 }])
  assert.equal(single.intervals.length, 1)
  assert.deepEqual(driveWindow(rows, details, 8000, 8100).intervals.map(f => f.frame), [3])
})

test('coverage uses the union without filling hidden gaps or inventing a final game frame', () => {
  const rows = [[1, 0, 1500], [2, 1000, 500], [6, 2000, 300]].map(([frame, startMs, intervalMs]) => ({ frame, startMs, intervalMs }))
  const { coverage, intervals, longFrames } = driveWindow(rows, [{ frame: 5, focus: 'background', view: 'playing' }], 0, 2400)
  assert.deepEqual(intervals.map(f => f.frame), [1, 2, 6])
  assert.deepEqual(longFrames, [])
  assert.equal(coverage.coveredMs, 1800)
  assert.equal(coverage.uncoveredMs, 600)
  assert.deepEqual(coverage.gaps, [{ startMs: 1500, endMs: 2000 }, { startMs: 2300, endMs: 2400 }])
  const none = driveWindow([], [], 100, 190)
  assert.equal(none.intervals.length, 0)
  assert.equal(none.coverage.uncoveredMs, 90)
})

test('only an uncovered Auto drop links the decision to subsequent draws and delayed waits', () => {
  const drop = { frame: 20, from: 4, level: 3, reason: 'level-drop', auto: true, pinned: false,
    playing: true, by: 'governor', covered: false }
  const intervals = Array.from({ length: 13 }, (_, i) => ({ frame: 14 + i, intervalMs: i === 9 ? 280 : 16 }))
  const requests = { omitted: 0, entries: [{ frame: 21, sequence: 1, syncMs: 7 }, { frame: 21, sequence: 2, syncMs: 3 }] }
  const excluded = [{ reason: 'thermal' }, { reason: 'shed' }, { by: 'player' }, { covered: true },
    { auto: false }, { pinned: true }, { playing: false }, { from: 3 }].map(change => ({ ...drop, ...change }))
  assert.deepEqual(ordinaryDrops(excluded, intervals, requests), [])
  const [event] = ordinaryDrops([drop], intervals, requests)
  assert.equal(event.completeWindow, true)
  assert.deepEqual(event.frames[6], { offset: 1, frame: 21, intervalMs: 16, sequences: [1, 2], syncMs: 10 })
  assert.equal(event.frames[8].intervalMs, 280)
  assert.equal(ordinaryDrops([drop], intervals.slice(2), requests)[0].completeWindow, false)
  intervals[1].edge = { beforeMs: 4 }
  assert.equal(ordinaryDrops([drop], intervals, requests)[0].completeWindow, false)
  delete intervals[1].edge
  assert.equal(ordinaryDrops([drop], intervals, { ...requests, omitted: 1 })[0].completeWindow, false)
})

test('only a newly completed gameplay draw can supply the state before a decision', () => {
  const quality = { governor: { level: 3, rung: 1, settings: { kind: 'resolution', post: 1 } }, postBudget: 1,
    frame() { assert.equal(this, quality); this.postBudget = 0; return trace.decision({ kind: 'post' }) } }
  const game = { quality, frames: 10, draws: 8, renderer: { backend: { createRenderPipeline() {} } } }
  const original = quality.frame
  installPipelineTrace({ game })
  assert.equal(quality.frame, original)
  const trace = installPipelineTrace({ game, drawnEffects: true })
  trace.active = true
  assert.equal(quality.frame({ draws: 8 }, true).beforeDraw, null)
  assert.equal(quality.frame({ draws: ++game.draws }, false).beforeDraw, null)
  quality.postBudget = 1
  game.frames++
  const { beforeDraw: before, kind } = quality.frame({ draws: ++game.draws }, true)
  assert.deepEqual([before.kind, kind], ['resolution', 'post'])
  assert.equal(before.budget, 1)
  assert.equal(before.tier, null)
  assert.equal(before.graph, null)
  assert.deepEqual(trace.decision({}), { beforeDraw: null, kind: 'resolution' })
  delete quality.governor.settings.kind
  assert.equal(trace.decision({}).kind, null)
  assert.equal(trace.draws.changes.length, 1)
})

test('pinned High post shedding and restoration have their own draw and request windows', () => {
  for (const delay of [26, 29]) {
    const beforeDraw = { frame: 20, draw: 10, level: 3, rung: 0, post: 1, budget: 1, tier: 'lite', graph: 'effects' }
    const shed = { frame: 20, from: 3, level: 3, fromRung: 0, rung: 1, post: 0, beforeDraw,
      reason: 'shed', pinned: true, auto: true, playing: true }
    const changes = Array.from({ length: delay }, (_, i) => ({ ...beforeDraw, frame: 21 + i, draw: 11 + i,
      rung: 1, post: 0, budget: (delay - i - 1) / delay }))
    const base = Object.assign(changes.at(-1), { tier: 'base', graph: 'look' })
    const restore = { ...shed, frame: base.frame, beforeDraw: base, fromRung: 1, rung: 0, post: 1, reason: 'restore' }
    const last = { ...beforeDraw, frame: base.frame + 1, draw: base.draw + 1, budget: 0.04 }
    const intervals = Array.from({ length: 60 }, (_, frame) => ({ frame, intervalMs: 16 }))
    const requests = { omitted: 0, entries: [{ frame: base.frame, sequence: 9, syncMs: 2 }] }
    assert.deepEqual(ordinaryDrops([shed, restore], intervals, requests), [])
    const [down, up] = drawnDecisions([shed, restore], { changes: [...changes, last], last }, intervals, requests)
    assert.equal(down.first.frame, 21)
    assert.equal(down.delayFrames, delay)
    assert.equal(down.completeWindow, true)
    assert.deepEqual(down.frames[5].sequences, [9])
    assert.equal(up.delayFrames, 1)
    assert.equal(up.drawn.tier, 'lite')
  }
})

test('a later unrelated graph cannot satisfy a superseded, settled or incomplete request', () => {
  const beforeDraw = { frame: 10, draw: 5, level: 3, rung: 0, post: 1, budget: 1, tier: 'lite', graph: 'A' }
  const t = { frame: 10, from: 3, level: 3, fromRung: 0, rung: 1, post: 0, playing: true, beforeDraw }
  const first = { ...beforeDraw, frame: 11, draw: 6, rung: 1, post: 0, budget: 0.5 }
  const late = { ...first, frame: 12, draw: 7, budget: 0, graph: 'B' }
  const status = (changes, next = []) => drawnDecisions([t, ...next], { changes, last: changes.at(-1) },
    [], { entries: [], omitted: 0 })[0].status
  assert.equal(status([first, late], [{ frame: 11, beforeDraw: first }]), 'superseded')
  assert.equal(status([{ ...first, budget: 0 }, late]), 'unchanged')
  assert.equal(status([first]), 'truncated')
  assert.equal(status([{ ...first, budget: 0, tier: null, graph: null }, late]), 'missing')
  const older = { ...t, beforeDraw: { ...beforeDraw, tier: null } }
  const changed = { ...late, tier: null, frame: 11, draw: 6 }
  const [graphOnly] = drawnDecisions([older], { changes: [changed], last: changed }, [], { entries: [], omitted: 1 })
  assert.deepEqual(graphOnly.changed, ['graph'])
  assert.equal(graphOnly.completeWindow, false)
})
