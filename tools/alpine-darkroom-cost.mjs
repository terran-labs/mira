#!/usr/bin/env node
/**
 * Darkroom cost mode (#762): the one frame-cost measurement run for every lane, in one quiet window.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/alpine-darkroom-cost.mjs --out <dir>
 *     --target <name>=<worktree> [--target ...] [--toggle <param>=<a>,<b>[,...] ...] [--timeout 3600]
 *
 * It refuses to start unless it runs under the heavy queue, the one-minute load is under 12, no
 * other heavy job holds a slot or waits, and no release hold exists. It then holds the machine the
 * way a release does: it writes the queue's hold file with its own PID (a full hold, so new heavy
 * jobs wait and none already running is stopped) and takes the darkroom lock, and removes both on
 * the way out only if they still name it.
 *
 * Each worktree is built (vite build, production) into a private snapshot under /tmp, linking the
 * worktree's server, shared and src for the snapshot's room server, so no worktree is written to.
 * Then, once the load has settled, the house rig measures each snapshot: tools/quality-frame-cost.mjs
 * (measureSnapshot), Alpine seed 4 at 23:00 with four parked bots, 1280x720 DPR 1, 96 frames per row,
 * WebGPU. Two rows per toggle value: desktop High (level 3) and the mobile profile (gfx.profile=1)
 * at Medium (level 2). The phone row is the mobile profile's budget on this Mac's GPU, not a phone.
 * Without --toggle each target is measured once, as built.
 *
 * Timing values are observations, never a gate. Prints a Markdown table with the load sampled
 * through each row, and writes cost.json.
 */
import { spawn, execFileSync } from 'node:child_process'
import { once } from 'node:events'
import { existsSync, openSync, writeSync, closeSync, readFileSync, unlinkSync, symlinkSync, mkdirSync, rmSync } from 'node:fs'
import { writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { join, resolve, dirname } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath, pathToFileURL } from 'node:url'

const HEAVY = '/Users/vtn/dev/Syn3h/tools/heavy.sh'
const HOLD = '/tmp/syn3h-heavy-v2/hold'
const LOCK = '/tmp/alpine-darkroom.lock'
const here = dirname(fileURLToPath(import.meta.url))

const usage = 'Usage: tools/heavy.sh node tools/alpine-darkroom-cost.mjs --out <dir> --target name=<worktree> [...] [--toggle param=a,b ...] [--timeout s]'
const opts = { targets: [], toggles: [], timeout: 3600 }
for (let i = 2; i < process.argv.length; i++) {
  const a = process.argv[i], next = () => { const v = process.argv[++i]; if (v === undefined) throw new Error(usage); return v }
  if (a === '--out') opts.out = resolve(next())
  else if (a === '--target') { const [name, path] = next().split('='); opts.targets.push({ name, worktree: resolve(path) }) }
  else if (a === '--toggle') { const [id, values] = next().split('='); opts.toggles.push({ id, values: values.split(',').map(v => Number.isFinite(Number(v)) ? Number(v) : v === 'true' ? true : v === 'false' ? false : v) }) }
  else if (a === '--timeout') opts.timeout = Number(next())
  else throw new Error(`Unknown argument ${a}\n${usage}`)
}
if (!opts.out || !opts.targets.length) throw new Error(usage)
for (const t of opts.targets) if (!/^[\w.-]+$/.test(t.name) || !existsSync(join(t.worktree, 'vite.config.ts'))) throw new Error(`Bad target ${t.name}=${t.worktree}`)

const log = line => console.log(line)
const started = Date.now()
const left = () => opts.timeout * 1000 - (Date.now() - started)

// --- Guards: under the queue, quiet, alone.
const ancestors = []
{
  let pid = process.ppid, queued = false
  for (let i = 0; i < 12 && pid > 1; i++) {
    const line = execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim()
    if (!line) break
    ancestors.push(pid)
    if (/^\d+\s+\S*python[0-9.]*\s+(?:-\S+\s+)*\S*tools\/heavy\.py(?:\s|$)/i.test(line)) queued = true
    pid = Number(line.split(/\s+/)[0])
  }
  if (!queued) { console.error(`Refusing: run under the heavy queue.\n${usage}`); process.exit(3) }
}
const load1 = loadavg()[0]
if (!(load1 < 12)) { console.error(`Refusing: one-minute load is ${load1.toFixed(1)}; it must be under 12.`); process.exit(5) }
const status = execFileSync(HEAVY, ['status'], { encoding: 'utf8' })
const busy = [...status.matchAll(/^\s+(slot|fast) \d+: pid (\d+)/gm)].map(m => Number(m[2])).filter(pid => !ancestors.includes(pid) && pid !== process.pid)
if (busy.length) { console.error(`Refusing: other heavy jobs are running (PIDs ${busy.join(', ')}).\n${status}`); process.exit(6) }
if (!/nobody waiting/.test(status)) { console.error(`Refusing: jobs are waiting in the queue.\n${status}`); process.exit(6) }
if (!/release hold: none/.test(status) || existsSync(HOLD)) { console.error(`Refusing: a release hold exists.\n${status}`); process.exit(6) }
if (existsSync(LOCK)) { console.error(`Refusing: a darkroom job holds ${LOCK}.`); process.exit(4) }

// --- Hold the machine.
const take = path => { const fd = openSync(path, 'wx'); writeSync(fd, `${process.pid}\n`); closeSync(fd) }
take(LOCK)
take(HOLD)
log(`HOLD  ${HOLD} and ${LOCK} written with PID ${process.pid} at load ${load1.toFixed(1)}`)
const children = new Set()
const release = () => {
  for (const child of children) if (child.exitCode === null) child.kill('SIGTERM')
  for (const path of [HOLD, LOCK]) {
    try { if (readFileSync(path, 'utf8').split(/\s/)[0] === String(process.pid)) unlinkSync(path) } catch {}
  }
}
process.on('exit', release)
for (const sig of ['SIGINT', 'SIGTERM']) process.once(sig, () => { release(); process.exit(130) })
const hardStop = setTimeout(() => { console.error(`TIMEOUT after ${opts.timeout}s`); release(); process.exit(2) }, opts.timeout * 1000)
hardStop.unref()

async function run(cmd, args, cwd, env = {}) {
  const child = spawn(cmd, args, { cwd, stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, ...env } })
  children.add(child)
  let output = ''
  child.stdout.on('data', d => { output += d })
  child.stderr.on('data', d => { output += d })
  const [code] = await once(child, 'exit')
  children.delete(child)
  return { code, output }
}

const results = []
try {
  mkdirSync(opts.out, { recursive: true })
  // --- Build every snapshot first, so the measurements run on a settled machine.
  for (const t of opts.targets) {
    const head = execFileSync('git', ['-C', t.worktree, 'rev-parse', '--short', 'HEAD'], { encoding: 'utf8' }).trim()
    const dirty = execFileSync('git', ['-C', t.worktree, 'status', '--porcelain'], { encoding: 'utf8' }).trim().split('\n').filter(Boolean).length
    const snap = join('/tmp/alpine-darkroom-cost', `${t.name}-${head}`)
    rmSync(snap, { recursive: true, force: true })
    mkdirSync(snap, { recursive: true })
    for (const part of ['server', 'shared', 'src', 'package.json', 'node_modules', 'tools']) {
      if (existsSync(join(t.worktree, part))) symlinkSync(join(t.worktree, part), join(snap, part))
    }
    const t0 = Date.now()
    const vite = join(t.worktree, 'node_modules/vite/bin/vite.js')
    const built = await run(process.execPath, [vite, 'build', '--outDir', join(snap, 'dist'), '--emptyOutDir', '--logLevel', 'error'], t.worktree,
      { MIRA_VITE_CACHE: join('/tmp/alpine-darkroom-cache', `cost-${t.name}`) })
    if (built.code !== 0) throw new Error(`Build of ${t.name} failed:\n${built.output.slice(-2000)}`)
    Object.assign(t, { head, dirty, snap })
    log(`BUILD ${t.name} ${head}${dirty ? ` (+${dirty} uncommitted files)` : ''} in ${((Date.now() - t0) / 1000).toFixed(0)} s → ${snap}`)
  }
  // --- Let the builds' load fall before measuring (up to 4 minutes).
  for (let i = 0; i < 48 && loadavg()[0] >= 6; i++) await delay(5000)
  log(`MEASURE starting at load ${loadavg().map(v => v.toFixed(1)).join(' ')}`)
  const { measureSnapshot } = await import(pathToFileURL(join(here, 'quality-frame-cost.mjs')).href)
  const variants = opts.toggles.length
    ? opts.toggles.flatMap(tg => tg.values.map(v => ({ label: `${tg.id}=${v}`, params: { [tg.id]: v } })))
    : [{ label: 'as built', params: {} }]
  for (const t of opts.targets) for (const v of variants) for (const profile of [
    { name: 'desktop High', level: 3, params: {} },
    { name: 'phone profile Medium', level: 2, params: { 'gfx.profile': 1 } },
  ]) {
    if (left() < 120000) throw new Error('Out of time')
    const m = await measureSnapshot({ dir: t.snap, backends: ['webgpu'], levels: [profile.level], params: { ...v.params, ...profile.params } })
    const row = m.rows[0] ?? {}
    const entry = { target: t.name, head: t.head, dirty: t.dirty, variant: v.label, profile: profile.name,
      scriptP50: row.scriptP50, tailP50: row.tailP50, totalP50: row.totalP50, totalP95: row.totalP95, gpuSpanP50: row.gpuSpanP50,
      load: [m.loadMin, m.loadMax], browser: m.browserVersion, cpu: m.cpuModel }
    results.push(entry)
    log(`ROW   ${t.name} ${v.label} ${profile.name}: total p50 ${entry.totalP50} ms, p95 ${entry.totalP95} ms, GPU span p50 ${entry.gpuSpanP50} ms, script p50 ${entry.scriptP50} ms; load ${m.loadMin.toFixed(1)} to ${m.loadMax.toFixed(1)}`)
  }
  // --- Report.
  const f = x => x == null ? 'n/a' : Number(x).toFixed(2)
  const lines = [
    `Frame cost (ms), darkroom cost mode. ${results[0]?.browser ? 'Chrome ' + results[0].browser + ', ' : ''}${results[0]?.cpu ?? ''}, 1280x720 DPR 1, WebGPU. Alpine seed 4 at 23:00, four parked bots (tools/quality-frame-cost.mjs rig). Observations, not a gate.`,
    '| Worktree | Revision | Variant | Profile | Script p50 | Total p50 | Total p95 | GPU span p50 | Load during row |',
    '|---|---|---|---|---:|---:|---:|---:|---|',
    ...results.map(r => `| ${r.target} | ${r.head}${r.dirty ? ` +${r.dirty}` : ''} | ${r.variant} | ${r.profile} | ${f(r.scriptP50)} | ${f(r.totalP50)} | ${f(r.totalP95)} | ${f(r.gpuSpanP50)} | ${r.load[0].toFixed(1)} to ${r.load[1].toFixed(1)} |`),
  ]
  if (opts.toggles.length) {
    lines.push('', 'Change in total p50 from the first value of each toggle:')
    for (const t of opts.targets) for (const tg of opts.toggles) for (const profile of ['desktop High', 'phone profile Medium']) {
      const base = results.find(r => r.target === t.name && r.profile === profile && r.variant === `${tg.id}=${tg.values[0]}`)
      for (const val of tg.values.slice(1)) {
        const other = results.find(r => r.target === t.name && r.profile === profile && r.variant === `${tg.id}=${val}`)
        if (base?.totalP50 != null && other?.totalP50 != null) lines.push(`- ${t.name}, ${profile}: ${tg.id} ${tg.values[0]} → ${val}: ${(other.totalP50 - base.totalP50 >= 0 ? '+' : '')}${(other.totalP50 - base.totalP50).toFixed(2)} ms`)
      }
    }
  }
  const table = lines.join('\n')
  await writeFile(join(opts.out, 'cost.md'), table + '\n')
  await writeFile(join(opts.out, 'cost.json'), JSON.stringify({ at: new Date().toISOString(), seconds: (Date.now() - started) / 1000, results }, null, 2) + '\n')
  log(table)
  log(`DONE  ${results.length} rows in ${((Date.now() - started) / 1000).toFixed(0)} s → ${join(opts.out, 'cost.md')}`)
} catch (e) {
  console.error(`ERROR ${e.stack ?? e}`)
  process.exitCode = 1
} finally {
  release()
  clearTimeout(hardStop)
}
