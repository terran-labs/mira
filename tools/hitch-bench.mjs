// Run against a built checkout with the matching room sources. See --help.
import { createHash } from 'node:crypto'
import { parseArgs } from 'node:util'
import { cpus, freemem, loadavg, platform, release, totalmem } from 'node:os'
import { readFile, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium } from 'playwright-core'
import { wrapDistance } from '../shared/wrap.ts'
import { serveStable } from './serve-stable.mjs'

const help = `tools/heavy.sh node tools/hitch-bench.mjs [--dir BUILT_CHECKOUT] [--backend webgpu|webgl|both]
  [--channel production|beta] [--seconds 60..90] [--gfx 0..5] [--dpr FACTOR] [--seed 1..999999] [--auto] [--drawn-effects] [--out REPORT.json] [--compare BEFORE.json] [--fail-on-periodic]
Default: production channel, both renderers, 75 seconds each, fixed Cinematic (4), Alpine seed 4,
1440x900 CSS pixels at DPR 1 (use --dpr 2 for Retina), real Chrome, held W, moving sun and live host bots. Use --auto to release
the governor after entry. WebGL starts at level 2 or below. For higher levels the rig
selects the requested preset in the lobby, then enters through normal covered preparation.
Measured drives trace backend.createRenderPipeline calls, retaining the first 512 identities
and counting every request. Durations are synchronous CPU time. Startup calls are excluded.
ordinaryDrops joins uncovered Auto level drops to the preceding and following five frames.
--drawn-effects separately samples completed gameplay draws before quality decisions.
It reports post changes and nearby requests as correlations. Use the same flag on both arms.
A complete Auto drive may have no drops. Check the actual source and destination levels.
A drive can qualify after a stock warm-up timeout. Reports retain the entry warnings. With --out the terminal prints a summary and the file holds
the full evidence. Without --out JSON goes to stdout and the summary goes to stderr.
Frame statistics use full durations of real foreground intervals overlapping the drive.
Coverage counts only the union inside the drive window. Edge records identify the
portion before, inside and after it. Consecutive game frames over 200 ms form one stall episode. A repeat is a pair of
successive episode starts 10 to 30 seconds apart, inclusive. The finding describes timing.
Cause attribution stays in the frame evidence. --fail-on-periodic exits 2 after collecting
all complete runs if any contains a repeat. An incomplete run or tool error exits 1.
Compare identical arguments on two built checkouts, adding --compare before.json to print after minus before.`

export function options(args) {
  const strings = ['dir', 'backend', 'channel', 'seconds', 'gfx', 'dpr', 'seed', 'out', 'compare']
  const { values } = parseArgs({ args, options: {
    ...Object.fromEntries(strings.map(name => [name, { type: 'string' }])),
    auto: { type: 'boolean' }, 'drawn-effects': { type: 'boolean' }, 'fail-on-periodic': { type: 'boolean' }, help: { type: 'boolean' },
  } })
  const number = (key, fallback, min, max) => {
    const value = Number(values[key] ?? fallback)
    if (values[key]?.trim() === '' || !Number.isInteger(value) || value < min || value > max) throw Error(`--${key} requires an integer from ${min} to ${max}`)
    return value
  }
  const dpr = Number(values.dpr ?? 1)
  if (!Number.isFinite(dpr) || dpr <= 0) throw Error('--dpr requires a positive finite number')
  const channel = values.channel ?? 'production'
  if (!['production', 'beta'].includes(channel)) throw Error('Expected --channel production or beta')
  const backend = values.backend ?? 'both'
  if (!['webgpu', 'webgl', 'both'].includes(backend)) throw Error('Expected --backend webgpu, webgl or both')
  return { dir: resolve(values.dir ?? '.'), channel, dpr, drawnEffects: !!values['drawn-effects'], backends: backend === 'both' ? ['webgpu', 'webgl'] : [backend],
    seconds: number('seconds', 75, 60, 90), gfx: number('gfx', 4, 0, 5), seed: number('seed', 4, 1, 999999),
    auto: values.auto ?? false, failOnPeriodic: values['fail-on-periodic'] ?? false, out: values.out, compare: values.compare, help: values.help }
}

export async function identifyBuild(dir) {
  const dist = join(dir, 'dist')
  const index = await readFile(join(dist, 'index.html'))
  const indexSha256 = createHash('sha256').update(index).digest('hex')
  try {
    return { indexSha256, release: JSON.parse(await readFile(join(dist, 'build.json'), 'utf8')) }
  } catch (error) {
    if (error.code !== 'ENOENT') throw error
    return { indexSha256, release: null }
  }
}

function rankFrameEvidence(rows) {
  const synchronous = [], events = [], observations = []
  let previous
  for (const row of rows) {
    const relation = row === rows.at(-1) ? 'same' : 'preceding'
    const context = { frame: row.frame, relation }
    for (const span of row.spans ?? []) synchronous.push({ ...context, ...span })
    for (const name of row.events ?? []) events.push({ ...context, name })
    if (Number.isFinite(row.gpuQueueMs)) observations.push({ ...context, name: 'GPU queue completion latency', ms: row.gpuQueueMs })
    if (row.pipelinesFresh > 0) observations.push({ ...context, name: 'Fresh pipelines', count: row.pipelinesFresh })
    if (previous) {
      for (const [key, name] of [['postKey', 'Post graph changed'], ['pixelRatio', 'Pixel ratio changed'], ['captures', 'Capture counter changed'], ['heapBytes', 'Observed heap decrease']]) {
        if (previous[key] == null || row[key] == null || row[key] === previous[key]) continue
        if (key === 'heapBytes' && row[key] >= previous[key]) continue
        observations.push({ ...context, name, before: previous[key], after: row[key] })
      }
    }
    previous = row
  }
  return { synchronous: synchronous.sort((a, b) => b.ms - a.ms), events, observations }
}

function periodicStalls(intervals) {
  const episodes = [], matchingGaps = []
  let active, longestRun = 0, run = 0
  for (const { frame, startMs, intervalMs } of intervals) {
    if (intervalMs <= 200) { active = undefined; continue }
    if (active && frame === active.lastFrame + 1) {
      active.lastFrame = frame
      active.peakMs = Math.max(active.peakMs, intervalMs)
      continue
    }
    const previous = episodes.at(-1)
    active = { firstFrame: frame, lastFrame: frame, startMs, peakMs: intervalMs }
    episodes.push(active)
    const gapMs = previous && startMs - previous.startMs
    if (gapMs >= 10000 && gapMs <= 30000) {
      matchingGaps.push({ fromFrame: previous.firstFrame, toFrame: frame, gapMs })
      run++
    } else {
      run = 1
    }
    longestRun = Math.max(longestRun, run)
  }
  return { detected: matchingGaps.length > 0, episodes, matchingGaps, longestRunEpisodes: longestRun }
}

export function runExitCode(runs, failOnPeriodic) {
  if (!runs.length || runs.some(run => !run.complete)) return 1
  return failOnPeriodic && runs.some(run => run.periodicStalls.detected) ? 2 : 0
}

// The recorder emits a frame only at the next game callback. Its durations are float32,
// while its start times are doubles. Preserve full durations for statistics and evidence.
export function driveWindow(rows, details, startMs, endMs) {
  const intervals = [], edges = [], gaps = []
  let coveredMs = 0, frontier = startMs, rounding = 0
  for (const row of rows) {
    const end = row.startMs + row.intervalMs
    const left = Math.max(startMs, row.startMs), right = Math.min(endMs, end)
    if (right <= left) continue
    if (left > frontier + rounding) gaps.push({ startMs: frontier, endMs: left })
    coveredMs += Math.max(0, right - Math.max(left, frontier))
    if (right > frontier) {
      frontier = right
      rounding = row.intervalMs * 2 ** -23 + Number.EPSILON * Math.abs(end)
    }
    const beforeMs = left - row.startMs, afterMs = end - right
    if (beforeMs || afterMs) {
      const edge = { frame: row.frame, beforeMs, insideMs: right - left, afterMs }
      edges.push(edge)
      intervals.push({ ...row, edge })
    } else intervals.push(row)
  }
  if (frontier + rounding < endMs) gaps.push({ startMs: frontier, endMs })
  const frames = new Map(intervals.map(row => [row.frame, row]))
  const longFrames = details.filter(row => frames.has(row.frame) && row.focus === 'foreground' && row.view === 'playing')
    .map(row => frames.get(row.frame).edge ? { ...row, edge: frames.get(row.frame).edge } : row)
  return { intervals, longFrames, coverage: { startMs, endMs, coveredMs, uncoveredMs: endMs - startMs - coveredMs, edges, gaps } }
}

export function summarize(intervals, longFrames) {
  const durations = intervals.map(f => f.intervalMs).sort((a, b) => a - b)
  const quantile = q => durations[Math.ceil(q * durations.length) - 1] ?? null
  const details = new Map(longFrames.map(f => [f.frame, f]))
  const hitches = intervals.filter(f => f.intervalMs > 100).map(f => {
    const detail = details.get(f.frame)
    if (!detail) return { ...f, cause: 'unknown', missingDetail: true }
    const rankedInclusiveSpans = [...detail.spans].sort((a, b) => b.ms - a.ms)
    return { ...detail, rankedInclusiveSpans, evidence: rankFrameEvidence([...(detail.breadcrumbs ?? []), detail]), cause: 'unknown' }
  }).sort((a, b) => b.intervalMs - a.intervalMs)
  // A breadcrumb one frame earlier can coincide with a later wait. It cannot
  // assign that wait to the GPU, the capture, GC or a particular JS subsystem.
  const correlations = new Map()
  for (const hitch of hitches) {
    const signals = new Set()
    for (const [when, rows] of [['same frame', [hitch]], ['preceding frames', hitch.breadcrumbs ?? []]]) {
      for (const row of rows) {
        for (const event of row.events ?? []) signals.add(when + ': ' + event)
        if (row.spans?.some(s => s.name === 'sky.pmrem')) signals.add(when + ': sky.pmrem')
      }
    }
    for (const entry of hitch.browserEntries ?? []) signals.add('overlapping ' + entry.type)
    for (const name of signals) correlations.set(name, (correlations.get(name) ?? 0) + 1)
  }
  const browserEntries = new Map(), queue = new Map()
  for (const row of longFrames) {
    for (const entry of row.browserEntries ?? []) browserEntries.set([entry.type, entry.startMs, entry.durationMs].join('/'), entry)
    for (const f of [row, ...(row.breadcrumbs ?? [])]) {
      if (Number.isFinite(f.gpuQueueMs)) queue.set(f.gpuQueueFrame ?? f.frame, f.gpuQueueMs)
    }
  }
  const rank = new Map()
  for (const hitch of hitches) {
    for (const span of hitch.rankedInclusiveSpans ?? []) {
      const row = rank.get(span.name) ?? { name: span.name, hitches: 0, inclusiveMs: 0 }
      row.hitches++
      row.inclusiveMs += span.ms
      rank.set(span.name, row)
    }
  }
  return { periodicStalls: periodicStalls(intervals), frames: durations.length, browserEntriesOnLongFrames: [...browserEntries.values()],
    gpuQueueSamplesOnLongFramesAndBreadcrumbs: [...queue].map(([frame, latencyMs]) => ({ frame, latencyMs })), percentilesMs: { p50: quantile(.5), p95: quantile(.95), p99: quantile(.99), max: quantile(1) },
    countsOverMs: Object.fromEntries([1000 / 30, 50, 100, 150, 200, 250, 500].map(t => [t, durations.filter(ms => ms > t).length])),
    rankedCorrelations: [...correlations].sort((a, b) => b[1] - a[1]),
    rankedInclusiveSpans: [...rank.values()].sort((a, b) => b.inclusiveMs - a.inclusiveMs), hitches }
}

const host = () => ({ loadAverage: loadavg(), freeMemoryBytes: freemem() })
const viewport = { width: 1440, height: 900 }

// Installed once, after entry. The stock backend still owns compilation and shader timing.
export function installPipelineTrace({ game = window.mira.game, limit = 512, drawnEffects = false } = {}) {
  const backend = game.renderer.backend
  const original = backend.createRenderPipeline
  if (typeof original !== 'function') throw Error('Renderer lacks createRenderPipeline')
  const trace = { active: false, total: 0, omitted: 0, entries: [] }
  if (drawnEffects) {
    const quality = game.quality, frame = quality?.frame
    const draws = trace.draws = { changes: [], omitted: 0, last: null }
    const params = globalThis.window?.mira?.params
    let count = game.draws, current = null, boundary = true
    // A decision can be emitted synchronously inside frame(). Never borrow an older draw.
    trace.decision = detail => {
      boundary = true
      return { beforeDraw: current, kind: detail.kind ?? quality.governor.settings?.kind ?? null }
    }
    if (typeof frame === 'function' && Number.isSafeInteger(count)) quality.frame = function (metrics, playing) {
      const fresh = game.draws > count && metrics?.draws === game.draws
      count = game.draws
      if (!trace.active || !fresh || playing !== true) return frame.apply(this, arguments)
      const g = quality.governor, last = draws.last
      current = { frame: game.frames, draw: count, level: g.level, rung: g.rung, kind: g.settings?.kind ?? null,
        scale: params?.get('post.taauScale')?.value ?? null, terrain: params?.get('terrain.lodRadius')?.value ?? null,
        pixelRatio: game.renderer.getPixelRatio?.() ?? null, post: g.settings?.post ?? null,
        requestedTier: quality.postTier ?? null, budget: quality.postBudget ?? null, tier: game.drawnPostTier ?? null,
        graph: game.postChain?.activeGraphKey ?? null }
      if (boundary || last.draw + 1 !== count || current.budget !== last.budget || current.post !== last.post ||
          current.tier !== last.tier || current.graph !== last.graph) {
        if (draws.changes.length < 512) draws.changes.push(current)
        else draws.omitted++
      }
      draws.last = current
      boundary = false
      try { return frame.apply(this, arguments) } finally { current = null }
    }
  }
  const identity = value => value ? { id: value.id ?? null, type: value.type ?? null, name: value.name || null } : null
  backend.createRenderPipeline = function (ro, ...args) {
    if (!trace.active) return original.call(this, ro, ...args)
    const sequence = ++trace.total
    const frame = game.frames
    const startMs = performance.now()
    let returned = false
    try {
      const result = original.call(this, ro, ...args)
      returned = true
      return result
    } finally {
      const syncMs = performance.now() - startMs
      if (sequence > limit) {
        trace.omitted++
      } else {
        const object = ro?.object, material = ro?.material, context = ro?.context, target = context?.renderTarget
        const parents = []
        for (let p = object?.parent; p && parents.length < 12; p = p.parent) parents.push(identity(p))
        trace.entries.push({ sequence, frame, startMs, syncMs, returned, object: identity(object), parents: parents.reverse(),
          material: identity(material), sourceMaterial: identity(ro?._sourceMaterial), side: material?.side ?? null,
          pipelineKey: ro?.pipeline?.cacheKey ?? null, geometry: identity(ro?.geometry), scene: identity(ro?.scene), camera: identity(ro?.camera),
          pass: { shadow: material?.isShadowPassMaterial === true, quad: object?.isQuadMesh ? object.name || null : null, contextId: context?.id ?? null,
            destination: context ? (target ? 'render target' : 'default framebuffer') : null,
            target: identity(target), textures: context?.textures?.slice(0, 8).map(identity) ?? [],
            samples: context?.sampleCount ?? null, cubeFace: context?.activeCubeFace ?? null, mipLevel: context?.activeMipmapLevel ?? null },
          vertex: identity(ro?.pipeline?.vertexProgram), fragment: identity(ro?.pipeline?.fragmentProgram) })
      }
    }
  }
  return trace
}

// Quality is judged after drawing. The new layout may first appear on the
// next draw, and a later GPU wait need not coincide with its pipeline requests.
// Join by game frame after the drive, including intervals below the hitch threshold.
function requestWindow(frame, intervals, requests) {
  const nearby = intervals.filter(row => Math.abs(row.frame - frame) <= 5)
  const frames = nearby.map(row => {
    const calls = requests.entries.filter(call => call.frame === row.frame)
    return { offset: row.frame - frame, frame: row.frame, intervalMs: row.intervalMs,
      sequences: calls.map(call => call.sequence), syncMs: calls.reduce((sum, call) => sum + call.syncMs, 0) }
  })
  // An omitted identity or clipped boundary prevents a claim of zero requests.
  return { completeWindow: requests.omitted === 0 && frames.length === 11 &&
    nearby.every((row, i) => row.frame === frame + i - 5 && !row.edge), frames }
}

export function ordinaryDrops(transitions, intervals, requests) {
  return transitions.filter(t => t.reason === 'level-drop' && t.auto && t.pinned === false &&
    t.by === 'governor' && t.covered === false && t.from === t.level + 1 && t.playing)
    .map(t => ({ ...t, ...requestWindow(t.frame, intervals, requests) }))
}

// A level or scale can switch graphs on the next draw. The post gate sheds
// at zero budget and restores on the first positive step. Never search the
// rest of the drive for an unrelated graph change. The next decision's own
// draw can still finish this one because the draw precedes the decision.
export function drawnDecisions(transitions, draws, intervals, requests) {
  return transitions.map((t, index) => {
    const before = t.beforeDraw, next = transitions[index + 1]
    const result = { index, frame: t.frame, first: null }
    if (!before || before.frame !== t.frame || before.level !== t.from || before.rung !== t.fromRung ||
        !t.playing || !draws?.last) return { ...result, status: 'missing' }
    if (next?.frame === t.frame) return { ...result, status: 'superseded' }
    let previous = before
    for (const row of draws.changes) {
      if (row.frame <= t.frame) continue
      if (next && (row.frame > next.frame || (row.frame === next.frame && next.beforeDraw?.draw !== row.draw))) break
      if (row.post == null || t.post == null) return { ...result, status: 'missing' }
      if (row.level !== t.level || row.rung !== t.rung || row.post !== t.post) return { ...result, status: 'superseded' }
      if (row.draw !== previous.draw + 1) return { ...result, status: 'missing' }
      result.first ??= row
      const shedding = before.post === 1 && t.post === 0 && row.budget != null && previous.budget != null && row.budget < previous.budget
      const changed = ['tier', 'graph'].filter(k => previous[k] != null && row[k] != null && previous[k] !== row[k])
      if (changed.length && (previous === before || (shedding && row.budget === 0))) {
        return { ...result, status: 'changed', changed, previous, drawn: row, delayFrames: row.frame - t.frame,
          delayDraws: row.draw - before.draw, ...requestWindow(row.frame, intervals, requests) }
      }
      if (!shedding || row.budget === 0) {
        const missing = [previous, row].some(d => d.tier == null || d.graph == null || d.budget == null)
        return { ...result, status: missing ? 'missing' : 'unchanged' }
      }
      previous = row
    }
    return { ...result, status: draws.omitted || !next ? 'truncated' : 'superseded' }
  })
}

// Read actual actor and lighting state. Polling once a second avoids per-frame probe callbacks.
function poll({ intervalCursor, longCursor, init, trace, endAtMs }) {
  const { game, player, bots, shell, params } = window.mira
  const g = game.quality.governor
  if (init) {
    window.hitchRungs = []
    const shadow = () => params.get('gfx.shadowQuality')?.value
    const previous = () => ({ from: g.level, fromRung: g.rung, fromRungs: g.ladder.length, fromShadow: shadow() })
    let key = g.key, before = previous()
    window.addEventListener('mira:quality', ({ detail }) => {
      if (key === g.key) return
      key = g.key
      const change = game.quality.levelChanges?.at(-1)
      const matched = before.from !== g.level && change?.from === before.from && change.to === g.level
      window.hitchRungs.push({ ...before, shadow: shadow(),
        by: matched ? change.by : null, covered: matched ? change.covered : null,
        auto: g.auto, pinned: g.levelPinned, playing: shell.playing && !shell.transitioning,
        atMs: performance.now(), frame: game.frames, level: g.level, rung: g.rung,
        ratio: detail.pixelRatio, post: detail.post, reason: detail.reason,
        ...(trace.decision && { ...trace.decision(detail), requestedTier: game.quality.postTier ?? detail.postTier ?? null,
          scale: detail.taauScale ?? null, terrain: detail.terrainRadius ?? null }) })
      before = previous()
    })
  }
  const intervals = game.readHitchIntervals(intervalCursor)
  const long = game.readLongFrames(longCursor)
  const environment = game.systems.find(s => s.sunDirection?.isVector3 && Number.isFinite(s.hour))
  const sun = environment?.sunDirection
  const canvas = game.canvas
  const display = { dpr: window.devicePixelRatio, cssWidth: canvas.clientWidth, cssHeight: canvas.clientHeight,
    width: canvas.width, height: canvas.height, rendererRatio: game.renderer.getPixelRatio(), governorRatio: g.settings.pixelRatio,
    backingScaleX: canvas.width / canvas.clientWidth, backingScaleY: canvas.height / canvas.clientHeight }
  const xyz = p => [p.x, p.y, p.z]
  const snap = game.quality.getPerformanceSnapshot()
  const state = { atMs: performance.now(), frame: game.frames, backend: game.backend, level: g.level, rung: g.rung,
    display, roomSeconds: window.miraNet.roomNow(), localSolarHour: environment?.hour,
    anchorHour: params.get('sun.timeOfDay').value, anchorSeconds: params.get('sun.dayEpoch').value,
    cameraX: game.camera.position.x, cameraZ: game.camera.position.z, solarTurnsPerTile: params.get('sun.spatialScale').value,
    auto: g.auto, foreground: !document.hidden && document.hasFocus(), playing: shell.playing && !shell.transitioning,
    wrapSize: window.mira.terrain.wrapSize, seed: params.get('world.seed').value, player: xyz(player.body.translation()), sun: sun && xyz(sun),
    dayLength: params.get('sun.dayLength').value, bots: bots.vehicles.map(v => ({ id: v.object.id, position: xyz(v.body.translation()) })),
    brains: bots.brainList.length, heapBytes: performance.memory?.usedJSHeapSize ?? null,
    environment: snap.environment, pipelines: snap.pipelines, pmrem: game.scene.userData.skyEnvironment ?? null,
    resourceCount: performance.getEntriesByType('resource').length }
  if (init) trace.active = true
  else if (state.atMs >= endAtMs) trace.active = false
  const requests = { total: trace.total, omitted: trace.omitted, entries: trace.entries.splice(0) }
  return { requests, keyDown: init ? window.hitchKeyDown : undefined, intervals: init ? { cursor: intervals.cursor } : intervals, long: init ? { cursor: long.cursor } : long,
    state, transitions: window.hitchRungs.splice(0), draws: !trace.active ? trace.draws : undefined }
}

const distance = (a, b, size) => size ? wrapDistance(a[0], a[2], b[0], b[2], size) : Math.hypot(a[0] - b[0], a[2] - b[2])
export function sunArcDegrees(a, b) {
  // The chord on the unit sphere remains accurate for small per-poll angles.
  const la = Math.hypot(...a), lb = Math.hypot(...b)
  if (!(la > 0 && lb > 0 && Number.isFinite(la) && Number.isFinite(lb))) return NaN
  const chord = Math.hypot(...b.map((v, j) => v / lb - a[j] / la))
  return 2 * Math.asin(Math.min(1, chord / 2)) * 180 / Math.PI
}

export function validDisplay(d, dpr, settled = true) {
  if (!d || !Number.isFinite(dpr) || !(d.dpr > 0)) return false
  return Math.abs(d.dpr - dpr) < 0.000001 && d.cssWidth === viewport.width && d.cssHeight === viewport.height &&
    d.rendererRatio > 0 && d.width > 0 && d.height > 0 &&
    (!settled || Math.abs(d.rendererRatio - d.governorRatio) < 0.0001) &&
    Math.abs(d.width - d.cssWidth * d.rendererRatio) < 1 && Math.abs(d.height - d.cssHeight * d.rendererRatio) < 1
}

export function travel(states) {
  let driveMeters = 0, sunDegrees = 0, botMeters = 0
  for (let i = 1; i < states.length; i++) {
    const a = states[i - 1], b = states[i]
    driveMeters += distance(a.player, b.player, b.wrapSize)
    if (a.sun && b.sun) sunDegrees += sunArcDegrees(a.sun, b.sun)
    for (const bot of a.bots) {
      const next = b.bots.find(v => v.id === bot.id)
      if (next) botMeters += distance(bot.position, next.position, b.wrapSize)
    }
  }
  const first = states[0], last = states.at(-1)
  const roomElapsedSeconds = last.roomSeconds - first.roomSeconds
  const fixedClock = states.every(s => s.dayLength === first.dayLength && s.anchorSeconds === first.anchorSeconds && s.anchorHour === first.anchorHour)
  const clockRotationDegrees = fixedClock && first.dayLength > 0 ? roomElapsedSeconds * 360 / first.dayLength : null
  return { driveMeters, sunDegrees, botMeters, roomElapsedSeconds, clockRotationDegrees }
}

export function entryWarmth(entryLevel, incompleteLevel, diagnostics) {
  // The stock startup section lists its recorded issues between these timing rows.
  const lines = (diagnostics ?? '').split('\n')
  const start = lines.findIndex(line => line.startsWith('Covered entry precompile (elapsed)'))
  const end = lines.findIndex((line, i) => i > start && line.startsWith('Covered vehicle draws (synchronous)'))
  const hasSection = start >= 0 && end > start
  const warmReasons = hasSection ? lines.slice(start + 1, end).map(line => line.trim()).filter(Boolean) : []
  if (incompleteLevel != null && !warmReasons.length) warmReasons.push('Game marked entry preparation incomplete at level ' + incompleteLevel)
  if (warmReasons.length) return { warmComplete: false, warmReasons }
  if (entryLevel == null || !hasSection) return { warmComplete: null, warmReasons: ['Stock entry warmth evidence unavailable'] }
  return { warmComplete: true, warmReasons }
}

// Runs in the page. With world preload off, Game skips the covered tick before
// finishLobbyLoad. Only the fully attached, live pre-entry lobby can skip that wait.
export function benchLobby(mode, mira = window.mira) {
  const { game, shell, materialize, params, terrain } = mira ?? {}
  const preload = params?.get?.('gfx.lobbyWorldPreload')?.value
  if (mode === 'describe') return {
    preload, materialize: !!materialize, backend: game?.backend, initialized: game?.renderer?.initialized,
    renderer: !!game?.renderer?.backend, deviceLost: !!game?.renderer?._isDeviceLost, started: game?.started, paused: game?.isPaused,
    entered: shell?.hasEnteredWorld, playing: shell?.playing, transitioning: shell?.transitioning, deferredEntry: !!shell?.deferEntry,
    holdDraws: game?.holdDraws, applyingQuality: game?.applyingQuality, startupWarm: !!game?.startupWarm,
    startupFrames: game?.startupFrames, loading: game?.quality?.isLoading, preEntry: game?.isPreEntry?.(),
    view: game?.view?.(), drawDue: game?.worldDrawDue?.('covered'), terrainReady: terrain?.ready, play: !!document.querySelector('.shell-play'),
  }
  if (!materialize || game?.started !== true || game.isPaused !== false ||
      shell?.hasEnteredWorld !== false || shell.playing !== false || shell.transitioning !== false || shell.deferEntry ||
      game.holdDraws !== false || game.applyingQuality !== false || game.startupWarm) return false
  const { renderer, quality, startupFrames } = game
  const gl = renderer?.backend?.gl
  if (renderer?.initialized !== true || !renderer.backend || renderer._isDeviceLost || typeof quality?.isLoading !== 'boolean') return false
  if (mode === 'webgl') {
    if (game.backend !== 'webgl' || renderer.backend.isWebGLBackend !== true || !renderer.domElement ||
        gl?.canvas !== renderer.domElement || gl.isContextLost?.() !== false ||
        !quality.governor || typeof quality.manualChange !== 'function') return false
  } else if (terrain?.ready === false || !document.querySelector('.shell-play')) return false
  if (preload === true && startupFrames >= 3 && quality.isLoading === false) return 'preloaded'
  if (preload === false && game.isPreEntry?.() === true && game.view?.() === 'covered' &&
      game.worldDrawDue?.('covered') === false && startupFrames === 0) return 'deferred'
  return false
}

export const webglLobby = mira => benchLobby('webgl', mira)

// Snapshot the stock controls without changing the governor, materialization or bot pacer.
function readReadiness() {
  const { game, shell, bots, materialize } = window.mira ?? {}
  const quality = game?.quality, g = quality?.governor
  const veil = document.querySelector('.quality-change-veil')
  const readyBots = bots?.brainList.filter(brain => !brain.remote && bots.vehicles.includes(brain.vehicle) &&
    materialize && !materialize.isMaterializing(brain.vehicle)).length
  return { atMs: performance.now(), frame: game?.frames, backend: game?.backend, playing: shell?.playing,
    startupFrames: game?.startupFrames, startupWarm: Boolean(game?.startupWarm), loading: quality?.isLoading,
    transitioning: shell?.transitioning, host: window.miraNet?.isHost, level: g?.level, auto: g?.auto,
    ceiling: g?.ceiling, pinned: g?.levelPinned, applying: game?.applyingQuality, veil: veil?.textContent ?? null,
    entryProgress: document.querySelector('.entry-warm-progress')?.textContent,
    holdingDraws: game?.holdDraws, entryLevel: game?.entryQualityLevel, incompleteEntryLevel: game?.incompleteEntryLevel,
    manualFallbacks: game?.manualQualityFallbacks, levelChanges: quality?.levelChanges?.slice(-4),
    readyBots, brains: bots?.brainList.length, vehicles: bots?.vehicles.length, requestedBots: bots?.requested,
    pacerFrameSamples: bots && bots.pacer.recentMs.length - bots.pacer.recentHead,
    lastFrameMs: game?.lastFrameMs, lastPacerInput: bots && { ...bots.pacerState },
    recentBotDecisions: bots?.pacer.log.slice(-4), remoteBots: bots?.remote }
}

export function missingReadiness(state, { gfx, auto, playing, bots = false }) {
  const missing = []
  if (state.level !== gfx) missing.push('requested level')
  if (state.auto !== auto) missing.push('governor setting')
  if (auto && state.pinned !== false) missing.push('unpinned level')
  if (state.applying || state.veil !== null) missing.push('graphics preparation')
  if (state.transitioning || state.playing !== playing) missing.push(playing ? 'in play' : 'in lobby')
  if (playing && !state.host) missing.push('room host')
  if (bots && !(state.readyBots > 0 && !state.remoteBots)) missing.push('materialized bot with its own brain')
  return missing
}

async function run(browser, port, backend, config) {
  const page = await browser.newPage({ viewport, deviceScaleFactor: config.dpr })
  const issues = [], errors = [], states = [], transitions = []
  let intervals = [], longFrames = []
  const lost = { intervals: 0, long: 0 }
  const collect = batch => {
    intervals.push(...batch.intervals.frames)
    longFrames.push(...batch.long.frames)
    lost.intervals += batch.intervals.lost
    lost.long += batch.long.lost
  }
  const lobbySelection = backend === 'webgl' && config.gfx > 2
  const report = { backend, issues, errors, states, transitions, hostBefore: host(), preparation: [],
    entryRoute: lobbySelection ? 'select level in lobby' : 'autoplay' }
  let phase = 'navigation'
  async function waitReady(name, requirements, timeoutMs) {
    phase = name
    const step = { phase, timeoutMs }
    report.preparation.push(step)
    const start = performance.now()
    do {
      const state = await page.evaluate(readReadiness)
      step.first ??= state
      step.last = state
      step.missing = missingReadiness(state, requirements)
      step.elapsedMs = Math.round(performance.now() - start)
      if (state.manualFallbacks > report.entry?.manualFallbacks) throw Error('Stock manual graphics preparation fell back')
      if (!step.missing.length) return
      await sleep(500)
    } while (performance.now() - start < timeoutMs)
    throw Error('Still waiting for ' + step.missing.join(', '))
  }
  page.on('pageerror', e => errors.push(e.message))
  report.preparationWarnings = []
  page.on('console', m => {
    if (m.type() === 'error') errors.push(m.text())
    if (m.type() === 'warning' && /prepar|warm-up|bot arrival/i.test(m.text())) report.preparationWarnings.push(m.text())
  })
  // Closing the page also interrupts a stalled evaluate or input dispatch, which otherwise has no deadline.
  // Give each phase its full window even when an earlier one used most of its allowance.
  const setupSeconds = 90 + (lobbySelection ? 120 + 30 : 0) + 180 + 90 + 120 + 120 + (config.auto ? 60 : 0)
  const deadline = setTimeout(() => { issues.push('Page deadline expired'); void page.close().catch(() => {}) }, (setupSeconds + config.seconds + 30) * 1000)
  try {
    const query = new URLSearchParams({ planet: 'alpine', seed: String(config.seed), autoplay: '1', gfx: String(config.gfx),
      vehicle: 'buggy', daydream: '0', hitchTrace: '1', room: 'hitch-bench' })
    if (lobbySelection) query.delete('autoplay')
    if (backend === 'webgl') query.set('webgl', '1')
    const hostname = config.channel === 'beta' ? 'beta.localhost' : '127.0.0.1'
    if (config.channel === 'beta') query.set('beta', '1')
    await page.goto(`http://${hostname}:${port}/?${query}`, { waitUntil: 'domcontentloaded', timeout: 90000 })
    await page.bringToFront()
    if (lobbySelection) {
      phase = 'WebGL lobby startup'
      const lobby = await page.waitForFunction(benchLobby, 'webgl', { timeout: 120000 })
      report.lobbyStartup = await lobby.jsonValue()
      await page.evaluate(gfx => {
        const { game, shell } = window.mira
        if (game.backend !== 'webgl') throw Error('WebGL renderer unavailable')
        if (shell.hasEnteredWorld || shell.transitioning) throw Error('WebGL lobby already entering')
        // Shell.manualChange applies synchronously before Play. Covered entry prepares the preset.
        game.quality.setAuto(false)
        game.quality.setLevel(gfx)
        const g = game.quality.governor
        if (g.auto !== false || g.levelPinned !== true || g.level !== gfx) throw Error('WebGL lobby preset did not apply')
      }, config.gfx)
      await waitReady('lobby quality selection', { gfx: config.gfx, auto: false, playing: false }, 30000)
      await page.evaluate(() => window.mira.shell.play(false, true))
    }
    phase = 'covered entry and host connection'
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.isHost,
      null, { timeout: 180000 })
    const entry = await page.evaluate(() => {
      const { game, shell } = window.mira
      return { firstFrameMs: game.performance.firstFrameMs, elapsedToPlayMs: performance.now(), level: game.quality.governor.level,
        preparedLevel: game.entryQualityLevel, incompleteLevel: game.incompleteEntryLevel,
        precompileMs: window.miraStartup?.entryPrecompileMs, diagnostics: shell.performanceSource?.diagnosticReport?.() }
    })
    const { diagnostics, ...entryTiming } = entry
    report.entry = { ...entryTiming, ...entryWarmth(entry.preparedLevel, entry.incompleteLevel, diagnostics) }
    if (report.entry.warmComplete !== true) report.preparationWarnings.push(...report.entry.warmReasons)
    await page.evaluate(backend => {
      const { game } = window.mira
      if (game.backend !== backend) throw Error(`Requested ${backend}, entry reached ${game.backend}`)
      if (!game.readHitchIntervals) throw Error('This build lacks the all-frame hitch recorder')
      if (game.quality.governor.auto) game.quality.setAuto(false)
    }, backend)
    const entered = await page.evaluate(readReadiness)
    report.entry.manualFallbacks = entered.manualFallbacks
    if (lobbySelection && (report.entry.preparedLevel !== config.gfx || report.entry.level !== config.gfx)) {
      throw Error('WebGL entry did not prepare and enter at the requested level')
    }
    const fixed = { gfx: config.gfx, auto: false, playing: true }
    await waitReady('disable automatic quality', { ...fixed, gfx: entered.level }, 90000)
    await page.evaluate(level => {
      const { quality } = window.mira.game
      if (quality.governor.level !== level) quality.setLevel(level)
    }, config.gfx)
    await waitReady('settle requested graphics level', fixed, 120000)
    await waitReady('wait for a materialized host bot', { ...fixed, bots: true }, 120000)
    // Anchor the ordinary moving planet clock at the same hour after variable entry time.
    await page.evaluate(() => window.mira.params.set('sun.timeOfDay', 16))
    if (config.auto) {
      await page.evaluate(() => window.mira.game.quality.setAuto(true))
      await waitReady('enable automatic quality', { ...fixed, auto: true, bots: true }, 60000)
    }
    phase = 'measured drive'
    const trace = await page.evaluateHandle(installPipelineTrace, { drawnEffects: config.drawnEffects })
    await page.evaluate(() => {
      window.addEventListener('keydown', event => {
        if (event.code === 'KeyW') window.hitchKeyDown = { eventMs: event.timeStamp, handledMs: performance.now(), frame: window.mira.game.frames }
      }, { once: true, capture: true })
    })
    const dispatch = performance.now()
    await page.keyboard.down('KeyW')
    report.keyDownDispatchMs = performance.now() - dispatch
    let batch = await page.evaluate(poll, { trace, intervalCursor: 0, longCursor: 0, init: true })
    states.push(batch.state)
    const start = batch.state.atMs
    if (batch.keyDown) report.input = { ...batch.keyDown, pollStartMs: start, eventToPollMs: start - batch.keyDown.eventMs }
    const requests = report.pipelineRequests = { phase: 'measured drive', limit: 512, ...batch.requests }
    if (batch.state.level !== config.gfx) throw Error('Requested graphics level was not active at drive start')
    do {
      await sleep(Math.min(1000, Math.max(0, start + config.seconds * 1000 - batch.state.atMs)))
      batch = await page.evaluate(poll, { trace, endAtMs: start + config.seconds * 1000, intervalCursor: batch.intervals.cursor, longCursor: batch.long.cursor, init: false })
      requests.total = batch.requests.total
      requests.omitted = batch.requests.omitted
      requests.entries.push(...batch.requests.entries)
      collect(batch)
      states.push(batch.state)
      transitions.push(...batch.transitions)
    } while (batch.state.atMs - start < config.seconds * 1000)
    await page.keyboard.up('KeyW')
    const end = batch.state.atMs, elapsedMs = end - start
    const tail = intervals.at(-1)
    if ((!tail || tail.startMs + tail.intervalMs < end) && batch.state.foreground && batch.state.playing) {
      // W is up and the window is frozen. Wait for one real callback to seal the
      // interval open at the endpoint. Later frames never enter the statistics.
      try {
        const sealed = await page.waitForFunction(({ frame, intervalCursor, longCursor }) => {
          const { game } = window.mira
          if (game.frames <= frame) return false
          return { intervals: game.readHitchIntervals(intervalCursor), long: game.readLongFrames(longCursor) }
        }, { frame: batch.state.frame, intervalCursor: batch.intervals.cursor, longCursor: batch.long.cursor },
        { polling: 50, timeout: 8000 })
        collect(await sealed.jsonValue())
        await sealed.dispose()
      } catch (error) {
        if (error.name !== 'TimeoutError') throw error
        issues.push('Final game interval did not seal within 8 s after the drive')
      }
    }
    const windowed = driveWindow(intervals, longFrames, start, end)
    intervals = windowed.intervals
    longFrames = windowed.longFrames
    report.coverage = windowed.coverage
    if (config.drawnEffects) report.drawnEffects = { ...batch.draws,
      decisions: drawnDecisions(transitions, batch.draws, intervals, requests) }
    const inputFrame = intervals.find(row => row.frame === report.input?.frame)
    if (inputFrame) report.input.eventToNextGameFrameMs = inputFrame.startMs + inputFrame.intervalMs - report.input.eventMs
    const { coveredMs, gaps } = windowed.coverage
    if (gaps.length) issues.push('Recorder has an uncovered portion of the drive window')
    const first = states[0], last = states.at(-1)
    Object.assign(report, { elapsedMs, coveredMs, ...travel(states),
      pmremCaptures: last.pmrem && first.pmrem ? last.pmrem.captures - first.pmrem.captures : null,
      pmremCpuMs: last.pmrem && first.pmrem ? last.pmrem.totalCpuMs - first.pmrem.totalCpuMs : null,
      resourceRequestsDuringDrive: last.resourceCount - first.resourceCount })
    report.display = first.display
    if (states.some((s, i) => !validDisplay(s.display, config.dpr, !config.auto || i === 0))) issues.push('Browser DPR, canvas dimensions or render scale did not match the fixture')
    if (!config.auto && states.some(s => s.display.width !== first.display.width || s.display.height !== first.display.height)) issues.push('Fixed backing dimensions changed during the drive')
    if (!(report.clockRotationDegrees > 0)) issues.push('Could not verify forward motion on a stable planet clock')
    if (!intervals.length || coveredMs < elapsedMs - 2000) issues.push('Foreground intervals cover less than the drive window (2 s edge allowance)')
    if (elapsedMs > config.seconds * 1000 + 2000) issues.push('Drive exceeded the requested window by over 2 s')
    if (lost.intervals || lost.long) issues.push('Frame recorder overran a cursor')
    if (states.some(s => s.backend !== backend || s.seed !== config.seed || s.auto !== config.auto || !s.playing || !s.foreground)) issues.push('Backend, seed, governor, play or focus changed')
    if (!config.auto && (states.some(s => s.level !== config.gfx) || transitions.some(t => t.level !== config.gfx))) issues.push('Fixed graphics level changed during measurement')
    // The stock sky map refreshes at six degrees. Measure two opportunities even
    // when a candidate changes how many captures that motion actually requires.
    if (!(report.sunDegrees >= 12)) issues.push('Sun travelled less than two stock six-degree refresh steps')
    if (!(report.driveMeters > 1 && report.botMeters > 1) || states.some(s => !s.sun || !s.brains)) issues.push('Active drive, sun direction or live bots unverified')
  } catch (error) {
    issues.push(phase + ': ' + error.message)
    report.failedPhase = phase
    // The outer page deadline also bounds this read if the renderer stopped responding.
    report.failureState = await page.evaluate(readReadiness).catch(() => null)
  } finally {
    clearTimeout(deadline)
    await page.close()
  }
  report.ordinaryDrops = ordinaryDrops(transitions, intervals, report.pipelineRequests)
  const stats = summarize(intervals, longFrames)
  for (const hitch of stats.hitches) {
    hitch.pipelineRequestSequences = report.pipelineRequests?.entries.filter(row => row.frame === hitch.frame).map(row => row.sequence) ?? []
  }
  if (stats.hitches.some(h => h.missingDetail || !Array.isArray(h.breadcrumbs))) issues.push('Missing long-frame evidence')
  return { ...report, ...stats, lost, intervals, longFrames, hostAfter: host(), complete: !issues.length && !errors.length }
}

function printSummary(r) {
  const n = v => Number.isFinite(v) ? v.toFixed(1) : 'n/a'
  console.error(`${r.backend} ${r.complete ? 'complete' : 'INCOMPLETE'}, ${n(r.elapsedMs / 1000)} s, ${r.frames} foreground frames, ${n(r.driveMeters)} m driven, sun ${n(r.sunDegrees)}°, bots ${n(r.botMeters)} m`)
  const cadence = r.periodicStalls
  console.error(`Recurring >200 ms stalls: ${cadence.detected ? 'observed' : 'none observed'}, ${cadence.episodes.length} episodes, longest run ${cadence.longestRunEpisodes}, qualifying onset gaps (s): ${cadence.matchingGaps.map(g => (g.gapMs / 1000).toFixed(3)).join(', ') || 'none'}`)
  console.error('Planet clock rotation (degrees)', n(r.clockRotationDegrees), 'room seconds', n(r.roomElapsedSeconds), 'initial display', r.display)
  console.error('Entry timings', r.entry)
  if (r.coverage) console.error('Drive coverage (ms)', r.coverage.coveredMs, 'uncovered', r.coverage.uncoveredMs, 'edge intervals', r.coverage.edges, 'gaps', r.coverage.gaps)
  if (r.pipelineRequests) {
    const requests = r.pipelineRequests
    console.error('Measured render pipeline requests', requests.total, 'identities omitted', requests.omitted)
    const label = v => v ? (v.name || v.type || 'unnamed') + '#' + v.id : 'unavailable'
    for (const p of requests.entries) console.error(`  frame ${p.frame} request ${p.sequence}, ${n(p.syncMs)} ms: ${p.parents.map(label).concat(label(p.object)).join('/')} / ${label(p.material)}, pass ${p.pass.quad ?? p.pass.destination ?? 'unknown'}, context ${p.pass.contextId}, target ${label(p.pass.target)}, attachments ${p.pass.textures.map(label).join(', ') || 'none'}`)
  }
  console.error('Interval ms', r.percentilesMs, 'counts above thresholds', r.countsOverMs)
  console.error('Largest inclusive synchronous spans on >100 ms frames', r.rankedInclusiveSpans.slice(0, 5))
  console.error('Ranked correlations (hitch counts)', r.rankedCorrelations, 'PMREM captures', r.pmremCaptures, 'PMREM synchronous ms', n(r.pmremCpuMs))
  console.error('Observed browser entries on long frames', r.browserEntriesOnLongFrames.length, 'sampled GPU queue latencies on long frames and breadcrumbs', r.gpuQueueSamplesOnLongFramesAndBreadcrumbs.length)
  console.error('Quality rung transitions', r.transitions)
  console.error('Uncovered Auto level drops', r.ordinaryDrops.length)
  for (const drop of r.ordinaryDrops) {
    console.error('Auto', drop.from, 'to', drop.level, 'at frame', drop.frame, drop.completeWindow ? 'complete window' : 'partial window')
    console.error(drop.frames.map(({ offset, frame, intervalMs, sequences, syncMs }) =>
      ({ offset, frame, intervalMs, retainedRequests: sequences.length, syncMs })))
  }
  console.error('Synchronous spans are inclusive and may nest within System updates or Render submission. Browser and previous-frame observations are correlations.')
  for (const h of r.hitches) {
    console.error(`  #${h.frame} ${n(h.intervalMs)} ms, unaccounted ${n(h.unaccountedMs)}, GPU queue latency ${n(h.gpuQueueMs)}, ${h.browserEntries?.length ?? 0} browser entries, events ${h.events?.join(', ') || 'none'}, prior frames ${h.breadcrumbs?.map(b => b.frame).join(', ') || 'unavailable'}`)

    if (!h.evidence) continue
    for (const relation of ['same', 'preceding']) {
      const spans = h.evidence.synchronous.filter(s => s.relation === relation).slice(0, 4)
      console.error(`  #${h.frame} ${relation} spans: ${spans.map(s => s.name + ' ' + n(s.ms) + ' ms @' + s.frame).join(', ') || 'none'}`)
    }
    console.error('  Events and observations', [...h.evidence.events, ...h.evidence.observations].map(e => e.name + ' @' + e.frame).join(', ') || 'none')
  }
  if (r.preparationWarnings.length) console.error('Stock preparation warnings', r.preparationWarnings)
  if (r.failedPhase) console.error('Failed phase', r.failedPhase, 'state', r.failureState ?? r.preparation.at(-1)?.last)
  for (const issue of [...r.issues, ...r.errors]) console.error(issue)
}

const difference = (a, b) => Number.isFinite(a) && Number.isFinite(b) ? a - b : null

export function compare(before, after) {
  if (!!before.config.drawnEffects !== !!after.config.drawnEffects) throw Error('Cannot compare different --drawn-effects')
  for (const key of ['gfx', 'auto', 'seconds', 'seed', 'channel', 'dpr']) {
    if (before.config[key] !== after.config[key]) throw Error('Cannot compare different --' + key)
  }
  if (before.chrome !== after.chrome || JSON.stringify(before.viewport) !== JSON.stringify(after.viewport)) throw Error('Chrome or viewport differs between reports')
  return after.runs.map(run => {
    const base = before.runs.find(r => r.backend === run.backend)
    if (!base?.complete || !run.complete) throw Error('Comparison requires two complete ' + run.backend + ' drives')
    if ((base.entryRoute ?? 'autoplay') !== (run.entryRoute ?? 'autoplay')) throw Error('Entry route differs between reports')
    if (!validDisplay(base.display, before.config.dpr) || !validDisplay(run.display, after.config.dpr) ||
      base.display.width !== run.display.width || base.display.height !== run.display.height ||
      base.display.rendererRatio !== run.display.rendererRatio) throw Error('Verified initial backing dimensions and render scale must match')
    const delta = key => Object.fromEntries(Object.entries(run[key]).map(([k, v]) => [k, v - base[key][k]]))
    const beforeWarm = base.entry?.warmComplete ?? null, afterWarm = run.entry?.warmComplete ?? null
    const entryWarmth = { before: beforeWarm, after: afterWarm, beforeReasons: base.entry?.warmReasons ?? [], afterReasons: run.entry?.warmReasons ?? [],
      warning: beforeWarm === null || afterWarm === null ? 'Entry warmth unavailable for at least one drive'
        : beforeWarm !== afterWarm ? 'Entry warmth differs between drives' : null }
    return { backend: run.backend, entryWarmth, percentilesDeltaMs: delta('percentilesMs'), countDeltas: delta('countsOverMs'),
      firstFrameDeltaMs: difference(run.entry?.firstFrameMs, base.entry?.firstFrameMs),
      elapsedToPlayDeltaMs: difference(run.entry?.elapsedToPlayMs, base.entry?.elapsedToPlayMs),
      elapsedDeltaMs: run.elapsedMs - base.elapsedMs, driveDeltaMeters: run.driveMeters - base.driveMeters }
  })
}

async function main() {
  const config = options(process.argv.slice(2))
  if (config.help) { console.log(help); return }
  const build = await identifyBuild(config.dir)
  const before = config.compare && JSON.parse(await readFile(config.compare, 'utf8'))
  if (config.out && config.compare && resolve(config.out) === resolve(config.compare)) throw Error('Use a separate --out file to preserve the baseline')
  const machine = cpus()
  const report = { config, build, viewport, startedAt: new Date().toISOString(), host: { platform: platform(), release: release(),
    cpu: machine[0]?.model, logicalCpus: machine.length, totalMemoryBytes: totalmem() }, runs: [] }
  const server = await serveStable({ dir: config.dir, port: 0, channel: config.channel })
  try {
    const args = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist']
    if (platform() === 'darwin') args.push('--use-angle=metal')
    const browser = await chromium.launch({ channel: 'chrome', headless: true, args, timeout: 60000 })
    try {
      report.chrome = browser.version()
      for (const backend of config.backends) {
        const result = await run(browser, server.server.address().port, backend, config)
        report.runs.push(result)
        printSummary(result)
        if (config.out) await writeFile(config.out, JSON.stringify(report, null, 2) + '\n')
      }
      process.exitCode = runExitCode(report.runs, config.failOnPeriodic)
      if (before && report.runs.every(r => r.complete)) {
        report.comparison = compare(before, report)
        console.error('After minus before', report.comparison)
        if (config.out) await writeFile(config.out, JSON.stringify(report, null, 2) + '\n')
      }
      if (!config.out) console.log(JSON.stringify(report))
    } finally { await browser.close() }
  } finally { await server.close() }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  main().catch(error => { console.error(error.message); process.exitCode = 1 })
}
