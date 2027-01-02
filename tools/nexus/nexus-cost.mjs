// Paired frame cost on Nexus, with a control. Every round measures three arms: A, A again (the
// control) and B, each in a fresh browser, in an order that changes every round so that no arm keeps
// the first or last place. A result is a paired difference inside a round, never two separate runs.
// It uses the game's own tools/quality-frame-cost.mjs for the scene and the timing.
// --from <cost.json> judges a saved run again, without measuring.
// --params-b '{"id":1}' gives arm B settings of its own on top of --params, set again after every change of
// level. Choosing a level writes its preset over a setting the level owns, so --params alone cannot hold
// one of those. With it one build can be compared with itself: the same commit twice, B with the setting.
// --cube forces a reflection cube refresh in every frame of all three arms. The rig's sun stands still, so
// the game asks for none while frames are timed. The figures are a worst case and every row says so.
// Graphics errors are counted for each build and level and printed (#1493). When the graphics device refuses a pipeline or a
// frame's commands, those commands are thrown away and the frame costs too little. A level where any arm had one after the world was
// loaded is refused: counts and first message, no figure. The other levels keep their results. The raw times stay in cost.json,
// marked notUsable. three.js reports a refused pipeline once and then leaves out what it draws without a word, at later levels too,
// so after each block a few untimed frames are watched for that.
// Exit 0: reported. Exit 3: refused, because the same build disagreed with itself by more than the limit, because
// B did not hold a setting of its own (that level's comparison is withheld), or because a forced refresh did not
// happen in every frame (no number is reported).
// Exit 4: unmeasured, because the box's load went above its cores. No number is reported then.
// Exit 5: graphics errors at one level or more, refused there.
// With more than one reason 5 goes before 4 and 4 before 3: a graphics error is still there on a quiet box, a high load is not.
// Every reason is printed.
import { execFileSync } from 'node:child_process'
import { readFileSync, rmSync, writeFileSync } from 'node:fs'
import { cpus, homedir, loadavg } from 'node:os'
import { createRequire } from 'node:module'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { VISITS, cubeCount } from './nexus-cube.mjs'

const saved = process.argv[2] === '--from' ? JSON.parse(readFileSync(process.argv[3], 'utf8')) : null
const [dirA, dirB, ...rest] = saved ? [saved.dirA, saved.dirB, ...process.argv.slice(4)] : process.argv.slice(2)
const opt = (name, fallback) => { const i = rest.indexOf(`--${name}`); return i < 0 ? fallback : rest[i + 1] }
const rounds = saved?.rounds ?? Number(opt('rounds', 6)), levels = saved?.levels ?? opt('levels', '2,3').split(',').map(Number), out = opt('out', '.')
const params = JSON.parse(opt('params', '{}'))
// What a saved run was is in its file. Taken from the line instead, --cube would call an ordinary run a worst case.
if (saved) for (const name of ['--params-b', '--cube']) if (rest.includes(name)) throw new Error(`${name} belongs to a measurement: with --from it is read from the saved run`)
const paramsB = saved ? saved.paramsB ?? null : JSON.parse(opt('params-b', 'null'))
if (paramsB !== null && (typeof paramsB !== 'object' || Array.isArray(paramsB) || !Object.keys(paramsB).length)) throw new Error('--params-b takes an object with at least one setting')
const cube = rest.includes('--cube') || saved?.cube === true
const smoke = rest.includes('--smoke') || saved?.smoke === true // one round, to see that it runs: never a result
if (!(rounds >= 5) && !smoke) throw new Error('at least five rounds')
const sky = rest.includes('--sky') || saved?.sky === true, wantPasses = rest.includes('--passes')
const tools = process.env.NEXUS_TOOLS ?? join(homedir(), 'mira-tools')
const { measureSnapshot } = saved ? {} : await import(pathToFileURL(join(tools, 'tools/quality-frame-cost.mjs')).href)
const { passGpuTimes } = wantPasses && !saved ? await import(pathToFileURL(join(tools, 'tools/lib/pass-gpu-time.mjs')).href) : {}
const { chromium } = saved ? {} : createRequire(join(tools, 'package.json'))('playwright-core')
// The noise floor measured on this machine for this scene, per level and metric, in percent (nexus-noise.json).
// A forced cube refresh is another scene. Settings of B alone are not: A and its control draw the same as without.
let noise = {}
try { noise = JSON.parse(readFileSync(opt('noise', join(homedir(), 'mira-runner/nexus-noise.json')), 'utf8'))[JSON.stringify([sky, saved?.params ?? params, ...(cube ? ['cube'] : [])])] ?? {} } catch { /* not calibrated yet */ }

const log = (...a) => console.error(...a)
const report = console.log
console.log = log // the snapshot's room server talks on stdout
const median = (v) => { const s = [...v].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const sh = (cmd, args) => { try { return execFileSync(cmd, args, { encoding: 'utf8', maxBuffer: 1 << 27 }) } catch { return '' } }
/** GPU time used so far by each process that is not ours, in ns. A spot reading misses work that comes in bursts. */
const me = sh('id', ['-un']).trim()
const otherGpu = () => {
  const owner = Object.fromEntries(sh('ps', ['-Ao', 'pid=,user=']).split('\n').map((l) => l.trim().split(/\s+/))), sums = {}
  for (const block of sh('ioreg', ['-r', '-c', 'AGXDeviceUserClient', '-l', '-w', '0']).split('+-o ')) {
    const pid = block.match(/"IOUserClientCreator" = "pid (\d+)/)?.[1]
    if (pid && owner[pid] !== me) for (const m of block.matchAll(/"accumulatedGPUTime"=(\d+)/g)) sums[pid] = (sums[pid] ?? 0) + Number(m[1])
  }
  return { at: performance.now(), sums }
}
const otherGpuSince = (a) => { const b = otherGpu(); return +(Object.entries(b.sums).reduce((s, [p, v]) => s + Math.max(0, v - (a.sums[p] ?? 0)), 0) / 1e4 / (b.at - a.at)).toFixed(1) }
/** What everybody else is using right now: processor cores, and how busy the GPU is before we start. */
const others = async () => {
  const cores = sh('ps', ['-Ao', '%cpu']).split('\n').slice(1).reduce((s, l) => s + (Number(l) || 0), 0) / 100
  const gpu = []
  for (let i = 0; i < 5; i++) {
    const m = sh('ioreg', ['-r', '-c', 'IOAccelerator', '-d', '1']).match(/"Device Utilization %"=(\d+)/)
    if (m) gpu.push(Number(m[1]))
    await new Promise((r) => setTimeout(r, 200))
  }
  return { load: +loadavg()[0].toFixed(1), cores: +cores.toFixed(1), gpuPercent: gpu.length ? median(gpu) : null }
}
/**
 * Runs in the page once play has begun, before the rig sets anything. `own` is set again after each change of
 * level, in the same call, so a rebuild it starts is behind the veil before the rig looks for one. With `cube`
 * the sky's capture count is cleared before each frame: the game then takes itself to have no reflections yet
 * and makes a whole refresh inside that frame, six faces of sky and their filtering. No setting is touched.
 */
const armPage = ({ own, cube }) => {
  const { game, params } = window.mira, state = window.nexusArm = { frames: 0, captured: 0 }
  if (Object.keys(own).length) {
    const quality = game.quality, setLevel = quality.setLevel
    quality.setLevel = function (...args) {
      const result = setLevel.apply(this, args)
      for (const [id, value] of Object.entries(own)) params.set(id, value)
      return result
    }
  }
  if (!cube) return
  if (typeof game.scene.userData.skyEnvironment?.captures !== 'number') throw Error('--cube: this build has no reflection cube capture to force')
  const frame = game.frame
  game.frame = function (...args) {
    const sky = game.scene.userData.skyEnvironment
    if (!sky || game.holdDraws || game.applyingQuality) return frame.apply(this, args)
    const before = sky.captures, drawn = game.draws
    sky.captures = 0
    try { return frame.apply(this, args) } finally {
      const held = sky.captures > 0
      if (!held) sky.captures = before
      // Until the rig lifts the game's 60 Hz cap, a frame it skips draws nothing: no refresh was due and none is missing.
      if (game.draws !== drawn) { state.frames++; if (held) state.captured++ }
    }
  }
}
/** What the page holds after a level's block: the values of B's own settings and how many frames held a refresh. */
const readArm = (ids) => ({ ...window.nexusArm, reads: Object.fromEntries(ids.map((id) => [id, window.mira.params.get(id)?.value ?? null])) })
/** The browser as the rig uses it, with armPage run as soon as play begins. Every arm gets it, so all three are alike. */
const armed = (browser, own) => ({
  version: () => browser.version(),
  newPage: async (options) => {
    const page = await browser.newPage(options), goto = page.goto.bind(page)
    page.goto = async (...args) => {
      const response = await goto(...args)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 90000 })
      await page.evaluate(armPage, { own, cube })
      return response
    }
    return page
  },
})
/** What three.js writes to the console when the device refuses something. No page error is thrown for it, so the rig never sees it. */
const REFUSED = /pipeline creation failed|Invalid CommandBuffer|Uncaptured GPU|ValidationError/i
/** The browser with an ear on the console. What is heard before the rig sets its first level goes to `entry`, the rest waits in `now`. */
const listening = (browser, heard) => ({
  version: () => browser.version(),
  newPage: async (options) => {
    const page = await browser.newPage(options), evaluate = page.evaluate.bind(page)
    page.on('console', (m) => { if (m.type() === 'error' && REFUSED.test(m.text())) heard.now.push(m.text().replace(/\s+/g, ' ').slice(0, 300)) })
    page.evaluate = (fn, ...args) => {
      if (!heard.level && String(fn).includes('quality.setLevel(')) { heard.level = true; heard.entry = heard.now.splice(0) }
      return evaluate(fn, ...args)
    }
    return page
  },
})
/**
 * Runs in the page after a level's block: the names of what is asked for and left out, because its pipeline was refused at some time.
 * three.js asks isReady for each object of a frame. A pipeline refused while it was built in the background never gets ready, so its
 * object does not even reach backend.draw; one refused at once reaches it and is dropped there. Both pass this question.
 */
const leftOut = async () => {
  const { renderer } = window.mira.game, pipelines = renderer?._pipelines, backend = renderer?.backend
  if (typeof pipelines?.isReady !== 'function' || typeof backend?.compute !== 'function') throw Error('this build has no place to watch for refused pipelines')
  const { isReady } = pipelines, { compute } = backend, names = new Set(), items = new Map(), FRAMES = 8
  let frame = 0
  pipelines.isReady = function (item) {
    const pipeline = this.get(item).pipeline, ready = isReady.call(this, item), name = item.object?.name || item.material?.name || 'an unnamed object'
    if (pipeline && backend.get(pipeline).error) names.add(name)
    // An object can be asked for several times in a frame, so its frames are kept and not its calls.
    const known = items.get(item) ?? { name, frames: new Set(), ready: false }
    items.set(item, known)
    known.frames.add(frame)
    known.ready ||= Boolean(ready || (pipeline && backend.get(pipeline).error)) // a refusal has its own line above
    return ready
  }
  backend.compute = function (group, node, bindings, pipeline, ...rest) {
    if (this.get(pipeline).error) names.add(node?.name || 'an unnamed compute step')
    return compute.call(this, group, node, bindings, pipeline, ...rest)
  }
  try { for (; frame < FRAMES; frame++) await new Promise((next) => requestAnimationFrame(next)) } finally { pipelines.isReady = isReady; backend.compute = compute }
  // Too few frames with any object: the watch stood in the wrong place or the game stood still, and "nothing is missing" would be a guess.
  const drawn = new Set([...items.values()].flatMap((known) => [...known.frames])).size
  if (drawn < FRAMES / 2) throw Error(`only ${drawn} of ${FRAMES} frames showed an object, so what is left out is not known`)
  // Wanted in every one of them and not once ready, with no refusal to blame: why is not known, but it is not drawn.
  for (const known of items.values()) if (!known.ready && known.frames.size === drawn) names.add(`${known.name} (never ready)`)
  return [...names]
}
const METRICS = { gpu: 'gpu', script: 'script', total: 'full' }
const orders = [['A', 'A2', 'B'], ['B', 'A2', 'A'], ['A2', 'B', 'A'], ['A', 'B', 'A2'], ['B', 'A', 'A2'], ['A2', 'A', 'B']]
const dirs = { A: dirA, A2: dirA, B: dirB }
const runs = saved?.runs ?? []
if (saved && runs.length < rounds * 3) throw new Error(`this run was cut short: it has ${runs.length} of ${rounds * 3} measurements, so there is nothing to judge`)
// A folder used before still holds that run's verdict. If this run ends early, nobody may read the old one as its own.
if (!saved) for (const name of ['cost.md', 'summary.json']) rmSync(join(out, name), { force: true })
// A number counts only while the load of the whole box, ours and everybody else's, stays within its cores.
// Each measurement waits for that, ten minutes in all, and the load is read again when it has ended.
const cores = saved?.cores ?? cpus().length
let patience = 600
const settle = async () => { for (; loadavg()[0] > cores && patience > 0; patience -= 5) await new Promise((r) => setTimeout(r, 5000)) }
for (let round = 0; round < rounds && !saved; round++) {
  for (const arm of orders[round % orders.length]) {
    if (!smoke) await settle()
    const before = await others(), gpuFrom = otherGpu()
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--use-angle=metal', '--ignore-gpu-blocklist'] })
    try {
      const changed = Boolean(paramsB) || cube, own = arm === 'B' && paramsB ? paramsB : {}, seen = {}
      const heard = { entry: [], now: [], level: false }, gpuErrors = {}
      const note = (place, texts, missing = []) => {
        if (!texts.length && !missing.length) return
        const e = gpuErrors[place] ??= { count: 0, first: texts[0] ?? `left out since an earlier refusal: ${missing.join(', ')}`, leftOut: [] }
        e.count += texts.length
        e.leftOut = [...new Set([...e.leftOut, ...missing])]
      }
      const readLevel = changed ? async (page, level) => {
        const passes = passGpuTimes ? await passGpuTimes(page) : null
        const visits = seen[level] ??= [] // each level is visited twice
        visits.push(await page.evaluate(readArm, Object.keys(own)))
        return passes
      } : passGpuTimes ? (page) => passGpuTimes(page) : null
      let last = levels[0]
      const onLevel = async (page, level) => {
        const passes = readLevel ? await readLevel(page, level) : null
        const missing = await page.evaluate(leftOut)
        note(last = level, heard.now.splice(0), missing)
        return passes
      }
      const ears = listening(browser, heard)
      const m = await measureSnapshot({ dir: dirs[arm], browser: changed ? armed(ears, own) : ears, backends: ['webgpu'], levels, params: { ...params, ...own }, sky, onLevel })
      note(last, heard.now.splice(0))
      note('entry', heard.entry)
      const row = { round, arm, ...(changed ? { seen } : {}), gpuErrors, before, loadAfter: +loadavg()[0].toFixed(1), othersGpu: otherGpuSince(gpuFrom), version: m.browserVersion, levels: Object.fromEntries(m.rows.map((r) => [r.level, { name: r.name, samples: r.raw.gpu.length, raw: r.raw, passes: Object.fromEntries(Object.entries(r.passes ?? {}).map(([k, v]) => [k, median(v)])), ...Object.fromEntries(Object.entries(METRICS).map(([k, raw]) => [k, r.raw[raw].length ? median(r.raw[raw]) : null])) }])) }
      for (const [level, entry] of Object.entries(row.levels)) if (gpuErrors[level]) entry.notUsable = 'graphics errors'
      runs.push(row)
      log(`round ${round + 1} ${arm}`, JSON.stringify(before), `others' GPU use during it ${row.othersGpu}%`, Object.values(row.levels).map((l) => `${l.name} gpu ${l.gpu?.toFixed(3)} script ${l.script.toFixed(2)} total ${l.total.toFixed(2)} (${l.samples})`).join(' | '))
    } finally { await browser.close() }
    writeFileSync(join(out, 'cost.json'), JSON.stringify({ dirA, dirB, cores, rounds, levels, params, ...(paramsB ? { paramsB } : {}), sky, ...(cube ? { cube } : {}), ...(smoke ? { smoke } : {}), cpu: cpus()[0].model, runs }))
  }
}
const at = (round, arm, level, metric) => runs.find((r) => r.round === round && r.arm === arm).levels[level][metric]
const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(1)}%`
const same = dirA === dirB && !paramsB
const cubes = cube ? cubeCount(runs, levels) : null
// A setting given twice holds the --params value in A and its control only.
const given = Object.entries(saved?.params ?? params), twice = ([id]) => paramsB !== null && id in paramsB
const setIn = (where, entries) => entries.length ? ` Set in ${where}: ${JSON.stringify(Object.fromEntries(entries))}.` : ''
const lines = [`Desktop frame cost on Nexus (${saved?.cpu ?? cpus()[0].model}, not a phone), WebGPU, 1280 x 720. ${same ? `Noise check: ${dirA.split('/').pop()} against itself` : `A is ${dirA.split('/').pop()}, B is ${dirB.split('/').pop()}`}. ${rounds} rounds.${sky ? ' Camera tilted to the sky.' : ''}${setIn('both builds', given.filter((e) => !twice(e)))}${setIn('A only', given.filter(twice))}${setIn('B only', Object.entries(paramsB ?? {}))}${!cube ? '' : cubes.whole ? ' WORST CASE: a whole reflection cube refresh was forced in every frame of every arm. In play the game makes one only when the sky has changed, over five frames.' : ' A reflection cube refresh was asked for in every frame of every arm.'}`,
  `Before each measurement: load ${Math.min(...runs.map((r) => r.before.load))} to ${Math.max(...runs.map((r) => r.before.load))}, ${Math.min(...runs.map((r) => r.before.cores))} to ${Math.max(...runs.map((r) => r.before.cores))} cores in use, GPU ${Math.min(...runs.map((r) => r.before.gpuPercent))} to ${Math.max(...runs.map((r) => r.before.gpuPercent))}% busy. Other people's GPU use during the measurements: ${runs[0].othersGpu === undefined ? 'not recorded' : `${Math.min(...runs.map((r) => r.othersGpu))} to ${Math.max(...runs.map((r) => r.othersGpu))}%`}.`, '',
  '| Level | Metric | A ms | Control A against A, median (range) | B against A, median (range) | Limit | Verdict |', '|---|---|---:|---:|---:|---:|---|']
const loads = runs.flatMap((r) => [r.before.load, r.loadAfter ?? r.before.load])
lines[1] = `Load of the whole box: ${loads[0]} at the start, ${loads.at(-1)} at the end, ${Math.min(...loads)} to ${Math.max(...loads)} over the run, on ${cores} cores. ${lines[1]}`
const plainName = (level) => runs[0].levels[level].name
// A setting B's build does not know, that something else wrote over, or that nobody read back would show up as
// "no difference". Each level B did not provably hold it at is refused below, whatever the numbers say.
const unset = {}
if (paramsB) {
  const alike = (a, b) => a === b || (a !== null && Math.abs(Number(a) - Number(b)) < 1e-6)
  for (const level of levels) {
    const why = new Set()
    for (const run of runs.filter((r) => r.arm === 'B')) {
      const visits = run.seen?.[level] ?? []
      if (visits.length < VISITS) why.add('not read back at every visit')
      for (const { reads } of visits) for (const [id, wanted] of Object.entries(paramsB)) {
        const value = reads?.[id]
        if (value === undefined) why.add(`${id} not read back`)
        else if (!alike(value, wanted)) why.add(value === null ? `${id} not known to this build` : `${id} reads ${value}, not ${wanted}`)
      }
    }
    if (why.size) unset[level] = [...why].join(', ')
  }
}
const notInEffect = Object.entries(unset).map(([level, why]) => `${plainName(level)} (${why})`).join(', ')
if (notInEffect) lines.splice(2, 0, `NOT IN EFFECT in B at ${notInEffect}. The comparison is withheld there.`)
// Per build and level, over all rounds. A run saved before errors were counted cannot say that there were none.
const errorsAt = (arm, place) => runs.filter((r) => r.arm === arm).map((r) => r.gpuErrors?.[place]).filter(Boolean)
const spoiled = {}, firsts = []
for (const place of [...levels, 'entry']) {
  const builds = Object.entries({ A: 'A', A2: 'control A', B: 'B' }).flatMap(([arm, name]) => {
    const found = errorsAt(arm, place)
    if (found.length) firsts.push(found[0].first)
    const missing = [...new Set(found.flatMap((e) => e.leftOut))]
    return found.length ? [`${name} ${found.reduce((s, e) => s + e.count, 0)} in ${found.length} of ${runs.filter((r) => r.arm === arm).length} runs${missing.length ? ` and not drawn: ${missing.slice(0, 5).join(', ')}${missing.length > 5 ? ` and ${missing.length - 5} more` : ''}` : ''}`] : []
  })
  if (builds.length) spoiled[place] = builds.join(', ')
}
const errorLine = Object.entries(spoiled).map(([place, builds]) => `${place === 'entry' ? 'before the first level' : plainName(place)}: ${builds}`).join('; ')
const errorLevels = levels.filter((l) => spoiled[l])
lines.splice(2, 0, errorLine ? `GRAPHICS ERRORS. ${errorLine.replaceAll('|', '/')}. Refused commands are not drawn, which makes a frame too cheap. First: ${firsts[0].replaceAll('|', '/')}`
  : runs.some((r) => !r.gpuErrors) ? 'Graphics errors: not recorded in this run.' : 'Graphics errors: none in any build at any level.')
if (cube) lines.splice(2, 0, `Reflection cube refreshed in ${cubes.captured} of ${cubes.frames} frames.${cubes.whole ? '' : ' NOT EVERY FRAME: this is not the worst case that was asked for.'}`)
// The queue keeps the end of a long report only, so what sets a row apart stands in the row itself.
const mark = [cube && 'worst case', paramsB && `B alone has ${JSON.stringify(paramsB)}`].filter(Boolean).join(', ').replaceAll('|', '/')
const marked = (name) => mark ? `${name} (${mark})` : name
const GRAPHICS = 'REFUSED: graphics errors'
const marks = { ...(cube ? { worstCase: true } : {}), ...(paramsB ? { paramsB } : {}) }
// Where the whole run is worth no number: ordinary frames, or a mix, under the name of a worst case, or a box above its cores.
// Every reason is printed and kept, whichever gives the exit code.
const over = loads.filter((l) => l > cores).length, none = {}
if (cube && !cubes.whole) none.refused = `REFUSED: a reflection cube refresh was asked for in every frame and held in ${cubes.captured} of ${cubes.frames} counted, or some frames were not counted, so this run gives no number.`
if (over && !smoke) none.unmeasured = `UNMEASURED: the load was above the ${cores} cores at ${over} of ${loads.length} readings, so this run gives no number. Run it again when the box is quieter.`
const graphics = errorLevels.length ? `REFUSED: graphics errors at ${errorLevels.map(plainName).join(', ')}, so no figure is given there. The raw times are in cost.json, marked notUsable. Running it again does not help: find the error first.` : null
if (Object.keys(none).length) {
  const text = [...lines.slice(0, -2), ...Object.values(none), ...(graphics ? [graphics] : [])].join('\n')
  writeFileSync(join(out, 'cost.md'), text + '\n')
  writeFileSync(join(out, 'summary.json'), JSON.stringify({ ...none, ...(graphics ? { gpuErrors: Object.fromEntries(errorLevels.map((l) => [l, spoiled[l]])) } : {}) }, null, 1))
  report(text)
  process.exit(graphics ? 5 : none.unmeasured ? 4 : 3)
}
let refused = false
const summary = {}, refusedAt = new Set() // the levels whose GPU time the control refused
for (const level of levels) for (const metric of Object.keys(METRICS)) {
  const base = [], control = [], change = []
  for (let r = 0; r < rounds; r++) {
    const a = at(r, 'A', level, metric), a2 = at(r, 'A2', level, metric), b = at(r, 'B', level, metric)
    if (a === null || a2 === null || b === null) continue
    base.push(a, a2); control.push((a2 / a - 1) * 100); change.push((b / ((a + a2) / 2) - 1) * 100)
  }
  const limit = noise[level]?.[metric] ?? null
  const mc = median(control), mb = median(change)
  let verdict
  if (spoiled[level]) verdict = GRAPHICS
  else if (unset[level]) verdict = 'REFUSED: B did not hold its setting'
  else if (smoke) verdict = 'SMOKE TEST, not a result'
  else if (control.length < 5) { verdict = 'REFUSED: too few samples'; if (metric === 'gpu') refused = true }
  else if (limit === null) verdict = 'no limit measured yet for this scene'
  else if (Math.abs(mc) > limit.control) { verdict = 'REFUSED: control outside the limit'; if (metric === 'gpu') refused = true }
  else if (Math.abs(mb) <= limit.change) verdict = `no difference larger than ${limit.change}%`
  else if (change.filter((v) => Math.sign(v) === Math.sign(mb)).length < rounds - 1) verdict = 'not consistent between rounds'
  else verdict = mb > 0 ? 'B COSTS MORE' : 'B COSTS LESS'
  const range = (v) => `${pct(median(v))} (${pct(Math.min(...v))} to ${pct(Math.max(...v))})`
  // A refused row shows its control and hides the comparison, here and in summary.json: a number on the page gets quoted.
  const withheld = verdict.startsWith('REFUSED')
  if (withheld && metric === 'gpu') refusedAt.add(level)
  // Its own times are as wrong as the comparison, so not even the control is shown.
  if (spoiled[level]) {
    lines.push(`| ${marked(plainName(level))} | ${metric} | withheld | withheld | withheld | n/a | ${verdict} |`)
    summary[`${level}.${metric}`] = { a: null, control: null, change: null, limit, verdict, gpuErrors: spoiled[level], ...marks }
    continue
  }
  lines.push(`| ${marked(plainName(level))} | ${metric} | ${median(base).toFixed(3)} | ${control.length ? range(control) : 'n/a'} | ${withheld ? 'withheld' : range(change)} | ${limit === null ? 'n/a' : `${limit.change}% (control ${limit.control}%)`} | ${verdict} |`)
  summary[`${level}.${metric}`] = { a: median(base), control, change: withheld ? null : change, limit, verdict, ...marks }
}
// One render pass at a time. There is no limit measured beforehand for a pass, so this run's own control
// sets it: a change counts when it is larger than the most the same build differed from itself in any
// round, larger than 1% and 0.02 ms, and has the same sign in all rounds but one at most. Where the level's own
// GPU time was refused, its passes keep A and the control and lose the comparison: the run says to run it again.
for (const level of levels) {
  const names = [...new Set(runs.flatMap((r) => Object.keys(r.levels[level].passes ?? {})))]
  if (!names.length || spoiled[level]) continue
  const rows = []
  for (const name of names) {
    const base = [], control = [], change = []
    for (let r = 0; r < rounds; r++) {
      const [a, a2, b] = ['A', 'A2', 'B'].map((arm) => runs.find((x) => x.round === r && x.arm === arm).levels[level].passes[name] ?? 0)
      if (a > 0 && a2 > 0) { base.push(a, a2); control.push((a2 / a - 1) * 100); change.push((b / ((a + a2) / 2) - 1) * 100) } else if (b > 0) change.push(Infinity)
    }
    const only = !base.length ? 'only in B' : change.every((v) => v === -100) ? 'only in A' : null
    const limit = Math.max(1, ...control.map(Math.abs)), mb = median(change), ms = base.length ? median(base) : null
    const steady = change.filter((v) => Math.sign(v) === Math.sign(mb)).length >= rounds - 1
    const withheld = unset[level] ? 'REFUSED: B did not hold its setting' : refusedAt.has(level) ? 'REFUSED: the GPU time of this level was refused' : null
    const verdict = withheld ? withheld : smoke ? 'SMOKE TEST, not a result' : only ?? (control.length < 5 ? 'too few samples' : Math.abs(mb) <= limit || Math.abs(mb) * ms / 100 < 0.02 ? 'no difference' : !steady ? 'not consistent between rounds' : mb > 0 ? 'B COSTS MORE' : 'B COSTS LESS')
    rows.push([ms ?? Infinity, `| ${marked(name.replaceAll('|', '/'))} | ${ms === null ? 'n/a' : ms.toFixed(3)} | ${control.length ? `${limit.toFixed(1)}%` : 'n/a'} | ${withheld ? 'withheld' : only ? 'n/a' : `${pct(mb)} (${pct(Math.min(...change))} to ${pct(Math.max(...change))})`} | ${verdict} |`])
    summary[`${level}.pass.${name}`] = { a: ms, control, change: withheld ? null : change, limit, verdict, ...marks }
  }
  lines.push('', `GPU time of each pass, ${marked(plainName(level))}. Passes overlap, so they do not add up to the frame.`, '', '| Pass | A ms | Largest control difference | B against A, median (range) | Verdict |', '|---|---:|---:|---:|---|', ...rows.sort((x, y) => y[0] - x[0]).map((r) => r[1]))
}
lines.push('', 'gpu is the span from the first pass to the last by GPU timestamp. script and total also carry the processor load of other people on the box: read gpu first.')
if (refused) lines.push('', 'REFUSED: the same build disagreed with itself on GPU time by more than the measured noise. Run it again when the box is quieter.')
if (notInEffect) lines.push('', `REFUSED: B did not hold a setting of its own at ${notInEffect}, so nothing is compared there.`)
if (graphics) lines.push('', graphics)
writeFileSync(join(out, 'cost.md'), lines.join('\n') + '\n')
writeFileSync(join(out, 'summary.json'), JSON.stringify(summary, null, 1))
report(lines.join('\n'))
process.exit(graphics ? 5 : refused || notInEffect ? 3 : 0)
