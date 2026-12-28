// GPU time of each render pass, read from WebGPU timestamp queries on a running page.
//
// A whole-frame number moves with everything else on a shared machine. One pass's own GPU time moves far
// less, so a change to the clouds can be costed by the passes it touches (issue 709: every cloud change
// since 15 December shipped with frame cost unmeasured for want of a quiet machine).
//
// Use it as the `onLevel` hook of measureSnapshot (tools/quality-frame-cost.mjs):
//   measureSnapshot({ dir, levels: [2, 3], backends: ['webgpu'], onLevel: (page) => passGpuTimes(page) })
// Each row then carries `passes`: { 'pass name': [ms, ms, ...] }, one entry per sampled frame.
//
// The page is not changed: nothing here ships in the game. It hooks the renderer of a production bundle
// from outside, so it finds passes by what survives minification: the name of the texture a pass draws
// into and the names of the materials it draws. A pass with neither is reported by its size, so an
// unnamed pass is still seen and can be given a name in the game later.
//
// Limits, stated so no number is over-read:
// - Apple GPUs overlap passes. The times do not add up to the frame; compare a pass with the same pass.
// - Cloud that is blended inside a larger pass (the final composite, the upscaler) cannot be separated.
//   The march and the history resolve have targets of their own and can.
// - WebGL has no per-pass timer here: the result is null.

/** True for a pass that belongs to the volumetric clouds, by the names the game gives them. */
export const isCloudPass = (name) => /cloud/i.test(name)

/**
 * Time every render pass of `frames` ordinary game frames. Resolves to { name: ms[] }, or null where the
 * backend has no timestamp queries. Call it while nothing else is sampling the page.
 */
export async function passGpuTimes(page, { frames = 24 } = {}) {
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
    const ownDraw = Object.hasOwn(b, 'draw'), draw = b.draw
    /** The passes of the frame being drawn, in order. */
    let passes = []
    const stamp = (...args) => {
      const descriptor = args.at(-1) // r188 dropped the leading query type.
      if (passes.length * 2 + 2 > count) throw Error('Too many passes for one timestamp sample')
      const target = renderer.getRenderTarget()
      const texture = target?.textures?.[0] ?? target?.texture
      passes.push({
        target: target ? (texture?.name || '') : 'canvas',
        size: target ? `${target.width}x${target.height}` : 'canvas',
        materials: new Set(),
        draws: 0,
      })
      descriptor.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: passes.length * 2 - 2, endOfPassWriteIndex: passes.length * 2 - 1 }
    }
    const nameOf = (pass) => {
      const named = [...pass.materials].filter(Boolean)
      // A full-screen pass draws one named material: that is the better name (two passes can share a target).
      if (pass.draws === 1 && named.length === 1) return named[0]
      if (pass.target) return pass.target
      return `unnamed ${pass.size}${pass.draws === 1 ? ', one draw' : ''}`
    }
    const out = {}
    game.frame = () => {}
    try {
      b.draw = function (renderObject, info) {
        const pass = passes[passes.length - 1]
        if (pass) { pass.draws++; pass.materials.add(renderObject.material?.name ?? '') }
        return draw.call(this, renderObject, info)
      }
      await drain()
      for (let i = 0; i < frames; i++) {
        await nextFrame()
        passes = []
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
        let first = 0n, last = 0n, valid = true
        for (const [j, pass] of passes.entries()) {
          const begin = stamps[j * 2], end = stamps[j * 2 + 1]
          if (begin === 0n || end < begin) { valid = false; break }
          if (first === 0n || begin < first) first = begin
          if (end > last) last = end
          const name = nameOf(pass)
          frame[name] = (frame[name] ?? 0) + Number(end - begin) / 1e6
        }
        read.unmap()
        if (!valid) continue
        // First pass start to last pass end, the same span the whole-frame GPU number uses.
        frame['frame span'] = Number(last - first) / 1e6
        for (const [name, ms] of Object.entries(frame)) (out[name] ??= []).push(ms)
      }
    } finally {
      game.frame = original
      b.trackTimestamp = tracking
      b.initTimestampQuery = init
      if (ownDraw) b.draw = draw
      else delete b.draw
      pool.destroy()
      resolved.destroy()
      read.destroy()
    }
    return out
  }, frames)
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
