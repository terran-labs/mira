import test from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { runInNewContext } from 'node:vm'
import { installShaderProbe, probeVerdict, shaderReport, waitForProbeEntry } from './lib/shader-probe.mjs'
import { serveStable } from './serve-stable.mjs'
import {
  MIN_PRODUCTION_TIMEOUT_S,
  RECEIPT_FORMAT,
  REQUIRED_PRODUCTION_CHECKS,
  browserCoreResultPath,
  hasSweepsScript,
  readSweepsResult,
  sweepsVerdict,
  currentSweeps,
  sweepsResultPath,
  browserNotes,
  browsersOfScript,
  checkoutState,
  readBrowserCoreResult,
  reusableChecks,
  runChecksWithResume,
  splitFrameCost,
  progressSaver,
  nonDefaultSettings,
  withinDeadline,
  lookLine,
  hashFrozenCopy,
  describeContentDifference,
  receiptTools,
  TIER_FILES,
  lastCaveReport,
  parseCaveDriveReport,
  finishProductionTier,
  formatReportRow,
  runCaveDriveReport,
  runCommand,
  TIER_TIMEOUT_DEFAULTS,
  failureExcerpt,
  formatSummary,
  parseBrowserChecks,
  describeAutoProbe,
  describeSecondWorldProbe,
  describeUltraProbe,
  parseGlErrorProbe,
  parseNetSmoke,
  parsePublicCheck,
  parseQualityFrameCost,
  parseReconnectCheck,
  parseRuntimeAssets,
  parseToolTests,
  parseTypecheck,
  parseVehicleSwitchCost,
  parseVitest,
  resolveTierTimeout,
  validateProductionReceipt,
  checkNexusSuite,
  nexusSuiteHowTo,
  readNexusCaveReport,
  nexusCaveHowTo,
} from './release-tiers.mjs'

test('failureExcerpt keeps every Vitest failure name and the output tail', () => {
  const first = ' FAIL  tests/first.test.ts > first failure'
  const second = ' FAIL  tests/second.test.ts > second failure'
  const stack = Array.from({ length: 30 }, (_, i) => `stack frame ${i}`)
  const output = ['routine output', `\x1b[31m${first}\x1b[0m`, ...stack, second, 'exit 1'].join('\n')
  const excerpt = failureExcerpt(output)
  assert.equal(excerpt[0], first)
  assert.equal(excerpt.filter(line => line === second).length, 1)
  assert.equal(excerpt.at(-1), 'exit 1')
  assert.ok(!excerpt.includes('routine output'))
})

test('resolveTierTimeout enforces defaults and rejects short production limits', () => {
  assert.deepEqual(resolveTierTimeout('branch', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.branch, source: 'default' })
  assert.deepEqual(resolveTierTimeout('beta', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.beta, source: 'default' })
  assert.deepEqual(resolveTierTimeout('production', {}), { ok: true, timeoutS: TIER_TIMEOUT_DEFAULTS.production, source: 'default' })

  const shortProd = resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '1800' })
  assert.equal(shortProd.ok, false)
  assert.match(shortProd.reason, new RegExp(String(MIN_PRODUCTION_TIMEOUT_S)))

  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '1800' }, { allowShortTimeout: true }).ok, true)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '7200' }).ok, true)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '0' }).ok, true)
  assert.equal(resolveTierTimeout('beta', { MIRA_HEAVY_TIMEOUT_S: '-5' }).ok, false)
  assert.equal(resolveTierTimeout('beta', { MIRA_HEAVY_TIMEOUT_S: 'abc' }).ok, false)

  // The fault (#1103): on 24 December 2026 a runner removed MIRA_HEAVY_TIMEOUT_S and stopped the job
  // at 2,700 s, so the guard reported its 7,200 s default and let a tier start that could not finish.
  // The runner's deadline is the limit that applies, whatever the job asked for.
  const nowS = 1_800_000_000
  const cut = resolveTierTimeout('production', { MIRA_HEAVY_DEADLINE: String(nowS + 2700) }, { nowS })
  assert.equal(cut.ok, false)
  assert.equal(cut.timeoutS, 2700)
  assert.match(cut.reason, /stopped in 2700 s/)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '7200', MIRA_HEAVY_DEADLINE: String(nowS + 2700) }, { nowS }).ok, false)
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '0', MIRA_HEAVY_DEADLINE: String(nowS + 2700) }, { nowS }).ok, false)
  // A deadline further off than what the tier asks changes nothing, and a past one leaves no time at all.
  assert.deepEqual(resolveTierTimeout('production', { MIRA_HEAVY_DEADLINE: String(nowS + 9000) }, { nowS }), { ok: true, timeoutS: 7200, source: 'default' })
  assert.deepEqual(resolveTierTimeout('production', { MIRA_HEAVY_TIMEOUT_S: '0', MIRA_HEAVY_DEADLINE: String(nowS + 9000) }, { nowS }), { ok: true, timeoutS: 9000, source: 'deadline' })
  assert.equal(resolveTierTimeout('production', { MIRA_HEAVY_DEADLINE: String(nowS - 5) }, { nowS }).ok, false)
  assert.equal(resolveTierTimeout('beta', { MIRA_HEAVY_DEADLINE: String(nowS + 600) }, { nowS }).timeoutS, 600)
})

test('parseTypecheck accepts exit 0 and rejects non-zero', () => {
  assert.deepEqual(parseTypecheck('', 0), { ok: true, counted: '0 errors' })
  assert.deepEqual(parseTypecheck('> tsc --noEmit\n\ntypecheck: 2778 files of ours in the program, typescript 7.0.2\n', 0), { ok: true, counted: '0 errors in 2778 files' })
  assert.equal(parseTypecheck('error TS2304', 2).ok, false)
})

test('parseVitest uses final summary with skips and rejects truncated or missing counts', () => {
  const withProgress = [
    '\x1b[33mTest Files  0 passed (1)\x1b[39m',
    '     Tests  0 passed (14)',
    ' Test Files  1 passed (1)',
    '      Tests  14 passed (14)',
  ].join('\n')
  const ok = parseVitest(withProgress, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, 'files 1/1, tests 14/14')

  const fullWithSkip = ' Test Files  64 passed (64)\n      Tests  3281 passed | 1 skipped (3282)\n'
  const okSkip = parseVitest(fullWithSkip, 0)
  assert.equal(okSkip.ok, true)
  assert.equal(okSkip.counted, 'files 64/64, tests 3281/3282, 1 skipped')

  assert.equal(parseVitest(' Test Files  26 passed (51)\n      Tests  120 passed (250)\n', 0).ok, false)
  assert.equal(parseVitest(' Test Files  0 passed (0)\n      Tests  0 passed (0)\n', 0).ok, false)
  assert.equal(parseVitest('no summary printed', 0).ok, false)
})

test('parseToolTests requires both node and python summaries with full passing tallies', () => {
  const okOut = [
    'Ran 24 tests in 41.2s',
    '',
    'OK',
    'ℹ tests 194',
    'ℹ suites 0',
    'ℹ pass 194',
    'ℹ fail 0',
    'ℹ cancelled 0',
    'ℹ skipped 0',
    'ℹ todo 0',
  ].join('\n')
  const ok = parseToolTests(okOut, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, 'node 194/194, python 24/24')

  assert.equal(parseToolTests('# tests 10\n# pass 10\n# fail 0\n', 0).ok, false)
  assert.equal(parseToolTests('Ran 24 tests in 1.0s\n\nOK\nℹ tests 10\nℹ pass 9\nℹ fail 0\n', 0).ok, false)
  assert.equal(parseToolTests(okOut.replace('ℹ fail 0', 'ℹ fail 1'), 0).ok, false)
})

test('parseBrowserChecks catches truncated runs like 26/51 even on exit 0', () => {
  const expectedNames = Array.from({ length: 10 }, (_, i) => `check-${i}`)
  const full = expectedNames.map((n) => `PASS  ${n.padEnd(24)} 10 s`).join('\n') + '\n10 of 10 passed in 2 min.\n'
  const ok = parseBrowserChecks(full, 0, { expectedNames })
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '10/10 checks passed')

  const truncatedNames = Array.from({ length: 51 }, (_, i) => `check-${i}`)
  const cutAt26 = truncatedNames.slice(0, 26).map((n) => `PASS  ${n} 5 s`).join('\n')
  const shortRun = parseBrowserChecks(cutAt26, 0, { expectedNames: truncatedNames })
  assert.equal(shortRun.ok, false)
  assert.equal(shortRun.counted, '26/51 checks passed')

  const duplicateNames = Array(10).fill('PASS  check-0 1 s').join('\n')
  assert.equal(parseBrowserChecks(duplicateNames, 0, { expectedNames }).ok, false)
})

test('parseGlErrorProbe requires both webgl and webgpu clean lines and marker', () => {
  const clean = [
    'webgl-errors: GL errors by phase {}',
    'webgl-errors: late builds 0, undrawn async pipelines 0, failed 0; frames error pass only {}',
    'webgl-errors: built in play 0 {}',
    'webgl-errors: page errors 0 []',
    'webgl: late builds 0, undrawn async pipelines 0, failed 0; frames no late work {}',
    'webgpu: late builds 0, undrawn async pipelines 0, failed 0; frames no late work {}',
    'webgl: entry at frame 42',
    'webgl: GL errors by phase {}',
    'webgl: built in play 0 {}',
    'webgl: page errors 0 []',
    'webgpu: entry at frame 40',
    'webgpu: GL errors by phase {}',
    'webgpu: built in play 0 {}',
    'webgpu: page errors 0 []',
    'GL ERROR PROBE: clean',
  ].join('\n')
  assert.deepEqual(parseGlErrorProbe(clean, 0), { ok: true, counted: '2/2 backends clean (0 GL errors, 0 built in play)', cleanBackends: 2 })

  assert.equal(parseGlErrorProbe(clean.replaceAll('webgl-errors:', 'skipped:'), 0).ok, false)
  assert.equal(parseGlErrorProbe(clean.replace('webgl-errors: GL errors by phase {}', 'webgl-errors: GL errors by phase {bad}'), 0).ok, false)
  const missingWebGpu = clean.split('\n').filter((l) => !l.startsWith('webgpu:')).join('\n')
  assert.equal(parseGlErrorProbe(missingWebGpu, 0).ok, false)
  assert.equal(parseGlErrorProbe(clean.replace('webgl: built in play 0 {}', 'webgl: built in play 1 {"play":["p"]}'), 0).ok, false)
  assert.equal(parseGlErrorProbe(clean.replace('webgl: GL errors by phase {}', 'webgl: GL errors by phase {\n "play: err": {}\n}'), 0).ok, false)
})

test('entry timeout reports state and snapshot errors without hiding the timeout', async t => {
  const lines = [], timeout = new Error('entry timed out')
  t.mock.method(console, 'error', line => lines.push(line))
  const window = { mira: { shell: { playing: false, transitioning: true }, game: { frames: 7 } },
    miraStartup: { phases: [{ name: 'first' }, { name: 'fleet' }] } }
  const page = {
    waitForFunction(_ready, _arg, options) { assert.equal(options.timeout, 240_000); throw timeout },
    evaluate(fn) { return runInNewContext(`(${fn})()`, { window }) },
  }
  for (const snapshot of [() => ({ rows: ['late request'] }), () => { throw new Error('incompatible hook') }, null]) {
    window.__shaderProbe = snapshot ? { snapshot } : undefined
    await assert.rejects(waitForProbeEntry(page, 'test', ['page error']), e => e === timeout)
  }
  const reports = lines.map(line => JSON.parse(line.slice('test: entry failed '.length)))
  assert.deepEqual(reports[0].snapshot.rows, ['late request'])
  assert.equal(reports[1].snapshotError, 'incompatible hook')
  assert.equal(reports[2].snapshot, 'not installed')
  for (const report of reports) {
    assert.deepEqual(report.state, { playing: false, transitioning: true, frames: 7, lastPhase: 'fleet' })
    assert.deepEqual(report.errors, ['page error'])
  }
})

// Use the same name for every case. A camera turn could expose a mounted mesh
// before the first draw, and a different mesh can draw the pending pipeline.
async function lateBuild(mode, load = 1) {
  let tick, now = 0
  const shell = { playing: false }, scene = {}, info = { render: { drawCalls: 0 } }
  const object = { name: 'same mesh', traverse: visit => visit(object) }
  const ro = { object, material: { name: 'material' }, pipeline: {} }
  const gpu = Promise.withResolvers(), outer = Promise.withResolvers()
  const backend = {
    device: {}, draw() { info.render.drawCalls++ }, createNodeBuilder() { return { build() {} } },
    createRenderPipeline(_ro, promises) {
      if (mode === 'sync') page.__shaderProbe.native('createRenderPipeline')
      else {
        page.__shaderProbe.native('createRenderPipelineAsync', 'stage', gpu.promise)
        promises.push(gpu.promise)
      }
    },
  }
  const renderer = {
    backend, _nodes: { getForRender() { backend.createNodeBuilder().build() } },
    _pipelines: { isReady: () => mode !== 'pending cache', getForRender(item) {
      if (item !== ro) {
        if (mode === 'cache plus module') page.__shaderProbe.native('createShaderModule')
        return item.pipeline
      }
      page.__shaderProbe.native('createShaderModule')
      backend.createRenderPipeline(item, [])
    } },
    compileAsync() {
      this._nodes.getForRender(ro)
      this._pipelines.getForRender(ro)
      return outer.promise
    },
  }
  const game = { renderer, scene, nextDistantMesh: o => o,
    lateList: { add() {}, pump() {} }, askLateShaders() {}, leaveHeldBack() {} }
  const page = { mira: { game, shell }, __phase: 'loading',
    requestAnimationFrame(fn) { tick = fn }, performance: { now: () => now } }
  installShaderProbe(page)
  page.__shaderProbe.attach()
  const frame = (ms = 16) => { now += ms; tick() }
  frame(); frame(); frame()
  shell.playing = !mode.includes('covered')
  frame()
  if (mode !== 'landing') frame()
  if (mode === 'visible' || mode === 'covered visible') object.parent = scene
  if (mode === 'second landing') {
    page.__originLook = 1
    page.mira.params = { get: () => ({ value: page.look }) }
    page.look = 1
    page.__phase = 'second world'
    frame()
    shell.playing = false
    frame()
    page.look = 2
    shell.playing = true
    frame()
  }
  const ready = renderer.compileAsync(object)
  frame(mode === 'landing' || mode === 'request hitch' ? 48 : 16)
  shell.playing = true
  if (mode === 'rejected') gpu.reject(new Error('GPU compile failed'))
  else gpu.resolve()
  await gpu.promise.catch(() => { /* Rejection must appear in the report. */ })
  if (mode.includes('cache')) {
    const copy = { ...ro, object: { name: 'same mesh', visible: mode === 'visible cache', parent: scene } }
    if (mode === 'unrelated cache') copy.pipeline = {}
    page.mira.game.nextDistantMesh(copy.object)
    renderer._nodes.getForRender(copy)
    renderer._pipelines.getForRender(copy)
    if (mode === 'draw cache') backend.draw(copy, info)
  }
  if (mode === 'draw') backend.draw(ro, info)
  if (mode === 'shared') backend.draw({ object: {}, pipeline: ro.pipeline }, info)
  if (mode === 'mount') object.parent = scene
  frame(mode === 'adjacent' ? 34 : mode === 'cache hitch' ? 37 : mode === 'cache skips' ? 33.3 : 16)
  if (mode !== 'unfinished') {
    outer.resolve()
    await ready
    object.parent = scene
    backend.draw(ro, info)
  }
  frame(mode === 'adjacent' ? 35 : mode === 'finish hitch' ? 37 : mode === 'cache skips' ? 33.3 : 16)
  frame()
  const sample = page.__shaderProbe.snapshot(), machine = { before: 1, after: load, cores: 8 }
  const report = shaderReport(sample, machine)
  const output = ['webgl-errors', 'webgl', 'webgpu'].flatMap(label => {
    const pass = label === 'webgl-errors' ? shaderReport(sample, machine, true) : report
    return ['GL errors by phase {}', ...pass.lines, 'page errors 0 []'].map(line => label + ': ' + line)
  })
  // Even an accidental success exit and clean marker cannot rescue a failed build.
  const parsed = parseGlErrorProbe([...output, 'GL ERROR PROBE: clean'].join('\n'), 0)
  return { ...report, ...parsed }
}

test('the production receipt accepts logged, undrawn async work only through its last promise', async () => {
  for (const mode of ['hidden', 'covered', 'second landing']) {
    const report = await lateBuild(mode)
    assert.equal(report.ok, true, mode)
    assert.equal(report.builds.length, 4)
    assert.match(report.lines[0], /undrawn async pipelines 1/)
    assert.match(report.lines[1], /undrawn async warm-up.*graph same mesh/)
    assert.equal(report.builds[0].request.exposed, mode !== 'covered')
    assert.equal(report.builds[0].finish.exposed, true)
    assert.ok(report.builds[0].finish.ms > report.builds[0].request.ms)
    if (mode === 'second landing') {
      assert.ok(report.lines.includes('landing 2 opening frame 7: 16 ms, within late span true'))
    }
  }
  for (const mode of ['visible', 'covered visible', 'draw', 'shared', 'mount', 'sync', 'unfinished', 'rejected']) {
    assert.equal((await lateBuild(mode)).ok, false, mode)
    assert.ok((await lateBuild(mode, 12)).failures.length, mode)
  }
  assert.ok(TIER_FILES.includes('tools/lib/shader-probe.mjs'))
})

// A hidden twin finds the pipeline before the original wearer asks for it.
async function graphFirst(mode) {
  let tick, now = 0
  const scene = {}, shell = { playing: false }, info = { render: { drawCalls: 0 } }
  const gpu = Promise.withResolvers()
  const twin = { object: { parent: scene, visible: false }, pipeline: {}, material: {} }
  const first = { object: { parent: scene, visible: false }, pipeline: twin.pipeline, material: {} }
  const data = {}
  const backend = {
    get: pipeline => pipeline === first.pipeline ? data : undefined,
    device: {}, draw() { info.render.drawCalls++ }, createNodeBuilder() { return { build() {} } },
    createRenderPipeline(ro, requests) {
      if (mode === 'sync') page.__shaderProbe.native('createRenderPipeline')
      else {
        page.__shaderProbe.native('createRenderPipelineAsync', 'stage', gpu.promise)
        requests.push(gpu.promise)
      }
    },
  }
  const renderer = {
    backend, _nodes: { getForRender() { backend.createNodeBuilder().build() } },
    _pipelines: { isReady: () => false, getForRender: ro => ro.pipeline },
    compileAsync() {},
  }
  const game = { renderer, scene, nextDistantMesh: o => o,
    lateList: { add() {}, pump() {} }, askLateShaders() {}, leaveHeldBack() {} }
  const page = { mira: { game, shell }, __phase: 'loading',
    requestAnimationFrame(fn) { tick = fn }, performance: { now: () => now } }
  installShaderProbe(page)
  page.__shaderProbe.attach()
  const frame = (ms = 16) => { now += ms; tick() }
  frame(); frame()
  shell.playing = true
  frame()
  game.nextDistantMesh(twin.object)
  renderer._nodes.getForRender(twin)
  renderer._pipelines.getForRender(twin)
  await Promise.resolve()
  if (mode === 'mount') twin.object.visible = true
  if (mode === 'draw owner') backend.draw({ object: twin.object, pipeline: {} }, info)
  if (mode === 'draw pipeline') backend.draw({ object: {}, pipeline: twin.pipeline }, info)
  frame()
  twin.object.visible = false
  frame(mode === 'hitch' ? 37 : 16)
  frame(); frame()
  game.nextDistantMesh(first.object)
  if (mode === 'other') first.pipeline = {}
  if (mode !== 'missing') backend.createRenderPipeline(first, [])
  frame()
  if (mode === 'draw pending') backend.draw(twin, info)
  if (mode === 'marked') data.error = true
  if (mode === 'reject') gpu.reject(new Error('refused'))
  else gpu.resolve()
  await gpu.promise.catch(() => {})
  if (mode === 'hidden') {
    twin.object.visible = true
    backend.draw(twin, info)
  }
  frame(); frame()
  return shaderReport(page.__shaderProbe.snapshot(), { before: 1, after: 1, cores: 8 })
}

test('a withheld graph follows its exact later async request through completion', async () => {
  const report = await graphFirst('hidden')
  assert.deepEqual(report.failures, [])
  const [graph, request] = report.builds
  assert.equal(graph.kind, 'graph')
  assert.equal(graph.pipelineId, request.pipelineId)
  assert.ok(graph.request.frame < request.request.frame)
  assert.deepEqual(graph.finish, request.finish)
  assert.ok(graph.finish.frame > request.request.frame)
  assert.equal((await graphFirst('mount')).builds[0].problem, 'mounted before finish')
})

test('a graph without a matching request fails even if another pipeline was built', async () => {
  for (const mode of ['missing', 'other']) assert.ok((await graphFirst(mode)).builds[0].problem)
})

test('a later synchronous request cannot validate a graph', async () => {
  assert.ok((await graphFirst('sync')).builds[0].problem)
})

test('a refused later request fails its graph', async () => {
  for (const mode of ['reject', 'marked']) {
    const [graph, request] = (await graphFirst(mode)).builds
    assert.equal(graph.problem, 'compile rejected', mode)
    assert.equal(request.problem, 'compile rejected', mode)
  }
})

test('drawing the graph owner or a shared wearer before completion fails the graph', async () => {
  for (const mode of ['draw owner', 'draw pipeline', 'draw pending']) {
    assert.equal((await graphFirst(mode)).builds[0].problem, 'drawn before finish')
  }
})

test('a hitch between graph discovery and the later request fails the span', async () => {
  const report = await graphFirst('hitch')
  assert.equal(report.builds[0].problem, 'frame hitch')
  assert.equal(report.builds[1].problem, '')
})

test('a hidden graph can reuse only its exact async pipeline without a fresh native build', async () => {
  const report = await lateBuild('cache')
  assert.equal(report.ok, true)
  assert.match(report.builds.at(-1).what, /async cache hit/)
  for (const mode of ['unrelated cache', 'cache plus module', 'visible cache', 'draw cache']) {
    assert.equal((await lateBuild(mode)).ok, false, mode)
  }
})

test('graph_only requires a ready pipeline and no new GPU work, and never clears a safety failure', async () => {
  const report = await lateBuild('cache')
  assert.deepEqual(report.builds.map(b => b.kind), ['graph', 'createShaderModule', 'pipeline', 'createRenderPipelineAsync', 'graph_only'])
  assert.ok(report.lines.includes('graph_only 1'))
  assert.ok(report.builds[2].pipelineId)
  assert.equal(report.builds[2].pipelineId, report.builds.at(-1).pipelineId)
  assert.equal(report.counts.pipelines, 1)
  for (const mode of ['cache plus module', 'pending cache']) {
    assert.ok(!(await lateBuild(mode)).builds.some(b => b.kind === 'graph_only'), mode)
  }
  for (const mode of ['unrelated cache', 'visible cache', 'draw cache']) {
    const failed = await lateBuild(mode)
    if (mode === 'unrelated cache') assert.notEqual(failed.builds[2].pipelineId, failed.builds.at(-1).pipelineId)
    assert.ok(failed.failures.some(b => b.kind === 'graph_only'), mode)
    assert.equal(failed.ok, false)
  }
})

test('graph_only keeps the frame cap, skipped refresh and load checks', async () => {
  for (const mode of ['cache hitch', 'cache skips']) {
    const report = await lateBuild(mode)
    assert.ok(report.failures.some(b => b.kind === 'graph_only' && b.problem === 'frame hitch'), mode)
  }
  const busy = await lateBuild('cache', 9)
  assert.equal(busy.unmeasured, true)
  assert.equal(busy.ok, false)
})

test('a late request or finish fails on a quiet frame hitch, with overloaded samples labelled', async () => {
  for (const mode of ['request hitch', 'finish hitch', 'adjacent', 'landing']) {
    const quiet = await lateBuild(mode)
    assert.equal(quiet.ok, false, mode)
    assert.equal(quiet.failures[0].problem, 'frame hitch')
    const busy = await lateBuild(mode, 9)
    assert.equal(busy.ok, false)
    assert.match(busy.reason, /run again on a quiet machine/)
    const verdict = probeVerdict(false, busy.unmeasured)
    assert.equal(verdict.code, 3)
    assert.doesNotMatch(verdict.marker, /clean/)
    assert.match(busy.lines[0], /UNMEASURED/)
  }
})

test('WebGPU compares complete entry dwell intervals once across overlapping spans without changing the verdict', () => {
  let tick, now = 0
  const shell = { playing: false }, backend = { device: {} }
  const page = { mira: { shell, game: { renderer: { backend } } }, __phase: 'loading',
    requestAnimationFrame(fn) { tick = fn }, performance: { now: () => now } }
  installShaderProbe(page)
  const frame = ms => { now += ms; tick() }
  frame(0)
  shell.playing = true
  page.__phase = 'entry dwell'
  frame(50) // crosses into play
  frame(45) // opening
  for (const ms of [16, 26, 25, 16, 40, 16]) frame(ms)
  page.__phase = 'second world'
  shell.playing = false
  frame(60)
  const sample = page.__shaderProbe.snapshot()
  sample.rows = [3, 4].map(frame => ({ request: { frame }, finish: { frame }, problem: '' }))
  const machine = { before: 1, after: 1, cores: 8 }
  const report = shaderReport(sample, machine)
  assert.deepEqual(report.lines.filter(s => s.startsWith('entry dwell')), [
    'entry dwell >25 ms inside late spans 1/4 (25.00%), outside 1/2 (50.00%)',
  ])
  assert.equal(report.failures.length, 0)
  delete backend.device
  assert.ok(!shaderReport(page.__shaderProbe.snapshot(), machine).lines.some(s => s.startsWith('entry dwell')))
})

test('late spans include both neighbours, every intermediate frame and adjacent pairs across builds', () => {
  const row = (first, last) => ({ request: { frame: first }, finish: { frame: last }, problem: '' })
  const sample = { rows: [row(1, 6)], frames: [16, 16, 16, 42, 16, 16, 16, 16] }
  const quiet = { before: 1, after: 1, cores: 8 }
  const span = shaderReport(sample, quiet).failures[0].span
  assert.deepEqual(span.intervalsMs, sample.frames)
  assert.equal(span.longestMs, 42)
  assert.equal(span.over25, 1)
  assert.equal(shaderReport(sample, quiet, true).failures.length, 0)
  for (const i of [0, 7]) {
    sample.frames.fill(16)
    sample.frames[i] = 37
    assert.equal(shaderReport(sample, quiet).failures.length, 1)
  }
  sample.frames = [16, 16, 34, 35, 16, 16]
  sample.rows = [row(1, 1), row(4, 4)]
  assert.equal(shaderReport(sample, quiet).failures.length, 2)
  sample.frames[2] = sample.frames[3] = 33.3
  assert.equal(shaderReport(sample, quiet).failures.length, 2)
  sample.frames[2] = 16
  sample.frames[3] = 36
  assert.equal(shaderReport(sample, quiet).failures.length, 0)
})

test('one skipped refresh per item includes rounded double refreshes but excludes 25 ms', () => {
  const rows = [{ request: { frame: 1 }, finish: { frame: 3 }, problem: '' }]
  const check = frames => shaderReport({ rows, frames }, { before: 1, after: 1, cores: 8 })
  for (const frames of [[16, 33.3, 33.3, 16, 16], [16, 33.3, 16.7, 33.3, 16]]) {
    assert.equal(check(frames).failures[0].span.over25, 2)
  }
  const single = check([25, 25, 33.3, 25, 24.9])
  assert.equal(single.failures.length, 0)
  assert.equal(single.builds[0].span.over25, 1)
  assert.equal(check([25, 25, 25, 25, 25]).builds[0].span.over25, 0)
})

test('WebGL timing must cover both the late build count and the undrawn async pipeline count', () => {
  const machine = { before: 1, after: 1, cores: 8 }
  const sample = kinds => ({
    rows: kinds.map(kind => ({ kind, request: { frame: 1 }, finish: { frame: 1 }, problem: '' })),
    frames: [16, 16, 16],
  })
  const full = sample(['pipeline', 'pipeline', 'pipeline', 'graph'])
  const expected = shaderReport(full, machine, true).counts
  for (const kinds of [['pipeline', 'graph', 'graph', 'graph'], ['pipeline', 'pipeline', 'pipeline'], []]) {
    const report = shaderReport(sample(kinds), machine, false, expected)
    assert.equal(probeVerdict(false, report.unmeasured).code, 3)
    assert.match(report.lines[0], /UNMEASURED \(coverage\)/)
    assert.deepEqual(JSON.parse(report.lines[1].slice('WebGL coverage '.length)), { errorPass: expected, timingPass: report.counts })
  }
  assert.equal(shaderReport(full, machine, false, expected).unmeasured, false)
})

test('a slow landing outside late work is informational, and empty work needs no quiet rerun', () => {
  const report = shaderReport({ rows: [], frames: [47], openings: [0] }, { before: 12, after: 1, cores: 8 })
  assert.match(report.lines[1], /landing 1 opening frame 0: 47 ms, within late span false/)
  assert.equal(probeVerdict(false, report.unmeasured).code, 0)
  assert.equal(probeVerdict(true, true).code, 1)
})

test('the extra probe runs name what they built, and never read an unfinished run as clean', () => {
  const bare = (built) => `webgpu: GL errors by phase {}\nwebgpu: built in play ${built}\nwebgpu: page errors 0 []`
  assert.equal(describeUltraProbe(bare('0 {}'), 0), 'Ultra, report only: 0 built in play')
  assert.equal(
    describeUltraProbe(bare('3 {"effects dropped":["graph a","pipeline a"],"effects back":["graph b"]}'), 1),
    'Ultra, report only: LOOK AT THIS: 3 built in play (effects dropped 2, effects back 1)',
  )
  // On v26.12.2413 the Ultra run died after 0.8 s, and no line told anybody to read that.
  assert.equal(describeUltraProbe('webgpu: 26 s dwell, 0 native builds []', 1), 'Ultra, report only: LOOK AT THIS: did not finish (exit 1)')
  assert.match(describeUltraProbe(bare('0 {}'), 1), /LOOK AT THIS: 0 built in play, but the probe failed/)
  assert.match(describeUltraProbe(`webgpu: effects dropped did not happen (post effects are full, expected base)\n${bare('0 {}')}`, 1), /LOOK AT THIS: effects dropped did not happen/)
  const entered = 'entered: archipelago (look 3, seed 8526), hovercraft, throttle held 30 s, ended 178 m from the start'
  const trip = (built) => `webgpu: second world ${entered}\n${bare(built)}`
  assert.equal(describeSecondWorldProbe(trip('0 {}'), 0), `Second world, report only: 0 built in play; ${entered}`)
  assert.equal(describeSecondWorldProbe(trip('2 {"second world":["graph canopy","pipeline canopy"]}'), 1), `Second world, report only: LOOK AT THIS: 2 built in play (second world 2); ${entered}`)
  // Silence about the second world is not success.
  assert.equal(describeSecondWorldProbe(bare('0 {}'), 0), 'Second world, report only: LOOK AT THIS: no word of the second world')
  assert.match(describeSecondWorldProbe(`webgpu: second world did not happen (archipelago was not entered in 120 s)\n${bare('0 {}')}`, 1), /LOOK AT THIS: second world did not happen [^;]*$/)
})

test('describeAutoProbe names what each Auto step built, and never reads an incomplete run as clean', () => {
  const start = { level: 4, auto: true, pinned: false, mobile: true, webgpu: true }
  const quiet = { act: 'down', kind: 'resolution', from: 4, to: 4, built: [], cover: false, gapMs: 24, frames: 60 }
  const edge = { ...quiet, to: 3, built: ['groundcover-merged', 'waterfall-mist'], gapMs: 323 }
  const back = { ...quiet, act: 'up', from: 3 }
  const hot = { ...quiet, act: 'hot', kind: 'hot', to: 3, gapMs: 22 }
  const veryHot = { ...hot, act: 'very hot', kind: 'very hot', from: 3, to: 2, cover: true, gapMs: 62 }
  const run = (steps, { start: s = {}, ...rest } = {}) =>
    `auto steps ${JSON.stringify({ start: { ...start, ...s }, steps, refused: [], errors: [], webgpuAtEnd: true, ...rest })}\nAUTO PASS: finished`
  assert.equal(describeAutoProbe(run([quiet, edge, back, hot, veryHot]), 0), [
    'Auto in play on a phone, report only: LOOK AT THIS: 2 of 5 steps built a shader in view or raised a cover',
    '  Cinematic to High | built groundcover-merged, waterfall-mist | cover no',
    '  very hot: High to Medium | built nothing | cover yes',
    '  3 other steps | built nothing | cover no',
    '  Longest frame gaps, which depend on machine load: Cinematic to High 323 ms, very hot: High to Medium 62 ms, resolution down inside Cinematic 24 ms',
  ].join('\n'))
  const all = [quiet, { ...edge, built: [] }, back, hot, { ...veryHot, cover: false }]
  assert.match(describeAutoProbe(run(all), 0), /^Auto in play on a phone, report only: 5 steps, nothing built in view, no cover\n {2}Longest/)
  // Each way a run can miss what it is for. The heat steps alone cross levels, so they do not stand in for Auto's own.
  const says = (steps, rest, what) => assert.match(describeAutoProbe(run(steps, rest), 0), new RegExp(`^Auto in play on a phone, report only: LOOK AT THIS: the run is not complete.*${what}`))
  says([hot, veryHot], {}, 'Cinematic to High was never taken; High to Cinematic was never taken')
  says([quiet, edge, hot, veryHot], { refused: [4] }, 'High to Cinematic was never taken, the game refused it')
  says([quiet, edge, back, hot], {}, 'the very hot step changed no level')
  says(all, { start: { pinned: true } }, 'Auto was off')
  says(all, { start: { level: 3 } }, 'it started at High, not Cinematic')
  says(all, { start: { mobile: false } }, 'the page did not run the phone profile')
  says(all, { start: { webgpu: false } }, 'the run fell back to WebGL 2')
  says(all, { webgpuAtEnd: false }, 'the run fell back to WebGL 2')
  says(all, { errors: ['boom'] }, 'errors on the page: boom')
  says([{ ...quiet, frames: 0 }, ...all.slice(1)], {}, '1 of 5 steps drew no frame')
  // What an incomplete run did build is still named.
  assert.match(describeAutoProbe(run([edge]), 0), /Cinematic to High \| built groundcover-merged/)
  assert.equal(describeAutoProbe('GL ERROR PROBE: clean', 1), 'Auto in play on a phone, report only: LOOK AT THIS: did not finish (exit 1)')
  // A fault it reports is counted under the summary, on whichever line of the check's report it stands.
  const summary = formatSummary({ tier: 'production', passed: true, checks: [{ name: 'gl-error-probe', ok: true, counted: '2/2', report: `Ultra, report only: 0 built in play\n        ${describeAutoProbe(run([edge, back, hot, veryHot]), 0).replaceAll('\n', '\n        ')}` }] })
  assert.match(summary, /READ BEFORE PROMOTING: 1 report line says LOOK \(gl-error-probe \(Auto in play on a phone\)\)\./)
})

test('parseQualityFrameCost requires 6 WebGPU + 6 WebGL 2 rows with finite metrics and rejects partial tables', () => {
  const makeRow = (b, q, gpu = '2.50') => `| ${b} | ${q} | 1.10 | 0.80 | 1.90 | 2.40 | ${gpu} |`
  const levels = ['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra']
  const full = [
    'Frame cost (ms), v26.11.2908. Chrome 130, Apple M3, darwin arm64.',
    '| Backend | Quality | Script p50 | GPU tail p50 | Total p50 | Total p95 | GPU span p50 |',
    '|---|---|---|---|---|---|---|',
    ...levels.map((q) => makeRow('WebGPU', q)),
    ...levels.map((q) => makeRow('WebGL 2', q, 'n/a')),
    '96 frames per row in two interleaved blocks.',
  ].join('\n')
  const ok = parseQualityFrameCost(full, 0)
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '12/12 rows (WebGPU 6/6, WebGL 2 6/6)')

  const short11 = full.split('\n').filter((l) => !l.includes('| WebGL 2 | Ultra |')).join('\n')
  assert.equal(parseQualityFrameCost(short11, 0).ok, false)
  assert.equal(parseQualityFrameCost(full, 0, { expectedRows: 30 }).ok, false)
  assert.equal(parseQualityFrameCost(full.replace('| 1.10 |', '| n/a |'), 0).ok, false)
})

test('parseVehicleSwitchCost rejects short counts, invalid rows, and built pipelines on exit 0', () => {
  const row = (b, r, from, to) => `${b} L3 ${r} ${from} -> ${to}: pipelines 0, frames drawn 120, swap 0.4 ms, worst script 4.0 ms (quiet 3.0) [], orbit -90.0°/5.0°, swap jump 0.1°/0.0°`
  const pairs = [['buggy', 'jet'], ['jet', 'hovercraft'], ['hovercraft', 'buggy'], ['buggy', 'hovercraft'], ['hovercraft', 'jet'], ['jet', 'buggy']]
  const lines = []
  for (const b of ['webgpu', 'webgl']) {
    for (const r of ['first', 'repeat']) {
      for (const [f, t] of pairs) lines.push(row(b, r, f, t))
    }
  }
  const ok = parseVehicleSwitchCost(lines.join('\n') + '\nOK: 24 switches, no pipelines built in play\n', 0, { expectedSwitches: 24 })
  assert.equal(ok.ok, true)
  assert.equal(ok.counted, '24/24 switches (0 pipelines built in play)')

  const cut = lines.slice(0, 18).join('\n') + '\nOK: 18 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(cut, 0, { expectedSwitches: 24 }).ok, false)

  const withInvalid = [lines[0].replace('pipelines 0', 'invalid: camera orbit did not move; pipelines 0'), ...lines.slice(1)].join('\n') + '\nOK: 24 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(withInvalid, 0, { expectedSwitches: 24 }).ok, false)

  const withBuilt = [lines[0].replace('pipelines 0', 'pipelines 2'), ...lines.slice(1)].join('\n') + '\nOK: 24 switches, no pipelines built in play\n'
  assert.equal(parseVehicleSwitchCost(withBuilt, 0, { expectedSwitches: 24 }).ok, false)
})

test('parseNetSmoke, parseRuntimeAssets, parseReconnectCheck, and parsePublicCheck reject incomplete counts on exit 0', () => {
  const smokeOk = Array.from({ length: 35 }, (_, i) => `PASS check ${i} {}`).join('\n') +
    '\nNET SMOKE SUMMARY steps passed 10/10; drops ridden through 0; connection errors 0; step retries 0/2\nNET SMOKE OK, screenshot /tmp/x.png\n'
  assert.equal(parseNetSmoke(smokeOk, 0).ok, true)
  assert.equal(parseNetSmoke(smokeOk.replace('10/10', '9/10'), 0).ok, false)
  assert.equal(parseNetSmoke(Array.from({ length: 10 }, (_, i) => `PASS check ${i} {}`).join('\n') + '\nNET SMOKE SUMMARY steps passed 10/10;\nNET SMOKE OK\n', 0).ok, false)

  const assetsOk = [
    '  ok   load and reach the lobby',
    '  ok   open the vehicle panel and preview every vehicle (buggy)',
    '  ok   drop into the world {"connected":true}',
    '  ok   drive {"ticks":100}',
    '  ok   change gear and use each tool (laser)',
    '  ok   return to the lobby and visit each panel (index)',
    '  ok   sweep styles and images for inlined binaries (0)',
    '  ok   font faces and the weights the page renders (4 faces loaded)',
    '  ok   page errors',
    'Runtime assets OK: nothing binary loaded outside the allowlist.',
  ].join('\n')
  assert.equal(parseRuntimeAssets(assetsOk, 0).ok, true)
  assert.equal(parseRuntimeAssets(assetsOk.split('\n').slice(3).join('\n'), 0).ok, false)

  const reconOk = Array.from({ length: 6 }, (_, i) => `PASS step ${i} {}`).join('\n') + '\nRECONNECT CHECK OK\n'
  assert.equal(parseReconnectCheck(reconOk, 0).ok, true)
  assert.equal(parseReconnectCheck(reconOk.split('\n').slice(2).join('\n'), 0).ok, false)

  const pubFiltered = 'HTTPS ok, certificate verified: https://beta.mira.cc/\nWSS ok: upgrade to /ws on beta.mira.cc\nPUBLIC CHECK OK 7 checks at https://beta.mira.cc/\n'
  assert.equal(parsePublicCheck(pubFiltered, 0).ok, true)
  assert.equal(parsePublicCheck(pubFiltered.replace('7 checks', '5 checks'), 0).ok, false)
  const pubRaw = Array.from({ length: 7 }, (_, i) => `PASS step ${i}`).join('\n') + '\nPUBLIC CHECK OK 7 checks at https://beta.mira.cc/\n'
  assert.equal(parsePublicCheck(pubRaw, 0).ok, true)
  assert.equal(parsePublicCheck(pubRaw.replace('PASS step 0\n', ''), 0).ok, false)
})

const CHROME = 'Chrome/143.0.7499.40 (/Applications/Google Chrome.app/Contents/MacOS/Google Chrome)'
const RAN_BY = { toolsCommit: 'c0ffee1', unmodified: true, host: 'm5', browsers: { chrome: CHROME } }
const CONTENT = { hash: 'aa11', files: 3, parts: { dist: 'd1', src: 's1' } }

test('validateProductionReceipt verifies id, fingerprint, checks, what ran them, and browser-core count', () => {
  const receipt = {
    tier: 'production',
    format: RECEIPT_FORMAT,
    id: '20261129-123416-2a114903',
    fingerprint: 'abc123',
    content: CONTENT,
    passed: true,
    timeoutS: 7200,
    ranBy: { toolsCommit: 'c0ffee1', unmodified: true, host: 'release-mac' },
    checks: REQUIRED_PRODUCTION_CHECKS.map((name) => ({
      name,
      ok: true,
      counted: 'ok',
      ranBy: RAN_BY,
      ...(name === 'browser-core' ? { expected: 10 } : {}),
    })),
  }
  const same = { id: '20261129-123416-2a114903', fingerprint: 'abc123', expectedBrowserChecks: 10 }
  assert.equal(validateProductionReceipt(receipt, same).valid, true)
  assert.equal(validateProductionReceipt(receipt, { ...same, fingerprint: 'different' }).valid, false)
  assert.equal(validateProductionReceipt(receipt, { ...same, expectedBrowserChecks: 11 }).valid, false)
  assert.equal(validateProductionReceipt({ ...receipt, checks: receipt.checks.slice(0, 6) }, same).valid, false)
  assert.match(formatSummary({ ...receipt, fromReceipt: true }), /TIER SUMMARY \(production\): PASS \(7\/7 checks, heavy timeout 7200 s, receipt 20261129-123416-2a114903\)/)

  // The fault (#1103, review): the fingerprint is typed beside a copy on another machine, so a
  // copy cut short or edited there got a valid receipt. The receipt names the bytes it was made
  // on, and is not this copy's receipt when they differ.
  assert.equal(validateProductionReceipt(receipt, { ...same, content: CONTENT }).valid, true)
  const edited = validateProductionReceipt(receipt, { ...same, content: { hash: 'bb22', files: 3, parts: { dist: 'd2', src: 's1' } } })
  assert.equal(edited.valid, false)
  assert.match(edited.reason, /not the copy the checks ran on \(dist differs; 3 files then, 3 here\)/)
  const { content: _content, ...unbound } = receipt
  assert.match(validateProductionReceipt(unbound, same).reason, /does not record the bytes/)

  // The frame cost tool stays a required check for its error verdict (#1103): it alone draws Low and Ultra.
  assert.ok(REQUIRED_PRODUCTION_CHECKS.includes('quality-frame-cost'))

  // The fault (#1103): on 24 December 2026 a run with patched check files and a substituted browser
  // would have left the same receipt as a clean one. A receipt that cannot say what ran it is not
  // reused: one written before the format recorded it, one from a modified checkout, one with a
  // check that names no browser build.
  const { format: _format, ranBy: _ranBy, ...old } = receipt
  const refusedOld = validateProductionReceipt({ ...old, checks: old.checks.map(({ ranBy: _r, ...c }) => c) }, same)
  assert.equal(refusedOld.valid, false)
  assert.match(refusedOld.reason, /written before receipts recorded what ran the checks/)
  assert.equal(validateProductionReceipt({ ...receipt, ranBy: { ...receipt.ranBy, unmodified: false } }, same).valid, false)
  const silent = receipt.checks.map((c) => (c.name === 'latency-smoke' ? { ...c, ranBy: { ...RAN_BY, browsers: {} } } : c))
  assert.match(validateProductionReceipt({ ...receipt, checks: silent }, same).reason, /does not say what ran latency-smoke/)

  // Who ran it is in the summary, and a substituted browser cannot be missed there.
  assert.match(formatSummary(receipt), /ran by checkout c0ffee1 \(unmodified\) on release-mac; browsers: Chrome\/143/)
  assert.doesNotMatch(formatSummary(receipt), /SUBSTITUTED BROWSER/)
  const shell = 'HeadlessChrome/143.0.7499.4 (/Users/x/Library/Caches/ms-playwright/chromium_headless_shell-1200/chrome-headless-shell)'
  const onShell = { ...receipt, checks: receipt.checks.map((c) => ({ ...c, ranBy: { ...RAN_BY, browsers: { chrome: shell } } })) }
  assert.equal(browserNotes(onShell.checks).length, 1)
  assert.match(formatSummary(onShell), /SUBSTITUTED BROWSER: the checks asked for channel 'chrome' and got a headless shell: HeadlessChrome\/143/)
  assert.equal(validateProductionReceipt(onShell, same).valid, true, 'a substituted browser is recorded, never refused')
  const other = { ...RAN_BY, browsers: { chrome: 'Chrome/143.0.7499.4 (/opt/chromium/chrome)' } }
  assert.match(browserNotes([{ ranBy: other }])[0], /got another program/)
})

test('a production tier stopped part way goes on from the check it stopped in', async () => {
  // The fault (#1103): the receipt was written once, after every check, so a promotion stopped in
  // its sixth check started again at the first and lost 45 minutes.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-resume-'))
  try {
    const file = join(dir, 'frozen-a.json.progress')
    const names = REQUIRED_PRODUCTION_CHECKS.filter((n) => n !== 'browser-core')
    const tied = { id: 'frozen-a', fingerprint: 'fp-a', ranBy: RAN_BY, content: CONTENT }
    const save = (passed) => writeFileSync(file, JSON.stringify({ tier: 'production', format: RECEIPT_FORMAT, partial: true, id: 'frozen-a', fingerprint: 'fp-a', content: CONTENT, checks: passed }))
    const saved = () => JSON.parse(readFileSync(file, 'utf8'))
    const ran = []
    const runUntil = (stopAt) => async (name) => {
      if (name === stopAt) throw new Error('the job was stopped')
      ran.push(name)
      return { name, ok: true, counted: 'ok', ranBy: RAN_BY }
    }
    await assert.rejects(runChecksWithResume({ names, run: runUntil(names[3]), save, log: () => {} }), /stopped/)
    assert.deepEqual(ran, names.slice(0, 3))

    ran.length = 0
    const checks = await runChecksWithResume({ names, kept: reusableChecks(saved(), tied), run: runUntil(null), save, log: () => {} })
    assert.deepEqual(ran, names.slice(3), 'only the checks the stopped run had not passed run again')
    assert.deepEqual(checks.map((c) => [c.name, c.ok, Boolean(c.resumed)]), names.map((n, i) => [n, true, i < 3]))
    assert.equal(saved().checks.length, names.length)

    // The fault this guards: a pass kept across fingerprints would promote bytes nobody checked.
    // Nothing is kept for another fingerprint, no fingerprint, another frozen id, another commit of
    // the tools, a modified checkout or another browser build.
    assert.equal(reusableChecks(saved(), tied).size, names.length)
    assert.equal(reusableChecks(saved(), { ...tied, fingerprint: 'fp-b' }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, fingerprint: '' }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, id: 'frozen-b' }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, ranBy: { ...RAN_BY, toolsCommit: 'deadbee' } }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, ranBy: { ...RAN_BY, unmodified: false } }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, ranBy: { ...RAN_BY, browsers: { chrome: 'HeadlessChrome/143.0.7499.4' } } }).size, 0)
    assert.equal(reusableChecks({ ...saved(), format: 1 }, tied).size, 0)
    // Nor for other bytes of the copy, or on another machine: a progress file carried along would
    // end in a receipt that names a machine the checks never ran on.
    assert.equal(reusableChecks(saved(), { ...tied, content: { ...CONTENT, hash: 'bb22' } }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, content: undefined }).size, 0)
    assert.equal(reusableChecks(saved(), { ...tied, ranBy: { ...RAN_BY, host: 'release-mac' } }).size, 0)
    // A saved failure, and the core browser checks (read from their own result), are never kept.
    const odd = { ...saved(), checks: [{ name: names[0], ok: false, counted: 'x', ranBy: RAN_BY }, { name: 'browser-core', ok: true, counted: '10/10', ranBy: RAN_BY }] }
    assert.equal(reusableChecks(odd, tied).size, 0)

    // --only runs what it names again even though it passed, keeps the other saved passes, and a
    // failure takes its own earlier pass out: the latest result stands.
    ran.length = 0
    const failing = async (name) => { ran.push(name); return { name, ok: false, counted: 'broke', reason: 'exit 1', ranBy: RAN_BY } }
    await runChecksWithResume({ names: [names[1]], alsoSaved: reusableChecks(saved(), tied), run: failing, save, log: () => {} })
    assert.deepEqual(ran, [names[1]])
    assert.deepEqual(saved().checks.map((c) => c.name).sort(), names.filter((n) => n !== names[1]).sort())
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a page or GL error at any level fails the frame cost check; its timings only report', async () => {
  // The faults (#1103): the table held up promotions as a measurement, and taking the whole tool
  // out of the verdict would have left Low and Ultra with nothing that fails on a page or GL error.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-frame-'))
  const passing = () => ({ tier: 'production', id: 'frozen-x', passed: true, checks: [{ name: 'gl-error-probe', ok: true, counted: '2/2' }], reports: [] })
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  const row = (backend, level, cost = '8.1') => `| ${backend} | ${level} | ${cost} | 9.2 | 10.3 | 11.4 | note |`
  const tableOf = (cost) => ['Frame cost (ms), 1280 x 720', ...['WebGPU', 'WebGL 2'].flatMap((b) => [1, 2, 3, 4, 5, 6].map((l) => row(b, `L${l}`, cost)))].join('\n')
  const table = tableOf('8.1')
  const quiet = { loadBefore: 3, loadAfter: 4, cores: 12, measuredAt: '2026-12-24T22:00:00.000Z', host: 'm5' }
  try {
    const clean = splitFrameCost(table, 0, quiet)
    assert.deepEqual([clean.check.ok, clean.timings.ok], [true, true])
    assert.match(clean.markdown, /^Frame cost \(ms\)[\s\S]*\| WebGL 2 \| L6 \|/)

    // The tool exits non-zero on a page or GL error: the check fails, whatever the table says.
    const errored = splitFrameCost(table, 1, quiet)
    assert.equal(errored.check.ok, false)
    assert.match(errored.check.reason, /exit 1/)
    assert.equal(errored.markdown, '')
    // The fault (review): a WebGL error left by the change to a level, where its materials are
    // built, was printed by the tool and ended with 0. It fails the check.
    const onChange = splitFrameCost(table, 0, { ...quiet, output: `${table}\nwebgl Ultra GL error present before sampling: 1282\n` })
    assert.equal(onChange.check.ok, false)
    assert.match(onChange.check.reason, /1 GL error on the change to a level \(webgl Ultra GL error present before sampling: 1282\)/)
    // Timings kept from a stopped run say when and where they were measured, never as this run's.
    assert.deepEqual([clean.timings.measuredAt, clean.timings.host], ['2026-12-24T22:00:00.000Z', 'm5'])
    assert.match(formatReportRow({ ...clean.timings, kept: true }), /\[measured 2026-12-24T22:00:00\.000Z on m5, in an earlier run that was stopped\]/)
    assert.doesNotMatch(formatReportRow(clean.timings), /earlier run/)
    // A run that ended well but did not draw every level has not checked every level.
    const short = splitFrameCost(row('WebGPU', 'L1'), 0, quiet)
    assert.equal(short.check.ok, false)
    assert.match(short.check.reason, /expected 6 WebGPU and 6 WebGL 2 rows, saw 1 and 0/)

    // Taken above the core count the timings read unmeasured, and the error verdict stands.
    const loaded = splitFrameCost(table, 0, { loadBefore: 31, loadAfter: 31, cores: 12 })
    assert.equal(loaded.check.ok, true)
    assert.equal(loaded.timings.ok, false)
    assert.match(loaded.timings.reason, /unmeasured: the one-minute load was 31\.0 before and 31\.0 after, above this machine's 12 cores/)
    assert.equal(loaded.markdown, '')
    // A timing that is not a number never fails the check either.
    const blank = splitFrameCost(tableOf('n/a'), 0, quiet)
    assert.deepEqual([blank.check.ok, blank.timings.ok], [true, false])

    // The receipt is on disk, and the progress file gone, before a report is added; the table for
    // the release notes is beside it.
    const receipt = join(dir, 'a.json'), progress = `${receipt}.progress`
    writeFileSync(progress, '{}')
    let atCave = null
    const cave = async () => { atCave = { receipt: read(receipt), progress: existsSync(progress) }; return { exitCode: 0, durationS: 1, output: '| alpine 7 | 9.81 | 2 | 10 | 0 | 3 |' } }
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: receipt, progressPath: progress, savedReports: [clean.timings], frameCostTable: clean.markdown, runReport: cave, log: () => {} }), 0)
    assert.equal(atCave.progress, false)
    assert.equal(atCave.receipt.passed, true)
    assert.deepEqual(read(receipt).reports.map((r) => [r.name, r.ok]), [['frame-cost-timings', true], ['cave-drive-report', true]])
    assert.match(readFileSync(`${receipt}.frame-cost.md`, 'utf8'), /\| WebGL 2 \| L6 \|/)

    // Unmeasured timings leave the tier passing with its receipt, and take an older table away.
    const lines = []
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: receipt, savedReports: [loaded.timings], frameCostTable: '', log: (l) => lines.push(l) }), 0)
    assert.equal(read(receipt).passed, true)
    assert.equal(existsSync(`${receipt}.frame-cost.md`), false)
    // The fault (F4): a LOOK was only seen after the deploy. It is counted in one line under the summary.
    assert.ok(lines.includes('READ BEFORE PROMOTING: 1 report line says LOOK (frame-cost-timings).'), lines.join('\n'))
    assert.equal(lookLine(passing()), '')
    const probe = (report) => lookLine({ checks: [{ name: 'gl-error-probe', ok: true, report }] })
    assert.equal(probe('Ultra, report only: 0 built in play (150.0 s); Second world, report only: 0 built in play; entered: archipelago (90.0 s)'), '')
    assert.match(probe('Ultra, report only: 0 built in play (150.0 s); Second world, report only: LOOK AT THIS: 12 built in play (90.0 s)'), /1 report line says LOOK \(gl-error-probe \(Second world\)\)/)
    assert.match(probe(`${describeUltraProbe('', 1)} (0.8 s); ${describeSecondWorldProbe('', 1)} (0.8 s)`), /2 report lines say LOOK \(gl-error-probe \(Ultra\), gl-error-probe \(Second world\)\)/)
    // Inside a promotion the same count reads READ THIS: "before promoting" would be untrue there.
    assert.match(lookLine({ ...read(receipt), promoting: true }), /^READ THIS: 1 report line says LOOK/)
    assert.match(formatSummary({ ...read(receipt), fromReceipt: true }), /READ BEFORE PROMOTING: 1 report line says LOOK/)
    assert.equal(await finishProductionTier({ report: { ...passing(), passed: false }, log: () => {} }), 1)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a pass is saved for a later run only from an unchanged checkout and the tier as written', () => {
  // The faults (#1103, review): the checkout was looked at once, at the start, so a file patched
  // while the checks ran still saved passes as clean; and a pass made with fewer switch levels or
  // one probe level was kept as if the whole check had run.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-save-'))
  try {
    const path = join(dir, 'a.json.progress')
    const tools = { commit: 'c0ffee1', unmodified: true }
    let now = { ...tools }
    const lines = []
    const save = progressSaver({ path, head: { tier: 'production', id: 'frozen-a' }, tools, state: () => now, log: (l) => lines.push(l) })
    const one = { name: 'gl-error-probe', ok: true }, two = { name: 'latency-smoke', ok: true }
    save([one])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).checks, [one])
    now = { commit: 'c0ffee1', unmodified: false }
    save([one, two])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).checks, [one], 'nothing is saved once a tracked file changed')
    now = { ...tools }
    save([one, two])
    assert.deepEqual(JSON.parse(readFileSync(path, 'utf8')).checks, [one], 'and nothing after it, even if the file is put back')
    assert.equal(lines.length, 1)
    const moved = progressSaver({ path: join(dir, 'b'), head: {}, tools, state: () => ({ commit: 'deadbee', unmodified: true }), log: () => {} })
    moved([one])
    assert.equal(existsSync(join(dir, 'b')), false, 'a checkout moved to another commit saves nothing')

    assert.deepEqual(nonDefaultSettings({ switchLevels: '3' }, {}), [])
    assert.deepEqual(nonDefaultSettings({ switchLevels: '1' }, { MIRA_PROBE_GFX: '6', MIRA_PROBE_PLANET: '' }), ['--switch-levels', 'MIRA_PROBE_GFX'])
    assert.deepEqual(nonDefaultSettings({}, { MIRA_PROBE_PLANET: 'lava' }), ['MIRA_PROBE_PLANET'])
    assert.deepEqual(nonDefaultSettings({}, { MIRA_PROBE_SECOND: 'archipelago' }), ['MIRA_PROBE_SECOND'])
    // Left set in the shell, it would run the report-only Auto pass where the blocking probe belongs (#961).
    assert.deepEqual(nonDefaultSettings({}, { MIRA_PROBE_AUTO: '1' }), ['MIRA_PROBE_AUTO'])
    // The frame cost check draws other parameters or another camera with these two.
    assert.deepEqual(nonDefaultSettings({}, { MIRA_FRAME_COST_PARAMS: '{}', MIRA_FRAME_COST_SKY: '1' }), ['MIRA_FRAME_COST_PARAMS', 'MIRA_FRAME_COST_SKY'])

    // The fault (F2): the two commands kept their own limit past the moment their job is stopped.
    assert.equal(withinDeadline(2400, {}, 1000), 2400)
    assert.equal(withinDeadline(2400, { MIRA_HEAVY_DEADLINE: '2000' }, 1000), 940)
    assert.equal(withinDeadline(2400, { MIRA_HEAVY_DEADLINE: '9000' }, 1000), 2400)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('the long sweeps are one report line at promotion and never refuse it', async () => {
  // The fault (#1103): the sweep cases were moved out of the blocking suite behind MIRA_LONG_SWEEPS=1
  // and nothing ran them, so a broken sweep could ship unseen. They must be seen, and must not gate.
  const commit = 'a54c0cbfdf8a3d775adfa91556f5eb7b232110bd'
  const result = {
    tier: 'sweeps', format: RECEIPT_FORMAT, commit, passed: true, ranAt: '2026-12-24T23:30:00.000Z',
    check: { name: 'long-sweeps', ok: true, counted: 'files 7/7, tests 41/41', ranBy: { toolsUnmodified: true, checkout: commit, unmodified: true, host: 'nexus' } },
  }
  const passed = readSweepsResult(result, { commit })
  assert.deepEqual(passed, { name: 'long-sweeps', ok: true, counted: 'files 7/7, tests 41/41, saved 2026-12-24T23:30:00.000Z on nexus' })
  const missing = readSweepsResult(null, { commit, path: '/stable/tiers/sweeps.json' })
  assert.equal(missing.ok, false)
  assert.ok(missing.reason.includes(`node tools/release-tiers.mjs sweeps --commit ${commit} --result /stable/tiers/sweeps.json`))
  const failed = readSweepsResult({ ...result, passed: false, check: { ...result.check, ok: false, counted: 'files 6/7, tests 40/41', reason: '1 failed tests' } }, { commit })
  assert.deepEqual([failed.ok, failed.counted, failed.reason], [false, 'files 6/7, tests 40/41', 'failed when it ran: 1 failed tests'])
  assert.equal(readSweepsResult(result, { commit: 'fd438e6c7' }).ok, false, 'a pass for another commit is not this commit\'s')
  const elsewhere = readSweepsResult({ ...result, check: { ...result.check, ranBy: { ...result.check.ranBy, checkout: 'fd438e6c7' } } }, { commit })
  assert.match(elsewhere.reason, /ran in a checkout of fd438e6c7/)
  // A commit from before the script existed has nothing to run: one plain line, not a LOOK.
  const absent = readSweepsResult(null, { commit, present: false })
  assert.deepEqual([absent.ok, absent.counted], [true, 'not present at this commit (no npm run test:sweeps)'])
  assert.equal(hasSweepsScript('{"scripts":{"test:sweeps":"MIRA_LONG_SWEEPS=1 vitest run tests/world/massif-routes.test.ts"}}'), true)
  assert.equal(hasSweepsScript('{"scripts":{"test":"vitest run"}}'), false)
  assert.equal(hasSweepsScript('not json'), false)
  assert.equal(sweepsResultPath('/stable/tiers', commit), `/stable/tiers/sweeps-${commit}.json`)

  // The fault (#1103, the prune's review): a printed command nobody was told to run, and a LOOK
  // among other lines. A promotion says in one line whether they passed on this exact build; it
  // shows by default and refuses only when the setting says so.
  assert.deepEqual(sweepsVerdict(passed), { ok: true, refuse: false, line: 'LONG SWEEPS: passed on this build (files 7/7, tests 41/41, saved 2026-12-24T23:30:00.000Z on nexus).' })
  assert.match(sweepsVerdict(missing).line, /^LONG SWEEPS: NOT PASSED ON THIS BUILD \(no saved result; never run for this commit.*Shown, not refused: MIRA_SWEEPS_REQUIRED=1 makes this a refusal\.$/)
  assert.equal(sweepsVerdict(missing).refuse, false)
  assert.deepEqual([sweepsVerdict(failed, { required: true }).refuse, sweepsVerdict(passed, { required: true }).refuse], [true, false])
  assert.match(sweepsVerdict(failed, { required: true }).line, /This promotion is refused \(MIRA_SWEEPS_REQUIRED=1\)\.$/)
  assert.match(sweepsVerdict(undefined).line, /the receipt says nothing about them/)
  assert.equal(sweepsVerdict(absent).line, 'LONG SWEEPS: none at this commit, nothing to run.')

  // The fault (#1103, review): the machine that made the receipt could not read the commit, wrote
  // "not present", and the promotion repeated it as "nothing to run" for sweeps that never ran.
  // With no result file the receipt's entry counts only when it is a real pass.
  const forgotten = currentSweeps({ receiptEntry: absent, fileResult: null, commit, present: true, path: '/stable/tiers/sweeps.json' })
  assert.deepEqual([forgotten.ok, forgotten.counted], [false, 'no saved result'])
  assert.equal(sweepsVerdict(forgotten, { required: true }).refuse, true)
  const unread = currentSweeps({ receiptEntry: absent, fileResult: null, commit, present: null })
  assert.equal(unread.ok, false, 'a commit git cannot read is not a commit without sweeps')
  assert.match(unread.reason, /git on this machine cannot read a54c0cbfd/)
  assert.equal(currentSweeps({ receiptEntry: absent, fileResult: null, commit, present: false }).ok, true, 'no script at a commit git can read: nothing to run')
  assert.equal(currentSweeps({ receiptEntry: passed, fileResult: null, commit, present: null }), passed, 'a real pass in the receipt stands')
  assert.equal(currentSweeps({ receiptEntry: passed, fileResult: { ...result, passed: false, check: { ...result.check, ok: false } }, commit, present: true }).ok, false, 'the file beside the receipt is newer than the receipt')
  assert.equal(currentSweeps({ receiptEntry: passed, fileResult: {}, commit, present: true }).counted, 'unreadable result')
  // The setting refuses a promotion. The M5's own run promotes nothing and must not say it does.
  const onM5 = sweepsVerdict(forgotten, { required: true, promoting: false })
  assert.equal(onM5.refuse, false)
  assert.match(onM5.line, /A promotion of this build will be refused \(MIRA_SWEEPS_REQUIRED=1\)\.$/)

  // NOTE and LOOK under the summary, and a missing or failed sweep leaves the tier passing with its receipt.
  const report = () => ({ tier: 'production', id: 'frozen-x', passed: true, checks: [{ name: 'gl-error-probe', ok: true, counted: '2/2' }], reports: [] })
  assert.match(formatSummary({ ...report(), reports: [passed] }), /NOTE  long-sweeps\s+files 7\/7, tests 41\/41, saved .*\(report only\)/)
  assert.match(formatSummary({ ...report(), reports: [missing] }), /LOOK  long-sweeps\s+no saved result/)
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-sweeps-'))
  try {
    const receipt = join(dir, 'a.json')
    assert.equal(await finishProductionTier({ report: report(), receiptPath: receipt, savedReports: [failed], log: () => {} }), 0)
    const written = JSON.parse(readFileSync(receipt, 'utf8'))
    assert.equal(written.passed, true)
    assert.deepEqual(written.reports.map((r) => [r.name, r.ok]), [['long-sweeps', false]])
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('core browser checks report Chrome by default and the original engines with WebKit enabled', () => {
  const names = JSON.parse(readFileSync(new URL('../ops/browser-core.json', import.meta.url), 'utf8'))
  const chromeOnly = ['galaxy', 'cursor']
  const webkitOnly = ['touch-stick', 'phone-panels']
  for (const name of names) {
    const source = readFileSync(new URL(`../tests/ui/${name}.mjs`, import.meta.url), 'utf8')
    assert.deepEqual(browsersOfScript(source, {}), ['chrome'], name)
    assert.deepEqual(browsersOfScript(source, { MIRA_CHECK_WEBKIT: '0' }), ['chrome'], name)
    const optedIn = chromeOnly.includes(name) ? ['chrome'] : webkitOnly.includes(name) ? ['webkit'] : ['chrome', 'webkit']
    assert.deepEqual(browsersOfScript(source, { MIRA_CHECK_WEBKIT: '1' }), optedIn, name)
  }
  assert.ok(TIER_FILES.includes('tools/lib/core-browser.mjs'))
})

test('the promotion reads the core browser result saved for its commit and refuses any other', () => {
  // The fault (#1103): the ten checks run from source at a commit, so a pass for another commit, a
  // failed run or no run at all says nothing about the build being promoted.
  const commit = 'a54c0cbfdf8a3d775adfa91556f5eb7b232110bd'
  const webkit = 'WebKit 26.0 (Playwright build 2227)'
  const result = {
    tier: 'browser-core', format: RECEIPT_FORMAT, commit, passed: true, ranAt: '2026-12-24T20:00:00.000Z',
    expectedNames: ['galaxy', 'touch-stick'],
    check: {
      name: 'browser-core', ok: true, counted: '2/2 checks passed', passed: 2, expected: 2, durationS: 561,
      scripts: { galaxy: ['chrome'], 'touch-stick': ['webkit'] },
      ranBy: { toolsCommit: 'c0ffee1', toolsUnmodified: false, checkout: commit, unmodified: true, browsers: { chrome: CHROME, webkit }, host: 'm5' },
    },
  }
  const read = readBrowserCoreResult(result, { commit })
  assert.equal(read.ok, true)
  assert.equal(read.expected, 2)
  assert.deepEqual(read.ranBy.browsers, { chrome: CHROME, webkit })
  assert.match(read.report, /read from the result saved 2026-12-24T20:00:00\.000Z on m5/)
  // The fault (F1): toolsUnmodified was written and never read, and the commit was the file's own claim.
  assert.match(read.report, /the tools that ran them came from a checkout with changed tracked files/)
  const cleanTools = { ...result, check: { ...result.check, ranBy: { ...result.check.ranBy, toolsUnmodified: true } } }
  assert.doesNotMatch(readBrowserCoreResult(cleanTools, { commit }).report, /changed tracked files/)
  const elsewhere = { ...result, check: { ...result.check, ranBy: { ...result.check.ranBy, checkout: 'fd438e6c7' } } }
  assert.match(readBrowserCoreResult(elsewhere, { commit }).reason, /ran in a checkout of fd438e6c7, not a54c0cbfd/)

  assert.match(readBrowserCoreResult(null, { commit }).reason, /were not saved for a54c0cbfd/)
  assert.match(readBrowserCoreResult(result, { commit: 'fd438e6c7' }).reason, /saved for a54c0cbfd.*, not fd438e6c7/)
  const failed = { ...result, passed: false, check: { ...result.check, ok: false, counted: '1/2 checks passed', reason: 'failed: galaxy' } }
  assert.deepEqual([readBrowserCoreResult(failed, { commit }).ok, readBrowserCoreResult(failed, { commit }).reason], [false, 'failed when it ran: failed: galaxy'])
  // A result that claims a pass over a short count, from a modified checkout, or without its browsers.
  assert.equal(readBrowserCoreResult({ ...result, check: { ...result.check, passed: 1 } }, { commit }).ok, false)
  const patched = { ...result, check: { ...result.check, ranBy: { ...result.check.ranBy, unmodified: false } } }
  assert.match(readBrowserCoreResult(patched, { commit }).reason, /changed tracked files/)
  const unnamed = { ...result, check: { ...result.check, ranBy: { ...result.check.ranBy, browsers: {} } } }
  assert.match(readBrowserCoreResult(unnamed, { commit }).reason, /which browsers/)
  assert.equal(readBrowserCoreResult({ ...result, format: 1 }, { commit }).ok, false)

  assert.equal(browserCoreResultPath('/stable/tiers', commit), `/stable/tiers/browser-core-${commit}.json`)
  // Which browsers a check starts is read from what it imports, so the result can name them.
  assert.deepEqual(browsersOfScript("import { chromium, webkit, devices } from 'playwright-core'"), ['chrome', 'webkit'])
  assert.deepEqual(browsersOfScript("import { webkit, devices } from 'playwright-core'"), ['webkit'])
  assert.deepEqual(browsersOfScript("import assert from 'node:assert/strict'"), [])
})

test('the production tier refuses without a saved core browser pass, and --only writes no receipt', () => {
  // The faults (#1103): a promotion that went ahead with no core browser result for its commit, and
  // single checks added up to a receipt nobody ran in full.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-core-'))
  try {
    // A commit no clone has: git here cannot read it, as on a machine that never fetched the beta.
    const commit = '0123456789abcdef0123456789abcdef01234567'
    mkdirSync(join(dir, 'frozen/dist'), { recursive: true })
    mkdirSync(join(dir, 'tiers'))
    writeFileSync(join(dir, 'frozen/dist/build.json'), JSON.stringify({ id: 'frozen-a', version: 'v26.12.2407', commit }))
    const receipt = join(dir, 'tiers/frozen-a.json')
    const { MIRA_HEAVY_DEADLINE: _d, MIRA_HEAVY_TIMEOUT_S: _t, SYN3H_HEAVY_TIMEOUT_S: _s, ...env } = process.env // rename-keep
    const tier = () => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', join(dir, 'frozen'), '--fingerprint', 'fp-a', '--receipt', receipt, '--only', 'browser-core'], { encoding: 'utf8', env })

    const missing = tier()
    assert.equal(missing.status, 1, missing.stderr)
    assert.match(missing.stdout, /FAIL browser-core: no saved result/)
    assert.ok(missing.stderr.includes(`node tools/release-tiers.mjs browser-core --commit ${commit} --result ${browserCoreResultPath(join(dir, 'tiers'), commit)}`), missing.stderr)

    const result = {
      tier: 'browser-core', format: RECEIPT_FORMAT, commit, passed: true, ranAt: '2026-12-24T20:00:00.000Z', expectedNames: ['galaxy'],
      check: { name: 'browser-core', ok: true, counted: '1/1 checks passed', passed: 1, expected: 1, durationS: 60, scripts: { galaxy: ['chrome'] },
        ranBy: { toolsCommit: 'c0ffee1', checkout: commit, unmodified: true, browsers: { chrome: CHROME }, host: 'm5' } },
    }
    writeFileSync(browserCoreResultPath(join(dir, 'tiers'), commit), JSON.stringify(result))
    const pass = tier()
    assert.equal(pass.status, 0, pass.stderr + pass.stdout)
    assert.match(pass.stdout, /PASS browser-core: 1\/1 checks passed/)
    assert.equal(existsSync(receipt), false, '--only writes no receipt by itself')

    writeFileSync(browserCoreResultPath(join(dir, 'tiers'), commit), JSON.stringify({ ...result, commit: 'fd438e6c7' }))
    const other = tier()
    assert.equal(other.status, 1)
    assert.match(other.stdout, /FAIL browser-core: another commit/)

    // The owner, 24 December 2026: "Production checks always run on your M5." Asked only to read a
    // receipt, the tier runs nothing without one and prints the lines to run there.
    const noReceipt = spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', join(dir, 'frozen'), '--fingerprint', 'fp-a', '--receipt', receipt, '--require-receipt'], { encoding: 'utf8', env })
    assert.equal(noReceipt.status, 1)
    assert.match(noReceipt.stderr, /NO PRODUCTION RECEIPT for frozen-a/)
    assert.ok(noReceipt.stderr.includes('production --frozen <frozen copy> --fingerprint fp-a --receipt <tiers>/frozen-a.json'), noReceipt.stderr)
    assert.doesNotMatch(noReceipt.stdout, /^-- /m, 'no check started')

    // A copy with one changed byte in dist gets no promotion: the receipt made on the first bytes
    // is read for the copy as it is now, and is not its receipt. Put back, it is read again.
    const frozen = join(dir, 'frozen')
    const names = ['browser-core', 'gl-error-probe', 'quality-frame-cost', 'vehicle-switch-cost', 'latency-smoke', 'runtime-assets', 'reconnect-check']
    const head = spawnSync('git', ['rev-parse', 'HEAD'], { cwd: new URL('.', import.meta.url).pathname, encoding: 'utf8' }).stdout.trim()
    const ranBy = { toolsCommit: head, unmodified: true, host: 'm5', browsers: { chrome: CHROME } }
    writeFileSync(receipt, JSON.stringify({
      tier: 'production', format: RECEIPT_FORMAT, id: 'frozen-a', fingerprint: 'fp-a', content: hashFrozenCopy(frozen), passed: true, ranBy,
      checks: names.map((name) => ({ name, ok: true, counted: 'ok', ranBy, ...(name === 'browser-core' ? { expected: 10 } : {}) })),
      // What the M5 wrote when its git could not read the commit. The promotion must not repeat it.
      reports: [{ name: 'long-sweeps', ok: true, counted: 'not present at this commit (no npm run test:sweeps)' }],
    }))
    const promote = () => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', frozen, '--fingerprint', 'fp-a', '--receipt', receipt, '--require-receipt'], { encoding: 'utf8', env: { ...env, MIRA_HEAVY_TIMEOUT_S: '600' } })
    const carried = promote()
    assert.equal(carried.status, 0, carried.stderr + carried.stdout)
    assert.match(carried.stdout, /TIER SUMMARY \(production\): PASS \(7\/7 checks/)
    // The promotion states the long sweeps of this build in one line, and refuses only on the setting.
    assert.match(carried.stdout, /^LONG SWEEPS: NOT PASSED ON THIS BUILD .*Shown, not refused/m)
    const required = spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', frozen, '--fingerprint', 'fp-a', '--receipt', receipt, '--require-receipt'], { encoding: 'utf8', env: { ...env, MIRA_HEAVY_TIMEOUT_S: '600', MIRA_SWEEPS_REQUIRED: '1' } })
    assert.equal(required.status, 1, 'with the setting on, a promotion without a sweeps pass is refused')
    assert.match(required.stdout, /This promotion is refused \(MIRA_SWEEPS_REQUIRED=1\)/)
    // The same receipt found by a run that promotes nothing (the M5's own) is not a refusal.
    const plain = spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', frozen, '--fingerprint', 'fp-a', '--receipt', receipt, '--allow-short-timeout'], { encoding: 'utf8', env: { ...env, MIRA_HEAVY_TIMEOUT_S: '600', MIRA_SWEEPS_REQUIRED: '1' } })
    assert.equal(plain.status, 0, plain.stderr + plain.stdout)
    assert.match(plain.stdout, /NOT PASSED ON THIS BUILD .*A promotion of this build will be refused/)
    writeFileSync(join(frozen, 'dist/build.json'), JSON.stringify({ id: 'frozen-a', version: 'v26.12.2407', commit }) + ' ')
    const changed = promote()
    assert.equal(changed.status, 1)
    assert.match(changed.stdout, /is not reused: the frozen copy here is not the copy the checks ran on \(dist differs/)
    assert.match(changed.stderr, /NO PRODUCTION RECEIPT/)
    writeFileSync(join(frozen, 'dist/build.json'), JSON.stringify({ id: 'frozen-a', version: 'v26.12.2407', commit }))
    rmSync(receipt)

    // The fault (#1103, review): a promotion that runs the checks here (the override, no receipt)
    // never asked about the sweeps. With the setting on it is refused before the first check.
    const overridden = spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', frozen, '--fingerprint', 'fp-a', '--receipt', receipt, '--allow-short-timeout'], { encoding: 'utf8', env: { ...env, MIRA_HEAVY_TIMEOUT_S: '600', MIRA_TIER_PROMOTING: '1', MIRA_SWEEPS_REQUIRED: '1' } })
    assert.equal(overridden.status, 1, overridden.stderr + overridden.stdout)
    assert.match(overridden.stdout, /^LONG SWEEPS: NOT PASSED ON THIS BUILD .*This promotion is refused/m)
    assert.match(overridden.stdout, /No check was started\./)
    assert.doesNotMatch(overridden.stdout, /^-- /m, 'no check started')

    // A receipt is for the tier as written: a full run with a probe pointed at one level is refused.
    const narrowed = spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'production',
      '--frozen', join(dir, 'frozen'), '--fingerprint', 'fp-a', '--receipt', receipt], { encoding: 'utf8', env: { ...env, MIRA_PROBE_GFX: '6' } })
    assert.equal(narrowed.status, 2)
    assert.match(narrowed.stderr, /changes what the checks do \(MIRA_PROBE_GFX\)/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a frozen copy is hashed from its own files, and a receipt from unknown tools is refused', () => {
  // The faults (#1103, review): nothing tied a receipt to the bytes that were tested, and a
  // receipt from a checkout weeks old or on another branch was as good as any.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-bytes-'))
  try {
    const copy = join(dir, 'copy')
    mkdirSync(join(copy, 'dist/assets'), { recursive: true })
    mkdirSync(join(copy, 'src'))
    mkdirSync(join(copy, '.wrangler'))
    writeFileSync(join(copy, 'dist/assets/a.js'), 'a')
    writeFileSync(join(copy, 'src/main.ts'), 'm')
    writeFileSync(join(copy, 'wrangler.toml'), 'w')
    const first = hashFrozenCopy(copy)
    assert.equal(first.files, 3)
    assert.deepEqual(Object.keys(first.parts).sort(), ['dist', 'src', 'wrangler.toml'])
    // What the checks write, and the link to another checkout's modules, are not the copy.
    writeFileSync(join(copy, '.wrangler/state'), 'written by a check')
    symlinkSync(join(dir, 'elsewhere'), join(copy, 'node_modules'))
    assert.equal(hashFrozenCopy(copy).hash, first.hash)
    // Any other link is part of it, by where it points, and so is a dot file at the top.
    symlinkSync('a.js', join(copy, 'dist/assets/b.js'))
    const linked = hashFrozenCopy(copy)
    assert.equal(linked.files, 4)
    rmSync(join(copy, 'dist/assets/b.js'))
    symlinkSync('../../src/main.ts', join(copy, 'dist/assets/b.js'))
    assert.notEqual(hashFrozenCopy(copy).hash, linked.hash, 'a link pointed elsewhere is another copy')
    rmSync(join(copy, 'dist/assets/b.js'))
    writeFileSync(join(copy, '.assetsignore'), '*.map')
    assert.equal(hashFrozenCopy(copy).files, 4)
    // Finder's .DS_Store is not the copy: opening the folder must not refuse a receipt. Inside
    // dist it would be deployed, a list of file names, so there it does count.
    const before = hashFrozenCopy(copy).hash
    writeFileSync(join(copy, '.DS_Store'), 'finder')
    writeFileSync(join(copy, 'src/.DS_Store'), 'finder')
    assert.equal(hashFrozenCopy(copy).hash, before)
    writeFileSync(join(copy, 'dist/assets/.DS_Store'), 'finder')
    assert.notEqual(hashFrozenCopy(copy).hash, before)
    rmSync(join(copy, '.DS_Store'))
    rmSync(join(copy, 'src/.DS_Store'))
    rmSync(join(copy, 'dist/assets/.DS_Store'))
    rmSync(join(copy, '.assetsignore'))
    writeFileSync(join(copy, 'dist/assets/a.js'), 'b')
    const second = hashFrozenCopy(copy)
    assert.notEqual(second.hash, first.hash)
    assert.equal(describeContentDifference(first, second), 'dist differs; 3 files then, 3 here')
    rmSync(join(copy, 'src'), { recursive: true })
    assert.match(describeContentDifference(first, hashFrozenCopy(copy)), /src is missing here; 3 files then, 2 here/)

    const repo = join(dir, 'repo')
    mkdirSync(join(repo, 'tools'), { recursive: true })
    const git = (...args) => spawnSync('git', ['-C', repo, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(repo, 'tools/check.mjs'), 'strict\n')
    writeFileSync(join(repo, 'notes.md'), 'one\n')
    git('add', 'tools/check.mjs', 'notes.md')
    git('commit', '-q', '-m', 'one')
    const made = git('rev-parse', 'HEAD').stdout.trim()
    assert.deepEqual(receiptTools({ ranBy: { toolsCommit: made } }, repo), { ok: true, look: '' })
    writeFileSync(join(repo, 'notes.md'), 'two\n')
    git('commit', '-q', '-am', 'notes only')
    assert.equal(receiptTools({ ranBy: { toolsCommit: made } }, repo).look, '', 'a change outside the checks is nothing to read')
    writeFileSync(join(repo, 'tools/check.mjs'), 'stricter\n')
    git('commit', '-q', '-am', 'the check changed')
    assert.match(receiptTools({ ranBy: { toolsCommit: made } }, repo).look, new RegExp(`LOOK  receipt tools\\s+made by the tools at ${made.slice(0, 9)}; 1 file that make the checks differ from this checkout: tools/check\\.mjs`))
    // What the checks ARE refuses: the core list, a file it names, one of the tier's own files.
    mkdirSync(join(repo, 'ops'))
    mkdirSync(join(repo, 'tests/ui'), { recursive: true })
    writeFileSync(join(repo, 'ops/browser-core.json'), '["galaxy"]\n')
    writeFileSync(join(repo, 'tests/ui/galaxy.mjs'), 'one\n')
    writeFileSync(join(repo, 'tests/ui/other.mjs'), 'one\n')
    writeFileSync(join(repo, 'tools/gl-error-probe.mjs'), 'one\n')
    git('add', 'ops/browser-core.json', 'tests/ui/galaxy.mjs', 'tests/ui/other.mjs', 'tools/gl-error-probe.mjs')
    git('commit', '-q', '-m', 'checks')
    const withChecks = git('rev-parse', 'HEAD').stdout.trim()
    const after = (file, text) => { writeFileSync(join(repo, file), text); git('commit', '-q', '-am', file); return receiptTools({ ranBy: { toolsCommit: withChecks } }, repo) }
    writeFileSync(join(repo, 'package-lock.json'), '{}\n')
    git('add', 'package-lock.json')
    git('commit', '-q', '-m', 'lock')
    assert.match(receiptTools({ ranBy: { toolsCommit: withChecks } }, repo).look, /package-lock\.json/, 'other modules under the Worker are something to read')
    const helper = after('tests/ui/other.mjs', 'two\n')
    assert.equal(helper.ok, true, 'a tests/ui file the list does not name is a LOOK')
    assert.match(helper.look, /tests\/ui\/other\.mjs/)
    const namedFile = after('tests/ui/galaxy.mjs', 'two\n')
    assert.deepEqual([namedFile.ok, namedFile.reason], [false, `it was made at ${withChecks.slice(0, 9)} for other checks than this checkout's: tests/ui/galaxy.mjs changed since`])
    assert.match(after('tools/gl-error-probe.mjs', 'two\n').reason, /tests\/ui\/galaxy\.mjs, tools\/gl-error-probe\.mjs changed since/)
    assert.match(after('ops/browser-core.json', '["galaxy","other"]\n').reason, /ops\/browser-core\.json/)
    assert.equal(TIER_FILES.includes('tools/release-tiers.mjs'), true)
    const unknown = receiptTools({ ranBy: { toolsCommit: '0123456789abcdef0123456789abcdef01234567' } }, repo)
    assert.deepEqual([unknown.ok, unknown.reason], [false, 'the tools that made it are at 012345678, which this repository does not have'])
    assert.equal(receiptTools({ ranBy: {} }, repo).ok, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a checkout with a changed tracked file is not unmodified, and an untracked file does not count', () => {
  // The fault (#1103): six patched check files left the same receipt as a clean checkout.
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-checkout-'))
  try {
    const git = (...args) => spawnSync('git', ['-C', dir, '-c', 'user.name=t', '-c', 'user.email=t@example.invalid', '-c', 'commit.gpgsign=false', ...args], { encoding: 'utf8' })
    git('init', '-q')
    writeFileSync(join(dir, 'check.mjs'), 'export const ok = true\n')
    git('add', 'check.mjs')
    assert.equal(git('commit', '-q', '-m', 'one').status, 0)
    const clean = checkoutState(dir)
    assert.equal(clean.unmodified, true)
    assert.match(clean.commit, /^[0-9a-f]{40}$/)
    writeFileSync(join(dir, 'node_modules.note'), 'untracked')
    assert.equal(checkoutState(dir).unmodified, true)
    writeFileSync(join(dir, 'check.mjs'), 'export const ok = "patched"\n')
    assert.deepEqual(checkoutState(dir), { commit: clean.commit, unmodified: false, changed: ['check.mjs'] })
    assert.equal(checkoutState(join(dir, 'missing')).unmodified, false)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release.sh wires beta tier before Freeze, beta live summary before BETA OK, and production tier before Deploy', () => {
  const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
  const at = (needle) => release.indexOf(needle)
  assert.ok(at('run_tier beta') > at('node tools/release-notes.mjs check "$CALVER"'))
  assert.ok(at('run_tier beta') < at('# --- Freeze'))
  assert.ok(at('summarize-beta-live') > at('tools/domain.sh check beta.mira.cc'))
  assert.ok(at('summarize-beta-live') < at('echo "BETA OK:'))
  const last = (needle) => release.lastIndexOf(needle)
  assert.ok(last('run_tier production') > at('need_secrets wrangler.toml syn3h')) // rename-keep
  assert.ok(last('run_tier production') < at('# --- Deploy'))
  // The fault (#1103, review): a promotion pointed ../Syn3h-stable/current at the new build and
  // then stopped for a missing receipt, leaving `current` on a build production does not serve.
  // The receipt is read, and the fingerprint compared with the beta's, before the link moves.
  const link = at('ln -sfn "$ID" ../Syn3h-stable/current')
  assert.ok(at('--require-receipt') > 0 && at('--require-receipt') < link)
  assert.ok(at('changed since it shipped as a beta') < link)
  assert.ok(at('MIRA_TIER_FORCE=1 discards a receipt') < link, 'a forced promotion is refused in words, not ignored')
  assert.match(release, /a direct release would run the production checks on this machine/)
  // The core browser checks belong to the beta cut (#1103), after the beta is recorded and never as
  // something that can take it down; they run on this machine only when a reason is named (#1050).
  assert.ok(at('browser-core --commit $COMMIT_FULL --result') > at('>> release-notes/betas.tsv'))
  // The fault (F3): the optional run on this machine sat before BETA OK, so a live beta said nothing for ten minutes.
  assert.ok(at('if $CORE_LINE "$CORE_RESULT"') > at('echo "BETA OK:'))
  // A promotion reads the M5's receipt and runs the production checks here only for a named reason.
  assert.match(release, /The production checks run on this machine \(MIRA_PRODUCTION_TIER_ON_MAC=\$MIRA_PRODUCTION_TIER_ON_MAC\)/)
  assert.match(release, /if \[ -z "\$STUB" \] && \[ -n "\$\{MIRA_BROWSER_CORE_ON_MAC:-\}" \]; then/)
  assert.ok(!/CORE_LINE "\$CORE_RESULT".*\|\| fail/.test(release), 'a failed core browser run must not fail the beta')
  // The long sweeps: release.sh only prints the line to queue, after BETA OK, and says so when the
  // commit has no such script. It never runs them itself.
  // 1200 is the queue's day limit: a longer ask is held until midnight, and every promotion on
  // the day of its beta then read NOT PASSED for sweeps that take a minute and a half.
  assert.ok(at('run $COMMIT_FULL long-sweeps --limit 1200') > at('echo "BETA OK:'))
  // --by: the queue tells somebody. --base: the record commit moves the branch a minute after the
  // beta, and without it the next beta's sweeps make this job stale and it is skipped unrun.
  assert.match(release, /nexus-queue\.py add --base --by <your thread id> run \$COMMIT_FULL long-sweeps/)
  assert.match(release, /are not present at \$COMMIT: nothing to queue/)
  assert.ok(!/^\s*(?:node tools\/release-tiers\.mjs sweeps|npm run test:sweeps)/m.test(release), 'release.sh must not run the sweeps')
  assert.ok(at('# --- Deploy') < at('\n  DEPLOYED=1\n'))
  // The unit suite runs on Nexus (#1050). The machine goes quiet only when something does run here, and
  // the function it calls is defined by then.
  assert.match(release, /\nif \[ -n "\$BETA" \] && \[ -z "\$RESUME" \]; then\n(?: {2}#.*\n)* {2}if \[ -n "\$\{MIRA_BETA_EXTRA_CHECKS:-\}\$\{MIRA_BETA_SUITE_ON_MAC:-\}" \]; then machine quiet; else machine running; fi\n/)
  assert.ok(at('machine() {') > 0 && at('machine() {') < at('run_tier beta'))
  // Production is checked in a browser too, so the machine goes quiet before its deploy (#832).
  assert.match(release, /\n {2}machine quiet\n {2}echo "Deploying from the frozen copy/)

  const fnStart = release.indexOf('run_tier() {')
  const fnEnd = release.indexOf('\n}\n', fnStart) + 3
  assert.ok(fnStart > 0 && fnEnd > fnStart)
  const runTierFn = release.slice(fnStart, fnEnd)

  const dir = mkdtempSync(join(tmpdir(), 'mira-run-tier-'))
  try {
    mkdirSync(join(dir, 'bin'))
    const calls = join(dir, 'calls')
    writeFileSync(join(dir, 'bin/node'), '#!/bin/sh\necho "$MIRA_HEAVY_TIMEOUT_S|$*" >> "$CALLS"\n[ "${FAIL_TIER:-0}" = 0 ]\n', { mode: 0o755 })
    const invoke = (extraEnv, body) => spawnSync('/bin/sh', ['-eu', '-c', `fail() { echo "$*" >&2; exit 1; }\n${runTierFn}\n${body}`], {
      cwd: dir,
      encoding: 'utf8',
      env: { ...process.env, PATH: `${join(dir, 'bin')}:${process.env.PATH}`, CALLS: calls, STUB: '', ...extraEnv },
    })

    const pass = invoke({ MIRA_HEAVY_TIMEOUT_S: '7200' }, 'run_tier beta')
    assert.equal(pass.status, 0, pass.stderr)
    assert.match(readFileSync(calls, 'utf8'), /7200\|tools\/release-tiers\.mjs beta/)

    const failRun = invoke({ FAIL_TIER: '1' }, 'run_tier production --frozen /tmp/x')
    assert.equal(failRun.status, 1)
    assert.match(failRun.stderr, /production test tier failed/)

    writeFileSync(calls, '')
    const stubRun = invoke({ STUB: '1' }, 'run_tier beta')
    assert.equal(stubRun.status, 0)
    assert.match(stubRun.stdout, /STUB: node tools\/release-tiers\.mjs beta/)
    assert.equal(readFileSync(calls, 'utf8'), '')

    const skipRun = invoke({ MIRA_SKIP_TIER: '1' }, 'run_tier production')
    assert.equal(skipRun.status, 0)
    assert.match(skipRun.stderr, /MIRA_SKIP_TIER=1 skipped/)
    assert.equal(readFileSync(calls, 'utf8'), '')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('release.sh refuses a promotion that asks for a dry run', () => {
  // The fault (#1103): MIRA_SHIP_DRY=1 was ignored on --promote, so a rehearsal would have shipped to
  // production. Only the part of release.sh from the refusal to its arguments runs here, beside a
  // stand-in for the machine hold: a refusal must come before the hold, or every other job waits for it.
  const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
  const start = release.indexOf('if [ "${3:-}" = "--promote" ]; then\n')
  const end = release.indexOf('\nSTUB="${MIRA_RELEASE_STUB:-}"', start)
  assert.ok(start > 0 && end > start)
  const { MIRA_SHIP_DRY: _dry, MIRA_SKIP_TIER: _skip, MIRA_RELEASE_SLOT: _slot, ...clean } = process.env
  const cwd = mkdtempSync(join(tmpdir(), 'mira-promote-dry-'))
  mkdirSync(join(cwd, 'tools'))
  writeFileSync(join(cwd, 'tools/heavy.py'), 'print("HELD")\n')
  writeFileSync(join(cwd, 'tools/heavy.sh'), '#!/bin/sh\nshift 3\nMIRA_RELEASE_SLOT=1 exec /bin/sh -eu "$PWD/part.sh" "$@"\n', { mode: 0o755 })
  writeFileSync(join(cwd, 'part.sh'), `${release.slice(start, end)}\necho "GOES ON promote=$PROMOTE beta=$BETA"\n`)
  const args = (mode, dry) => spawnSync('/bin/sh', ['-eu', 'part.sh', '7', 'a note', ...mode],
    { cwd, encoding: 'utf8', env: { ...clean, ...(dry === undefined ? {} : { MIRA_SHIP_DRY: dry }) } })
  const promote = ['--promote', 'frozen-a', '--approved', 'v1', '--approval', 'ship it']
  for (const dry of ['1', 'yes']) {
    const refused = args(promote, dry)
    assert.equal(refused.status, 2, refused.stdout)
    assert.match(refused.stderr, /there is no dry promotion, and this would ship to production/)
    assert.match(refused.stderr, /release-tiers\.mjs production .*--require-receipt/, 'it names the read-only check')
    assert.equal(refused.stdout, '', 'nothing was held and nothing went on')
  }
  // Unset is a promotion as always, and 0 is what ship.sh hands down. A beta may still ask for one.
  for (const dry of [undefined, '', '0']) assert.match(args(promote, dry).stdout, /HELD\nGOES ON promote=1/)
  assert.match(args(['--beta'], '1').stdout, /HELD\nGOES ON promote= beta=1/)
  rmSync(cwd, { recursive: true, force: true })
})

test('a promotion that is refused moves nothing, and MIRA_SKIP_TIER cannot skip its receipt', () => {
  // The faults (#1103): MIRA_SKIP_TIER=1 let a promotion through with no receipt, and a promotion
  // stopped for a missing receipt left ../Syn3h-stable/current on a build production does not serve.
  const release = readFileSync(new URL('./release.sh', import.meta.url), 'utf8')
  const start = release.indexOf('elif [ -n "$PROMOTE" ]; then\n  # No build:')
  const end = release.indexOf('\nelse\necho "Freezing', start)
  assert.ok(start > 0 && end > start)
  const body = `fail() { echo "$*" >&2; exit 1; }\nrun_tier() { echo "run_tier $*"; [ -f "../Syn3h-stable/tiers/$ID.json" ] || fail "production test tier failed"; }\nif false; then :\n${release.slice(start, end)}\nfi\n` // rename-keep
  const dir = mkdtempSync(join(tmpdir(), 'mira-promote-'))
  try {
    const repo = join(dir, 'repo'), stable = join(dir, 'Syn3h-stable') // rename-keep
    mkdirSync(join(repo, 'release-notes'), { recursive: true })
    mkdirSync(join(repo, 'bin'))
    mkdirSync(join(stable, 'tiers'), { recursive: true })
    mkdirSync(join(stable, 'old'))
    mkdirSync(join(stable, 'new'))
    symlinkSync('old', join(stable, 'current'))
    writeFileSync(join(repo, 'release-notes/betas.tsv'), 'v1\tm-1\tc\tt\tnew\tfp-new\n')
    writeFileSync(join(repo, 'bin/node'), '#!/bin/sh\necho fp-new\n', { mode: 0o755 })
    const promote = (extra) => spawnSync('/bin/sh', ['-eu', '-c', body], {
      cwd: repo, encoding: 'utf8',
      env: { PATH: `${join(repo, 'bin')}:${process.env.PATH}`, PROMOTE: '1', PROMOTE_ID: 'new', DEST: join(stable, 'new'), CALVER: 'v1', MILESTONE: 'm-1', COMMIT: 'c', APPROVAL: 'ship it', ...extra },
    })
    const current = () => spawnSync('readlink', [join(stable, 'current')], { encoding: 'utf8' }).stdout.trim()

    const skipped = promote({ MIRA_SKIP_TIER: '1' })
    assert.notEqual(skipped.status, 0)
    assert.match(skipped.stderr, /MIRA_SKIP_TIER=1 is refused on a promotion/)
    assert.equal(current(), 'old')
    // Named as the way to run the checks here, the override does not bring the skip back.
    assert.notEqual(promote({ MIRA_SKIP_TIER: '1', MIRA_PRODUCTION_TIER_ON_MAC: 'the M5 is away' }).status, 0)
    assert.equal(current(), 'old')

    const noReceipt = promote({})
    assert.notEqual(noReceipt.status, 0)
    assert.match(noReceipt.stdout, /run_tier production .* --require-receipt/)
    assert.equal(current(), 'old', 'a promotion without a receipt leaves current where it was')
    const forced = promote({ MIRA_TIER_FORCE: '1' })
    assert.match(forced.stderr, /MIRA_TIER_FORCE=1 discards a receipt/)
    assert.equal(current(), 'old')

    // Run here for a named reason, the checks still come before the link moves: a failed one
    // leaves current where it was.
    const onMac = promote({ MIRA_PRODUCTION_TIER_ON_MAC: 'the M5 is away' })
    assert.notEqual(onMac.status, 0)
    assert.match(onMac.stdout, /run_tier production --frozen \S+ --fingerprint fp-new --receipt \S+\n/)
    assert.doesNotMatch(onMac.stdout, /--require-receipt/)
    assert.equal(current(), 'old')

    writeFileSync(join(stable, 'tiers/new.json'), '{}')
    const read = promote({})
    assert.equal(read.status, 0, read.stderr)
    assert.equal(current(), 'new')
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('serveStable serves a snapshot even when snapshot node_modules is a dangling symlink', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-dangling-stable-'))
  let app
  try {
    mkdirSync(join(dir, 'dist'), { recursive: true })
    mkdirSync(join(dir, 'server'), { recursive: true })
    mkdirSync(join(dir, 'shared'), { recursive: true })
    writeFileSync(join(dir, 'package.json'), '{"type":"module"}')
    writeFileSync(join(dir, 'tsconfig.json'), '{}')
    writeFileSync(join(dir, 'dist/index.html'), 'frozen-dangling-ok')
    writeFileSync(join(dir, 'server/room.ts'), 'export class Room {}')
    writeFileSync(join(dir, 'server/util.ts'), 'export const roomName = (name: string) => name')
    writeFileSync(join(dir, 'shared/protocol.ts'), 'export const maxClientFrameBytes = () => 16384')
    symlinkSync(join(dir, 'missing-worktree-node_modules'), join(dir, 'node_modules'))

    app = await serveStable({ dir, port: 0 })
    const res = await fetch(`http://127.0.0.1:${app.server.address().port}/`)
    assert.equal(res.status, 200)
    assert.equal(await res.text(), 'frozen-dangling-ok')
  } finally {
    if (app) await app.close()
    rmSync(dir, { recursive: true, force: true })
  }
})

// The bug these catch (#1050): a beta freezes a commit whose unit suite did not pass, because the suite
// now runs on Nexus and the release only reads its result. A result for another commit, a failed one, or
// one that says PASS without the counts must never be accepted.
const nexusResult = (over = {}) => ({
  kind: 'nexus-suite', version: 1, commit: 'a'.repeat(40), tree: 'b'.repeat(40), verdict: 'PASS',
  checks: {
    typecheck: { exit: 0, output: '> mira@0.0.1 typecheck\n> tsc --noEmit\n' },
    'unit-suite': { exit: 0, output: ' Test Files  812 passed (812)\n      Tests  9120 passed | 4 skipped (9124)\n   Duration  402.11s\n' },
    'tool-tests': { exit: 0, output: 'ℹ tests 437\nℹ pass 437\nℹ fail 0\nℹ cancelled 0\nℹ skipped 0\nℹ todo 0\nRan 31 tests in 13.9s\n\nOK\nRan 2 tests in 0.001s\n\nOK (skipped=1)\n' },
  },
  finished: '2026-12-24T10:20:00-0800', wallS: 500, load: 30, cores: 32, queueJob: '1224-101500-suite-aaaaaaaaa',
  ...over,
})
const HEAD = { commit: 'a'.repeat(40), tree: 'b'.repeat(40) }

test('checkNexusSuite accepts a pass for the exact commit and counts it from the result lines', () => {
  const r = checkNexusSuite(nexusResult(), HEAD)
  assert.equal(r.passed, true, r.problems.join('; '))
  assert.deepEqual(r.checks.map((c) => [c.name, c.ok]), [['typecheck', true], ['unit-suite', true], ['tool-tests', true]])
  assert.equal(r.checks[1].counted, 'files 812/812, tests 9120/9124, 4 skipped')
  assert.equal(r.checks[2].counted, 'node 437/437, python 2/2')
})

test('checkNexusSuite refuses a result for another commit or another tree', () => {
  assert.equal(checkNexusSuite(nexusResult(), { ...HEAD, commit: 'c'.repeat(40) }).passed, false)
  assert.equal(checkNexusSuite(nexusResult(), { ...HEAD, tree: 'd'.repeat(40) }).passed, false)
  assert.match(checkNexusSuite(nexusResult(), { ...HEAD, commit: 'c'.repeat(40) }).problems[0], /it is for commit aaaaaaaaaaaa, not cccccccccccc/)
})

test('checkNexusSuite refuses a failed suite, a missing check and a PASS without its counts', () => {
  const failed = nexusResult({ verdict: 'FAIL' })
  failed.checks['unit-suite'] = { exit: 1, output: ' Test Files  1 failed | 811 passed (812)\n      Tests  2 failed | 9118 passed | 4 skipped (9124)\n' }
  const f = checkNexusSuite(failed, HEAD)
  assert.equal(f.passed, false)
  assert.match(f.problems.join('; '), /its verdict is FAIL/)
  assert.match(f.problems.join('; '), /unit-suite: .*2 failed tests/)

  const bare = nexusResult()
  bare.checks['unit-suite'] = { exit: 0, output: '' }
  assert.match(checkNexusSuite(bare, HEAD).problems.join('; '), /unit-suite: Vitest summary missing/)

  const short = nexusResult()
  delete short.checks['tool-tests']
  assert.match(checkNexusSuite(short, HEAD).problems.join('; '), /tool-tests: the result has no such check/)

  assert.equal(checkNexusSuite(null, HEAD).passed, false)
  assert.equal(checkNexusSuite({ kind: 'something-else' }, HEAD).passed, false)
})

test('a beta with no Nexus result fails closed and prints the lines to get one', () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-nexus-result-'))
  try {
    const run = (env, ...args) => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'beta', ...args], {
      encoding: 'utf8', env: { ...process.env, MIRA_BETA_SUITE_ON_MAC: '', MIRA_NEXUS_SUITE_RESULT: '', ...env },
    })
    const none = run({}, '--nexus-result', join(dir, 'absent.json'))
    assert.equal(none.status, 1)
    assert.match(none.stderr, /NO NEXUS SUITE RESULT/)
    assert.match(none.stderr, /nexus-queue\.py add suite [0-9a-f]{40}/)
    assert.doesNotMatch(none.stdout, /-- typecheck: npm run typecheck/) // nothing was run here

    const wrong = join(dir, 'wrong.json')
    writeFileSync(wrong, JSON.stringify(nexusResult()))
    const other = run({}, '--nexus-result', wrong)
    assert.equal(other.status, 1)
    assert.match(other.stderr, /is not a pass for [0-9a-f]{40}/)
    assert.match(other.stdout, /TIER SUMMARY \(beta\): FAIL/)
    // ship.sh asks the same question first, before it waits for anything.
    const ask = (file) => spawnSync(process.execPath, [new URL('./release-tiers.mjs', import.meta.url).pathname, 'suite-result', '--nexus-result', file], { encoding: 'utf8' })
    assert.equal(ask(join(dir, 'absent.json')).status, 1)
    assert.match(ask(wrong).stderr, /NO PASS FROM NEXUS for [0-9a-f]{40} .*it is for commit aaaaaaaaaaaa/)
    const git = (rev) => spawnSync('git', ['rev-parse', rev], { encoding: 'utf8', cwd: new URL('..', import.meta.url).pathname }).stdout.trim()
    const right = join(dir, 'right.json')
    writeFileSync(right, JSON.stringify(nexusResult({ commit: git('HEAD'), tree: git('HEAD^{tree}') })))
    const found = ask(right)
    assert.equal(found.status, 0, found.stderr)
    assert.match(found.stdout, /NEXUS SUITE FOUND for [0-9a-f]{40}: typecheck 0 errors; unit-suite files 812\/812/)
    assert.match(other.stdout, /NEXUS SUITE FAIL [0-9a-f]{40} job 1224-101500-suite-aaaaaaaaa: typecheck 0 errors; unit-suite files 812\/812/)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
  assert.match(nexusSuiteHowTo('f'.repeat(40), '/x/suite.json'), /add suite f{40}\n.* release <the id it prints>.*\n.* wait <the id it prints>/)
})

test('the cave drive report is counted from its table and never decides the tier', () => {
  const table = [
    '| World | Gravity | Mouths | Drives | Stopped short | Seconds |',
    '| --- | --- | --- | --- | --- | --- |',
    '| alpine 7 | 9.81 | 12 | 60 | 0 | 31 |',
    '| moon 1 | 1.62 | 4 | 20 | 0 | 9 |',
    '',
    'Every vehicle drove in through every mouth.',
  ].join('\n')
  assert.deepEqual(parseCaveDriveReport(table, 0), { ok: true, counted: '2 worlds, 80 drives, 0 stopped short' })
  const faulty = table.replace('| 4 | 20 | 0 | 9 |', '| 4 | 20 | 3 | 9 |')
  assert.deepEqual(parseCaveDriveReport(faulty, 1), { ok: false, counted: '2 worlds, 80 drives, 3 stopped short' })
  assert.equal(parseCaveDriveReport('Error: Cannot find module', 1).ok, false)

  // A world with fewer mouths than the report before it is worth a look, though every mouth left can be driven into.
  const was = { commit: 'a'.repeat(40), output: table.replace('| alpine 7 | 9.81 | 12 |', '| alpine 7 | 9.81 | 14 |') }
  assert.deepEqual(parseCaveDriveReport(table, 0, was), { ok: false, counted: '2 worlds, 80 drives, 0 stopped short, fewer cave mouths than aaaaaaaaa: alpine 7 12, was 14' })
  assert.equal(parseCaveDriveReport(was.output, 0, { ...was, output: table }).ok, true)
  const dir = mkdtempSync(join(tmpdir(), 'mira-cave-kept-'))
  try {
    const keep = (of, finished) => writeFileSync(join(dir, `cave-drive-report-${of.repeat(40)}.json`), JSON.stringify({ commit: of.repeat(40), finished, output: of }))
    keep('a', '2026-12-26T02:00:00-0800'); keep('b', '2026-12-27T02:00:00-0800'); keep('c', '2026-12-28T02:00:00-0800')
    assert.equal(lastCaveReport('c'.repeat(40), dir).output, 'b')
    assert.equal(lastCaveReport('d'.repeat(40), join(dir, 'none')), null)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }

  const passing = { tier: 'production', passed: true, checks: [{ name: 'browser-core', ok: true, counted: '5/5' }] }
  const summary = formatSummary({ ...passing, reports: [{ name: 'cave-drive-report', ...parseCaveDriveReport(faulty, 1) }] })
  assert.match(summary, /TIER SUMMARY \(production\): PASS \(1\/1 checks/)
  assert.match(summary, /LOOK  cave-drive-report\s+2 worlds, 80 drives, 3 stopped short\s+\(report only\)/)
})

test('a cave report that throws, or never finishes, still leaves the receipt and the exit code alone', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'mira-tier-report-'))
  const passing = () => ({ tier: 'production', id: 'frozen-x', passed: true, checks: [{ name: 'browser-core', ok: true, counted: '5/5' }], reports: [] })
  const read = (file) => JSON.parse(readFileSync(file, 'utf8'))
  try {
    // The receipt is on disk before the report starts.
    const early = join(dir, 'early.json')
    let seenAtStart = null
    const okRun = async () => { seenAtStart = read(early); return { exitCode: 0, durationS: 1, output: '| alpine 7 | 9.81 | 2 | 10 | 0 | 3 |' } }
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: early, runReport: okRun, log: () => {} }), 0)
    assert.deepEqual(seenAtStart.reports, [])
    assert.equal(read(early).reports[0].counted, '1 worlds, 10 drives, 0 stopped short')

    // The report throws: did not run, LOOK, receipt kept, exit 0.
    const thrown = join(dir, 'thrown.json')
    assert.equal(await finishProductionTier({ report: passing(), receiptPath: thrown, runReport: () => { throw new Error('git worktree add failed') }, log: () => {} }), 0)
    assert.equal(read(thrown).passed, true)
    assert.deepEqual(read(thrown).reports, [{ name: 'cave-drive-report', ok: false, counted: 'did not run', reason: 'git worktree add failed' }])

    // The command is stopped at its limit: did not finish.
    const stopped = await runCaveDriveReport(async () => ({ timedOut: true, exitCode: 143, output: '', durationS: 2 }), 2)
    assert.equal(stopped.ok, false)
    assert.equal(stopped.counted, 'did not finish')
    assert.match(formatSummary({ ...passing(), reports: [stopped] }), /LOOK  cave-drive-report\s+did not finish/)

    // A failing tier stays failing whatever the report says, and a faulty report does not fail a passing one.
    const failing = { ...passing(), passed: false }
    const cleanRun = async () => ({ exitCode: 0, durationS: 1, output: '| alpine 7 | 9.81 | 2 | 10 | 0 | 3 |' })
    assert.equal(await finishProductionTier({ report: failing, runReport: cleanRun, log: () => {} }), 1)
    const faulty = async () => ({ exitCode: 1, durationS: 1, output: '| moon 1 | 1.62 | 2 | 10 | 4 | 3 |' })
    assert.equal(await finishProductionTier({ report: passing(), runReport: faulty, log: () => {} }), 0)
  } finally {
    rmSync(dir, { recursive: true, force: true })
  }
})

test('a cave report that never returns is given up on at its limit', async () => {
  const never = () => new Promise(() => {})
  const t0 = Date.now()
  const entry = await runCaveDriveReport(never, 0.05, 0) // a 50 ms limit and no grace
  assert.equal(entry.counted, 'did not finish')
  assert.ok(Date.now() - t0 < 2000)
})

test('a command given a time limit is stopped at it and says so', async () => {
  const t0 = Date.now()
  const res = await runCommand('sleep', ['30'], { timeoutMs: 200 })
  assert.equal(res.timedOut, true)
  assert.notEqual(res.exitCode, 0)
  assert.ok(Date.now() - t0 < 5000, 'the sleeping command was not stopped')
  // Without a limit a command runs to its end and is not marked.
  const quick = await runCommand('true', [])
  assert.equal(quick.timedOut, false)
  assert.equal(quick.exitCode, 0)
})

// The bug these catch (#1050): a promotion prints a clean cave driving line for a commit Nexus never
// drove, or a missing or wrong report stops a promotion that a report must never stop.
test('a promotion reads the cave driving report Nexus made of the exact commit and never decides on it', async () => {
  const commit = 'a'.repeat(40), tree = 'b'.repeat(40)
  const table = '| World | Gravity | Mouths | Drives | Stopped short | Seconds |\n| --- | --- | --- | --- | --- | --- |\n| alpine 7 | 9.81 | 12 | 60 | 0 | 31 |\n'
  const result = { kind: 'nexus-report', name: 'cave-drive-report', version: 1, commit, tree, exit: 0, output: table, wallS: 190, load: 12.4, cores: 32, queueJob: '1224-120000-run-aaaaaaaaa', finished: '2026-12-24T12:00:00-0800' }
  const clean = await runCaveDriveReport(async () => readNexusCaveReport(result, { commit, tree }), 5)
  assert.equal(clean.ok, true)
  assert.equal(clean.counted, '1 worlds, 60 drives, 0 stopped short')
  assert.match(formatReportRow(clean), /^  NOTE  cave-drive-report\s+1 worlds, 60 drives, 0 stopped short \(190\.0 s\)  \[Nexus job 1224-120000-run-aaaaaaaaa, .*load 12 on 32 cores\]  \(report only\)$/)
  // Another commit, another tree, or a file that is something else: LOOK, in words, and the tier still passes.
  for (const [wrong, words] of [
    [{ ...result, commit: 'c'.repeat(40) }, /is for commit cccccccccccc, not aaaaaaaaaaaa/],
    [{ ...result, tree: 'd'.repeat(40) }, /tree dddddddddddd is not this commit's bbbbbbbbbbbb/],
    [{ ...result, kind: 'nexus-suite' }, /not a Nexus cave driving report/],
    [{ ...result, exit: undefined }, /no exit code/],
  ]) {
    const entry = await runCaveDriveReport(async () => readNexusCaveReport(wrong, { commit, tree }), 5)
    assert.equal(entry.ok, false)
    assert.equal(entry.counted, 'did not run')
    assert.match(entry.reason, words)
    assert.match(formatReportRow(entry), /^  LOOK /)
  }
  const passing = { tier: 'production', passed: true, checks: [{ name: 'typecheck', ok: true, counted: '0 errors' }] }
  assert.equal(await finishProductionTier({ report: passing, runReport: async () => readNexusCaveReport({ ...result, commit: 'c'.repeat(40) }, { commit, tree }), log: () => {} }), 0)
  // Drives that stopped short on Nexus read LOOK here and still do not stop the promotion.
  const short = { ...result, exit: 1, output: table.replace('| 60 | 0 |', '| 60 | 2 |') }
  const lines = []
  assert.equal(await finishProductionTier({ report: { ...passing }, runReport: async () => readNexusCaveReport(short, { commit, tree }), log: (line) => lines.push(line) }), 0)
  assert.match(lines.join('\n'), /LOOK  cave-drive-report\s+1 worlds, 60 drives, 2 stopped short/)
  assert.match(nexusCaveHowTo(commit, '/x/cave.json'), /add --base --by <your thread id> run a{40} cave-drive-report --limit 1200 -- 'bash "\$HOME\/mira-runner\/nexus-cave\.sh"'/)
})
