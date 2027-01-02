#!/usr/bin/env node
// node tools/shader-census.mjs ROUND | BEFORE AFTER | --capture
// See ops/RELEASE-PERFORMANCE.md for the trace contract and train commands.
import { execFileSync } from 'node:child_process'
import { appendFileSync, existsSync, readFileSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { parseArgs } from 'node:util'

const worlds = { desert: 'Desert', alpine: 'Alpine', archipelago: 'Tropic', swamp: 'Mire', volcanic: 'Fire', ice: 'Glacial', moon: 'Moon', ares: 'Rift' }
const names = new Map(Object.entries(worlds).flatMap(([id, name]) => [[id, name], [name.toLowerCase(), name]]))
names.set('mars', 'Rift')
function revision(ref) {
  return execFileSync('git', ['rev-parse', '--verify', '--end-of-options', ref + '^{commit}'], { encoding: 'utf8' }).trim()
}


const finite = Number.isFinite
function median(values) {
  const sorted = values.filter(finite).sort((a, b) => a - b)
  const i = Math.floor(sorted.length / 2)
  if (sorted.length) return (sorted[i] + sorted[sorted.length - 1 - i]) / 2
}
const read = file => readFileSync(file, 'utf8').trim()
const lines = file => read(file).split(/\r?\n/).filter(Boolean).map(s => JSON.parse(s))
const key = r => JSON.stringify([r.commit, r.label])
const shader = p => (p.name || 'unnamed').replace(/^(render|compute)Pipeline_/, '').replace(/_\d+$/, '')

// Join by both identifiers. The same visit label can occur in two builds.
// Prefer the verified list over the visits directory, which includes retries.
function load(path) {
  const folder = statSync(path).isDirectory()
  const dir = folder ? path : dirname(path)
  const report = folder ? join(dir, 'report.json') : path
  const raw = path.endsWith('.jsonl') ? path : [join(dir, 'verified/entry.jsonl'), join(dir, 'entry.jsonl')].find(existsSync)
  const entries = raw ? lines(raw) : []
  const timing = raw && join(dirname(raw), 'timings.jsonl')
  const steps = new Map(timing && existsSync(timing) ? lines(timing).map(r => [key(r), r.steps]) : [])
  const data = !path.endsWith('.jsonl') && existsSync(report) ? JSON.parse(read(report)) : null
  const rows = data ? data.rows ?? data : entries
  if (!Array.isArray(rows) || !rows.length) throw Error('No visits in ' + path)
  const index = new Map(data ? entries.filter(r => r.label && r.commit).map(r => [key(r), r]) : [])
  return rows.map(row => {
    const r = { ...index.get(key(row)), ...row }
    return visit(r, steps.get(key(row)) ?? r.steps ?? r.startup?.entrySteps ?? [])
  })
}

function visit(r, steps) {
  const s = r.startup ?? {}
  const id = r.planet || (typeof r.world === 'string' && r.world) || (r.url && new URL(r.url).searchParams.get('planet'))
  const world = names.get(String(id).toLowerCase())
  if (!world) throw Error('Unknown world in ' + (r.label || id))
  const result = { world, commit: r.commit, kind: r.kind, inView: r.inView, pre: r.pre ?? s.entryPrecompileMs,
    drive: r.drive ?? r.firstPlayableFrameMs ?? s.firstPlayableFrameMs }
  const start = steps[0]?.startMs ?? s.playRequestMs
  const reveal = r.reveal ?? s.firstRevealMs
  if (!Array.isArray(r.pipes) || !finite(start) || !finite(reveal)) return result
  const pipes = r.pipes.filter(p => p.start >= start)
  const early = pipes.filter(p => p.start < reveal)
  const ready = early.filter(p => p.end >= p.start)
  const slow = ready.sort((a, b) => (b.end - b.start) - (a.end - a.start))[0]
  // The phone bench stops admitting required shaders at the earlier warm-up
  // boundary. Later gear requests can finish last without delaying reveal.
  const cutoff = steps.find(s => s.name === 'late shaders' || s.name === 'pipeline wait')?.startMs
  const needed = ready.filter(p => p.start > start && p.start < cutoff).sort((a, b) => b.end - a.end)
  const [last, previous] = needed
  // One shader can issue several pipelines. Compare its longest request per visit.
  const times = new Map()
  for (const p of ready) if (!times.has(shader(p))) times.set(shader(p), p.end - p.start)
  return { ...result, count: early.length, late: pipes.length - early.length,
    request: median(early.map(p => p.start - start)), ready: median(ready.map(p => p.end - start)),
    slow: slow && shader(slow), duration: slow && slow.end - slow.start,
    last: last && shader(last), tail: previous && last.end - previous.end,
    names: new Set(early.map(shader)), times }
}

function select(rows, ref) {
  if (!ref) {
    if (new Set(rows.map(r => r.commit)).size > 1) throw Error('Mixed revisions. Select --base and --head')
    return rows
  }
  const sha = /^[0-9a-f]{7,40}$/i.test(ref) ? ref : revision(ref)
  const found = rows.filter(r => r.commit && (r.commit.startsWith(sha) || sha.startsWith(r.commit)))
  if (!found.length || new Set(found.map(r => r.commit)).size !== 1) throw Error('Missing or ambiguous revision ' + ref)
  return found
}

const round = n => Math.round(n)
function delta(n, counts = false) {
  if (!counts) n = round(n)
  return (n > 0 ? '+' : '') + n
}
const clean = name => name.replaceAll('|', '\\|').replace(/\s+/g, ' ')
const unique = names => [...new Set(names.filter(Boolean))].map(clean).join(', ')
const med = (rows, field) => median(rows.map(r => r[field]))
function comparison(world, a, b) {
  const flags = []
  if (!a.length || !b.length) return [world, a.length + '/' + b.length, ...Array(9).fill('n/a'), 'Missing visits']
  function metric(field, limit = Infinity, label = field) {
    const x = med(a, field), y = med(b, field)
    if (!finite(y)) return 'n/a'
    if (!finite(x)) return round(y) + ' (n/a)'
    const diff = y - x
    if (field === 'late' && diff > 0 && !finite(med(b, 'inView'))) flags.push('late ' + delta(diff, true))
    if (diff > limit) flags.push(label + ' ' + delta(diff))
    const counts = ['count', 'late', 'inView'].includes(field)
    return (counts ? y : round(y)) + ' (' + delta(diff, counts) + ')'
  }
  const values = [metric('count'), metric('late'), metric('inView', 0, 'in view'), metric('pre', 300, 'precompile'), metric('drive', 300),
    metric('request'), metric('ready')]
  const named = (field, value) => {
    const names = unique(b.map(r => r[field]))
    return names ? names + ' ' + metric(value) : 'n/a'
  }
  const slow = named('slow', 'duration'), last = named('last', 'tail')
  for (const name of new Set(b.map(r => r.last).filter(Boolean))) {
    const tail = med(b.filter(r => r.last === name), 'tail')
    if (tail > 200 && !a.some(r => r.last === name)) flags.push('new tail ' + clean(name))
  }
  if (a.every(r => r.names) && b.every(r => r.names)) {
    const old = new Set(a.flatMap(r => [...r.names]))
    const added = [...new Set(b.flatMap(r => [...r.names]))].filter(n => !old.has(n))
    const slower = []
    for (const name of old) {
      const diff = median(b.map(r => r.times.get(name))) - median(a.map(r => r.times.get(name)))
      if (diff > 200) slower.push({ name, diff })
    }
    const worst = slower.sort((x, y) => y.diff - x.diff)[0]
    if (worst) flags.push(clean(worst.name) + ' ' + delta(worst.diff) + ' ms')
    if (added.length) flags.push('new ' + unique(added.slice(0, 3)) + (added.length > 3 ? ' and ' + (added.length - 3) + ' more' : ''))
  }
  return [world, a.length + '/' + b.length, ...values, slow, last, flags.length ? '**Review** ' + flags.join(', ') : '']
}

export function census(paths, { base, head } = {}) {
  if (!paths.length || paths.length > 2) throw Error('Supply a round folder or two trace files')
  const rows = load(paths[0])
  let a, b
  if (paths.length === 2) {
    a = select(rows, base)
    b = select(load(paths[1]), head)
  } else if (!base && !head && rows.some(r => r.kind === 'A') && rows.some(r => r.kind === 'B')) {
    a = select(rows.filter(r => r.kind === 'A'))
    b = select(rows.filter(r => r.kind === 'B'))
  } else {
    const latest = () => execFileSync('git', ['tag', '-l', 'm-beta-train-v*', '--sort=-version:refname'], { encoding: 'utf8' }).split('\n')[0] || 'missing-beta-tag'
    a = select(rows, base || latest())
    b = select(rows, head || 'HEAD')
  }
  const table = [
    ['World', 'Runs A/B', 'Before reveal', 'Late', 'In view', 'Precompile', 'Drive', 'Request', 'Ready', 'Slowest', 'Last required / tail', 'Notes'],
    Array(12).fill('---'),
    ...Object.values(worlds).map(w => comparison(w, a.filter(r => r.world === w), b.filter(r => r.world === w))),
  ]
  return ['### Shader census ' + (a[0].commit?.slice(0, 9) || 'A') + ' to ' + (b[0].commit?.slice(0, 9) || 'B'),
    '', 'Candidate medians (change from baseline). Times in ms. Missing measurements show n/a.', '',
    ...table.map(row => '| ' + row.join(' | ') + ' |')].join('\n')
}

// A capture runs once per checkout on Nexus. The comparison below also accepts
// existing phone traces, so a train with both traces needs no browser at all.
async function capture() {
  const { NEXUS_OUT, NEXUS_URL } = process.env
  if (!NEXUS_OUT || !NEXUS_URL) throw Error('Use a Nexus capture job for --capture')
  const commit = revision('HEAD')
  const { chromium } = await import('playwright-core')
  const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const file = join(NEXUS_OUT, 'entry.jsonl')
  writeFileSync(file, '')
  try {
    for (const planet of Object.keys(worlds)) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
      try {
        await page.addInitScript(() => {
          const pipes = window.censusPipes = []
          for (const type of ['Render', 'Compute']) for (const suffix of ['', 'Async']) {
            const key = 'create' + type + 'Pipeline' + suffix
            const original = GPUDevice.prototype[key]
            GPUDevice.prototype[key] = function (desc) {
              const p = { name: desc.label || key, start: performance.now() }
              const result = original.call(this, desc)
              pipes.push(p)
              const ready = () => { p.end = performance.now() }
              if (suffix) result.then(ready, () => { p.failed = true })
              else ready()
              return result
            }
          }
        })
        const label = planet + '-' + commit.slice(0, 9)
        await page.goto(NEXUS_URL + '?autoplay=1&planet=' + planet + '&seed=42&vehicle=buggy&gfx=2&daydream=0&room=census-' + Date.now(), { timeout: 90000 })
        await page.waitForFunction(() => window.miraStartup?.firstPlayableFrameMs > 0, null, { timeout: 120000 })
        await page.waitForTimeout(3000)
        const row = await page.evaluate(async () => {
          // Read the same counter as Copy Diagnostics from the running Vite checkout.
          const { lateShaderWorkCount } = await import('/src/core/diagnosticShaders.ts')
          return { backend: mira.game.backend, startup: miraStartup, pipes: window.censusPipes, inView: lateShaderWorkCount() }
        })
        if (row.backend !== 'webgpu' || !row.pipes.length || row.pipes.some(p => p.failed)) throw Error('Invalid WebGPU trace for ' + planet)
        appendFileSync(file, JSON.stringify({ label, planet, commit, ...row }) + '\n')
        console.log(label, row.pipes.length, 'pipelines, precompile', row.startup.entryPrecompileMs, 'ms')
      } finally { await page.close() }
    }
  } finally { await browser.close() }
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  const { values, positionals } = parseArgs({ allowPositionals: true, options: {
    capture: { type: 'boolean' }, base: { type: 'string' }, head: { type: 'string' },
  } })
  if (values.capture) await capture()
  else console.log(census(positionals, values))
}
