// GPU time of each render and compute pass, read from WebGPU timestamp queries on a running page.
//
// A whole-frame number moves with everything else on a shared machine. One pass's own GPU time moves far
// less, so a change to the clouds can be costed by the passes it touches (issue 709: every cloud change
// since 15 December shipped with frame cost unmeasured for want of a quiet machine).
//
// Use it as the `onLevel` hook of measureSnapshot (tools/quality-frame-cost.mjs):
//   measureSnapshot({ dir, levels: [2, 3], backends: ['webgpu'], onLevel: (page) => passGpuTimes(page) })
// Each row then carries `passes`: { 'pass name': [ms, ms, ...] }, one entry per sampled frame.
// tools/pass-cost-pair.mjs is the paired run built on it.
//
// The page is not changed: nothing here ships in the game. It hooks the renderer of a production bundle
// from outside, so it finds passes by what survives minification: the name of the texture a pass draws
// into, the names of the materials it draws and the names of the compute nodes it runs. A pass with none
// is reported by its size, so an unnamed pass is still seen and can be given a name in the game later.
//
// Limits, stated so no number is over-read:
// - Apple GPUs overlap passes. The times do not add up to the frame; compare a pass with the same pass.
// - Work blended inside a larger pass (the sky dome, cloud shadow on the ground and aerial haze in the
//   scene pass; cloud in the final composite) cannot be separated here. Cost it by running the scene pass
//   with the setting off and on (two arms of pass-cost-pair.mjs).
// - 'frame span' is first pass start to last pass end. Three submits each pass on its own, so on a fast GPU
//   the span includes the script time between passes. 'pass sum' is the passes alone.
// - WebGL has no per-pass timer here: the result is null.

/** True for a pass that belongs to the volumetric clouds, by the names the game gives them. */
export const isCloudPass = (name) => /cloud/i.test(name)

/** Lines of a sample that are not single passes. */
export const TOTAL_LINES = ['frame span', 'pass sum']

/**
 * Time every pass of `frames` ordinary game frames. Resolves to { times: { name: ms[] }, catalogue }, or null
 * where the backend has no timestamp queries. `catalogue[name]` says what the name stands for: its kind
 * (render or compute), target, size, draw count and the first material names, from the last sampled frame.
 * Call it while nothing else is sampling the page.
 */
export async function passGpuSample(page, { frames = 24 } = {}) {
  return page.evaluate(async (frames) => {
    const { game } = window.mira
    const renderer = game.renderer, b = renderer.backend, device = b.device
    if (!device?.features.has('timestamp-query')) return null
    const nextFrame = () => new Promise((resolve) => requestAnimationFrame(resolve))
    const drain = () => device.queue.onSubmittedWorkDone()
    const count = 512
    const pool = device.createQuerySet({ type: 'timestamp', count })
    const resolved = device.createBuffer({ size: count * 8, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const read = device.createBuffer({ size: count * 8, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const original = game.frame, tracking = b.trackTimestamp, init = b.initTimestampQuery
    // Each backend method is wrapped on the instance and put back exactly as it was found.
    const restore = []
    const wrap = (method, around) => {
      const own = Object.hasOwn(b, method), inner = b[method]
      b[method] = function (...args) { around(...args); return inner.apply(this, args) }
      restore.push(() => { if (own) b[method] = inner; else delete b[method] })
    }
    /** The passes of the frame being drawn, in order, and the render context the backend is beginning. */
    let passes = [], context = null
    const stamp = (type, _uid, descriptor) => {
      if (passes.length * 2 + 2 > count) throw Error('Too many passes for one timestamp sample')
      const compute = type === 'compute'
      const target = compute ? null : context?.renderTarget ?? null
      const texture = compute ? null : context?.textures?.[0] ?? target?.texture ?? null
      passes.push({
        kind: compute ? 'compute' : 'render',
        // A context with no textures draws to the canvas. An unnamed target while the game has none set is
        // the renderer's own output buffer.
        target: compute ? '' : !context || context.textures === null ? 'canvas' : (texture?.name || (renderer.getRenderTarget() ? '' : 'output buffer')),
        size: compute ? 'compute' : target ? `${target.width}x${target.height}` : 'canvas',
        materials: new Set(),
        draws: 0,
      })
      descriptor.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: passes.length * 2 - 2, endOfPassWriteIndex: passes.length * 2 - 1 }
    }
    const nameOf = (pass) => {
      const named = [...pass.materials].filter(Boolean)
      if (pass.kind === 'compute') return `compute: ${named.join(' + ') || 'unnamed'}`
      // A full-screen pass draws one named material: that is the better name (two passes can share a target).
      if (pass.draws === 1 && named.length === 1) return named[0]
      if (pass.target) return pass.target
      return `unnamed ${pass.size}${pass.draws === 1 ? ', one draw' : ''}`
    }
    const times = {}, catalogue = {}
    game.frame = () => {}
    try {
      wrap('beginRender', (renderContext) => { context = renderContext })
      wrap('draw', (renderObject) => {
        const pass = passes[passes.length - 1]
        if (pass) { pass.draws++; pass.materials.add(renderObject.material?.name ?? '') }
      })
      wrap('compute', (_group, computeNode) => {
        const pass = passes[passes.length - 1]
        if (pass) { pass.draws++; pass.materials.add(computeNode?.name ?? '') }
      })
      await drain()
      for (let i = 0; i < frames; i++) {
        await nextFrame()
        passes = []
        context = null
        b.trackTimestamp = false
        b.initTimestampQuery = stamp
        const previous = game.lastDraw
        try { original.call(game) } finally { b.initTimestampQuery = init }
        if (previous === game.lastDraw || document.hidden || game.holdDraws || game.applyingQuality)
          throw Error('The sampled game callback did not draw an ordinary play frame')
        await drain()
        const slots = passes.length * 2
        if (!slots) continue
        const encoder = device.createCommandEncoder()
        encoder.resolveQuerySet(pool, 0, slots, resolved, 0)
        encoder.copyBufferToBuffer(resolved, 0, read, 0, slots * 8)
        device.queue.submit([encoder.finish()])
        await read.mapAsync(GPUMapMode.READ, 0, slots * 8)
        const stamps = new BigUint64Array(read.getMappedRange(0, slots * 8))
        // A name drawn twice in a frame (a ping-pong blur, two cameras) is one line: its passes summed.
        const frame = {}
        let first = 0n, last = 0n, sum = 0, valid = true
        for (const [j, pass] of passes.entries()) {
          const begin = stamps[j * 2], end = stamps[j * 2 + 1]
          if (begin === 0n || end < begin) { valid = false; break }
          if (first === 0n || begin < first) first = begin
          if (end > last) last = end
          const name = nameOf(pass), ms = Number(end - begin) / 1e6
          frame[name] = (frame[name] ?? 0) + ms
          sum += ms
        }
        read.unmap()
        if (!valid) continue
        // First pass start to last pass end, the same span the whole-frame GPU number uses.
        frame['frame span'] = Number(last - first) / 1e6
        frame['pass sum'] = sum
        for (const [name, ms] of Object.entries(frame)) (times[name] ??= []).push(ms)
        for (const pass of passes) {
          const name = nameOf(pass), seen = catalogue[name]
          const entry = { kind: pass.kind, target: pass.target, size: pass.size, draws: pass.draws, materials: [...pass.materials].filter(Boolean).slice(0, 6), passes: 1 }
          // Two passes under one name in this frame: count them, keep the first one's description.
          catalogue[name] = seen?.frame === i ? { ...seen, passes: seen.passes + 1, draws: seen.draws + pass.draws } : { ...entry, frame: i }
        }
      }
    } finally {
      game.frame = original
      b.trackTimestamp = tracking
      b.initTimestampQuery = init
      for (const undo of restore.reverse()) undo()
      pool.destroy()
      resolved.destroy()
      read.destroy()
    }
    return { times, catalogue }
  }, frames)
}

/** The times alone, { name: ms[] } or null: the shape measureSnapshot's `onLevel` collects. */
export async function passGpuTimes(page, options) {
  return (await passGpuSample(page, options))?.times ?? null
}

/** Median of each pass and of the cloud passes together, for a table. `passes` is passGpuTimes' result. */
export function summarisePasses(passes) {
  if (!passes) return null
  const median = (values) => {
    const ordered = values.toSorted((a, b) => a - b)
    return ordered.length ? Number(ordered[Math.ceil(ordered.length / 2) - 1].toFixed(3)) : null
  }
  const rows = Object.entries(passes).map(([name, ms]) => ({ name, frames: ms.length, p50: median(ms) }))
  const cloud = Object.entries(passes).filter(([name]) => isCloudPass(name))
  // Sum the cloud passes frame by frame, over the frames every one of them was drawn in.
  const shared = Math.min(...cloud.map(([, ms]) => ms.length))
  const cloudSum = cloud.length && Number.isFinite(shared)
    ? Array.from({ length: shared }, (_, i) => cloud.reduce((sum, [, ms]) => sum + ms[i], 0))
    : []
  return { rows: rows.sort((a, b) => (b.p50 ?? 0) - (a.p50 ?? 0)), cloudP50: median(cloudSum), cloudPasses: cloud.map(([name]) => name) }
}
