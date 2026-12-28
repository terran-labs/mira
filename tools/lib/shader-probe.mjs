// Playwright serializes this function into the page. Keep all renderer state in that page.
export function installShaderProbe(w = window) {
  const events = [], frames = [], pending = new Set(), drawn = new WeakSet()
  const groups = new WeakMap(), compiling = new WeakMap()
  const asyncPipelines = new WeakMap()
  let current, discovery, last, opening, world
  function exposed() {
    const { game, shell } = w.mira ?? {}
    if (!shell || (['loading', 'second world'].includes(w.__phase) && (!shell.playing || shell.transitioning))) return false
    const next = w.__phase === 'second world' ? 2 : 1
    if (world !== next) { world = next; opening = frames.length }
    return !(game.applyingQuality === true && shell.qualityVeil?.isConnected && shell.qualityVeil.matches('.quality-change-veil'))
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
  function watch(rows, ro, promises) {
    const object = ro?.object
    const outer = compiling.get(object)
    const batch = { object, pipeline: ro?.pipeline }
    for (const row of rows) row.batch = batch
    if (!object) batch.problem = 'unattributed async build'
    else if (drawn.has(object)) batch.problem = 'already drawn'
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
            if (source && !source.batch.problem && rows.every(row => row.kind === 'graph')) {
              for (const row of rows) row.what += ' (async cache hit from ' + source.what + ')'
              watch(rows, ro, source.promises)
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
      const result = pipeline.call(this, ro, promises)
      const rows = groups.get(ro)
      groups.delete(ro)
      const added = promises?.slice(start)
      if (added?.length && added.every(p => typeof p?.then === 'function') && (b.device || b.parallel)) {
        watch(rows, ro, added)
        if (ro.pipeline && !rows.some(row => row.sync)) {
          asyncPipelines.set(ro.pipeline, { promises: added, batch: event.batch, what: event.what })
        }
      }
      return result
    }
  }
  function snapshot() {
    const rows = []
    for (const { kind, what, request, batch, sync, rejected, nativeFinish } of events) {
      const finish = batch?.finish ?? (!batch ? request : null)
      if (!request.exposed && !finish?.exposed && !nativeFinish?.exposed && !(batch && !finish && exposed())) continue
      const problem = rejected ? 'compile rejected' : sync || !batch ? 'sync or unpaired build'
        : batch.problem || (!finish ? 'unfinished build' : '')
      rows.push({ kind, what, request, finish, nativeFinish, problem })
    }
    return { rows, frames, covered: events.filter(e => !e.request.exposed && !['loading', 'second world'].includes(e.request.phase)).length }
  }
  w.__shaderProbe = { attach, native, snapshot }
}

// Frame intervals bracket the request and completion, even when a covered
// request finishes in play. Use the game's long-frame threshold (longFrames.ts).
export function shaderReport({ rows, frames }, { before, after, cores }) {
  const measured = Math.max(before, after) <= cores
  function timing(point) {
    if (!point) return null
    const i = point.frame
    const ms = [frames[i - 1], frames[i], frames[i + 1]]
    const long = n => n > 1000 / 30
    const adjacent = (i - 1 !== point.opening && long(ms[0])) || long(ms[2])
    const hitch = i !== point.opening && (ms[1] > 36 || (long(ms[1]) && adjacent))
    return { ...point, adjacentMs: ms, hitch }
  }
  const builds = rows.map(row => {
    const request = timing(row.request), finish = timing(row.finish), nativeFinish = timing(row.nativeFinish)
    const exposed = [request, finish, nativeFinish].filter(p => p?.exposed)
    let problem = row.problem
    if (exposed.some(p => p.adjacentMs.some(ms => !Number.isFinite(ms)))) problem ||= 'missing frame evidence'
    if (measured && exposed.some(p => p.hitch)) problem ||= 'frame hitch'
    return { what: row.what, request, finish, ...(nativeFinish && { nativeFinish }), problem }
  })
  const failures = builds.filter(b => b.problem)
  const byPhase = {}
  for (const b of failures) (byPhase[b.request.phase] ??= []).push(b.what + ': ' + b.problem)
  const warm = rows.filter(r => r.kind === 'pipeline' && !r.problem).length
  const lines = [
    `late builds ${builds.length}, undrawn async pipelines ${warm}, allowed ${builds.length - failures.length}, failed ${failures.length}; frames ${measured ? 'measured' : 'UNMEASURED (load)'} ${JSON.stringify({ before, after, cores })}`,
    ...builds.map(b => `${b.problem || 'undrawn async warm-up'} ${JSON.stringify(b)}`),
    `built in play ${failures.length} ${JSON.stringify(byPhase)}`,
  ]
  return { builds, failures, lines }
}
