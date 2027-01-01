// Playwright serializes this function into the page. Keep all renderer state in that page.
export function installShaderProbe(w = window) {
  const events = [], frames = [], pending = new Set(), drawn = new WeakMap()
  const groups = new WeakMap(), compiling = new WeakMap()
  const asyncPipelines = new WeakMap(), waitingGraphs = new WeakMap()
  // Equal material names need not share a GPU pipeline. IDs are per page.
  const pipelineIds = new WeakMap()
  let serial = 0
  function pipelineId(pipeline) {
    if (!pipeline) return
    if (!pipelineIds.has(pipeline)) pipelineIds.set(pipeline, ++serial)
    return pipelineIds.get(pipeline)
  }
  function identify(rows, pipeline) {
    for (const row of rows) row.pipelineId = pipelineId(pipeline)
  }
  const openings = [], dwell = []
  let inDwell = false
  let current, discovery, last, opening, world, replay, mismatch
  function incompatible(key) {
    mismatch = new Error('Shader probe does not fit this game: missing or incompatible ' + key)
    throw mismatch
  }
  function exposed() {
    const { game, shell } = w.mira ?? {}
    if (!shell || (['loading', 'second world'].includes(w.__phase) && (!shell.playing || shell.transitioning))) return false
    // The first world can still be on screen while the lobby opens.
    const next = w.__phase === 'second world' && w.mira.params.get('terrain.look').value !== w.__originLook ? 2 : 1
    if (world !== next) { world = next; opening = frames.length; openings.push(opening) }
    if (game.applyingQuality === true && shell.qualityVeil?.isConnected && shell.qualityVeil.matches('.quality-change-veil')) return false
    return true
  }
  // A camera turn can expose a culled object. Require actual scene exclusion in
  // addition to the submission record, including at the end of the discovery draw.
  function excluded(object) {
    for (let o = object; o; o = o.parent) {
      if (o.visible === false) return true
      if (o === w.mira.game.scene) return false
    }
    return !!object
  }
  function inspect(batch) {
    if (!excluded(batch.object)) batch.problem ||= 'mounted before finish'
  }
  function frame() {
    const now = w.performance.now()
    if (last !== undefined) frames.push(now - last)
    last = now
    // Call exposed even on empty frames. Compare only intervals with both ends
    // in visible first-world play after the opening, before interactions start.
    const playing = exposed() && w.__phase === 'entry dwell' && world === 1 && frames.length > opening &&
      w.mira.shell.playing && !w.mira.shell.transitioning
    if (inDwell && playing) dwell.push(frames.length - 1)
    inDwell = playing
    for (const batch of pending) inspect(batch)
    w.requestAnimationFrame(frame)
  }
  w.requestAnimationFrame(frame)
  const stamp = () => ({ phase: w.__phase, ms: w.performance.now(), frame: frames.length, exposed: exposed(), opening })
  function record(kind, ro, label = '') {
    const name = o => o?.name || o?.type || '?'
    const what = [kind, ro && name(ro.object) + '/' + name(ro.material), label].filter(Boolean).join(' ')
    const event = { kind, what, request: stamp() }
    events.push(event)
    if (ro) {
      if (!groups.has(ro)) groups.set(ro, [])
      groups.get(ro).push(event)
    }
    return event
  }
  function watch(rows, ro, promises, deferred) {
    const object = ro?.object
    const outer = compiling.get(object)
    const batch = { object, pipeline: ro?.pipeline, via: deferred?.origin.via, priorDraw: drawn.get(object) }
    for (const row of rows) row.batch = batch
    if (!object) batch.problem = 'unattributed async build'
    else if (drawn.has(object)) batch.problem = 'already drawn'
    else if (deferred) {
      const { origin, matches, selected } = deferred
      const guard = origin.wearers.get(ro)
      if (!selected || !matches || ro.pipeline !== origin.pipeline ||
          !guard || guard.object !== object) batch.problem = 'unverified deferred request'
      else if (guard.problem || !excluded(object)) batch.problem = guard.problem || 'mounted before request'
    } else if (object !== discovery && !(outer && excluded(object))) batch.problem = 'no hidden discovery or detached compile'
    pending.add(batch)
    // discoverHidden temporarily opens a hidden path within this synchronous traversal.
    queueMicrotask(() => inspect(batch))
    // The hidden twin can find a cached pipeline before the first wearer asks
    // for it. Guard this owner from now on, including the gap before the ask.
    if (!promises) {
      if (!waitingGraphs.has(batch.pipeline)) waitingGraphs.set(batch.pipeline, [])
      waitingGraphs.get(batch.pipeline).push(batch)
      return
    }
    const finish = () => {
      inspect(batch)
      // Three can resolve the request after marking the pipeline as refused.
      if (batch.graphs && w.mira.game.renderer.backend.get?.(batch.pipeline)?.error) batch.problem ||= 'compile rejected'
      batch.finish = stamp()
      pending.delete(batch)
      for (const graph of batch.graphs ?? []) {
        inspect(graph)
        graph.problem ||= batch.problem
        graph.finish = batch.finish
        pending.delete(graph)
      }
    }
    let remaining = promises.length + (outer ? 1 : 0)
    const done = () => { if (--remaining === 0) finish() }
    const fail = () => { batch.problem = 'compile rejected'; done() }
    for (const p of promises) p.then(done, fail)
    if (outer) outer.push({ done, fail })
  }
  function native(kind, label, result) {
    const event = record(kind, current, label)
    if (kind === 'createRenderPipeline' || kind === 'createComputePipeline') event.sync = true
    if (result?.then) {
      if (!current) watch([event], null, [result])
      else result.then(() => { event.nativeFinish = stamp() }, () => { event.rejected = true })
    }
  }
  function attach() {
    const { game } = w.mira, { renderer } = game, b = renderer.backend
    const { _nodes, _pipelines } = renderer
    if (exposed()) throw new Error('Shader probe attached after reveal')
    // A lost hook invalidates the measurement. Entry catches some exceptions,
    // so snapshot also reports the mismatch even if the game recovered.
    function method(owner, key) {
      if (typeof owner?.[key] !== 'function') incompatible(key)
      return owner[key]
    }
    const draw = method(b, 'draw'), pipeline = method(b, 'createRenderPipeline'), builder = method(b, 'createNodeBuilder')
    method(_pipelines, 'isReady')
    const list = game.lateList
    if (!list) incompatible('Game.lateList')
    const add = method(list, 'add')
    method(list, 'pump')
    const select = method(game, 'nextDistantMesh')
    const observed = new WeakSet(), origins = new WeakMap()
    for (const name of ['askLateShaders', 'leaveHeldBack']) {
      const enter = method(game, name)
      game[name] = function (batch, ...args) {
        if (!observed.has(batch)) {
          observeBatch(batch)
          observed.add(batch)
        }
        return enter.call(this, batch, ...args)
      }
    }
    function observeBatch(batch) {
      const leaveMeshes = method(batch, 'leaveMeshes'), leaveHeld = method(batch, 'leaveHeld')
      batch.leaveMeshes = function (meshes, draw, leave) {
        const candidates = [...meshes], hidden = new Set(candidates.filter(excluded))
        const handed = []
        let result
        try {
          result = leaveMeshes.call(this, candidates, draw, (part, mesh) => {
            // Three opens these paths only for this traversal. Capture the
            // render object while getForRender is still on the stack.
            const origin = { via: 'leaveMeshes', pipeline: part.pipeline, wearers: new Map() }
            if (hidden.has(mesh) && current?.object === mesh && current.pipeline === part.pipeline) {
              handed.push({ origin, ro: current, mesh })
            }
            origins.set(part, origin)
            return leave(part, mesh)
          })
          return result
        } finally {
          const accepted = new Set(result?.meshes)
          for (const { origin, ro, mesh } of handed) {
            if (accepted.has(mesh) && ro.object === mesh) remember(origin, ro)
          }
        }
      }
      batch.leaveHeld = function (leave, ...args) {
        // A retired render object may have a replacement on this pipeline.
        // A renderer entry proves identity, never that it submitted a draw.
        const objects = renderer._objects?._renderObjects
        if (!(objects instanceof Set)) incompatible('_objects._renderObjects')
        return leaveHeld.call(this, part => {
          const origin = { via: 'leaveHeld', pipeline: part.pipeline, wearers: new Map() }
          for (const ro of objects) if (ro.pipeline === part.pipeline) remember(origin, ro)
          origins.set(part, origin)
          return leave(part)
        }, ...args)
      }
    }
    function remember(origin, ro) {
      if (!origin.pipeline || !excluded(ro.object) || drawn.has(ro.object)) return
      const guard = { object: ro.object, pipeline: origin.pipeline }
      origin.wearers.set(ro, guard)
      pending.add(guard)
    }
    // Handing a part to the list does not request it. Watch while it waits,
    // then scope attribution to the exact ask and its own request array.
    list.add = function (kind, part, asked, ...args) {
      const origin = origins.get(part)
      if (!origin) incompatible('LatePart handoff')
      const ask = method(part, 'ask')
      const release = () => { for (const guard of origin.wearers.values()) pending.delete(guard) }
      let selected = false
      part.ask = function (requests) {
        const previous = replay
        replay = { origin, requests, selected }
        try { return ask.call(this, requests) }
        finally { replay = previous; selected = false; release() }
      }
      const ready = add.call(this, kind, part, inPlay => {
        selected = true
        asked?.(inPlay)
      }, ...args)
      ready.then(release, release) // clear() can cancel a queued part without asking.
      return ready
    }
    game.nextDistantMesh = function (...args) {
      const mesh = select.apply(this, args)
      if (mesh && excluded(mesh)) {
        discovery = mesh
        queueMicrotask(() => { discovery = undefined })
      }
      return mesh
    }
    // Three's compileAsync may yield between stages. Wait for the whole call,
    // not just the first pipeline, and never grant unrelated work its promise.
    const compile = method(renderer, 'compileAsync')
    renderer.compileAsync = function (root, ...args) {
      const objects = [], waiters = []
      root.traverse(o => {
        if (excluded(o)) {
          objects.push(o)
          compiling.set(o, waiters)
        }
      })
      const settle = method => {
        for (const o of objects) if (compiling.get(o) === waiters) compiling.delete(o)
        for (const waiter of waiters) waiter[method]()
      }
      // Register before the caller can mount the object in its own continuation.
      const result = compile.call(this, root, ...args)
      result.then(() => settle('done'), () => settle('fail'))
      return result
    }
    b.draw = function (ro, info, ...args) {
      const before = info.render.drawCalls
      const result = draw.call(this, ro, info, ...args)
      if (info.render.drawCalls > before) {
        // Prefer the first submission in play. Keep a covered submission if
        // that is all we saw. A later draw cannot rewrite a request's record.
        const prior = drawn.get(ro.object)
        if (!prior || (!prior.exposed && exposed())) {
          drawn.set(ro.object, { ...stamp(), worldScene: ro.scene === game.scene,
            material: ro.material?.name || ro.material?.type, pipelineId: pipelineId(ro.pipeline) })
        }
        for (const batch of pending) {
          if (batch.object === ro.object || (batch.pipeline && batch.pipeline === ro.pipeline)) batch.problem = 'drawn before finish'
        }
      }
      return result
    }
    // Scope graph and native module creation to the exact RenderObject. Three
    // creates the shader stages before calling backend.createRenderPipeline.
    for (const owner of [_nodes, _pipelines]) {
      const get = method(owner, 'getForRender')
      owner.getForRender = function (ro, ...args) {
        const previous = current
        current = ro
        try {
          const result = get.call(this, ro, ...args)
          // Three may build the graph, then return the very same pipeline
          // another hidden object requested. No new shader or link is allowed.
          if (owner === _pipelines && result && result === ro.pipeline && groups.has(ro)) {
            const rows = groups.get(ro), source = asyncPipelines.get(result)
            identify(rows, result)
            if (rows.every(row => row.kind === 'graph')) {
              // A graph alone proves nothing. Three must return this exact
              // pipeline and confirm that the backend can already draw it.
              if (_pipelines.isReady?.(ro) && !b.get?.(result)?.error) {
                for (const row of rows) row.kind = 'graph_only'
              }
              if (source && !source.batch.problem) {
                for (const row of rows) row.what += ' (async cache hit from ' + source.what + ')'
                watch(rows, ro, source.promises)
              } else if (!source && ro.object === discovery && rows[0].kind === 'graph' && !compiling.has(ro.object)) {
                watch(rows, ro, null)
              }
            }
          }
          return result
        } finally {
          // Never let a later request claim an unrelated graph.
          if (owner === _pipelines) groups.delete(ro)
          current = previous
        }
      }
    }
    b.createNodeBuilder = function (...args) {
      const node = builder.apply(this, args), ro = current
      for (const method of ['build', 'buildAsync']) {
        const build = node[method]
        if (build) node[method] = function (...a) {
          record('graph', ro, ro ? '' : this.object?.name)
          return build.apply(this, a)
        }
      }
      return node
    }
    b.createRenderPipeline = function (ro, promises) {
      const event = record('pipeline', ro)
      const start = promises?.length
      // A held call bypasses getForRender. Three may have replaced the
      // original wearer, so use the render object actually handed to us.
      const previous = current
      const deferred = replay && { ...replay, matches: !previous && replay.requests === promises }
      current = ro
      let result
      try { result = pipeline.call(this, ro, promises) } finally { current = previous }
      const rows = groups.get(ro)
      identify(rows, ro.pipeline)
      groups.delete(ro)
      const graphs = waitingGraphs.get(ro.pipeline)
      waitingGraphs.delete(ro.pipeline)
      const added = promises?.slice(start)
      if (added?.length && added.every(p => typeof p?.then === 'function') && (b.device || b.parallel)) {
        watch(rows, ro, added, deferred)
        if (ro.pipeline && !rows.some(row => row.sync)) {
          event.batch.graphs = graphs
          asyncPipelines.set(ro.pipeline, { promises: added, batch: event.batch, what: event.what })
        }
      }
      return result
    }
  }
  function snapshot() {
    if (mismatch) throw mismatch
    const rows = []
    for (const { kind, what, pipelineId, request, batch, sync, rejected, nativeFinish } of events) {
      const finish = batch?.finish ?? (!batch ? request : null)
      if (!request.exposed && !finish?.exposed && !nativeFinish?.exposed && !(batch && !finish && exposed())) continue
      const problem = rejected ? 'compile rejected'
        : kind === 'graph_only' && !batch ? 'graph reuse lacks verified async origin'
        : sync || !batch ? 'sync or unpaired build'
        : batch.problem || (!finish ? 'unfinished build' : '')
      rows.push({ kind, what, pipelineId, request, finish, nativeFinish, via: batch?.via, priorDraw: batch?.priorDraw, problem })
    }
    return { rows, frames, openings, dwell: w.mira?.game?.renderer?.backend?.device ? dwell : undefined,
      covered: events.filter(e => !e.request.exposed && !['loading', 'second world'].includes(e.request.phase)).length }
  }
  w.__shaderProbe = { attach, native, snapshot }
}

// The error pass polls GL after every call. Its frame intervals are diagnostic only.
export function shaderReport({ rows, frames, openings = [], dwell }, { before, after, cores }, errorPass = false, expected) {
  const warm = rows.filter(r => r.kind === 'pipeline' && !r.problem).length
  const counts = { builds: rows.length, pipelines: warm }
  const incomplete = expected && (counts.builds < expected.builds || counts.pipelines < expected.pipelines)
  const unmeasured = !errorPass && (incomplete || (rows.length > 0 && !(Math.max(before, after) <= cores)))
  function timing(point) {
    if (!point) return null
    const i = point.frame
    return { ...point, adjacentMs: [frames[i - 1], frames[i], frames[i + 1]] }
  }
  // Join adjacent spans before judging consecutive long frames. A pair can
  // straddle the last neighbour of one build and the first of the next.
  const covered = new Set()
  const end = row => row.finish ? row.finish.frame + 1 : frames.length - 1
  for (const row of rows) {
    for (let i = row.request.frame - 1; i <= end(row); i++) covered.add(i)
  }
  // Halfway between one and two 60 Hz refreshes catches a rounded 33.3 ms interval.
  const long = i => covered.has(i) && frames[i] > 25
  function share(inside) {
    const indices = dwell.filter(i => covered.has(i) === inside)
    const skips = indices.filter(i => frames[i] > 25).length
    const rate = indices.length ? (100 * skips / indices.length).toFixed(2) + '%' : 'n/a'
    return `${skips}/${indices.length} (${rate})`
  }
  const builds = rows.map(row => {
    const request = timing(row.request), finish = timing(row.finish), nativeFinish = timing(row.nativeFinish)
    const firstFrame = request.frame - 1
    const lastFrame = end(row)
    const intervalsMs = []
    let longestMs = 0, over25 = 0, hitch = false, problem = row.problem
    for (let i = firstFrame; i <= lastFrame; i++) {
      const ms = frames[i]
      intervalsMs.push(ms)
      if (!Number.isFinite(ms)) problem ||= 'missing frame evidence'
      longestMs = Math.max(longestMs, ms)
      if (long(i)) over25++
      if (ms > 36 || over25 > 1 || (long(i) && (long(i - 1) || long(i + 1)))) hitch = true
    }
    if (!errorPass && !unmeasured && hitch) problem ||= 'frame hitch'
    const span = { firstFrame, lastFrame, intervalsMs, longestMs, over25, hitch }
    return { kind: row.kind, via: row.via, pipelineId: row.pipelineId, priorDraw: row.priorDraw, what: row.what, request, finish,
      ...(nativeFinish && { nativeFinish }), span, problem }
  })
  const failures = builds.filter(b => b.problem)
  const graphOnly = builds.filter(b => b.kind === 'graph_only').length
  const byPhase = {}
  for (const b of failures) (byPhase[b.request.phase] ??= []).push(b.what + ': ' + b.problem)
  const status = errorPass ? 'error pass only' : incomplete ? 'UNMEASURED (coverage)'
    : !rows.length ? 'no late work' : unmeasured ? 'UNMEASURED (load)' : 'measured'
  const lines = [
    `late builds ${builds.length}, undrawn async pipelines ${warm}, failed ${failures.length}; frames ${status} ${JSON.stringify({ before, after, cores })}`,
    ...(expected ? [`WebGL coverage ${JSON.stringify({ errorPass: expected, timingPass: counts })}`] : []),
    ...(graphOnly ? [`graph_only ${graphOnly}`] : []),
    ...builds.map(b => `${b.problem || (b.kind === 'graph_only' ? 'graph_only' : 'undrawn async warm-up')} ${JSON.stringify(b)}`),
    ...openings.map((i, index) => `landing ${index + 1} opening frame ${i}: ${frames[i]} ms, within late span ${covered.has(i)}`),
    ...(dwell ? [`entry dwell >25 ms inside late spans ${share(true)}, outside ${share(false)}`] : []),
    `built in play ${failures.length} ${JSON.stringify(byPhase)}`,
  ]
  return { builds, failures, lines, unmeasured, counts }
}

export function probeVerdict(failed, unmeasured) {
  if (failed) return { marker: 'GL ERROR PROBE: FAILED', code: 1 }
  if (unmeasured) return { marker: 'GL ERROR PROBE: UNMEASURED, run again on a quiet machine', code: 3 }
  return { marker: 'GL ERROR PROBE: clean', code: 0 }
}

// A cold WebGL visit can spend 90 s on scenery alone. This is a hang
// deadline. It does not change the frame budget or turn a timeout into a pass.
export async function waitForProbeEntry(page, label, errors) {
  try {
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning &&
      !!window.mira.game?.renderer?.backend, null, { timeout: 240_000 })
  } catch (error) {
    let timer
    try {
      const evidence = await Promise.race([
        page.evaluate(() => {
          const { shell, game } = window.mira ?? {}
          const state = { playing: shell?.playing ?? null, transitioning: shell?.transitioning ?? null,
            frames: game?.frames ?? null, lastPhase: window.miraStartup?.phases?.at(-1)?.name ?? null }
          try { return { state, snapshot: window.__shaderProbe?.snapshot() ?? 'not installed' } }
          catch (e) { return { state, snapshotError: e.message } }
        }),
        new Promise(resolve => { timer = setTimeout(() => resolve({ unavailable: 'page unresponsive' }), 5000) }),
      ])
      console.error(`${label}: entry failed ${JSON.stringify({ ...evidence, errors })}`)
    } catch (e) {
      console.error(`${label}: entry diagnostics unavailable ${e.message}`)
    } finally { clearTimeout(timer) }
    throw error
  }
}
