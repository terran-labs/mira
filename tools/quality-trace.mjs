// Offline diagnostic for #445. From a matching checkout:
// node --import tsx tools/quality-trace.mjs capture > /tmp/start-quality.js
// Evaluate that script once on the playing page. Later save the result of
// JSON.stringify(window.miraQualityTrace.stop()) and run
// node --import tsx tools/quality-trace.mjs replay trace.json
// Use a single playing session with a fixed profile and bot controller.
// The game imports none of this. The recorder never enables the meter, starts
// a timestamp request or waits for a readback. GPU ages end at observation.
import { readFileSync } from 'node:fs'
import { pathToFileURL } from 'node:url'
import { deepStrictEqual } from 'node:assert'
import { GOVERNOR, MOBILE_RECOVERY, QualityGovernor } from '../src/core/quality.ts'
import { params } from '../shared/params.ts'

const limits = { ...GOVERNOR, mobile: MOBILE_RECOVERY }

// Self-contained for DevTools or page.evaluate. Observe the actual governor
// calls, including ignored frames and display samples outside play.
export function capture(game, limits, maxEvents = 12000) {
  const g = game.quality.governor, p = game.profiler
  const events = [], gpu = [], undo = []
  const checkpoint = () => {
    const { bots, canClimbVisible, backoff, abandons, ...state } = g
    return structuredClone({ ...state, backoff: [...backoff], abandons: [...abandons], mobile: g.mobile })
  }
  const initial = checkpoint()
  let active = true, inside = false, pending, final
  function wrap(obj, key, observe) {
    const original = obj[key], own = Object.hasOwn(obj, key)
    const wrapped = function (...args) {
      if (!active) return original.apply(this, args)
      return observe(() => original.apply(this, args), args)
    }
    obj[key] = wrapped
    undo.push(() => {
      if (obj[key] !== wrapped) return
      if (own) obj[key] = original
      else delete obj[key]
    })
  }
  function stop() {
    if (active) {
      active = false
      for (const restore of undo) restore()
      collect()
      final = checkpoint()
    }
    return { initial, limits, events, gpu, final, atLimit: events.length >= maxEvents }
  }

  // Three can fulfill a failed resolve with its previous timestamps.
  // Check the pool generation and every allocated render query. This says
  // nothing about commands outside that pool (compute, present, etc.).
  let pool, generation, priorPairs, passes
  const backend = game.renderer?.backend
  // One-based order of Three render contexts in this profiled draw. Snapshot
  // before the context or its attachments are reused. Names are labels only.
  if (backend?.beginRender && backend.getTimestampUID) wrap(backend, 'beginRender', (run, [ctx]) => {
    if (!passes) return run()
    const uid = backend.getTimestampUID(ctx) ?? null
    const offset = backend.timestampQueryPool.render?.currentQueryIndex ?? 0
    const tag = {
      ordinal: passes.length + 1, uid, offset,
      target: ctx.textures === null ? 'canvas' : ctx.textures?.[0]?.name || ctx.renderTarget?.name || null,
      width: ctx.width > 0 ? ctx.width : null, height: ctx.height > 0 ? ctx.height : null,
      status: 'pending', ms: null,
    }
    passes.push(tag)
    const result = run()
    const render = backend.timestampQueryPool.render
    if (uid === null || render?.queryOffsets?.get(uid) !== offset || render.currentQueryIndex !== offset + 2)
      tag.status = 'unverified'
    return result
  })

  // Never match by ordinal, duration or target. An untagged allocation stays
  // visible even if the pool itself resolved successfully.
  function joinPasses(draw, times) {
    const counts = new Map()
    for (const pass of draw.passes) counts.set(pass.uid, (counts.get(pass.uid) ?? 0) + 1)
    for (const pass of draw.passes) {
      if (pass.uid !== null && counts.get(pass.uid) > 1) pass.status = 'ambiguous'
      else if (pass.status !== 'pending') continue
      else if (draw.status === 'partial' && !times?.has(pass.uid)) pass.status = 'missing'
      else if (draw.status !== 'fresh') pass.status = draw.status
      else {
        pass.status = 'fresh'
        pass.ms = times.get(pass.uid)
      }
    }
    for (const uid of draw.ids ?? []) if (!counts.has(uid)) {
      draw.passes.push({ ordinal: null, uid, target: null, width: null, height: null,
        status: 'untagged', ms: draw.status === 'fresh' ? times.get(uid) : null })
    }
  }
  function collect() {
    if (!pending || p.pending) return
    pending.observedFrame = game.frames
    pending.observedBeforeEvent = events.length
    pending.ageMs = performance.now() - pending.submittedAt
    pending.reportedMs = Number.isFinite(p.latestGpu) ? p.latestGpu : null
    pending.passCount = p.passCount
    const times = pool?.timestamps
    if (p.gpuFailed) pending.status = 'failed'
    else if (!p.passCount || pending.reportedMs === null) pending.status = 'missing'
    else if (!times || !generation || !pool.frames || pool !== backend.timestampQueryPool.render || !pending.ids)
      pending.status = 'unverified'
    else if (generation === pool.frames) pending.status = 'stale'
    else {
      const values = pending.ids.map(id => times.get(id))
      const issues = []
      if (pending.pairs !== pending.ids.length || pending.pairs !== times.size ||
          !values.every(ms => Number.isFinite(ms) && ms >= 0)) issues.push('query-set')
      if (pending.pairs !== p.passCount || [...times.values()].reduce((a, b) => a + b, 0) !== p.latestGpu)
        issues.push('profiler-mismatch')
      const reconciled = !issues.length
      if (pending.priorPairs !== 0) issues.push('prior-pairs')
      if (values.includes(0)) issues.push('zero-duration')
      if (issues.length) {
        pending.status = 'partial'
        pending.partialReasons = issues
        // Diagnostic only, indexed by ids. The first priorPairs belong to
        // earlier allocations. Never promote zeroes or mixed pools to fresh.
        if (reconciled) pending.rawQueryMs = values
      } else {
        pending.status = 'fresh'
        pending.ms = pending.reportedMs
        pending.passMs = values
      }
    }
    joinPasses(pending, times)
    pending = undefined
  }
  if (p?.startGpu) wrap(p, 'startGpu', (run, [renderer]) => {
    collect()
    const started = run()
    if (started) {
      priorPairs = (renderer.backend.timestampQueryPool.render?.currentQueryIndex ?? 0) / 2
      passes = []
    }
    return started
  })
  if (p?.finishGpu) wrap(p, 'finishGpu', (run, [renderer]) => {
    collect()
    pool = renderer?.backend?.timestampQueryPool?.render
    generation = pool?.frames
    // The frame and final graph key belong to this submission, never the
    // later frame that happens to observe completion.
    pending = { frame: game.frames, graphKey: game.postChain?.activeGraphKey ?? null, passes: passes ?? [],
      submittedAt: performance.now(), status: 'pending', ms: null,
      priorPairs, pairs: pool?.currentQueryIndex / 2, ids: pool?.queryOffsets && [...pool.queryOffsets.keys()] }
    passes = undefined
    priorPairs = undefined
    gpu.push(pending)
    return run()
  })

  // Bot relief and permission to climb depend on the rest of the game.
  // Record only the answers the governor actually asks for.
  let answers
  function record(run, name) {
    const result = run()
    if (answers) answers.push([name, result ?? null])
    return result
  }
  if (g.canClimbVisible) wrap(g, 'canClimbVisible', run => record(run, 'visible'))
  if (g.bots) for (const key of ['carried', 'requested', 'costly', 'shed', 'climb', 'release'])
    if (g.bots[key]) wrap(g.bots, key, run => record(run, key))

  const methods = ['sample', 'noteInterval', 'setFrameCap', 'setGameMode', 'setMaxRatio',
    'noteThermal', 'noteThermalHeadroom', 'prepareEntryThermal', 'setDevicePixelRatio',
    'setResolution', 'setAuto', 'setTerrainAuto', 'setTaauAuto', 'setPostActive',
    'setManualLevel', 'reset', 'lowerManualLevel', 'setCeiling', 'restorePostRung',
    'noteAbandon', 'applyPendingClimb', 'replayLevelBoundary']
  for (const method of methods) wrap(g, method, (run, args) => {
    if (inside || (method === 'setDevicePixelRatio' && args[0] === g.devicePixelRatio)) return run()
    inside = true
    const prev = g.last, beforeLevel = g.level, beforeTarget = g.targetMs
    const event = { method, args, frame: game.frames, bots: !!g.bots, visibleGate: !!g.canClimbVisible }
    answers = []
    try {
      collect()
      const result = run()
      if (answers.length) event.answers = answers
      if (result?.reason) {
        event.reason = result.reason
        event.settings = g.settings
      }
      // Post-call state. A completed window may have learned a faster pace.
      const target = prev !== g.last && beforeLevel !== g.level ? beforeTarget : g.targetMs
      const fast = g.paceMs > 0 && g.paceMs < target * 0.9
      event.state = {
        level: g.level, rung: g.rung, frameCap: g.frameCap, displayMs: g.displayMs,
        paceMs: g.paceMs, target, fast, percentile: g.mobile ? limits.mobile.cleanPercentile : 0.95,
        cleanLimit: target * (fast ? limits.cleanFactorFastDisplay : limits.cleanFactor),
        slowLimit: target * limits.slowFactor, cleanMs: g.cleanMs, slowMs: g.slowMs,
        settle: g.settle, wait: g.climbWaitMs(), probe: g.probe, clock: g.clock,
        thermal: g.thermal, forecast: g.thermalHeadroom, warm: g.thermallyWarm,
      }
      if (prev !== g.last) event.window = g.last
      if (result || prev !== g.last || method === 'noteAbandon') event.backoff = [...g.backoff]
      events.push(event)
      if (events.length >= maxEvents) stop()
      return result
    } finally { inside = false; answers = undefined }
  })
  return { stop }
}

export function replay(trace) {
  deepStrictEqual(trace.limits, limits)
  const { mobile, backoff, abandons, ...state } = structuredClone(trace.initial)
  params.set('gfx.profile', mobile ? 1 : 2)
  const g = new QualityGovernor({ level: state.level })
  for (const key of Object.keys(state)) if (!Object.hasOwn(g, key)) throw Error('Unexpected checkpoint field ' + key)
  Object.assign(g, state, { backoff: new Map(backoff), abandons: new Map(abandons),
    thermalHeadroom: state.thermalHeadroom ?? NaN })
  const game = { quality: { governor: g }, frames: 0 }
  let answers
  const answer = name => {
    const [key, value] = answers.shift()
    deepStrictEqual(key, name)
    return value
  }
  const bots = Object.fromEntries(['carried', 'requested', 'costly', 'shed', 'climb', 'release']
    .map(key => [key, () => answer(key)]))
  const gate = () => answer('visible')
  // Install observers on the fixed callbacks used for this session.
  g.bots = trace.events[0]?.bots ? bots : null
  g.canClimbVisible = trace.events[0]?.visibleGate ? gate : undefined
  const recorder = capture(game, limits, trace.events.length + 1)
  for (const event of trace.events) {
    if (!Object.hasOwn(g, event.method) || typeof g[event.method] !== 'function' || event.method === 'canClimbVisible')
      throw Error('Unexpected governor input')
    game.frames = event.frame
    answers = [...(event.answers ?? [])]
    const args = event.method === 'noteThermalHeadroom' && event.args[0] === null ? [NaN] : event.args
    g[event.method](...args)
    deepStrictEqual(answers, [])
  }
  const actual = JSON.parse(JSON.stringify(recorder.stop()))
  deepStrictEqual(actual.events.length, trace.events.length)
  for (const [i, expected] of trace.events.entries())
    deepStrictEqual(actual.events[i], expected, 'Governor divergence at event ' + i)
  deepStrictEqual(actual.final, trace.final)
  const sampled = new Set(trace.gpu.filter(s => s.status === 'fresh').map(s => s.frame))
  return { events: trace.events.length, changes: trace.events.filter(e => e.reason).length,
    frames: trace.events.filter(e => e.method === 'sample').length,
    withoutGpu: trace.events.filter(e => e.method === 'sample' && !sampled.has(e.frame)).length,
    fresh: trace.gpu.filter(s => s.status === 'fresh').length, submissions: trace.gpu.length }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  if (process.argv[2] === 'capture') {
    console.log('window.miraQualityTrace?.stop(); window.miraQualityTrace = (' + capture.toString()
      + ')(window.mira.game,' + JSON.stringify(limits) + ')')
  } else if (process.argv[2] === 'replay') console.log(replay(JSON.parse(readFileSync(process.argv[3], 'utf8'))))
  else throw Error('Expected capture or replay <trace.json>')
}
