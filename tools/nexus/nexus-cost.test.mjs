// The paired cost run, on stand-ins: a small game, a browser that only evaluates, and a machine with a fixed
// load. No real browser opens and nothing is measured, so this is safe on any machine.
//
// Bugs this catches: a setting meant for B that a change of level writes over, so a build is compared with
// itself and the report says "no difference"; a forced cube refresh that never happened, or a worst case
// printed as an ordinary figure; and a run without the new options that no longer prints what it printed.
// Each test below names its own bug in a line that starts with "Bug:".
//
// NEXUS_COST_UNDER_TEST=<file> runs the same checks on another copy of nexus-cost.mjs, and
// NEXUS_NOISE_UNDER_TEST=<file> on another nexus-noise.mjs. The first test passes on the copy from before
// --params-b and --cube, which is how "prints what it printed" was held to be true.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = process.env.NEXUS_COST_UNDER_TEST ?? join(HERE, 'nexus-cost.mjs')
const NOISE = process.env.NEXUS_NOISE_UNDER_TEST ?? join(HERE, 'nexus-noise.mjs')
const TOP = mkdtempSync(join(tmpdir(), 'nexus-cost-test-'))
after(() => rmSync(TOP, { recursive: true, force: true }))
const put = (path, text) => { mkdirSync(dirname(join(TOP, path)), { recursive: true }); writeFileSync(join(TOP, path), text) }

// The machine: 32 cores at the load the test asks for, and no waiting.
put('box.cjs', `
const os = require('node:os'), load = Number(process.env.TEST_LOAD ?? 5), wait = globalThis.setTimeout
os.loadavg = () => [load, load, load]
os.cpus = () => Array.from({ length: 32 }, () => ({ model: 'Test CPU' }))
require('node:module').syncBuiltinESMExports()
globalThis.setTimeout = (run, _ms, ...args) => wait(run, 0, ...args)
`)

// The browser and the game. A frame costs 9 ms, plus the march its level's preset sets, plus the look, and
// more when it holds a cube refresh. Builds: plain; newer (1 ms dearer); old (does not know the look);
// bare (no reflection cube); stuck (never refreshes); flaky (refreshes every other frame); capped (skips every
// other frame until the rig lifts the cap); drift (every visit half as dear again); refusing (the device refuses two
// things in every block at High); sour (it refuses one thing while the world loads); silent (it refuses the pines and shrubs while the
// world loads, and from then on they are left out at High without a word); blind (its objects pass the watch by);
// late (at High one object gets ready half way through the watch, and another is still waiting but not wanted in every frame).
put('tools/node_modules/playwright-core/index.js', `
const MARCH = [0, 0, 1, 3, 4, 5]
let visits = 0
const world = (build) => {
  const known = new Map(Object.entries({ fog: 0, march: 0, ...(build === 'old' ? {} : { look: 0 }) }).map(([id, value]) => [id, { value }]))
  const params = {
    get: (id) => known.get(id),
    set: (id, value) => { const p = known.get(id); if (!p || p.value === value) return false; p.value = value; return true },
  }
  let asked = 0
  const sky = { captures: 7 }, drift = build === 'drift' ? 1.5 ** visits : 1
  const game = {
    level: 0, ms: 0, cubeMs: 0, draws: 0, cap: build === 'capped', scene: { userData: build === 'bare' ? {} : { skyEnvironment: sky } },
    quality: { setLevel(level) { game.level = level; params.set('march', MARCH[level]) } },
    frame() {
      if (game.cap && ++asked % 2) return
      game.draws++
      const look = params.get('look')?.value ?? 0
      game.cubeMs = 0
      if (sky.captures === 0 && build !== 'stuck' && !(build === 'flaky' && ++asked % 2)) { sky.captures = 1; game.cubeMs = 5 + look }
      game.ms = ((build === 'newer' ? 10 : 9) + look + params.get('march').value) * drift + game.cubeMs
    },
  }
  visits++
  // As in three.js: an object whose pipeline is not ready is never handed to the draw call.
  class Backend {
    get(pipeline) { return pipeline }
    draw(item) { if (item.pipeline.error) return }
    compute() {}
  }
  class Pipelines {
    get(item) { return { pipeline: item.pipeline } }
    isReady(item) { return Boolean(item.pipeline.pipeline) }
  }
  const renderer = game.renderer = { backend: new Backend(), _pipelines: new Pipelines() }
  const items = {}
  let frames = 0
  const show = (name, pipeline) => { const item = items[name] ??= { object: { name }, pipeline }; if (renderer._pipelines.isReady(item)) renderer.backend.draw(item) }
  globalThis.requestAnimationFrame = (next) => {
    const at = frames++ % 8 // eight frames to a watch
    if (build !== 'blind') show('ground', { pipeline: {} })
    if (build === 'silent' && game.level === 3) {
      show('pines', { error: true }) // built in the background
      show('shrubs', { error: true, pipeline: {} }) // built at once
      show('moss', {}) // still waiting, and nobody says why
      show('moss', {})
    }
    if (build === 'late' && game.level === 3) {
      if (at === 0) delete items.fern
      const fern = {}
      if (at === 4) items.fern.pipeline.pipeline = {}
      show('fern', fern) // twice a frame: eight calls in vain, in four frames
      show('fern', fern)
      if (at !== 3) show('reed', {})
    }
    next()
  }
  return { mira: { game, params, shell: { playing: true, transitioning: false } } }
}
class Page {
  heard = []
  on(what, run) { if (what === 'console') this.heard.push(run) }
  say(type, text) { for (const run of this.heard) run({ type: () => type, text: () => text }) }
  async goto(url) {
    this.build = url.split('/').pop()
    globalThis.window = world(this.build)
    this.say('error', 'Failed to load resource: 404')
    this.say('warning', 'a ValidationError somebody only warns about')
    if (this.build === 'sour' || this.build === 'silent') this.say('error', 'THREE.WebGPURenderer: Uncaptured GPUValidationError: at the start')
  }
  // Through its source, as a real page gets it: a function that leans on the runner's own scope fails here.
  async evaluate(fn, arg) {
    const got = (0, eval)('(' + fn.toString() + ')')(arg)
    if (this.build === 'refusing' && got?.name === 'High') {
      this.say('error', 'THREE.WebGPURenderer: Render pipeline creation failed (pines): Vertex | buffer count (9)')
      this.say('error', '[Invalid CommandBuffer from CommandEncoder "frame"] is invalid')
    }
    return got
  }
  async waitForFunction(fn, arg) { if (!await this.evaluate(fn, arg)) throw Error('the page never got there') }
}
exports.chromium = { launch: async () => ({ newPage: async () => new Page(), version: () => '1.2.3', close: async () => {} }) }
`)
put('tools/node_modules/playwright-core/package.json', '{"name":"playwright-core","version":"0.0.0","main":"index.js"}')
put('tools/package.json', '{"name":"stand-in"}')
// The game's timing tool, in the order the real one does things: settings once, then each level twice.
put('tools/tools/quality-frame-cost.mjs', `
export async function measureSnapshot({ dir, browser, levels, params = {}, onLevel = null }) {
  const page = await browser.newPage({}), rows = new Map()
  await page.goto('http://rig/' + dir.split('/').pop())
  await page.evaluate((own) => { for (const [id, value] of Object.entries(own)) window.mira.params.set(id, value) }, params)
  await page.evaluate(() => { const { game } = window.mira; if (game.cap) { for (let i = 0; i < 3; i++) game.frame(); game.cap = false } })
  for (const level of [...levels, ...levels.toReversed()]) {
    await page.evaluate((l) => window.mira.game.quality.setLevel(l), level)
    const block = await page.evaluate(() => {
      const { game } = window.mira, original = game.frame, gpu = []
      game.frame = () => {}
      try { for (let i = 0; i < 12; i++) { original.call(game); gpu.push(game.ms) } } finally { game.frame = original }
      return { name: ['Minimal', 'Low', 'Medium', 'High', 'Cinematic', 'Ultra'][game.level], gpu }
    })
    const row = rows.get(level) ?? { level, name: block.name, raw: { script: [], tail: [], full: [], gpu: [] }, passes: null }
    row.raw.gpu.push(...block.gpu); row.raw.script.push(2); row.raw.tail.push(1); row.raw.full.push(3)
    for (const [name, ms] of Object.entries(onLevel ? await onLevel(page, level, 'webgpu') ?? {} : {})) ((row.passes ??= {})[name] ??= []).push(...ms)
    rows.set(level, row)
  }
  return { browserVersion: browser.version(), rows: [...rows.values()] }
}
`)
put('tools/tools/lib/pass-gpu-time.mjs', `
export const passGpuTimes = (page) => page.evaluate(() => {
  const { game } = window.mira, out = { scene: [] }
  for (let i = 0; i < 4; i++) {
    game.frame()
    out.scene.push(game.ms - game.cubeMs - 2)
    if (game.cubeMs) (out['sky-dome'] ??= []).push(game.cubeMs)
  }
  return out
})
`)
const limits = { gpu: { change: 6, control: 5 } }
put('mira-runner/nexus-noise.json', JSON.stringify({ '[true,{"fog":1}]': { 2: limits }, '[false,{}]': { 2: limits, 5: limits } }))
mkdirSync(join(TOP, 'empty'))

let count = 0
/** Run nexus-cost.mjs on two named builds. An empty PATH keeps it from asking this machine who else is busy. */
function cost(a, b, args, { load = 5, out = join(TOP, `out-${++count}`) } = {}) {
  mkdirSync(out, { recursive: true })
  const run = spawnSync(process.execPath, ['--require', join(TOP, 'box.cjs'), SCRIPT, ...(a ? [join(TOP, a), join(TOP, b)] : []), ...args, '--out', out],
    { encoding: 'utf8', timeout: 60000, env: { HOME: TOP, PATH: join(TOP, 'empty'), NEXUS_TOOLS: join(TOP, 'tools'), TEST_LOAD: String(load) } })
  const json = (name) => { try { return JSON.parse(readFileSync(join(out, name), 'utf8')) } catch { return null } }
  return { ...run, file: join(out, 'cost.json'), saved: json('cost.json'), summary: json('summary.json') }
}
/** A saved run with something changed, judged again: the way to a fault the stand-ins cannot make. */
function judged(run, change, args = []) {
  const saved = structuredClone(run.saved), file = join(TOP, `changed-${++count}.json`)
  change(saved)
  writeFileSync(file, JSON.stringify(saved))
  return { ...cost(null, null, ['--from', file, ...args]), file }
}
/** The table rows of a report, without the two heading lines of each table. */
const rowsOf = (run) => run.stdout.split('\n').filter((l) => l.startsWith('| ') && !/^\| (Level|Pass) \|/.test(l))
/** nexus-noise.mjs in a home of its own, with limits already in it, so that a wrong write shows. */
function noise(files) {
  const home = join(TOP, `home-${++count}`), limitsFile = join(home, 'mira-runner/nexus-noise.json')
  mkdirSync(dirname(limitsFile), { recursive: true })
  writeFileSync(limitsFile, '{"kept":1}')
  const run = spawnSync(process.execPath, ['--require', join(TOP, 'box.cjs'), NOISE, '--write', ...files], { encoding: 'utf8', timeout: 60000, env: { HOME: home, PATH: join(TOP, 'empty') } })
  return { ...run, limits: readFileSync(limitsFile, 'utf8') }
}
/** The one GPU figure every run of an arm gave at a level; more than one is a failure. */
const gpu = (run, arm, level) => {
  const all = [...new Set(run.saved.runs.filter((r) => r.arm === arm).map((r) => r.levels[level].gpu))]
  assert.equal(all.length, 1, `${arm} at ${level}: ${all}`)
  return all[0]
}

test('a run without the new options prints what it printed before them, and that no graphics error was heard', () => {
  const run = cost('plain', 'newer', ['--rounds', '5', '--levels', '2', '--sky', '--passes', '--params', '{"fog":1}'])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, `Desktop frame cost on Nexus (Test CPU, not a phone), WebGPU, 1280 x 720. A is plain, B is newer. 5 rounds. Camera tilted to the sky. Set in both builds: {"fog":1}.
Load of the whole box: 5 at the start, 5 at the end, 5 to 5 over the run, on 32 cores. Before each measurement: load 5 to 5, 0 to 0 cores in use, GPU 0 to 0% busy. Other people's GPU use during the measurements: 0 to 0%.
Graphics errors: none in any build at any level.

| Level | Metric | A ms | Control A against A, median (range) | B against A, median (range) | Limit | Verdict |
|---|---|---:|---:|---:|---:|---|
| Medium | gpu | 10.000 | +0.0% (+0.0% to +0.0%) | +10.0% (+10.0% to +10.0%) | 6% (control 5%) | B COSTS MORE |
| Medium | script | 2.000 | +0.0% (+0.0% to +0.0%) | +0.0% (+0.0% to +0.0%) | n/a | no limit measured yet for this scene |
| Medium | total | 3.000 | +0.0% (+0.0% to +0.0%) | +0.0% (+0.0% to +0.0%) | n/a | no limit measured yet for this scene |

GPU time of each pass, Medium. Passes overlap, so they do not add up to the frame.

| Pass | A ms | Largest control difference | B against A, median (range) | Verdict |
|---|---:|---:|---:|---|
| scene | 8.000 | 1.0% | +12.5% (+12.5% to +12.5%) | B COSTS MORE |

gpu is the span from the first pass to the last by GPU timestamp. script and total also carry the processor load of other people on the box: read gpu first.
`)
  assert.deepEqual(Object.keys(run.saved), ['dirA', 'dirB', 'cores', 'rounds', 'levels', 'params', 'sky', 'cpu', 'runs'])
  assert.deepEqual(Object.keys(run.saved.runs[0]), ['round', 'arm', 'gpuErrors', 'before', 'loadAfter', 'othersGpu', 'version', 'levels'])
})

// Bug (#1493): a build whose pine pipeline was refused lost whole frames of commands, and the report called it cheaper without a word.
test('a level with refused graphics commands gives no figure, and the other levels keep theirs', () => {
  for (const more of [[], ['--params-b', '{"look":2}'], ['--smoke']]) {
    const run = cost('plain', 'refusing', ['--rounds', '5', '--levels', '2,3', '--passes', ...more])
    assert.equal(run.status, 5, run.stderr)
    // Two in each of the level's two visits, in five runs of B.
    assert.match(run.stdout, /\nGRAPHICS ERRORS\. High: B 20 in 5 of 5 runs\. Refused .* First: THREE\.WebGPURenderer: Render pipeline creation failed \(pines\): Vertex \/ buffer count \(9\)\n/)
    assert.match(run.stdout.trimEnd().split('\n').at(-1), /^REFUSED: graphics errors at High, /)
    const rows = rowsOf(run), high = rows.filter((row) => row.startsWith('| High'))
    assert.deepEqual([rows.length, high.length], [7, 3]) // three metrics at two levels, and Medium's one pass
    for (const row of high) assert.match(row, /\| withheld \| withheld \| withheld \| n\/a \| REFUSED: graphics errors \|$/)
    const { a, control, change, gpuErrors } = run.summary['3.gpu']
    assert.deepEqual([a, control, change, gpuErrors], [null, null, null, 'B 20 in 5 of 5 runs'])
    assert.equal(run.summary['3.pass.scene'], undefined)
    assert.equal(run.summary['2.gpu'].change.length, 5)
    assert.doesNotMatch(run.summary['2.gpu'].verdict, /REFUSED/)
    for (const r of run.saved.runs) assert.deepEqual([r.levels[2].notUsable, r.levels[3].notUsable, r.levels[3].raw.gpu.length], [undefined, r.arm === 'B' ? 'graphics errors' : undefined, 24])
    const again = cost(null, null, ['--from', run.file])
    assert.deepEqual([again.stdout, again.status], [run.stdout, 5])
  }
  const both = cost('refusing', 'refusing', ['--rounds', '5', '--levels', '3'])
  assert.match(both.stdout, /\nGRAPHICS ERRORS\. High: A 20 in 5 of 5 runs, control A 20 in 5 of 5 runs, B 20 in 5 of 5 runs\. /)
})

// Bug: a forced refresh that did not hold ended the run with 3, and a high load with 4 and without a word about the graphics errors,
// so the run looked as if it only had to be started again.
test('graphics errors come before a high load, a high load before a missed refresh, and every reason is printed', () => {
  const args = ['--rounds', '5', '--levels', '2,3', '--cube'], counted = /\nGRAPHICS ERRORS\. High: B 20 in 5 of 5 runs\. /
  const reasons = { graphics: /\nREFUSED: graphics errors at High, /, load: /\nUNMEASURED: the load was above the 32 cores/, cube: /\nREFUSED: a reflection cube refresh was asked for/ }
  const whole = (saved) => saved, short = (saved) => { saved.runs.find((r) => r.arm === 'B').seen[3].pop() }
  const loud = (saved) => { saved.runs[7].loadAfter = 33 }, both = (saved) => { short(saved); loud(saved) }
  const bad = cost('plain', 'refusing', args), good = cost('plain', 'plain', args)
  for (const [run, change, status, wanted, keys] of [
    [bad, whole, 5, ['graphics'], null],
    [bad, short, 5, ['graphics', 'cube'], ['refused', 'gpuErrors']],
    [bad, loud, 5, ['graphics', 'load'], ['unmeasured', 'gpuErrors']],
    [bad, both, 5, ['graphics', 'load', 'cube'], ['refused', 'unmeasured', 'gpuErrors']],
    [good, short, 3, ['cube'], ['refused']],
    [good, loud, 4, ['load'], ['unmeasured']],
    [good, both, 4, ['load', 'cube'], ['refused', 'unmeasured']],
  ]) {
    const again = judged(run, change), what = `${wanted}: ${again.stderr}`
    assert.equal(again.status, status, what)
    for (const [name, text] of Object.entries(reasons)) assert.equal(text.test(again.stdout), wanted.includes(name), `${name} in ${what}`)
    assert.equal(counted.test(again.stdout), run === bad, what)
    if (!keys) continue
    assert.doesNotMatch(again.stdout, /\| gpu \|/, what) // the whole comparison is withheld, clean levels too
    assert.deepEqual(Object.keys(again.summary), keys, what)
    if (run === bad) assert.deepEqual(again.summary.gpuErrors, { 3: 'B 20 in 5 of 5 runs' })
  }
})

// Bug: three.js says once that a pipeline was refused and then leaves the object out in silence. Refused while the world loaded,
// the pines were missing at every later visit, and nothing was heard there. A watch on the draw call saw the shrubs, refused at once, but
// not the pines, refused in the background: those are never handed to it.
test('a level that leaves something out since an earlier refusal is refused too', () => {
  const run = cost('plain', 'silent', ['--rounds', '5', '--levels', '2,3'])
  assert.equal(run.status, 5, run.stderr)
  assert.match(run.stdout, /\nGRAPHICS ERRORS\. High: B 0 in 5 of 5 runs and not drawn: pines, shrubs, moss \(never ready\); before the first level: B 5 in 5 of 5 runs\. /)
  assert.equal(run.summary['3.gpu'].verdict, 'REFUSED: graphics errors')
  assert.equal(run.summary['2.gpu'].change.length, 5)
})

// Bug: an error from loading the world was put on the first level timed, whose figures are sound.
test('an error before the first level is named as that and marks no row', () => {
  const run = cost('plain', 'sour', ['--rounds', '5', '--levels', '2'])
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /\nGRAPHICS ERRORS\. before the first level: B 5 in 5 of 5 runs\. /)
  for (const row of rowsOf(run)) assert.match(row, /^\| Medium \|/)
})

// Bug: a watch in the wrong place saw nothing at all and reported that nothing was left out.
test('a watch that saw no object ends the run instead of calling it clean', () => {
  const run = cost('plain', 'blind', ['--rounds', '5', '--levels', '2'])
  assert.equal(run.status, 1)
  assert.match(run.stderr, /only 0 of 8 frames showed an object, so what is left out is not known/)
  assert.equal(run.summary, null)
})

// Bug: calls were counted and not frames. An object asked for twice a frame and ready after four frames was called "never ready",
// and a clean level was refused.
test('an object that only gets ready late, or is not wanted in every frame, does not spoil a level', () => {
  const run = cost('plain', 'late', ['--rounds', '5', '--levels', '2,3'])
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /\nGraphics errors: none in any build at any level\.\n/)
  assert.equal(run.summary['3.gpu'].change.length, 5)
})

test('a run saved before errors were counted does not claim that there were none', () => {
  const again = judged(cost('plain', 'plain', ['--rounds', '5', '--levels', '2']), (saved) => { for (const r of saved.runs) delete r.gpuErrors })
  assert.match(again.stdout, /\nGraphics errors: not recorded in this run\.\n/)
})

test('--params-b reaches B alone, and holds a setting that every change of level writes over', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '2,3', '--params-b', '{"look":2,"march":7}'])
  assert.equal(run.status, 0, run.stderr)
  // 9 ms, the march (1 at Medium and 3 at High by the preset, 7 in B) and the look (2 in B).
  for (const arm of ['A', 'A2']) assert.deepEqual([gpu(run, arm, 2), gpu(run, arm, 3)], [10, 12])
  assert.deepEqual([gpu(run, 'B', 2), gpu(run, 'B', 3)], [18, 18])
  assert.match(run.stdout, /A is plain, B is plain\. 5 rounds\. Set in B only: \{"look":2,"march":7\}\.\n/)
  assert.doesNotMatch(run.stdout, /Noise check|NOT IN EFFECT|worst case/i)
  // A and its control draw what they draw without the option, so the scene's own limit still judges it.
  assert.match(run.stdout, /\| Medium \(B alone has [^|]*\) \| gpu \| 10\.000 \| .* \| 6% \(control 5%\) \| B COSTS MORE \|/)
})

// Bug: the queue keeps the last 40 lines of a log, so a row without a mark reads as an ordinary comparison of two builds.
test('every row and every summary entry of a --params-b run names the setting B alone has', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '2,3', '--passes', '--params-b', '{"look":2}'])
  assert.equal(run.status, 0, run.stderr)
  const rows = rowsOf(run)
  assert.equal(rows.length, 8) // three metrics and one pass, at two levels
  for (const row of rows) assert.match(row, /^\| (Medium|High|scene) \(B alone has \{"look":2\}\) \|/)
  assert.equal(Object.keys(run.summary).length, 8)
  for (const entry of Object.values(run.summary)) assert.deepEqual(entry.paramsB, { look: 2 })
})

// Bug: a setting given to every arm and again to B was listed as set in both builds, where B never held that value.
test('a setting given twice is listed for the arm that held each value', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '2', '--params', '{"fog":1,"look":1}', '--params-b', '{"look":3}'])
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, / Set in both builds: \{"fog":1\}\. Set in A only: \{"look":1\}\. Set in B only: \{"look":3\}\.\n/)
  assert.deepEqual([gpu(run, 'A', 2), gpu(run, 'B', 2)], [11, 13])
})

// Bug: the report named the setting in one line at the top, then still gave B a verdict and ended 0.
test('a setting B does not know is refused in every row and in the summary', () => {
  for (const args of [[], ['--smoke']]) {
    const run = cost('plain', 'old', ['--rounds', '5', '--levels', '2', '--passes', '--params-b', '{"look":2}', ...args])
    assert.equal(run.status, 3, run.stderr)
    assert.match(run.stdout, /\nNOT IN EFFECT in B at Medium \(look not known to this build\)\. The comparison is withheld there\.\n/)
    assert.match(run.stdout.trimEnd().split('\n').at(-1), /^REFUSED: B did not hold a setting of its own at Medium /)
    const rows = rowsOf(run)
    assert.equal(rows.length, 4)
    for (const row of rows) assert.match(row, /\| withheld \|.* REFUSED: B did not hold its setting \|$/)
    for (const entry of Object.values(run.summary)) {
      assert.equal(entry.verdict, 'REFUSED: B did not hold its setting')
      assert.equal(entry.change, null)
    }
  }
})

// Bug: a value written over at one level, or never read back, was compared as if B had held it.
test('only the levels where B provably held its setting are compared', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '2,3', '--params-b', '{"look":2}'])
  const inB = (saved, change) => change(saved.runs.find((r) => r.arm === 'B' && r.round === 3))
  const faults = {
    'look reads 0, not 2': (r) => { r.seen[3][1].reads.look = 0 },
    'look not read back': (r) => { delete r.seen[3][0].reads.look },
    'not read back at every visit': (r) => { r.seen[3].pop() },
    'not read back at every visit ': (r) => { delete r.seen },
  }
  for (const [why, change] of Object.entries(faults)) {
    const again = judged(run, (saved) => inB(saved, change)), everywhere = why.endsWith(' ')
    assert.equal(again.status, 3, `${why}: ${again.stderr}`)
    assert.match(again.stdout, new RegExp(`NOT IN EFFECT in B at .*High \\(${why.trim()}\\)`))
    assert.match(again.summary['3.gpu'].verdict, /^REFUSED/)
    assert.equal(again.summary['2.gpu'].verdict, everywhere ? 'REFUSED: B did not hold its setting' : 'B COSTS MORE')
  }
})

test('--params-b with nothing in it is refused before anything is measured', () => {
  for (const empty of ['{}', '[]', '3']) {
    const run = cost('plain', 'plain', ['--rounds', '5', '--params-b', empty])
    assert.notEqual(run.status, 0)
    assert.equal(run.saved, null)
  }
})

test('--cube refreshes the cube in every frame of every arm and marks every row a worst case', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '5', '--passes', '--cube', '--params-b', '{"look":3}'])
  assert.equal(run.status, 0, run.stderr)
  // 9 ms, a march of 5 and a refresh of 5; B adds its look to the frame and again to the refresh.
  assert.deepEqual([gpu(run, 'A', 5), gpu(run, 'A2', 5), gpu(run, 'B', 5)], [19, 19, 25])
  // 15 arms, two visits each, 12 frames in the block and 4 for the passes.
  assert.match(run.stdout, /\nReflection cube refreshed in 480 of 480 frames\.\n/)
  assert.match(run.stdout, /^Desktop frame cost .* WORST CASE: /)
  assert.match(run.stdout, /GPU time of each pass, Ultra \(worst case, /)
  assert.match(run.stdout, /\| sky-dome \(worst case, B alone has [^|]*\) \| 5\.000 \| 1\.0% \| \+60\.0% /)
  const rows = run.stdout.split('\n').filter((l) => /^\| Ultra/.test(l))
  assert.equal(rows.length, 3)
  // It is another scene, so the limit measured without a refresh does not judge it.
  for (const row of rows) assert.match(row, /^\| Ultra \(worst case, [^|]*\) \|.*\| n\/a \| no limit measured yet for this scene \|$/)
  for (const entry of Object.values(run.summary)) assert.equal(entry.worstCase, true)
})

// Bug: with no refresh in any frame, or in some only, every row still said "worst case" and the run ended 0.
test('a cube refresh that did not happen gives no number and is never passed off as one', () => {
  const none = (run, held) => {
    assert.equal(run.status, 3, run.stderr)
    assert.match(run.stdout, held)
    assert.match(run.stdout, /\nREFUSED: a reflection cube refresh was asked for in every frame /)
    assert.doesNotMatch(run.stdout, /worst case:|\(worst case|\| gpu \|/i)
    assert.deepEqual(Object.keys(run.summary), ['refused'])
  }
  none(cost('stuck', 'stuck', ['--rounds', '5', '--levels', '5', '--cube']), /Reflection cube refreshed in 0 of 360 frames\. NOT EVERY FRAME/)
  none(cost('plain', 'flaky', ['--rounds', '5', '--levels', '5', '--cube']), /Reflection cube refreshed in 300 of 360 frames\. NOT EVERY FRAME/)
  // One arm whose frames nobody counted leaves the sums equal, 336 of 336, and proves nothing about that arm.
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '5', '--cube'])
  none(judged(run, (saved) => { delete saved.runs[4].seen }), /Reflection cube refreshed in 336 of 336 frames\. NOT EVERY FRAME/)
  none(judged(run, (saved) => { const [first, second] = saved.runs[4].seen[5]; Object.assign(second, first) }), /in 348 of 348 frames\. NOT EVERY FRAME/)
  const bare = cost('bare', 'bare', ['--rounds', '5', '--levels', '5', '--cube'])
  assert.notEqual(bare.status, 0)
  assert.match(bare.stderr, /no reflection cube capture to force/)
  assert.doesNotMatch(bare.stdout, /\| gpu \|/)
})

// Bug: a frame the game's own cap skipped counted as a missed refresh, and one of those refused an hour's run.
test('a frame the game did not draw is not a missed refresh', () => {
  const run = cost('capped', 'capped', ['--rounds', '5', '--levels', '5', '--cube'])
  assert.equal(run.status, 0, run.stdout + run.stderr)
  // 15 arms, two visits of 12 frames each, and one of the three frames before the cap was lifted.
  assert.match(run.stdout, /\nReflection cube refreshed in 375 of 375 frames\.\n/)
})

test('a saved run judged again prints the same report', () => {
  const args = ['--rounds', '5', '--levels', '5', '--passes', '--cube', '--params-b', '{"look":3}']
  const run = cost('plain', 'plain', args), again = cost(null, null, ['--from', run.file])
  assert.equal(again.status, 0, again.stderr)
  assert.equal(again.stdout, run.stdout)
})

// Bug: with --from, --cube called an ordinary saved run a worst case and --params-b was ignored without a word.
test('--from takes what a run was from its file, never from the line', () => {
  const run = cost('plain', 'plain', ['--rounds', '5', '--levels', '2'])
  for (const extra of [['--cube'], ['--params-b', '{"look":2}']]) {
    const again = judged(run, () => {}, extra)
    assert.notEqual(again.status, 0)
    assert.match(again.stderr, new RegExp(`${extra[0]} belongs to a measurement`))
    assert.equal(again.stdout, '')
  }
})

// Bug: a saved smoke run held no mark, so judged again it gave verdicts as a measurement.
test('a smoke run judged again is still a smoke run', () => {
  const again = judged(cost('plain', 'newer', ['--rounds', '5', '--levels', '2', '--smoke']), () => {})
  assert.equal(again.status, 0, again.stderr)
  assert.equal(rowsOf(again).length, 3)
  for (const row of rowsOf(again)) assert.match(row, /\| SMOKE TEST, not a result \|$/)
})

test('the load check and the withheld numbers hold with the new options too', () => {
  const options = ['--rounds', '5', '--levels', '2', '--params-b', '{"look":2}']
  const busy = cost('plain', 'plain', [...options, '--cube'], { load: 40 })
  assert.equal(busy.status, 4, busy.stderr)
  assert.match(busy.stdout, /UNMEASURED: the load was above the 32 cores/)
  assert.doesNotMatch(busy.stdout, /\| gpu \|/)
  assert.deepEqual(Object.keys(busy.summary), ['unmeasured'])
  const drift = cost('drift', 'drift', options)
  assert.equal(drift.status, 3, drift.stderr)
  assert.match(drift.stdout, /\| Medium \(B alone has [^|]*\) \| gpu \| .* \| withheld \| 6% \(control 5%\) \| REFUSED: control outside the limit \|/)
  assert.equal(drift.summary['2.gpu'].verdict, 'REFUSED: control outside the limit')
  assert.equal(drift.summary['2.gpu'].change, null)
})

// Bug: the run said to run it again, and above that a pass still read "B COSTS MORE" with a figure to quote.
test('a level refused for its control gives no comparison of its passes either', () => {
  const drift = cost('drift', 'drift', ['--rounds', '5', '--levels', '2', '--passes']), pass = drift.summary['2.pass.scene']
  assert.equal(drift.status, 3, drift.stderr)
  assert.match(drift.stdout, /^\| scene \| [\d.]+ \| [\d.]+% \| withheld \| REFUSED: the GPU time of this level was refused \|$/m)
  assert.equal(pass.verdict, 'REFUSED: the GPU time of this level was refused')
  assert.equal(pass.change, null)
  assert.equal(pass.control.length, 5)
  assert.equal(typeof drift.saved.runs[0].levels[2].passes.scene, 'number', 'the raw figures stay in cost.json')
})

// Bug: a second run under the same name that never reached a result left the first one's figures to be read as its own.
test('a run that gives no result leaves no earlier result in its folder', () => {
  const small = ['--rounds', '5', '--levels', '2']
  for (const [why, build, args, load, status] of [
    ['died in the first arm', 'bare', [...small, '--cube'], 5, 1],
    ['unmeasured', 'plain', small, 40, 4],
  ]) {
    const first = cost('plain', 'newer', small), out = dirname(first.file)
    assert.equal(typeof first.summary['2.gpu'].change[0], 'number', why)
    const second = cost(build, build, args, { load, out })
    assert.equal(second.status, status, `${why}: ${second.stderr}`)
    assert.equal(second.summary?.['2.gpu'], undefined, why)
  }
})

// Bug: judging a run that was stopped half way ended in "Cannot read properties of undefined", which says nothing.
test('a saved run that was cut short says so', () => {
  const again = judged(cost('plain', 'plain', ['--rounds', '5', '--levels', '2']), (saved) => { saved.runs.pop() })
  assert.notEqual(again.status, 0)
  assert.match(again.stderr, /this run was cut short: it has 14 of 15 measurements/)
})

// Bug: cost.json is written before a run is judged, so a run that never became a result could loosen the limits.
test('only a whole, measured run of one build sets noise limits, and a refusal writes nothing', () => {
  const plain = cost('plain', 'plain', ['--rounds', '5', '--levels', '2']), cube = cost('plain', 'plain', ['--rounds', '5', '--levels', '2', '--cube'])
  const good = noise([plain.file, cube.file])
  assert.equal(good.status, 0, good.stderr)
  assert.deepEqual(Object.keys(JSON.parse(good.limits)), ['kept', '[false,{}]', '[false,{},"cube"]'])
  const small = ['--rounds', '5', '--levels', '2']
  const refused = {
    'gives B settings of its own': cost('plain', 'plain', [...small, '--params-b', '{"look":2}']).file,
    'compares two builds': cost('plain', 'newer', small).file,
    'is a smoke run': cost('plain', 'plain', [...small, '--smoke']).file,
    'is unmeasured: the load reached 40 on 32 cores': cost('plain', 'plain', small, { load: 40 }).file,
    'is unmeasured: the load reached 33 on 32 cores': judged(plain, (saved) => { saved.runs[7].loadAfter = 33 }).file,
    'is not a whole run: 14 measurements': judged(plain, (saved) => { saved.runs.pop() }).file,
    'is not a whole run: 12 measurements': judged(plain, (saved) => { saved.rounds = 4; saved.runs.length = 12 }).file,
    'had graphics errors': cost('refusing', 'refusing', ['--rounds', '5', '--levels', '3']).file,
    'did not hold its reflection cube refresh': cost('stuck', 'stuck', [...small, '--cube']).file,
  }
  for (const [why, file] of Object.entries(refused)) {
    // A good run goes first: the refusal of the second must not leave the first one's limits behind.
    const run = noise([plain.file, file])
    assert.notEqual(run.status, 0, why)
    assert.ok(run.stderr.includes(why), `${why}: ${run.stderr}`)
    assert.equal(run.limits, '{"kept":1}', why)
  }
})
