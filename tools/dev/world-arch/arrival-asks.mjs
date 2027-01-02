/**
 * World arch (#993): by name, what an arrival builds, and what it waits for while the ground is made.
 *
 * `installAsks` goes in before the page loads and notes every render pipeline: when it was asked for, when it was
 * there, and whether its two shader texts were new to the page. `nameAsks`, once the world is entered, adds the thing
 * it was asked for, by its names up to the scene, and whether that was in sight or asked for ahead of being seen.
 * Names, counts and order do not go by the machine's load. The times do.
 */
import { readFileSync } from 'node:fs'
import { SourceMap } from 'node:module'
import path from 'node:path'

/** Runs in the page before anything of ours. */
export function installAsks() {
  if (window.__archAsks) return
  const now = performance.now.bind(performance), asks = (window.__archAsks = { pipelines: [], texts: [], workers: [], current: null })
  const known = new Map(), modules = new WeakMap(), proto = window.GPUDevice?.prototype
  if (proto) {
    const make = proto.createShaderModule
    proto.createShaderModule = function (descriptor) {
      const { code, label } = descriptor, module = make.apply(this, arguments)
      let text = known.get(code)
      if (text === undefined) { known.set(code, text = asks.texts.length); asks.texts.push({ label: label ?? '', at: now(), chars: code.length }) }
      modules.set(module, text)
      return module
    }
    for (const name of ['createRenderPipeline', 'createRenderPipelineAsync', 'createComputePipeline', 'createComputePipelineAsync']) {
      const create = proto[name]
      proto[name] = function (descriptor) {
        const at = now(), text = part => modules.get(part?.module) ?? null
        const row = { label: descriptor.label ?? '', at, beside: name.endsWith('Async'), ready: null, texts: [text(descriptor.vertex), text(descriptor.fragment), text(descriptor.compute)].filter(t => t !== null), ...asks.current }
        asks.pipelines.push(row)
        const made = create.apply(this, arguments), there = () => { row.ready = now() }
        if (row.beside) made.then(there, there); else there()
        return made
      }
    }
  }
  const Own = window.Worker
  let count = 0
  window.Worker = class extends Own {
    constructor(url, options) {
      super(url, options)
      const name = `${options?.name ?? String(url).split('/').pop().split('?')[0]} ${++count}`
      const note = (way, data) => { if (asks.workers.length < 20000) asks.workers.push({ at: now(), name, way, what: String(data?.type ?? data?.kind ?? '') }) }
      this.addEventListener('message', e => note('back', e.data))
      const post = super.postMessage.bind(this)
      this.postMessage = (...args) => { note('sent', args[0]); return post(...args) }
      note('made')
    }
  }
}

/** Runs in the page: name whoever a pipeline is asked for. False when there is no renderer to ask. */
export function nameAsks() {
  const { game, worldArch } = window.mira, { backend } = game.renderer, asks = window.__archAsks, was = backend?.createRenderPipeline
  if (!asks || typeof was !== 'function') return false
  // A crossing wraps this again and calls it in its turn (holdPipelines.ts).
  backend.createRenderPipeline = function (drawn, promises) {
    const names = []
    for (let o = drawn.object; o && o !== game.scene; o = o.parent) if (o.name) names.unshift(o.name)
    asks.current = {
      object: names.join(' / ') || drawn.object?.type || 'nothing', material: drawn.material?.name || drawn.material?.type || 'nothing',
      pass: drawn.scene === game.scene ? 'world' : drawn.scene?.name || 'another scene', ahead: worldArch.hold?.aside?.(drawn.object) === true,
    }
    try { return was.call(this, drawn, promises) } finally { asks.current = null }
  }
  return true
}

/** Runs in the page: everything noted from `before` ms ahead of one moment of its clock to another. Times count from that moment. */
export function readAsks({ from, before = 0, to }) {
  const { pipelines, texts, workers } = window.__archAsks, inside = r => r.at >= from - before && r.at < to, ago = r => ({ ...r, at: r.at - from })
  return {
    pipelines: pipelines.filter(inside).map(r => ({ ...ago(r), ready: r.ready === null ? null : r.ready - from, texts: r.texts.map(i => ({ ...ago(texts[i]), i })) })),
    workers: workers.filter(inside).map(ago),
    files: performance.getEntriesByType('resource').filter(r => r.startTime + r.duration >= from && r.startTime < to).map(r => ({ name: r.name.split('/').pop().split('?')[0], at: r.startTime - from, ms: r.duration, bytes: r.transferSize })),
    frames: window.__archProbe.frames.filter(t => t >= from - before && t < to).map(t => t - from),
    graphs: (window.__archProbe.work ?? []).filter(w => w.kind === 'graph' && inside(w)).map(ago),
    stages: performance.getEntriesByType('measure').filter(m => m.name.startsWith('mira:terrain ') && m.startTime + m.duration >= from && m.startTime < to)
      .map(m => ({ name: m.name.slice(13), at: m.startTime - from, ms: m.duration })),
  }
}

const ms = v => (v === null || v === undefined ? 'never seen' : `${Math.round(v)} ms`)
const sum = list => list.reduce((a, b) => a + b, 0)

/** The pipelines of a crossing as lines, by the moments of its hold (archTransit.ts `ArchHoldReport`). */
export function describeAsks(asks, hold) {
  const lines = [], swapped = hold.groundSwapped ?? 0, ground = hold.groundReady ?? hold.released, drawn = hold.drawn ?? hold.released
  const fresh = (row, from) => row.texts.some(t => t.at >= from)
  const way = asks.frames.filter(t => t < 0), slow = way.slice(1).map((t, i) => ({ at: way[i], ms: t - way[i] })).filter(f => f.ms > 50)
  lines.push(`WAY IN ${way.length} frames in the last ${ms(way.length ? -way[0] : 0)} before the plane, over 50 ms: ${slow.map(f => `${ms(f.ms)} from ${ms(f.at)}`).join(', ') || 'none'}`)
  for (const [name, from, to] of [['on the way in', -Infinity, 0], ['to the swap', 0, swapped], ['swap to ground built', swapped, ground], ['ground built to all drawable', ground, drawn], ['after that', drawn, Infinity]]) {
    const rows = asks.pipelines.filter(p => p.at >= from && p.at < to), graphs = asks.graphs.filter(g => g.at >= from && g.at < to)
    const texts = new Map(rows.flatMap(p => p.texts.filter(t => t.at >= (from === -Infinity ? -6000 : from)).map(t => [t.i, t])))
    lines.push(`ASKED ${name}, ${from === -Infinity ? 'the last 6 s' : ms(from)} to ${to === Infinity ? 'the end' : ms(to)}: ${rows.length} pipelines (${rows.filter(p => p.ahead).length} ahead of being seen, ${rows.filter(p => !p.beside).length} in the frame), ${texts.size} shader texts new to the page, ${sum([...texts.values()].map(t => t.chars))} characters; ${graphs.length} shader graphs made, ${ms(sum(graphs.map(g => g.ms)))} in the page`)
    const by = new Map()
    for (const p of rows) { const key = `${p.material ?? p.label} | ${(p.object ?? 'not by a draw').split(' / ').slice(0, 3).join(' / ')}${p.ahead ? ' | ahead' : ''}${p.pass && p.pass !== 'world' ? ` | ${p.pass}` : ''}`, list = by.get(key) ?? []; list.push(p); by.set(key, list) }
    for (const [key, list] of [...by].sort((a, b) => Math.max(...b[1].map(p => p.ready ?? Infinity)) - Math.max(...a[1].map(p => p.ready ?? Infinity)) || 0)) {
      const asked = list.map(p => p.at), ready = list.map(p => p.ready), last = ready.includes(null) ? null : Math.max(...ready)
      lines.push(`  ASK ${key}: ${list.length}, ${list.filter(p => fresh(p, from === -Infinity ? -6000 : 0)).length} with a text first made ${from === -Infinity ? 'then' : 'in this crossing'}; asked ${ms(Math.min(...asked))}${list.length > 1 ? ` to ${ms(Math.max(...asked))}` : ''}, ready ${ms(last)}, longest wait ${ms(Math.max(...list.map(p => (p.ready ?? p.at) - p.at)))}`)
    }
  }
  return lines
}

/** The stages of the ground that took long, and what the page did meanwhile. */
export function describeStages(asks, least = 300) {
  const lines = []
  for (const s of asks.stages.filter(s => s.ms >= least)) {
    const end = s.at + s.ms, inside = r => r.at >= s.at && r.at < end, frames = asks.frames.filter(t => t >= s.at && t < end)
    const edges = [s.at, ...frames, end], gaps = edges.slice(1).map((t, i) => t - edges[i])
    lines.push(`STAGE ${s.name}: ${ms(s.ms)} from ${ms(s.at)}; ${frames.length} frames in it, longest without one ${ms(Math.max(...gaps))}; ${asks.pipelines.filter(inside).length} pipelines asked for, ${asks.graphs.filter(inside).length} shader graphs (${ms(sum(asks.graphs.filter(inside).map(g => g.ms)))})`)
    const talk = new Map()
    for (const w of asks.workers.filter(inside)) { const key = `${w.name} ${w.way}${w.what ? ` ${w.what}` : ''}`, t = talk.get(key) ?? [0, 0, 0]; if (!t[0]++) t[1] = w.at; t[2] = w.at; talk.set(key, t) }
    if (talk.size) lines.push(`  workers: ${[...talk].slice(0, 16).map(([k, [n, a, b]]) => `${k} ${n} (${ms(a)}${n > 1 ? ` to ${ms(b)}` : ''})`).join(', ')}`)
    const files = asks.files.filter(f => f.at + f.ms > s.at && f.at < end)
    if (files.length) lines.push(`  files: ${files.slice(0, 16).map(f => `${f.name} ${ms(f.at)} to ${ms(f.at + f.ms)}`).join(', ')}`)
  }
  return lines
}

/**
 * What ran in the page during each long stage, from a CPU profile, by the lines of the source. `offset`: the profile's
 * clock less the page's, ms. `dist`: the folder the build was served from, with its maps.
 */
export function describeProfile(profile, offset, startedAt, stages, dist, least = 300) {
  const maps = new Map(), lines = [], nodes = new Map(profile.nodes.map(n => [n.id, n])), parent = new Map(profile.nodes.flatMap(n => (n.children ?? []).map(c => [c, n.id])))
  const names = new Map()
  const name = id => {
    if (names.has(id)) return names.get(id)
    const { functionName, url, lineNumber, columnNumber } = nodes.get(id).callFrame
    let said = functionName || '(anonymous)'
    if (url.startsWith('http')) {
      const file = new URL(url).pathname
      if (!maps.has(file)) { try { maps.set(file, new SourceMap(JSON.parse(readFileSync(path.join(dist, `${file}.map`), 'utf8')))) } catch { maps.set(file, null) } }
      const at = maps.get(file)?.findEntry(lineNumber, columnNumber)
      if (at?.originalSource) said = `${at.name ?? said} ${at.originalSource.replace(/^(\.\.\/)+/, '').replace(/^.*node_modules\//, '')}:${at.originalLine + 1}`
      else said += ` ${file.split('/').pop()}:${lineNumber + 1}:${columnNumber}`
    }
    names.set(id, said)
    return said
  }
  for (const s of stages.filter(s => s.ms >= least)) {
    const own = new Map(), all = new Map()
    let t = profile.startTime / 1000 - offset - startedAt
    profile.samples.forEach((id, i) => {
      const spent = profile.timeDeltas[i] / 1000
      t += spent
      if (t < s.at || t > s.at + s.ms) return
      own.set(name(id), (own.get(name(id)) ?? 0) + spent)
      const seen = new Set()
      for (let n = id; n !== undefined; n = parent.get(n)) seen.add(name(n))
      for (const n of seen) all.set(n, (all.get(n) ?? 0) + spent)
    })
    const top = (map, n, test = () => true) => [...map].filter(([k]) => test(k)).sort((a, b) => b[1] - a[1]).slice(0, n).map(([k, v]) => `${k} ${ms(v)}`).join(', ')
    lines.push(`PROFILE ${s.name}, ${ms(s.ms)} from ${ms(s.at)}, by its own time: ${top(own, 14)}`)
    lines.push(`PROFILE ${s.name}, with all it calls: ${top(all, 22, k => k.includes(':'))}`)
  }
  return lines
}
