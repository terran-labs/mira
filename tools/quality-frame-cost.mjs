// Run from a checkout with dependencies: tools/heavy.sh node tools/quality-frame-cost.mjs [built checkout or release snapshot]
// Prints a Markdown table for release notes. Timing values are observations. No performance thresholds.
// To compare a setting, MIRA_FRAME_COST_PARAMS='{"sky.planetaryAtmo":1}' sets parameters after the rig's own, and
// MIRA_FRAME_COST_SKY=1 tilts the fixed camera up so the sky fills most of the frame. Both are named in the table's first line.
// MIRA_FRAME_COST_PASSES=1 adds the GPU time of each render pass (tools/lib/pass-gpu-time.mjs), WebGPU only.
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { cpus, loadavg } from 'node:os'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'
import { passGpuTimes, summarisePasses } from './lib/pass-gpu-time.mjs'

export const DEFAULT_BACKENDS = ['webgpu', 'webgl']
export const DEFAULT_LEVELS = [0, 1, 2, 3, 4, 5]

/** Return the quantile of numeric samples rounded to two decimals, or null when empty. */
export function quantile(values, fraction) {
  if (!values?.length) return null
  const ordered = values.toSorted((a, b) => a - b)
  return Number(ordered[Math.ceil(ordered.length * fraction) - 1].toFixed(2))
}

const fmt = (value) => (value === null || value === undefined ? 'n/a' : Number(value).toFixed(2))

/**
 * Measure settled night frame cost on a built checkout or frozen snapshot across backends and quality levels.
 * `onLevel(page, level, backend)`, when given, is awaited after each level's sample block, in the same page,
 * scene and pose, while nothing else is sampling. An object of arrays it returns ({ name: [ms, ...] }) is
 * collected on the row as `passes`; each level is visited twice and the two visits' arrays are joined.
 * `params` are set again after every change of level, because a level's preset writes its own rows over
 * them (post.clouds, weather.cloudShadows and the like), and an id the build does not know stops the run:
 * either would otherwise measure the build against itself and call it a comparison.
 * `watch` lists parameter ids whose values in effect are read back with each row's `facts` (canvas size,
 * pixel ratio, resolution rung and post tier), so a row says what was drawn, not what was asked for.
 */
export async function measureSnapshot({ dir = '.', browser: passedBrowser = null, backends = DEFAULT_BACKENDS, levels = DEFAULT_LEVELS, params: extraParams = {}, sky = false, onLevel = null, watch = [] } = {}) {
  const release = await readFile(join(dir, 'dist/build.json'), 'utf8').then(JSON.parse).catch(() => ({}))
  const app = await serveStable({ dir, port: 0 })
  const rows = new Map()
  const loads = [loadavg()[0]]
  const ownBrowser = !passedBrowser
  const browser = passedBrowser ?? await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const defaultOrder = [0, 3, 1, 4, 2, 5]
  const order = [
    ...defaultOrder.filter((l) => levels.includes(l)),
    ...levels.filter((l) => !defaultOrder.includes(l)),
  ]
  try {
    for (const backend of backends) {
      const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', (error) => errors.push(error.message))
      try {
        await page.goto(`http://127.0.0.1:${app.server.address().port}/?planet=alpine&seed=4&autoplay=1&vehicle=buggy&daydream=0&room=bench-${backend}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
        await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet?.isHost, null, { timeout: 90000 })
        assert.equal(await page.evaluate(() => window.mira.game.backend), backend)
        await page.evaluate(({ extraParams, sky }) => {
          const { params, game } = window.mira
          window.frameCostSky = sky
          game.quality.setAuto(false)
          // Disable the 60 Hz default frame-rate cap so every sampled rAF draws an ordinary frame on 120 Hz displays.
          params.set('gfx.frameCap', 0)
          // Measure settled presets. The manual transition veil starts asynchronous
          // preparation for other variants, which can continue into the next block.
          game.quality.manualChange = (_level, apply) => apply()
          params.set('bots.keepCount', true)
          params.set('bots.fleet', 1)
          params.set('bots.count', 4)
          params.set('sun.timeOfDay', 23)
          params.set('sun.dayLength', 0)
          for (const id of Object.keys(extraParams)) if (!params.get(id)) throw Error(`This build has no parameter ${id}`)
          for (const [id, value] of Object.entries(extraParams)) params.set(id, value)
        }, { extraParams, sky })
        await page.waitForFunction(() => {
          const { bots, materialize } = window.mira
          return bots.vehicles.length === 4 && bots.vehicles.every((v) => !materialize.isMaterializing(v))
        }, null, { timeout: 120000 })
        // An immobile driver eventually requests rescue and teleports out of the fixture.
        // Park the drivers for this local page. Vehicle rendering and world updates keep running.
        await page.evaluate(() => {
          const { game, bots } = window.mira
          for (const brain of bots.brainList) game.remove(brain, false)
        })
        const placeActors = () => {
          const { terrain, bots, player, camera } = window.mira
          const pad = terrain.spawnPoint(0).position
          const place = (x, z, height) => pad.clone().set(pad.x + x, terrain.heightAt(pad.x + x, pad.z + z) + height, pad.z + z)
          for (const [i, vehicle] of [player, ...bots.vehicles].entries()) {
            vehicle.teleport(place((i - 2) * 6, (i % 2) * 4, 2), 0)
            vehicle.body.setBodyType(2, true) // Rapier position-based kinematic body
          }
          camera.setCinematicPose(place(0, 32, 8), place(0, 2, window.frameCostSky ? 30 : 2), 60)
        }
        const byLevel = new Map()
        for (const level of [...order, ...order.toReversed()]) {
          await page.evaluate((l) => window.mira.game.quality.setLevel(l), level)
          await page.waitForFunction((l) => window.mira.game.quality.governor.level === l && !document.querySelector('.quality-change-veil'), level, { timeout: 90000 })
          // The level's preset has just been applied: put the compared settings back on top of it.
          await page.evaluate(async (extraParams) => {
            for (const [id, value] of Object.entries(extraParams)) window.mira.params.set(id, value)
            // A setting that rebuilds shaders raises the settings veil a moment after it is set.
            for (let i = 0; i < 3; i++) await new Promise((resolve) => requestAnimationFrame(resolve))
          }, extraParams)
          // Such a setting (sky.paintedDeck, issue 954) is prepared behind the veil: measure only once it is down.
          await page.waitForFunction(() => {
            const { game } = window.mira
            return !document.querySelector('.quality-change-veil') && !game.applyingQuality && !game.holdDraws
          }, null, { timeout: 90000 })
          const applied = await page.evaluate((extraParams) => Object.entries(extraParams)
            .filter(([id, value]) => window.mira.params.get(id).value !== value).map(([id, value]) => `${id} is ${window.mira.params.get(id).value}, wanted ${value}`), extraParams)
          if (applied.length) console.error(backend, 'level', level, 'settings not in effect as asked (clamped or snapped?):', applied.join('; '))
          await page.evaluate(placeActors)
          const block = await page.evaluate(async (watch) => {
            const { game, bots } = window.mira
            const frame = () => new Promise((resolve) => requestAnimationFrame(resolve))
            for (let i = 0; i < 60; i++) await frame()
            const actors = bots.vehicles.map((v) => ({ id: v.object.id, pos: v.body.translation() }))
            const b = game.renderer.backend
            const gl = b.gl
            const transitionError = gl?.getError()
            const pixel = new Uint8Array(4)
            // Three may leave a floating point read framebuffer bound after a post pass.
            // Read the presented color buffer and restore the binding Three is tracking.
            const readCanvas = () => {
              const saved = gl.getParameter(gl.READ_FRAMEBUFFER_BINDING)
              if (saved) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, null)
              try { gl.readPixels(0, 0, 1, 1, gl.RGBA, gl.UNSIGNED_BYTE, pixel) }
              finally { if (saved) gl.bindFramebuffer(gl.READ_FRAMEBUFFER, saved) }
            }
            const drain = b.device ? () => b.device.queue.onSubmittedWorkDone()
              : readCanvas
            const nativeTimer = b.device?.features.has('timestamp-query') || b.disjoint
            const original = game.frame, tracking = b.trackTimestamp
            // Read the actual first-to-last pass span. Adding individual pass durations
            // double counts GPU work on hardware that overlaps vertex and fragment stages.
            const device = b.device
            const pool = nativeTimer && device ? device.createQuerySet({ type: 'timestamp', count: 256 }) : null
            const resBuf = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
            const read = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
            const init = b.initTimestampQuery
            let slots = 0
            const stamp = (type, uid, descriptor) => {
              if (slots >= pool.count) throw Error('Too many passes for this timestamp sample')
              descriptor.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: slots++, endOfPassWriteIndex: slots++ }
            }
            const script = [], tail = [], full = [], gpu = []
            // Three keeps its normal animation clock. Between samples no other game draw
            // may submit work to this queue. Drain the previous frame before timing this one.
            game.frame = () => {}
            try {
              await drain()
              for (let i = 0; i < 60; i++) {
                await frame()
                const timerFrame = i % 5 === 4
                const timedPasses = timerFrame && nativeTimer
                b.trackTimestamp = false
                slots = 0
                b.initTimestampQuery = timedPasses && pool ? stamp : init
                const query = timedPasses && !device ? b.gl.createQuery() : null
                if (query) b.gl.beginQuery(b.disjoint.TIME_ELAPSED_EXT, query)
                const previous = game.lastDraw
                const start = performance.now()
                original.call(game)
                const submitted = performance.now()
                if (query) b.gl.endQuery(b.disjoint.TIME_ELAPSED_EXT)
                if (previous === game.lastDraw || document.hidden || game.holdDraws || game.applyingQuality)
                  throw Error('The sampled game callback did not draw an ordinary play frame')
                await drain()
                const finished = performance.now()
                if (timedPasses && slots) {
                  const encoder = device.createCommandEncoder()
                  encoder.resolveQuerySet(pool, 0, slots, resBuf, 0)
                  encoder.copyBufferToBuffer(resBuf, 0, read, 0, slots * 8)
                  device.queue.submit([encoder.finish()])
                  await read.mapAsync(GPUMapMode.READ, 0, slots * 8)
                  const stamps = new BigUint64Array(read.getMappedRange(0, slots * 8))
                  let first = stamps[0], last = stamps[1]
                  for (let j = 2; j < slots; j += 2) {
                    if (stamps[j] < first) first = stamps[j]
                    if (stamps[j + 1] > last) last = stamps[j + 1]
                  }
                  if (first > 0n && last > first) gpu.push(Number(last - first) / 1e6)
                  read.unmap()
                } else if (query) {
                  // WebGL query availability updates after control returns to the browser.
                  await frame()
                  if (b.gl.getQueryParameter(query, b.gl.QUERY_RESULT_AVAILABLE) && !b.gl.getParameter(b.disjoint.GPU_DISJOINT_EXT)) {
                    const ms = b.gl.getQueryParameter(query, b.gl.QUERY_RESULT) / 1e6
                    if (ms > 0) gpu.push(ms)
                  }
                  b.gl.deleteQuery(query)
                } else if (!timerFrame) {
                  script.push(submitted - start)
                  tail.push(finished - submitted)
                  full.push(finished - start)
                }
              }
            } finally {
              game.frame = original
              b.trackTimestamp = tracking
              b.initTimestampQuery = init
              pool?.destroy()
              resBuf?.destroy()
              read?.destroy()
            }
            if (gl) {
              const error = gl.getError()
              if (error !== gl.NO_ERROR) throw Error('WebGL measurement failed with code ' + error)
            }
            if (actors.length !== 4 || bots.vehicles.length !== 4 || bots.vehicles.some((v, i) => {
              const p = v.body.translation(), a = actors[i]
              return v.object.id !== a.id || !v.object.visible || Math.hypot(p.x - a.pos.x, p.y - a.pos.y, p.z - a.pos.z) > 0.1
            })) throw Error('The four parked bot vehicles must remain in formation and visible')
            const state = game.quality.getQualityState(), canvas = game.renderer.domElement
            const facts = { canvas: `${canvas.width}x${canvas.height}`, pixelRatio: state.pixelRatio, devicePixelRatio: state.devicePixelRatio,
              resolution: state.resolution, rung: state.rung, boosted: state.boosted, postTier: state.postTier,
              params: Object.fromEntries(watch.map((id) => [id, window.mira.params.get(id)?.value ?? null])) }
            return { transitionError, name: state.name, script, tail, full, gpu, facts,
              pools: game.scene.userData.vehicleEffects?.pools }
          }, watch)
          const samples = byLevel.get(level) ?? { script: [], tail: [], full: [], gpu: [], passes: null }
          for (const metric of ['script', 'tail', 'full', 'gpu']) samples[metric].push(...block[metric])
          const extra = onLevel ? await onLevel(page, level, backend) : null
          if (extra) {
            samples.passes ??= {}
            for (const [name, values] of Object.entries(extra)) (samples.passes[name] ??= []).push(...values)
          }
          samples.facts = block.facts
          byLevel.set(level, samples)
          console.error(backend, block.name, block.script.length, 'sampled frames;', block.gpu.length, 'native GPU samples;', block.pools, 'ground pools')
          if (block.transitionError) console.error(backend, block.name, 'GL error present before sampling:', block.transitionError)
          rows.set(level, { ...rows.get(level), name: block.name, [backend]: samples })
          loads.push(loadavg()[0])
        }
        assert.deepEqual(errors, [])
      } finally {
        await page.context().close().catch(() => {})
      }
    }
    const measuredRows = []
    for (const backend of backends) {
      const label = backend === 'webgpu' ? 'WebGPU' : 'WebGL 2'
      for (const level of [...levels].sort((a, b) => a - b)) {
        const row = rows.get(level), s = row[backend]
        measuredRows.push({
          backend,
          label,
          level,
          name: row.name,
          scriptP50: quantile(s.script, 0.5),
          tailP50: quantile(s.tail, 0.5),
          totalP50: quantile(s.full, 0.5),
          totalP95: quantile(s.full, 0.95),
          gpuSpanP50: quantile(s.gpu, 0.5),
          raw: { script: s.script, tail: s.tail, full: s.full, gpu: s.gpu },
          passes: s.passes,
          facts: s.facts,
        })
      }
    }
    return {
      dir,
      release,
      browserVersion: browser.version(),
      cpuModel: cpus()[0].model,
      platform: process.platform,
      arch: process.arch,
      loads,
      loadMin: Math.min(...loads),
      loadMax: Math.max(...loads),
      variant: [...Object.entries(extraParams).map(([id, value]) => `${id} ${value}`), ...(sky ? ['camera tilted to the sky'] : [])].join(', '),
      rows: measuredRows,
    }
  } finally {
    if (ownBrowser) await browser.close()
    await app.close()
  }
}

/** Render the classic single-version frame-cost Markdown table for release checks and notes. */
export function formatSingleVersionTable(measurement) {
  const { release, browserVersion, cpuModel, platform, arch, loadMin, loadMax, rows, variant } = measurement
  const lines = [
    `Frame cost (ms), ${release.version ?? 'local build'}. Chrome ${browserVersion}, ${cpuModel}, ${platform} ${arch}, 1280×720 DPR 1. Alpine seed 4, 23:00, four parked mixed bots${variant ? `, ${variant}` : ''}. Sampled load ${loadMin.toFixed(1)} to ${loadMax.toFixed(1)}.`,
    '| Backend | Quality | Script p50 | GPU tail p50 | Total p50 | Total p95 | GPU span p50 |',
    '|---|---|---:|---:|---:|---:|---:|',
    ...rows.map((r) => `| ${[r.label, r.name, fmt(r.scriptP50), fmt(r.tailP50), fmt(r.totalP50), fmt(r.totalP95), fmt(r.gpuSpanP50)].join(' | ')} |`),
    '96 frames per row in two interleaved blocks. Total runs from game callback start to GPU completion, excluding display pacing. Tail includes WebGPU queue notification or a one-pixel WebGL readback. Native GPU span includes gaps between passes and uses separate timed frames where supported.',
  ]
  return lines.join('\n')
}

/** Render each row's per-pass GPU medians, slowest first, with the cloud passes summed. Empty when none were taken. */
export function formatPassTable(measurement) {
  const lines = []
  for (const r of measurement.rows) {
    const summary = summarisePasses(r.passes)
    if (!summary) continue
    lines.push('', `GPU time per pass (ms, p50), ${r.label} ${r.name}. Passes overlap on Apple GPUs, so the lines do not add up to the frame.`,
      '| Pass | p50 | Frames |', '|---|---:|---:|',
      ...summary.rows.map((p) => `| ${p.name} | ${fmt(p.p50)} | ${p.frames} |`))
    if (summary.cloudPasses.length) lines.push(`Cloud passes together (${summary.cloudPasses.join(', ')}): ${fmt(summary.cloudP50)} ms p50.`)
  }
  return lines.join('\n')
}

async function main() {
  // The snapshot's room server logs connections. Keep stdout pasteable as Markdown.
  const report = console.log
  console.log = console.error
  try {
    const dir = process.argv[2] ?? '.'
    const passes = process.env.MIRA_FRAME_COST_PASSES === '1'
    const measurement = await measureSnapshot({ dir, params: JSON.parse(process.env.MIRA_FRAME_COST_PARAMS ?? '{}'), sky: process.env.MIRA_FRAME_COST_SKY === '1', onLevel: passes ? (page, _level, backend) => (backend === 'webgpu' ? passGpuTimes(page) : null) : null })
    report(formatSingleVersionTable(measurement))
    if (passes) report(formatPassTable(measurement))
  } finally {
    console.log = report
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  await main()
}
