/**
 * World arch (#993): what the arch adds to entering a world, on the built game.
 *
 *   node tools/dev/world-arch/entry-cost.mjs <out-dir> <base commit> <our commit> [--runs 2] [--on]
 *
 * Runs on Nexus inside one capture job with `--server none`. It builds each commit with the
 * runner's nexus-build.sh (a build already there is used again), serves both in the Workers
 * runtime, and enters the same world in fresh pages, base and ours in turn (A B, B A, ...), so the
 * machine's load falls on both alike. The arch is off, as it ships. For each entry it prints the
 * time from opening the page to having control, the time under each status line, and the graphics
 * pipelines and shader modules asked for by then; then the medians and the pipelines one build has
 * and the other does not, by name.
 *
 * With --on it enters ours once more, turns the arch on in play and prints the pipelines that
 * follow, each put down to the stone, the opening, the far view's own scene or the rebuilt world.
 *
 * It starts two servers, records their process ids and stops those two at the end. Every wait has
 * a limit. A time taken at a load above the core count is marked and is not a number to report.
 */
import { chromium } from 'playwright-core'
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { between, describeParts, installProbe } from './probe.mjs'

const args = process.argv.slice(2), flag = name => { const i = args.indexOf(name); return i < 0 ? null : args.splice(i, 2)[1] }
const runs = Math.max(1, Number(flag('--runs')) || 2)
const alsoOn = args.includes('--on')
const [outArg, base, ours] = args.filter(a => !a.startsWith('--'))
if (!ours) { console.log('usage: entry-cost.mjs <out-dir> <base commit> <our commit> [--runs 2] [--on]'); process.exit(2) }
const out = path.resolve(outArg)
await mkdir(out, { recursive: true })
const ENTER_LIMIT_MS = 240000, SERVE_LIMIT_MS = 90000, ON_LIMIT_MS = 60000
const planet = process.env.ARCH_FROM ?? 'alpine'
const cores = os.cpus().length, sleep = ms => new Promise(r => setTimeout(r, ms))
const freePort = () => new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })

const result = { base, ours, planet, runs: [], on: null, failures: [] }
const builds = [], servers = []
let browser

async function serve(name, commit) {
  console.log(`BUILD ${name} ${commit}`)
  const made = spawnSync('bash', [path.join(os.homedir(), 'mira-runner/nexus-build.sh'), commit], { encoding: 'utf8', timeout: 1200000, env: { ...process.env, NEXUS_NESTED: '1' } })
  if (made.status !== 0) throw new Error(`the ${name} build failed: ${(made.stderr || made.stdout).slice(-1500)}`)
  const dir = made.stdout.trim().split('\n').at(-1), port = await freePort()
  let log = ''
  const child = spawn(process.execPath, ['tools/dry-run-server.mjs', '--dir', dir, '--port', String(port), '--ip', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  child.stdout.on('data', d => { log += d })
  child.stderr.on('data', d => { log += d })
  servers.push(child)
  const url = `http://127.0.0.1:${port}`, by = Date.now() + SERVE_LIMIT_MS
  for (;;) {
    try { if ((await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) })).ok) break } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > by) throw new Error(`the ${name} server did not answer: ${log.slice(-1500)}`)
    await sleep(500)
  }
  console.log(`SERVED ${name} from ${dir}, pid ${child.pid}`)
  return { name, commit, url }
}

/** Open the game in a fresh page and wait until the player has control. */
async function enter(build, room) {
  const context = await browser.newContext({ viewport: { width: 1280, height: 800 } })
  const page = await context.newPage()
  await page.addInitScript(installProbe)
  // The status line's words, and how long each stood.
  await page.addInitScript(() => {
    const said = (window.__archStatus = [])
    setInterval(() => {
      const text = document.querySelector('[role=status]')?.textContent?.trim().replace(/\d+/g, 'N').slice(0, 60) ?? ''
      if (said.at(-1)?.text !== text) said.push({ text, at: performance.now() })
    }, 50)
  })
  const load = os.loadavg()[0]
  await page.goto(`${build.url}/?planet=${planet}&seed=1&room=${room}&vehicle=buggy&autoplay=1`, { timeout: 60000 })
  await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && window.mira.terrain.ready !== false, null, { timeout: ENTER_LIMIT_MS, polling: 50 })
  const at = await page.evaluate(() => ({ now: performance.now(), said: window.__archStatus, level: window.mira.game.quality?.governor?.level ?? null, arch: window.mira.params.get('world.arch')?.value ?? null }))
  const parts = await page.evaluate(between, { from: 0, to: at.now })
  const status = at.said.map((s, i) => ({ text: s.text, ms: (at.said[i + 1]?.at ?? at.now) - s.at })).filter(s => s.text && s.ms > 100)
  return { page, context, run: { build: build.name, load, loadAfter: os.loadavg()[0], playMs: at.now, level: at.level, arch: at.arch, pipelines: parts.pipelines.length, modules: parts.modules.length, status, labels: parts.pipelines.map(p => p.label.replace(/_\d+$/, '')) } }
}

const median = list => { const s = [...list].sort((a, b) => a - b), m = s.length >> 1; return s.length % 2 ? s[m] : (s[m - 1] + s[m]) / 2 }
const tally = labels => labels.reduce((m, l) => m.set(l, (m.get(l) ?? 0) + 1), new Map())

try {
  builds.push(await serve('base', base), await serve('ours', ours))
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  for (let i = 0; i < runs; i++) for (const build of i % 2 ? [...builds].reverse() : builds) {
    const { context, run } = await enter(build, `archentry${Date.now().toString(36)}`)
    await context.close()
    result.runs.push(run)
    console.log(`ENTRY ${run.build} run ${i + 1}: control after ${(run.playMs / 1000).toFixed(1)} s, ${run.pipelines} pipelines, ${run.modules} shader modules, level ${run.level}, arch ${run.arch ?? 'not in this build'}, load ${run.load.toFixed(0)} to ${run.loadAfter.toFixed(0)} of ${cores} cores${Math.max(run.load, run.loadAfter) > cores ? ' NOT A MEASUREMENT OF TIME' : ''}`)
    console.log(`  under: ${run.status.map(s => `"${s.text}" ${(s.ms / 1000).toFixed(1)} s`).join(', ') || 'no status line seen'}`)
  }
  const of = name => result.runs.filter(r => r.build === name), mid = (name, key) => median(of(name).map(r => r[key]))
  for (const [key, what, scale, unit] of [['playMs', 'time to control', 1000, ' s'], ['pipelines', 'pipelines', 1, ''], ['modules', 'shader modules', 1, '']]) {
    const a = mid('base', key) / scale, b = mid('ours', key) / scale
    console.log(`MEDIAN ${what}: base ${a.toFixed(unit ? 1 : 0)}${unit}, ours ${b.toFixed(unit ? 1 : 0)}${unit}, difference ${b >= a ? '+' : ''}${(b - a).toFixed(unit ? 1 : 0)}${unit}`)
  }
  const a = tally(of('base')[0].labels), b = tally(of('ours')[0].labels)
  const differ = [...new Set([...a.keys(), ...b.keys()])].filter(l => (a.get(l) ?? 0) !== (b.get(l) ?? 0)).map(l => `${l} ${a.get(l) ?? 0} -> ${b.get(l) ?? 0}`)
  console.log(`NAMES that differ in the first run of each: ${differ.length ? differ.slice(0, 40).join(', ') : 'none'}`)
  console.log(`ARCH pipelines in ours with the arch off: ${of('ours').map(r => r.labels.filter(l => l.includes('world-arch')).length).join(', ')} (0 is right)`)

  if (alsoOn) {
    const { page, context } = await enter(builds[1], `archentryon${Date.now().toString(36)}`)
    const from = await page.evaluate(() => { const t = window.__archProbe.now(); window.mira.params.set('world.arch', true); return t })
    await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.worldArch.view, null, { timeout: ON_LIMIT_MS })
    // Until nothing has been asked for in three seconds.
    let count = -1, quiet = 0
    for (const by = Date.now() + ON_LIMIT_MS; Date.now() < by && quiet < 6;) {
      await sleep(500)
      const now = await page.evaluate(() => window.__archProbe.pipelines.length)
      quiet = now === count ? quiet + 1 : 0
      count = now
    }
    const to = await page.evaluate(() => window.__archProbe.now())
    const parts = await page.evaluate(between, { from, to })
    // three ends a pipeline's label with its material's number.
    const ids = await page.evaluate(() => {
      const view = window.mira.worldArch.view, of = root => { const list = []; root?.traverse?.(o => { for (const m of [o.material].flat()) if (m) list.push(m.id) }); return list }
      return { far: of(view.scene), opening: [view.apertureMesh.material.id], stone: [window.mira.worldArch.material?.material?.id ?? -1] }
    })
    const owner = label => { const id = Number(label.match(/_(\d+)$/)?.[1] ?? NaN); return ids.stone.includes(id) ? 'stone' : ids.opening.includes(id) ? 'opening' : ids.far.includes(id) ? 'far view' : 'rebuilt world' }
    const by = tally(parts.pipelines.map(p => owner(p.label)))
    result.on = { ...parts, by: Object.fromEntries(by), modules: parts.modules.length }
    console.log(`ARCH ON in play: ${parts.pipelines.length} pipelines, ${parts.modules.length} shader modules; ${['stone', 'opening', 'far view', 'rebuilt world'].map(k => `${k} ${by.get(k) ?? 0}`).join(', ')}`)
    for (const line of describeParts('ON-PART', parts, to - from)) console.log(line)
    await context.close()
  }
} catch (e) {
  result.failures.push(String(e))
  console.log(`FAILED entry cost: ${e}`)
} finally {
  await browser?.close().catch(() => {})
  // The servers this script started, by their recorded ids, and nothing else.
  for (const child of servers) if (child.exitCode === null) child.kill()
  await writeFile(path.join(out, 'entry-cost.json'), JSON.stringify(result, null, 2))
}
process.exit(result.failures.length ? 1 : 0)
