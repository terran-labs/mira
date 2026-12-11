#!/usr/bin/env node
/**
 * Film several shots, up to --jobs at once (issue 619, item 9). Each shot is one tools/cinema.mjs
 * run inside its own tools/heavy.sh job, so every shot holds one of the machine's shared heavy
 * slots and waits its turn with every other lane's work; --jobs only caps how many this film asks
 * for at once. Run it directly, not through heavy.sh: inside a heavy job it would hold a slot while
 * its shots wait for more, so there it films its shots one after another in the slot it has.
 *
 *   node tools/cinema-batch.mjs --jobs 2 --draft tools/scenes/cinema/w50/11-rim-run.json tools/scenes/cinema/w50/19e-hover-mantas-day.json
 *   node tools/cinema-batch.mjs --jobs 3 film.json        # { "shots": ["a.json", "b.json"] }, paths from the file
 *   node tools/cinema-batch.mjs tools/scenes/cinema/w50   # every scene file in a folder
 *
 * Options:
 *   --jobs N    shots filmed at once (default 1; the owner's machine has three heavy slots shared
 *               with other lanes)
 *   --port N    the first shot's server port (default 5349); each running shot takes the next free one
 *   Every other option is passed to each tools/cinema.mjs run (--draft, --out, --matte, --force,
 *   --subframes, --channel...). An unchanged shot is skipped by cinema.mjs itself; an interrupted
 *   one resumes from its finished parts the next time it is filmed.
 *
 * Each shot's output is printed with its name in front. The run ends with one line a shot:
 * filmed, unchanged or failed, and its seconds; it exits 1 if any shot failed.
 */
import { spawn, execFileSync } from 'node:child_process'
import { readdir, readFile, stat } from 'node:fs/promises'
import { basename, dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const here = fileURLToPath(new URL('.', import.meta.url))
const HEAVY = process.env.MIRA_HEAVY_SH ?? '/Users/vtn/dev/Syn3h/tools/heavy.sh'

/** Arguments: --jobs, --port and scene paths here; every other --flag [value] passes through. */
export function readArgs(argv) {
  const shots = [], pass = []
  let jobs = 1, port = 5349
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i]
    if (a === '--jobs') { jobs = Number(argv[++i]); continue }
    if (a === '--port') { port = Number(argv[++i]); continue }
    if (a.startsWith('--')) {
      pass.push(a)
      // A flag takes the next word as its value unless that is another flag or a scene path.
      const next = argv[i + 1]
      if (next !== undefined && !next.startsWith('--') && !/\.json$/.test(next) && !VALUELESS.has(a)) pass.push(argv[++i])
      continue
    }
    shots.push(a)
  }
  if (!Number.isInteger(jobs) || jobs < 1) throw new Error('--jobs takes a whole number, 1 or more')
  if (!Number.isInteger(port) || port <= 1024 || port > 65000) throw new Error('Bad --port')
  if (pass.includes('--scene') || pass.includes('--url')) throw new Error('Give scenes as paths; --url films one running game, use tools/cinema.mjs for that')
  return { shots, pass, jobs, port }
}
/** cinema.mjs flags that take no value. */
const VALUELESS = new Set(['--draft', '--film', '--no-stills', '--no-blur', '--matte', '--no-lens', '--force', '--check', '--no-take'])

/** Scene files from paths: a scene, a film ({ "shots": [...] }, relative to it) or a folder of scenes. */
export async function expandShots(paths) {
  const out = []
  for (const p of paths.map((x) => resolve(x))) {
    if ((await stat(p)).isDirectory()) {
      for (const f of (await readdir(p)).filter((n) => n.endsWith('.json')).sort()) out.push(join(p, f))
      continue
    }
    const json = JSON.parse(await readFile(p, 'utf8'))
    if (Array.isArray(json.shots)) out.push(...json.shots.map((s) => resolve(dirname(p), s)))
    else out.push(p)
  }
  return [...new Set(out)]
}

/** Whether this process runs inside a heavy.sh job (an ancestor is heavy.sh or heavy.py). */
function insideHeavyJob() {
  let pid = process.ppid
  for (let depth = 0; depth < 12 && pid > 1; depth++) {
    let line
    try { line = execFileSync('ps', ['-o', 'ppid=,command=', '-p', String(pid)], { encoding: 'utf8' }).trim() } catch { return false }
    const m = /^(\d+)\s+(.*)$/.exec(line)
    if (!m) return false
    if (/tools\/heavy\.(sh|py)\b/.test(m[2])) return true
    pid = Number(m[1])
  }
  return false
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const { shots: paths, pass, jobs: asked, port } = readArgs(process.argv.slice(2))
  if (!paths.length) throw new Error('Name the scenes to film: scene files, a film file or a folder')
  const shots = await expandShots(paths)
  const nested = insideHeavyJob()
  const jobs = nested ? 1 : asked
  if (nested && asked > 1) console.log('cinema-batch: running inside a heavy.sh job, so shots go one at a time in its slot (run this tool directly for --jobs)')
  console.log(`cinema-batch: ${shots.length} shots, ${jobs} at a time${nested ? '' : `, each in its own heavy.sh job`}`)
  const results = []
  const children = new Set()
  for (const signal of ['SIGINT', 'SIGTERM']) process.once(signal, () => { for (const c of children) c.kill(signal); setTimeout(() => process.exit(130), 15000) })
  const ports = new Set()
  /** Whether a shot needs filming, asked of cinema.mjs directly (a hash, no browser), so an
   *  unchanged shot never waits for a heavy slot. */
  const needsFilming = (scene) => new Promise((ok) => {
    const c = spawn(process.execPath, [join(here, 'cinema.mjs'), '--scene', scene, '--check', ...pass], { stdio: ['ignore', 'pipe', 'pipe'] })
    let text = ''
    c.stdout.on('data', (d) => { text += d }); c.stderr.on('data', (d) => { text += d })
    c.on('close', (code) => ok({ film: code !== 0, text: text.trim(), failed: code !== 0 && code !== 3 }))
  })
  const run = (scene) => new Promise(async (done) => {
    const name = basename(scene, '.json')
    const check = await needsFilming(scene)
    if (check.failed) { process.stderr.write(`[${name}] ${check.text.split('\n').join(`\n[${name}] `)}\n`); results.push({ name, outcome: 'failed (scene)', seconds: 0 }); done(); return }
    if (!check.film) { process.stdout.write(`[${name}] ${check.text}\n`); results.push({ name, outcome: 'unchanged', seconds: 0 }); done(); return }
    let p = port
    while (ports.has(p)) p++
    ports.add(p)
    const t0 = Date.now()
    const args = [join(here, 'cinema.mjs'), '--scene', scene, '--port', String(p), ...pass]
    // One heavy job a shot, with heavy.sh's own time limit sized for a long take.
    const child = nested ? spawn(process.execPath, args, { stdio: ['ignore', 'pipe', 'pipe'] })
      : spawn(HEAVY, [process.execPath, ...args], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, MIRA_HEAVY_TIMEOUT_S: process.env.MIRA_HEAVY_TIMEOUT_S ?? '7200' } })
    children.add(child)
    let unchanged = false
    const prefix = (stream, to) => {
      let rest = ''
      stream.on('data', (d) => {
        const lines = (rest + d).split('\n'); rest = lines.pop()
        for (const l of lines) { if (/unchanged since .*skipped/.test(l)) unchanged = true; to.write(`[${name}] ${l}\n`) }
      })
      stream.on('end', () => { if (rest) to.write(`[${name}] ${rest}\n`) })
    }
    prefix(child.stdout, process.stdout); prefix(child.stderr, process.stderr)
    child.on('close', (code) => {
      children.delete(child); ports.delete(p)
      results.push({ name, outcome: code === 0 ? (unchanged ? 'unchanged' : 'filmed') : `failed (${code})`, seconds: Math.round((Date.now() - t0) / 1000) })
      done()
    })
  })
  const queue = shots.slice()
  await Promise.all(Array.from({ length: Math.min(jobs, queue.length) }, async () => { while (queue.length) await run(queue.shift()) }))
  console.log('cinema-batch: done')
  for (const r of results) console.log(`  ${r.name}: ${r.outcome}, ${r.seconds} s`)
  process.exit(results.some((r) => r.outcome.startsWith('failed')) ? 1 : 0)
}
