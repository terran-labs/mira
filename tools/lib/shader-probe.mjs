// Playwright serializes this function into the page. Keep all renderer state in that page.
export function installShaderProbe(w = window) {
  const events = [], frames = [], pending = new Set(), drawn = new WeakSet()
  const groups = new WeakMap(), compiling = new WeakMap()
  const asyncPipelines = new WeakMap()
  // Equal material names need not share a GPU pipeline. IDs are per page.
  const pipelineIds = new WeakMap()
  let serial = 0
  function identify(rows, pipeline) {
    if (!pipeline) return
    if (!pipelineIds.has(pipeline)) pipelineIds.set(pipeline, ++serial)
    for (const row of rows) row.pipelineId = pipelineIds.get(pipeline)
  }
  const openings = []
  let current, discovery, last, opening, world, lastDraw, heldRequests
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
    exposed() // Mark the opening frame even if it built nothing.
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
  function watch(rows, ro, promises, held = false) {
    const object = ro?.object
    const outer = compiling.get(object)
    const batch = { object, pipeline: ro?.pipeline }
    for (const row of rows) row.batch = batch
    if (!object) batch.problem = 'unattributed async build'
    else if (drawn.has(object)) batch.problem = 'already drawn'
    else if (lastDraw?.hidden.has(object)) {
      batch.via = 'askLast'
      lastDraw.batches.push(batch)
    } else if (held && excluded(object)) batch.via = 'askHeld'
    else if (object !== discovery && !(outer && excluded(object))) batch.problem = 'no hidden discovery or detached compile'
    pending.add(batch)
    // discoverHidden temporarily opens a hidden path within this synchronous traversal.
    queueMicrotask(() => inspect(batch))
    const finish = () => {
      inspect(batch)
      batch.finish = stamp()
      pending.delete(batch)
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
    const draw = b.draw, pipeline = b.createRenderPipeline, builder = b.createNodeBuilder
    if (exposed()) throw new Error('Shader probe attached after reveal')
    // Entry can stop early and replay held requests without calling askLateShaders.
    // Observe each batch once. Neither the entry nor its awaits grant permission.
    const observed = new WeakSet()
    for (const name of ['askLateShaders', 'askHeldBack']) {
      const enter = game[name]
      if (!enter) continue
      game[name] = function (batch, ...args) {
        if (!observed.has(batch)) {
          observed.add(batch)
          observeBatch(batch)
        }
        return enter.call(this, batch, ...args)
      }
    }
    function observeBatch(batch) {
      const { askLast, askHeld } = batch
      if (askLast) batch.askLast = function (meshes, draw) {
        const list = [...meshes]
        const scope = { hidden: new Set(list.filter(excluded)), batches: [] }
        let result
        try {
          result = askLast.call(this, list, () => {
            const previous = lastDraw
            lastDraw = scope
            try { return draw() } finally { lastDraw = previous }
          })
          return result
        } finally {
          // The traversal temporarily exposes paths. Require the runtime to
          // confirm each accepted mesh and close its path again on return.
          const asked = new Set(result?.meshes)
          for (const tracked of scope.batches) {
            if (!asked.has(tracked.object)) tracked.problem ||= 'not accepted by askLast'
            inspect(tracked)
          }
        }
      }
      if (askHeld) batch.askHeld = function (...args) {
        // Only a replay using this exact promise list qualifies. A predicate
        // or incidental render inside askHeld must not inherit its scope.
        const originals = new Map()
        for (const part of this.held ?? []) {
          const ask = part.ask
          originals.set(part, ask)
          part.ask = function (requests) {
            const previous = heldRequests
            heldRequests = requests
            try { return ask.call(this, requests) } finally { heldRequests = previous }
          }
        }
        try { return askHeld.apply(this, args) }
        finally { for (const [part, ask] of originals) part.ask = ask }
      }
    }
    const select = game.nextDistantMesh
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
    const compile = renderer.compileAsync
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
        drawn.add(ro.object)
        for (const batch of pending) {
          if (batch.object === ro.object || (batch.pipeline && batch.pipeline === ro.pipeline)) batch.problem = 'drawn before finish'
        }
      }
      return result
    }
    // Scope graph and native module creation to the exact RenderObject. Three
    // creates the shader stages before calling backend.createRenderPipeline.
    for (const owner of [_nodes, _pipelines]) {
      const get = owner.getForRender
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
      const held = !!heldRequests && heldRequests === promises && !previous && !!ro.pipeline
      current = ro
      let result
      try { result = pipeline.call(this, ro, promises) } finally { current = previous }
      const rows = groups.get(ro)
      identify(rows, ro.pipeline)
      groups.delete(ro)
      const added = promises?.slice(start)
      if (added?.length && added.every(p => typeof p?.then === 'function') && (b.device || b.parallel)) {
        watch(rows, ro, added, held)
        if (ro.pipeline && !rows.some(row => row.sync)) {
          asyncPipelines.set(ro.pipeline, { promises: added, batch: event.batch, what: event.what })
        }
      }
      return result
    }
  }
  function snapshot() {
    const rows = []
    for (const { kind, what, pipelineId, request, batch, sync, rejected, nativeFinish } of events) {
      const finish = batch?.finish ?? (!batch ? request : null)
      if (!request.exposed && !finish?.exposed && !nativeFinish?.exposed && !(batch && !finish && exposed())) continue
      const problem = rejected ? 'compile rejected'
        : kind === 'graph_only' && !batch ? 'graph reuse lacks verified async origin'
        : sync || !batch ? 'sync or unpaired build'
        : batch.problem || (!finish ? 'unfinished build' : '')
      rows.push({ kind, what, pipelineId, request, finish, nativeFinish, via: batch?.via, problem })
    }
    return { rows, frames, openings, covered: events.filter(e => !e.request.exposed && !['loading', 'second world'].includes(e.request.phase)).length }
  }
  w.__shaderProbe = { attach, native, snapshot }
}

// The error pass polls GL after every call. Its frame intervals are diagnostic only.
export function shaderReport({ rows, frames, openings = [] }, { before, after, cores }, errorPass = false, expected) {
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
    return { kind: row.kind, via: row.via, pipelineId: row.pipelineId, what: row.what, request, finish,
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
    `built in play ${failures.length} ${JSON.stringify(byPhase)}`,
  ]
  return { builds, failures, lines, unmeasured, counts }
}

export function probeVerdict(failed, unmeasured) {
  if (failed) return { marker: 'GL ERROR PROBE: FAILED', code: 1 }
  if (unmeasured) return { marker: 'GL ERROR PROBE: UNMEASURED, run again on a quiet machine', code: 3 }
  return { marker: 'GL ERROR PROBE: clean', code: 0 }
}
