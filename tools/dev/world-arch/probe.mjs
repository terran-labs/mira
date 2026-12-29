/**
 * World arch (#993): what the scripts here measure inside the page.
 *
 * `installProbe` goes in before the page loads (`addInitScript`) and notes every graphics pipeline
 * and shader module asked of the browser, and two heartbeats: a timer and an animation frame. The
 * two tell a blocked page from a blocked graphics process: when the page itself is busy both stop,
 * and when only frames stop the page is free and waits for the graphics process.
 *
 * Every time is the page's real `performance.now`, also while the game's film capture runs.
 */

/** Runs in the page before anything of ours. */
export function installProbe() {
  if (window.__archProbe) return
  const now = performance.now.bind(performance)
  const probe = (window.__archProbe = { now, pipelines: [], modules: [], timerGaps: [], frameGaps: [], frames: [], room: [], keys: [] })
  const wrap = (name, kind, list) => {
    const proto = window.GPUDevice?.prototype, was = proto?.[name]
    if (!was) return
    proto[name] = function (descriptor) {
      const at = now(), made = was.call(this, descriptor)
      const record = { kind, label: String(descriptor?.label ?? ''), at, call: now() - at, wait: null }
      list.push(record)
      if (made && typeof made.then === 'function') made.then(() => { record.wait = now() - at }, () => { record.wait = now() - at; record.failed = true })
      return made
    }
  }
  wrap('createRenderPipeline', 'sync', probe.pipelines)
  wrap('createRenderPipelineAsync', 'async', probe.pipelines)
  wrap('createComputePipeline', 'sync compute', probe.pipelines)
  wrap('createComputePipelineAsync', 'async compute', probe.pipelines)
  wrap('createShaderModule', 'module', probe.modules)
  let beat = now()
  setInterval(() => {
    const t = now()
    if (t - beat > 75) probe.timerGaps.push({ at: beat, ms: t - beat })
    beat = t
    const net = window.miraNet ?? window.miraChat?.net
    const said = net ? `${net.room}|${net.connected === true}` : ''
    if (said !== (probe.room.at(-1)?.said ?? '')) probe.room.push({ at: t, said, connected: net?.connected === true })
  }, 25)
  let frame = now()
  const onFrame = () => {
    const t = now()
    if (t - frame > 75) probe.frameGaps.push({ at: frame, ms: t - frame })
    frame = t
    probe.frames.push(t)
    if (probe.frames.length > 40000) probe.frames.splice(0, 20000)
    requestAnimationFrame(onFrame)
  }
  requestAnimationFrame(onFrame)
}

/**
 * Runs in the page: note every world whose heights are asked for, stored and taken, by its whole
 * key (seed and settings). Returns false when the terrain keeps no such store.
 */
export function watchHeights() {
  const terrain = window.mira.terrain, store = terrain.prepared, probe = window.__archProbe
  if (!(store instanceof Map) || !probe) return false
  const note = (what, key) => probe.keys.push({ at: probe.now(), what, key: String(key), held: window.mira.archTransit?.arriving === true })
  const set = store.set.bind(store), remove = store.delete.bind(store), prepare = terrain.prepare.bind(terrain)
  store.set = (key, value) => { note('stored', key); return set(key, value) }
  store.delete = key => { note('taken', key); return remove(key) }
  // What is in the store already was paid for before anyone watched.
  for (const key of store.keys()) note('stored', key)
  // The terrain's own key: it may hold more than the settings, as what was made in that world by hand.
  const keyOf = terrain.constructor.key ?? ((seed, settings) => `${seed | 0}:${JSON.stringify(settings)}`)
  terrain.prepare = (seed, settings, ...rest) => { if (settings) note('asked', keyOf(seed, settings, ...rest)); return prepare(seed, settings, ...rest) }
  return true
}

/**
 * Runs in the page: time the room switch, every setting it changes and every draw. A setting's
 * time includes all that listens to it, and any setting set from there. Each draw also notes how
 * much of the world was switched on as it began, whether the driver's ground was still to come, and
 * how many draw calls it made: that is how a hold that hides nothing would be noticed. Every shader
 * graph made in the page is noted by its material, for one of them cannot be cut in pieces. Returns
 * what it could reach.
 */
export function watchWork() {
  const probe = window.__archProbe, net = window.miraNet ?? window.miraChat?.net, reached = []
  if (!probe || probe.work) return reached
  probe.work = []
  const calls = () => window.mira.game.renderer?.info?.render?.drawCalls ?? 0
  const wrap = (on, name, kind, label) => {
    const was = on?.[name]
    if (typeof was !== 'function') return
    reached.push(name)
    on[name] = function (...args) {
      const at = probe.now(), draw = kind === 'draw', things = draw ? window.mira.game.scene?.children ?? [] : []
      const seen = draw ? { on: things.filter(o => o.visible).length, of: things.length, waiting: window.mira.worldArch?.awaitingGround === true, calls: calls() } : null
      try { return was.apply(this, args) } finally {
        const ms = probe.now() - at
        // The count may start again within the draw.
        if (seen) { const after = calls(); seen.calls = after >= seen.calls ? after - seen.calls : after }
        // Settings are set all the time in play; only the slow ones say anything.
        if (kind !== 'setting' || ms > 1) probe.work.push({ kind, label: label?.(args) ?? name, at, ms, ...seen })
        if (probe.work.length > 20000) probe.work.splice(0, 10000)
      }
    }
  }
  wrap(net, 'switchRoom', 'switch')
  wrap(window.mira.params, 'set', 'setting', args => String(args[0]))
  wrap(window.mira.game, 'drawPresentedWorld', 'draw')
  const backend = window.mira.game.renderer?.backend, make = backend?.createNodeBuilder
  if (typeof make === 'function') {
    reached.push('createNodeBuilder')
    backend.createNodeBuilder = function (...args) {
      const builder = make.apply(this, args), build = builder?.build
      if (typeof build === 'function') {
        builder.build = function (...rest) {
          const at = probe.now()
          try { return build.apply(this, rest) } finally { probe.work.push({ kind: 'graph', label: this.material?.name || this.material?.type || 'compute', at, ms: probe.now() - at }) }
        }
      }
      return builder
    }
  }
  return reached
}

/** Runs in the page: everything the probe knows of the time between two moments of its clock. */
export function between({ from, to }) {
  const probe = window.__archProbe, inside = r => r.at >= from && r.at < to
  const overlap = list => list.map(g => ({ at: Math.max(g.at, from) - from, ms: Math.min(g.at + g.ms, to) - Math.max(g.at, from) })).filter(g => g.ms > 0)
  return {
    pipelines: probe.pipelines.filter(inside).map(r => ({ ...r, at: r.at - from })),
    modules: probe.modules.filter(inside).map(r => ({ ...r, at: r.at - from })),
    timerGaps: overlap(probe.timerGaps), frameGaps: overlap(probe.frameGaps),
    frames: probe.frames.filter(t => t >= from && t < to).length,
    // The switch begins a moment before the hold's own clock is read.
    work: (probe.work ?? []).filter(w => w.at + w.ms > from && w.at < to).map(w => ({ ...w, at: w.at - from })),
    room: probe.room.filter(inside).map(r => ({ ...r, at: r.at - from })),
    terrain: performance.getEntriesByType('measure').filter(m => m.name.startsWith('mira:terrain ') && m.startTime + m.duration >= from && m.startTime < to)
      .map(m => ({ name: m.name.slice('mira:terrain '.length), at: m.startTime - from, ms: m.duration })),
    // The game's own trace of its long frames (?hitchTrace=1): each system by the name it was added under.
    traced: (window.mira?.game?.readLongFrames?.(0).frames ?? []).filter(f => f.startMs + f.intervalMs > from && f.startMs < to)
      .map(f => ({ at: f.startMs - from, ms: f.intervalMs, loop: f.callbackMs, events: f.events, spans: f.spans.filter(s => s.ms >= 1), browser: f.browserEntries })),
  }
}

/** Runs in the page: the longest frame any part of which lay between two moments, `at` counted from the first of them. Null when none was seen. */
export function longestFrame({ from, to }) {
  const { frames } = window.__archProbe
  let longest = null
  for (let i = 1; i < frames.length; i++) {
    const began = frames[i - 1], ms = frames[i] - began
    if (frames[i] > from && began < to && ms > (longest?.ms ?? 0)) longest = { ms, at: began - from }
  }
  return longest
}

/** Runs in the page: what the crossing asked for before anybody sees it (`WorldArch.aheadOfSight`), or null when it asked for nothing. */
export function askedAhead() {
  const ahead = window.mira.worldArch?.aheadOfSight
  return ahead ? { draws: ahead.ask.draws, longest: ahead.ask.longest, ...ahead.shaders } : null
}

/** Whether the picture kept moving while the vehicle was held and after: every frame counts here, not only the long ones the parts list. */
export function describeHold({ hold, held, after, afterMs, ahead }) {
  const told = frame => (frame ? `${Math.round(frame.ms)} ms, ${(frame.at / 1000).toFixed(1)} s in` : 'none seen')
  const lines = [`HOLD of ${(hold.released / 1000).toFixed(1)} s, longest frame ${told(held)}; in the ${(afterMs / 1000).toFixed(0)} s after it ${told(after)}`]
  if (!ahead) return [...lines, 'HOLD asked for nothing ahead of its being seen']
  const late = (ahead.readyAt - hold.startedAt - hold.released) / 1000
  const last = !ahead.asked ? '' : ahead.waiting ? `, ${ahead.waiting} of them still being built` : `, the last there ${Math.abs(late).toFixed(1)} s ${late > 0 ? 'after' : 'before'} the release`
  return [...lines, `HOLD asked in ${ahead.draws} draws, for at most ${Math.round(ahead.longest)} ms of one, for what nobody sees yet: ${ahead.asked} shaders nobody waited for${last}`]
}

/** A short name for a key: FNV-1a over all of it. */
export function hashOf(text) {
  let h = 0x811c9dc5
  for (let i = 0; i < text.length; i++) { h ^= text.charCodeAt(i); h = Math.imul(h, 0x01000193) }
  return (h >>> 0).toString(16).padStart(8, '0')
}

/** The settings two keys do not share, as `name a -> b`. A key is the seed, the settings and whatever else that ground was made with. */
export function keyDifference(a, b) {
  const split = key => {
    const from = key.indexOf(':') + 1, to = key.lastIndexOf('}') + 1
    return { seed: key.slice(0, from - 1), ...JSON.parse(key.slice(from, to)), 'made by hand': key.slice(to + 1) || 'nothing' }
  }
  const x = split(a), y = split(b)
  const differ = [...new Set([...Object.keys(x), ...Object.keys(y)])].filter(k => x[k] !== y[k]).map(k => `${k} ${x[k]} -> ${y[k]}`)
  return differ.length ? differ : ['only the order of the settings']
}

/**
 * Whether the rebuild of a crossing took the heights paid for on the approach. It did only if the
 * very key it built from had been stored before the crossing began.
 */
export function heightsVerdict(keys, crossedAt, seed) {
  const mine = keys.filter(k => k.key.startsWith(`${seed | 0}:`))
  const built = mine.find(k => k.at >= crossedAt && (k.what === 'taken' || k.what === 'asked'))?.key ?? null
  const paid = mine.filter(k => k.what === 'asked' && k.at < crossedAt).at(-1)?.key ?? null
  const storedAt = built ? mine.find(k => k.what === 'stored' && k.key === built)?.at ?? null : null
  return {
    paid: paid && hashOf(paid), built: built && hashOf(built), used: built === null ? null : storedAt !== null && storedAt < crossedAt,
    storedBefore: storedAt === null ? null : crossedAt - storedAt, differ: paid && built && paid !== built ? keyDifference(paid, built) : [],
  }
}

const ms = v => `${Math.round(v)} ms`
const sum = list => list.reduce((a, b) => a + b, 0)
/** `renderPipeline_Rock_812` is one of many of `Rock`. */
const family = label => label.replace(/^renderPipeline_/, '').replace(/^computePipeline_/, '').replace(/[_\s]?\d+$/, '') || '(no name)'

/** The parts of a stretch of time as lines to print, each beginning with `name`. */
export function describeParts(name, parts, length) {
  const lines = []
  const longest = list => list.reduce((a, b) => (b.ms > a.ms ? b : a), { ms: 0, at: 0 })
  const page = longest(parts.timerGaps), frame = longest(parts.frameGaps)
  lines.push(`${name} page: blocked ${ms(sum(parts.timerGaps.map(g => g.ms)))} of ${ms(length)}, longest ${ms(page.ms)} from ${ms(page.at)}`)
  lines.push(`${name} frames: ${parts.frames} drawn, longest gap ${ms(frame.ms)} from ${ms(frame.at)}${frame.ms > 250 && frame.ms > page.ms * 1.5 ? ' WHILE THE PAGE WAS FREE: it waited for the graphics process' : ''}`)
  const sync = parts.pipelines.filter(p => p.kind.startsWith('sync')), async = parts.pipelines.filter(p => p.kind.startsWith('async'))
  const last = async.reduce((a, p) => Math.max(a, p.wait === null ? Infinity : p.at + p.wait), 0)
  lines.push(`${name} pipelines: ${async.length} beside the frame${async.length ? `, longest ${ms(Math.max(...async.map(p => p.wait ?? 0)))}, the last ready ${last === Infinity ? 'after the end' : `at ${ms(last)}`}` : ''}; ${sync.length} in the frame (${ms(sum(sync.map(p => p.call)))} in the call); ${parts.modules.length} shader modules (${ms(sum(parts.modules.map(p => p.call)))})`)
  if (async.length) {
    const told = p => `${family(p.label)} asked at ${ms(p.at)}, ready at ${p.wait === null ? 'no time seen' : ms(p.at + p.wait)}`
    lines.push(`${name} pipelines, the last to be ready: ${[...async].sort((a, b) => (b.wait === null ? Infinity : b.at + b.wait) - (a.wait === null ? Infinity : a.at + a.wait)).slice(0, 5).map(told).join('; ')}`)
  }
  const slowest = (kind, n) => (parts.work ?? []).filter(w => w.kind === kind).sort((a, b) => b.ms - a.ms).slice(0, n)
  const switched = slowest('switch', 1)[0], settings = slowest('setting', 8), draws = slowest('draw', 4)
  if (switched) lines.push(`${name} room switch: ${ms(switched.ms)} in the page${settings.length ? `; slowest settings: ${settings.map(w => `${w.label} ${ms(w.ms)}`).join(', ')}` : ''}`)
  if (draws.length) lines.push(`${name} draws, in the page: ${draws.map(w => `${ms(w.ms)} at ${ms(w.at)}`).join(', ')}`)
  const graphs = slowest('graph', Infinity)
  if (graphs.length) lines.push(`${name} shader graphs made in the page: ${graphs.length}, ${ms(sum(graphs.map(w => w.ms)))} in all: ${graphs.slice(0, 8).map(w => `${w.label} ${ms(w.ms)} at ${ms(w.at)}`).join(', ')}`)
  const seen = (parts.work ?? []).filter(w => w.kind === 'draw' && w.of > 0), before = seen.filter(w => w.waiting), after = seen.filter(w => !w.waiting)
  const said = list => `${list.length} draws with ${Math.min(...list.map(w => w.on))} to ${Math.max(...list.map(w => w.on))} of ${Math.max(...list.map(w => w.of))} things in the scene on, at most ${Math.max(...list.map(w => w.calls))} draw calls`
  if (before.length) {
    // Behind the far view only it, the sky, the vehicle, the ring and what holds a light are drawn: some 12 of 118 things. Half of
    // them on: nothing was hidden. (Not held against the draws after it: a vehicle let go sees only the picture there too.)
    const most = Math.max(...before.map(w => w.on)), full = Math.max(...before.map(w => w.of))
    lines.push(`${name} drawn before the new ground: ${said(before)}${most >= full * 0.5 ? '. THE OLD WORLD WAS NOT HIDDEN' : ''}`)
  }
  if (before.length && after.length) lines.push(`${name} drawn after it: ${said(after)}`)
  const kinds = new Map()
  for (const p of parts.pipelines) { const key = `${family(p.label)}${p.kind.startsWith('sync') ? ' (in the frame)' : ''}`; kinds.set(key, (kinds.get(key) ?? 0) + 1) }
  if (kinds.size) lines.push(`${name} pipelines by name: ${[...kinds].sort((a, b) => b[1] - a[1]).slice(0, 24).map(([k, n]) => `${k} ${n}`).join(', ')}`)
  if (parts.terrain.length) {
    // The scenery is some twenty stages, most of them nothing on most worlds: those are counted, not named.
    const long = parts.terrain.filter(t => t.ms >= 2), short = parts.terrain.filter(t => t.ms < 2)
    lines.push(`${name} ground (${parts.terrain.filter(t => t.name === 'collider').length} rebuilt): ${long.map(t => `${t.name} ${ms(t.ms)} at ${ms(Math.max(0, t.at))}`).join(', ')}${short.length ? `; ${short.length} more under 2 ms each, ${ms(sum(short.map(t => t.ms)))} in all` : ''}`)
  }
  for (const f of (parts.traced ?? []).filter(f => f.ms > 50).slice(0, 12)) {
    // Spans lie inside one another: all updates and the systems in them, a draw and what was made in it.
    const spans = [...f.spans].sort((a, b) => b.ms - a.ms).slice(0, 12).filter(s => s.ms >= 4)
    // What the browser itself saw run in it, for what lies outside the loop.
    const scripts = f.browser.flatMap(e => e.scripts).filter(s => s.durationMs >= 20).sort((a, b) => b.durationMs - a.durationMs).slice(0, 4)
    lines.push(`${name} frame ${ms(f.ms)} from ${ms(f.at)}, ${ms(f.loop)} of it in the game's loop: ${spans.map(s => `${s.name.replace(/^System: /, '')} ${ms(s.ms)}${s.calls > 1 ? ` in ${s.calls}` : ''}`).join(', ') || 'nothing named'}${scripts.length ? `; the browser's own list: ${scripts.map(s => `${s.name} ${ms(s.durationMs)}`).join(', ')}` : ''}`)
  }
  const joined = parts.room.find(r => r.connected)
  lines.push(`${name} room: ${joined ? `welcomed at ${ms(joined.at)}` : 'no welcome seen'}`)
  return lines
}
