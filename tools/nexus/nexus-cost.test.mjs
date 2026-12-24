// The paired cost run, on stand-ins: a small game, a browser that only evaluates, and a machine with a fixed
// load. No real browser opens and nothing is measured, so this is safe on any machine.
//
// Bugs this catches: a setting meant for B that a change of level writes over, so a build is compared with
// itself and the report says "no difference"; a forced cube refresh that never happened, or a worst case
// printed as an ordinary figure; and a run without the new options that no longer prints what it printed.
//
// NEXUS_COST_UNDER_TEST=<file> runs the same checks on another copy of nexus-cost.mjs. The first test passes
// on the copy from before --params-b and --cube, which is how "prints what it printed" was held to be true.
import { after, test } from 'node:test'
import assert from 'node:assert/strict'
import { spawnSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = dirname(fileURLToPath(import.meta.url))
const SCRIPT = process.env.NEXUS_COST_UNDER_TEST ?? join(HERE, 'nexus-cost.mjs')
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
// bare (no reflection cube); stuck (never refreshes); drift (every visit half as dear again).
put('tools/node_modules/playwright-core/index.js', `
const MARCH = [0, 0, 1, 3, 4, 5]
let visits = 0
const world = (build) => {
  const known = new Map(Object.entries({ fog: 0, march: 0, ...(build === 'old' ? {} : { look: 0 }) }).map(([id, value]) => [id, { value }]))
  const params = {
    get: (id) => known.get(id),
    set: (id, value) => { const p = known.get(id); if (!p || p.value === value) return false; p.value = value; return true },
  }
  const sky = { captures: 7 }, drift = build === 'drift' ? 1.5 ** visits : 1
  const game = {
    level: 0, ms: 0, cubeMs: 0, scene: { userData: build === 'bare' ? {} : { skyEnvironment: sky } },
    quality: { setLevel(level) { game.level = level; params.set('march', MARCH[level]) } },
    frame() {
      const look = params.get('look')?.value ?? 0
      game.cubeMs = 0
      if (sky.captures === 0 && build !== 'stuck') { sky.captures = 1; game.cubeMs = 5 + look }
      game.ms = ((build === 'newer' ? 10 : 9) + look + params.get('march').value) * drift + game.cubeMs
    },
  }
  visits++
  return { mira: { game, params, shell: { playing: true, transitioning: false } } }
}
class Page {
  async goto(url) { globalThis.window = world(url.split('/').pop()) }
  // Through its source, as a real page gets it: a function that leans on the runner's own scope fails here.
  async evaluate(fn, arg) { return (0, eval)('(' + fn.toString() + ')')(arg) }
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
function cost(a, b, args, { load = 5 } = {}) {
  const out = join(TOP, `out-${++count}`)
  mkdirSync(out)
  const run = spawnSync(process.execPath, ['--require', join(TOP, 'box.cjs'), SCRIPT, ...(a ? [join(TOP, a), join(TOP, b)] : []), ...args, '--out', out],
    { encoding: 'utf8', timeout: 60000, env: { HOME: TOP, PATH: join(TOP, 'empty'), NEXUS_TOOLS: join(TOP, 'tools'), TEST_LOAD: String(load) } })
  const json = (name) => { try { return JSON.parse(readFileSync(join(out, name), 'utf8')) } catch { return null } }
  return { ...run, file: join(out, 'cost.json'), saved: json('cost.json'), summary: json('summary.json') }
}
/** The one GPU figure every run of an arm gave at a level; more than one is a failure. */
const gpu = (run, arm, level) => {
  const all = [...new Set(run.saved.runs.filter((r) => r.arm === arm).map((r) => r.levels[level].gpu))]
  assert.equal(all.length, 1, `${arm} at ${level}: ${all}`)
  return all[0]
}

test('a run without the new options prints what it printed before them', () => {
  const run = cost('plain', 'newer', ['--rounds', '5', '--levels', '2', '--sky', '--passes', '--params', '{"fog":1}'])
  assert.equal(run.status, 0, run.stderr)
  assert.equal(run.stdout, `Desktop frame cost on Nexus (Test CPU, not a phone), WebGPU, 1280 x 720. A is plain, B is newer. 5 rounds. Camera tilted to the sky. Set in both builds: {"fog":1}.
Load of the whole box: 5 at the start, 5 at the end, 5 to 5 over the run, on 32 cores. Before each measurement: load 5 to 5, 0 to 0 cores in use, GPU 0 to 0% busy. Other people's GPU use during the measurements: 0 to 0%.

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
  assert.deepEqual(Object.keys(run.saved.runs[0]), ['round', 'arm', 'before', 'loadAfter', 'othersGpu', 'version', 'levels'])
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
  assert.match(run.stdout, /\| Medium \| gpu \| 10\.000 \| .* \| 6% \(control 5%\) \| B COSTS MORE \|/)
})

test('a setting B does not know leaves the run standing and is named in the report', () => {
  const run = cost('plain', 'old', ['--rounds', '5', '--levels', '2', '--params-b', '{"look":2}'])
  assert.equal(run.status, 0, run.stderr)
  assert.match(run.stdout, /\nNOT IN EFFECT in B: look at Medium \(not known to this build\)\. What follows does not compare that setting\.\n/)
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
  assert.match(run.stdout, /GPU time of each pass, Ultra \(worst case\)\./)
  assert.match(run.stdout, /\| sky-dome \| 5\.000 \| 1\.0% \| \+60\.0% /)
  const rows = run.stdout.split('\n').filter((l) => /^\| Ultra/.test(l))
  assert.equal(rows.length, 3)
  // It is another scene, so the limit measured without a refresh does not judge it.
  for (const row of rows) assert.match(row, /^\| Ultra \(worst case\) \|.*\| n\/a \| no limit measured yet for this scene \|$/)
  for (const entry of Object.values(run.summary)) assert.equal(entry.worstCase, true)
})

test('a cube refresh that did not happen is never passed off as one', () => {
  const stuck = cost('stuck', 'stuck', ['--rounds', '5', '--levels', '5', '--cube'])
  assert.match(stuck.stdout, /Reflection cube refreshed in 0 of 360 frames\. NOT EVERY FRAME/)
  const bare = cost('bare', 'bare', ['--rounds', '5', '--levels', '5', '--cube'])
  assert.notEqual(bare.status, 0)
  assert.match(bare.stderr, /no reflection cube capture to force/)
  assert.doesNotMatch(bare.stdout, /\| gpu \|/)
})

test('a saved run judged again prints the same report', () => {
  const args = ['--rounds', '5', '--levels', '5', '--passes', '--cube', '--params-b', '{"look":3}']
  const run = cost('plain', 'plain', args), again = cost(null, null, ['--from', run.file])
  assert.equal(again.status, 0, again.stderr)
  assert.equal(again.stdout, run.stdout)
})

test('the load check and the withheld numbers hold with the new options too', () => {
  const options = ['--rounds', '5', '--levels', '2', '--params-b', '{"look":2}']
  const busy = cost('plain', 'plain', [...options, '--cube'], { load: 40 })
  assert.equal(busy.status, 4, busy.stderr)
  assert.match(busy.stdout, /UNMEASURED: the load was above the 32 cores/)
  assert.doesNotMatch(busy.stdout, /\| gpu \|/)
  const drift = cost('drift', 'drift', options)
  assert.equal(drift.status, 3, drift.stderr)
  assert.match(drift.stdout, /\| Medium \| gpu \| .* \| withheld \| 6% \(control 5%\) \| REFUSED: control outside the limit \|/)
})

test('a run with settings for B never sets the noise limits, and a cube run sets its own scene', () => {
  const noise = (file) => spawnSync(process.execPath, [join(HERE, 'nexus-noise.mjs'), file], { encoding: 'utf8', timeout: 60000, env: { HOME: TOP, PATH: join(TOP, 'empty') } })
  const own = noise(cost('plain', 'plain', ['--rounds', '5', '--levels', '2', '--params-b', '{"look":2}']).file)
  assert.notEqual(own.status, 0)
  assert.match(own.stderr, /gives B settings of its own/)
  const cube = noise(cost('plain', 'plain', ['--rounds', '5', '--levels', '2', '--cube']).file)
  assert.equal(cube.status, 0, cube.stderr)
  assert.deepEqual(Object.keys(JSON.parse(cube.stdout.trim().split('\n').at(-1))), ['[false,{},"cube"]'])
})
