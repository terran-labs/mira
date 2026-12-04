import assert from 'node:assert/strict'
import { mkdir, readdir, readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { cpus, platform, arch } from 'node:os'
import { gzipSync } from 'node:zlib'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'
import { quantile } from './quality-frame-cost.mjs'

const dir = resolve(process.argv[2] ?? '.')
const framesDir = process.argv[3] ? resolve(process.argv[3]) : null
if (framesDir) await mkdir(framesDir, { recursive: true })
const assetFiles = (await readdir(join(dir, 'dist/assets'))).filter(name => name.endsWith('.js'))
const bundles = await Promise.all(assetFiles.map(async name => {
  const bytes = await readFile(join(dir, 'dist/assets', name))
  return { name, bytes: bytes.length, gzipBytes: gzipSync(bytes).length }
}))
const report = { hardware: { cpu: cpus()[0]?.model, platform: platform(), arch: arch(), scope: 'Execution environment only; not evidence of a host-native GPU' }, bundles, backends: [], rows: [], cleanupErrors: [] }
const app = await serveStable({ dir, port: 0 })
let browser
try {
  browser = await chromium.launch({ ...(process.env.MIRA_CHROME ? { executablePath: process.env.MIRA_CHROME } : { channel: 'chrome' }), args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(platform() === 'darwin' ? ['--use-angle=metal'] : [])] })
  report.browser = browser.version()
  for (const backend of ['webgpu', 'webgl']) {
    const outcome = { backend, status: 'running', renderer: null }
    report.backends.push(outcome)
    let context
    const errors = []
    try {
      context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
      const page = await context.newPage()
      page.on('pageerror', error => errors.push(error.message))
      await page.goto(`http://127.0.0.1:${app.server.address().port}/?autoplay=1&vehicle=hovercraft&planet=alpine&seed=4&daydream=0&room=dof-${backend}-${Date.now()}${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 120000 })
      outcome.renderer = await page.evaluate(() => {
        const { game } = window.mira, backend = game.renderer.backend
        const adapter = backend.device?.adapterInfo
        const debug = backend.gl?.getExtension('WEBGL_debug_renderer_info')
        const identity = adapter ? { vendor: adapter.vendor, architecture: adapter.architecture, device: adapter.device, description: adapter.description } : debug ? { vendor: backend.gl.getParameter(debug.UNMASKED_VENDOR_WEBGL), description: backend.gl.getParameter(debug.UNMASKED_RENDERER_WEBGL) } : { description: 'Adapter identity unavailable' }
        const text = Object.values(identity).join(' ')
        return { backend: game.backend, identity, softwareFallback: /swiftshader|llvmpipe|lavapipe|software|softpipe/i.test(text) ? true : null, userAgent: navigator.userAgent, scope: 'Browser renderer in the execution environment; native host GPU not established' }
      })
      if (outcome.renderer.backend !== backend) throw Error(`Requested ${backend} backend unavailable; renderer selected ${outcome.renderer.backend}`)
      const startup = await page.evaluate(() => {
        const { params, game, terrain, camera, player } = window.mira
        game.quality.setAuto(false)
        params.set('bots.count', 0)
        params.set('sun.timeOfDay', 11)
        params.set('sun.dayLength', 0)
        params.set('water.waveHeight', 0)
        let spot
        const size = terrain.wrapSize
        for (let x = -size / 2; x < size / 2 && !spot; x += 24) {
          for (let z = -size / 2; z < size / 2 && !spot; z += 24) {
            const sea = terrain.liquidHeightAt(x, z)
            if (terrain.liquidKindAt(x, z) === 'water' && sea - terrain.heightAt(x, z) > 30) spot = { x, z, sea }
          }
        }
        if (!spot) throw Error('No deep water fixture found')
        const Vector = game.camera.position.constructor
        player.teleport(new Vector(spot.x, spot.sea - 8, spot.z), 0)
        player.body.setBodyType(2, true)
        camera.setCinematicPose(new Vector(spot.x, spot.sea - 8, spot.z), new Vector(spot.x + 60, spot.sea - 14, spot.z + 30), 60)
        window.dofFixture = spot
        return { navigationToPlayingObservedMs: performance.now(), spot }
      })
      for (const level of [0, 2, 3, 5]) {
        await page.evaluate(level => window.mira.game.quality.setLevel(level), level)
        await page.waitForFunction(level => window.mira.game.quality.getQualityState().level === level && !window.mira.game.applyingQuality && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })
        const result = await page.evaluate(async () => {
          const { game, params } = window.mira
          const backend = game.renderer.backend, device = backend.device, gl = backend.gl
          const adapter = device?.adapterInfo, debugRenderer = gl?.getExtension('WEBGL_debug_renderer_info')
          const gpu = adapter ? { vendor: adapter.vendor, architecture: adapter.architecture, device: adapter.device, description: adapter.description } : debugRenderer ? { renderer: gl.getParameter(debugRenderer.UNMASKED_RENDERER_WEBGL), vendor: gl.getParameter(debugRenderer.UNMASKED_VENDOR_WEBGL) } : { description: 'Adapter identity unavailable' }
          const limit = promise => Promise.race([promise, new Promise((_, reject) => setTimeout(() => reject(Error('GPU/frame wait exceeded 5 seconds')), 5000))])
          const frame = () => limit(new Promise(resolve => requestAnimationFrame(resolve)))
          for (let count = 0; count < 60; count++) await frame()
          const originalFrame = game.frame
          const originalBegin = backend.beginRender, originalFinish = backend.finishRender
          const originalTimestamp = backend.initTimestampQuery, originalCreate = backend.createRenderPipeline
          const originalTracking = backend.trackTimestamp
          const savedStrength = params.get('post.underwaterDof').value
          const strength = params.get('post.underwaterDof').def.default
          const native = device ? device.features.has('timestamp-query') : !!backend.disjoint
          const pool = native && device ? device.createQuerySet({ type: 'timestamp', count: 256 }) : null
          const resolveBuffer = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
          const readBuffer = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
          const samples = [], queries = [], labels = [], pacing = []
          let slots = 0, currentName = '', pipelineBuilds = 0, timed = false, pendingQuery = null
          const drain = async () => { if (device) await limit(device.queue.onSubmittedWorkDone()); else gl.finish() }
          game.frame = () => {}
          backend.trackTimestamp = false
          backend.createRenderPipeline = function (...args) { pipelineBuilds++; return originalCreate.apply(this, args) }
          backend.beginRender = function (context) {
            currentName = context.textures?.[0]?.name ?? ''
            const result = originalBegin.call(this, context)
            if (timed && native && gl && currentName.startsWith('Underwater DoF')) {
              pendingQuery = gl.createQuery()
              queries.push({ query: pendingQuery, name: currentName })
              gl.beginQuery(backend.disjoint.TIME_ELAPSED_EXT, pendingQuery)
            }
            return result
          }
          backend.finishRender = function (context) {
            if (pendingQuery && context.textures?.[0]?.name?.startsWith('Underwater DoF')) {
              gl.endQuery(backend.disjoint.TIME_ELAPSED_EXT)
              pendingQuery = null
            }
            return originalFinish.call(this, context)
          }
          backend.initTimestampQuery = function (type, uid, descriptor) {
            if (timed && pool && descriptor) {
              if (slots + 2 > pool.count) throw Error('Timestamp pool exhausted')
              labels.push(currentName)
              descriptor.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: slots++, endOfPassWriteIndex: slots++ }
            }
          }
          try {
            await drain()
            const graphBuilds = game.postChain.builds
            game.frame = originalFrame
            for (const enabled of [false, true, true, false]) {
              params.set('post.underwaterDof', enabled ? strength : 0)
              let previous = await frame()
              for (let count = 0; count < 24; count++) {
                const now = await frame()
                if (document.hidden) throw Error('Cannot measure pacing in a hidden page')
                pacing.push({ enabled, intervalMs: now - previous })
                previous = now
              }
            }
            game.frame = () => {}
            for (const enabled of [false, true, true, false]) {
              params.set('post.underwaterDof', enabled ? strength : 0)
              for (let count = 0; count < 8; count++) { await frame(); originalFrame.call(game) }
              for (let count = 0; count < 24; count++) {
                await frame()
                await drain()
                slots = 0
                labels.length = 0
                timed = count % 4 === 0
                const previousDraw = game.lastDraw
                const start = performance.now()
                originalFrame.call(game)
                const submitted = performance.now()
                await drain()
                const total = performance.now() - start
                if (previousDraw === game.lastDraw) throw Error('Sample did not draw a play frame')
                let passMs = null, spanMs = null
                const passNames = []
                if (timed && pool && slots) {
                  const encoder = device.createCommandEncoder()
                  encoder.resolveQuerySet(pool, 0, slots, resolveBuffer, 0)
                  encoder.copyBufferToBuffer(resolveBuffer, 0, readBuffer, 0, slots * 8)
                  device.queue.submit([encoder.finish()])
                  await limit(readBuffer.mapAsync(GPUMapMode.READ, 0, slots * 8))
                  const stamps = new BigUint64Array(readBuffer.getMappedRange(0, slots * 8))
                  let first = stamps[0], last = stamps[1]
                  passMs = 0
                  for (let index = 0; index < slots; index += 2) {
                    if (stamps[index] === 0n || stamps[index + 1] < stamps[index]) throw Error('Invalid native GPU timestamps')
                    if (stamps[index] < first) first = stamps[index]
                    if (stamps[index + 1] > last) last = stamps[index + 1]
                    if (labels[index / 2].startsWith('Underwater DoF')) {
                      passMs += Number(stamps[index + 1] - stamps[index]) / 1e6
                      passNames.push(labels[index / 2])
                    }
                  }
                  spanMs = Number(last - first) / 1e6
                  readBuffer.unmap()
                } else if (timed && native && gl) {
                  await frame()
                  const deadline = performance.now() + 5000
                  while (queries.some(({ query }) => !gl.getQueryParameter(query, gl.QUERY_RESULT_AVAILABLE))) {
                    if (performance.now() > deadline) throw Error('WebGL timer unavailable after 5 seconds')
                    await frame()
                  }
                  if (!gl.getParameter(backend.disjoint.GPU_DISJOINT_EXT)) {
                    passMs = 0
                    for (const { query, name } of queries) {
                      passMs += gl.getQueryParameter(query, gl.QUERY_RESULT) / 1e6
                      passNames.push(name)
                    }
                  }
                }
                for (const { query } of queries) gl.deleteQuery(query)
                queries.length = 0
                const expectedPasses = enabled && game.quality.getQualityState().level >= 3 ? 2 : 0
                if (timed && native && passMs !== null) assertPasses(passNames, expectedPasses)
                samples.push({ enabled, timed, scriptMs: submitted - start, totalMs: total, passMs, spanMs, passNames })
              }
            }
            if (game.quality.getQualityState().level >= 3) {
              params.set('post.underwaterDof', strength)
              const { camera } = window.mira, spot = window.dofFixture, Vector = game.camera.position.constructor
              for (const submerged of [false, true, false, true]) {
                const height = spot.sea + (submerged ? -8 : 3)
                camera.setCinematicPose(new Vector(spot.x, height, spot.z), new Vector(spot.x + 60, height - 6, spot.z + 30), 60)
                for (let count = 0; count < 30; count++) { await frame(); originalFrame.call(game) }
              }
            }
            if (game.postChain.builds !== graphBuilds || pipelineBuilds) throw Error('Late graph or GPU pipeline builds during measurement or water crossings')
            return { name: game.quality.getQualityState().name, gpu, nativeTimers: native, samples, pacing, pipelineBuilds, graphBuilds, drawingBuffer: { width: game.canvas.width, height: game.canvas.height } }
          } finally {
            game.frame = originalFrame
            params.set('post.underwaterDof', savedStrength)
            backend.beginRender = originalBegin
            backend.finishRender = originalFinish
            backend.initTimestampQuery = originalTimestamp
            backend.createRenderPipeline = originalCreate
            backend.trackTimestamp = originalTracking
            for (const { query } of queries) gl.deleteQuery(query)
            pool?.destroy()
            resolveBuffer?.destroy()
            readBuffer?.destroy()
          }
          function assertPasses(names, expected) {
            if (names.length !== expected || new Set(names).size !== expected) throw Error(`Expected ${expected} isolated DoF passes; got ${names.join(', ')}`)
          }
        })
        const summary = [false, true].map(enabled => {
          const samples = result.samples.filter(sample => sample.enabled === enabled)
          const plain = samples.filter(sample => !sample.timed)
          const gpu = samples.filter(sample => sample.timed && sample.passMs !== null)
          const pacing = result.pacing.filter(sample => sample.enabled === enabled).map(sample => sample.intervalMs)
          return { enabled, frames: plain.length, gpuSamples: gpu.length, totalP50: quantile(plain.map(sample => sample.totalMs), 0.5), totalP95: quantile(plain.map(sample => sample.totalMs), 0.95), isolatedPassP50: quantile(gpu.map(sample => sample.passMs), 0.5), isolatedPassP95: quantile(gpu.map(sample => sample.passMs), 0.95), rafP50: quantile(pacing, 0.5), rafP95: quantile(pacing, 0.95) }
        })
        report.rows.push({ backend, level, renderer: outcome.renderer, ...startup, ...result, summary })
        if (framesDir && level === 3) {
          for (const viewport of [{ width: 1280, height: 720 }, { width: 390, height: 844 }]) {
            await page.setViewportSize(viewport)
            for (const submerged of [true, false]) {
              await page.evaluate(submerged => {
                const { camera, game } = window.mira, spot = window.dofFixture
                const Vector = game.camera.position.constructor
                const height = spot.sea + (submerged ? -8 : 3)
                camera.setCinematicPose(new Vector(spot.x, height, spot.z), new Vector(spot.x + 60, height - 6, spot.z + 30), 60)
              }, submerged)
              await page.waitForTimeout(1500)
              await page.screenshot({ path: join(framesDir, `${backend}-${viewport.width}-${submerged ? 'under' : 'air'}.png`) })
            }
          }
          await page.setViewportSize({ width: 1280, height: 720 })
          await page.evaluate(() => {
            const { camera, game } = window.mira, spot = window.dofFixture, Vector = game.camera.position.constructor
            camera.setCinematicPose(new Vector(spot.x, spot.sea - 8, spot.z), new Vector(spot.x + 60, spot.sea - 14, spot.z + 30), 60)
          })
        }
        assert.deepEqual(errors, [])
      }
      outcome.status = 'complete'
    } catch (error) {
      recordFailure(outcome, error, errors)
      outcome.completedLevels = report.rows.filter(row => row.backend === backend).map(row => row.level)
    } finally {
      try { await context?.close() }
      catch (error) { recordFailure(outcome, error, errors) }
    }
  }
} catch (error) {
  recordFailure(report, error)
} finally {
  for (const close of [() => browser?.close(), () => app.close()]) {
    try { await close() }
    catch (error) { report.cleanupErrors.push(String(error)); process.exitCode = 1 }
  }
  report.status = report.status ?? (report.backends.some(backend => backend.status === 'failed') || report.cleanupErrors.length ? 'failed' : report.backends.length === 2 && report.backends.every(backend => backend.status === 'complete') ? 'complete' : 'incomplete')
  console.log(JSON.stringify(report, null, 2))
}

function recordFailure(target, error, pageErrors = []) {
  const reason = String(error?.stack ?? error)
  const unavailable = text => /valid external Instance reference no longer exists|GPU device (?:was )?lost|device (?:was )?lost|requested \w+ backend unavailable|no available (?:GPU )?adapter|WebGPU (?:is )?(?:unavailable|not supported)/i.test(text)
  const environmentFailure = unavailable(reason) && pageErrors.every(unavailable)
  if (target.status === 'failed') {
    target.additionalErrors = [...(target.additionalErrors ?? []), reason]
    return
  }
  target.status = environmentFailure ? 'unavailable' : 'failed'
  target.reason = reason
  target.pageErrors = [...pageErrors]
  if (!environmentFailure) process.exitCode = 1
  else if (process.exitCode !== 1) process.exitCode = 2
}
