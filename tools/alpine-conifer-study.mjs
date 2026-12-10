import { writeFile, mkdir } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'
import { quantile } from './quality-frame-cost.mjs'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', output = '/tmp/mira-conifer-study', platform = 'desktop'] = process.argv.slice(2)
const phone = platform === 'phone-viewport'
const level = phone ? 2 : 3
const time = new Date('2026-12-10T19:38:00Z')
await mkdir(output, { recursive: true })
const app = await serveStable({ dir, port: 0, channel: 'beta' })
let browser
const rows = []

async function driveContact(page, framePath) {
  const report = await page.evaluate(async () => {
    const { game, player, terrain, camera } = window.mira
    const V = game.camera.position.constructor
    const Q = game.camera.quaternion.constructor
    const M = game.camera.matrix.constructor
    const candidates = []
    const matrix = new M()
    const sampleFrames = async count => {
      for (let i = 0; i < count; i++) await new Promise(requestAnimationFrame)
    }
    // Pick a legible low limb beside reasonably level ground. Each candidate uses the
    // actual instance transform that also positioned the spring collider.
    for (const mesh of terrain.trees.coniferStudyLimbs) {
      for (let slot = 0; slot < mesh.count; slot++) {
        mesh.getMatrixAt(slot, matrix)
        const anchor = new V(0, 0, 0).applyMatrix4(matrix)
        const mid = new V(1.17, 0.18, 0).applyMatrix4(matrix)
        const twig = new V(3.52, 0.45, 0.2).applyMatrix4(matrix)
        const axis = mid.clone().sub(anchor)
        const cross = new V(-axis.z, 0, axis.x).normalize()
        const sight = mid.clone().addScaledVector(cross, 8)
        const base = terrain.heightAt(sight.x, sight.z)
        const center = terrain.heightAt(mid.x, mid.z)
        const twigGround = terrain.heightAt(twig.x, twig.z)
        if (mid.y - center < 0.6 || mid.y - center > 1.75 || Math.abs(base - center) > 0.6
            || Math.abs(twigGround - center) > 0.95) continue
        const d = Math.hypot(anchor.x - 186, anchor.z - 92.8)
        candidates.push({ mesh, slot, anchor, mid, twig, cross, d })
      }
    }
    const trees = terrain.data.trees
    function approachIsClear(candidate) {
      const { anchor, mid, twig, cross } = candidate
      for (let i = 0; i < trees.length; i += 5) {
        const x = trees[i], z = trees[i + 2]
        if (Math.hypot(x - anchor.x, z - anchor.z) < 0.1) continue
        for (const target of [anchor, mid, twig]) {
          const dx = x - target.x, dz = z - target.z
          const along = dx * cross.x + dz * cross.z
          if (along > -5 && along < 10 && Math.abs(dx * cross.z - dz * cross.x) < 5) return false
        }
      }
      return true
    }
    const first = candidates.sort((a, b) => a.d - b.d).find(approachIsClear)
    if (!first) return { status: 'no low limb on level ground' }
    const { mesh, slot, anchor, mid, twig, cross } = first
    const rotate = new Q(), rest = new Q(), pos = new V(), size = new V()
    mesh.getMatrixAt(slot, matrix)
    matrix.decompose(pos, rest, size)
    const run = async (name, target, fromDistance) => {
      const start = target.clone().addScaledVector(cross, fromDistance)
      const heading = Math.atan2(start.x - target.x, start.z - target.z)
      start.y = terrain.heightAt(start.x, start.z) + 1.15
      camera.clearCinematicPose()
      player.teleport(start, heading)
      await sampleFrames(55)
      const input = game.input.external
      const initial = player.body.translation()
      let peakBend = 0, closest = Infinity
      for (let frame = 0; frame < 160; frame++) {
        input.y = 0.32
        await new Promise(requestAnimationFrame)
        const p = player.body.translation()
        closest = Math.min(closest, Math.hypot(p.x - target.x, p.z - target.z))
        mesh.getMatrixAt(slot, matrix)
        matrix.decompose(pos, rotate, size)
        peakBend = Math.max(peakBend, rotate.angleTo(rest))
        const crossed = (p.x - target.x) * cross.x + (p.z - target.z) * cross.z < -3.2
        if (crossed) break
      }
      input.y = 0
      input.brakes = true
      const finish = player.body.translation()
      const forwardMetres = (initial.x - finish.x) * cross.x + (initial.z - finish.z) * cross.z
      const leave = start.clone().addScaledVector(cross, 6)
      leave.y = terrain.heightAt(leave.x, leave.z) + 1.15
      player.teleport(leave, heading)
      await sampleFrames(100)
      mesh.getMatrixAt(slot, matrix)
      matrix.decompose(pos, rotate, size)
      input.brakes = false
      return { name, target: target.toArray(), initial, finish, peakBend, recoveredBend: rotate.angleTo(rest), closest, forwardMetres }
    }
    return { status: 'sampled', trials: [await run('trunk', anchor, 7), await run('limb', mid, 7), await run('twig', twig, 7)] }
  })
  await page.screenshot({ path: framePath, timeout: 45000 })
  return report
}

try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  for (const [run, density] of [0, 1, 2, 2, 1, 0].entries()) {
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true, deviceScaleFactor: 2 }
      : { viewport: { width: 1280, height: 800 } })
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    const load = loadavg()[0]
    try {
      await page.clock.setFixedTime(time)
      await page.routeWebSocket('**/*', socket => socket.close())
      const world = 'alpine.373048~terrain.massifStyle=1,terrain.alpineGranite=1,terrain.alpineIceLine=1,terrain.alpineValleyPilot=1'
        + `,terrain.alpineTreeStudy=${density}`
      await page.goto(`http://127.0.0.1:${app.server.address().port}/?world=${world}&autoplay=1&vehicle=omega&gfx=${level}&daydream=0`)
      await page.waitForFunction(() => {
        const mira = window.mira
        return mira?.shell.playing && !mira.shell.transitioning && mira.game.tick > 100
          && !mira.materialize?.isMaterializing(mira.player) && !mira.player.body.isKinematic()
      }, null, { timeout: 150000 })
      const setup = await page.evaluate(async () => {
        const { camera, game, params, player, terrain } = window.mira
        game.quality.setAuto(false)
        params.set('sun.dayLength', 0)
        params.set('sun.spatialScale', 0)
        params.set('sun.timeOfDay', 11.7)
        params.set('bots.count', 0)
        params.set('gfx.frameCap', 0)
        for (const id of ['weather.cloudCoverage', 'weather.cloudShadows', 'weather.storminess', 'weather.fogBanks', 'post.clouds']) {
          if (params.get(id)) params.set(id, 0)
        }
        for (let frame = 0; frame < 60; frame++) await new Promise(requestAnimationFrame)
        const ground = (x, z) => terrain.heightAt(x, z)
        const at = game.camera.position.clone().set(143, ground(143, 44) + 1.10, 44)
        terrain.moveCollider(at.x, at.z)
        player.teleport(at, 0)
        camera.setCinematicPose(at.clone().set(149, ground(149, 51) + 8, 51), at.clone().set(127, ground(127, 26) + 4.5, 26), 58)
        return { trees: terrain.data.trees.length / 5, backend: game.backend, firstFrameMs: game.performance.firstFrameMs }
      })
      const sample = await page.evaluate(async () => {
        const { game } = window.mira
        const step = () => new Promise(requestAnimationFrame)
        for (let frame = 0; frame < 90; frame++) await step()
        const memoryBefore = performance.memory?.usedJSHeapSize ?? null
        const frames = []
        const renderer = game.renderer
        const timer = !!renderer.hasFeature?.('timestamp-query')
        renderer.backend.trackTimestamp = timer
        const gpu = []
        let pending
        try {
          for (let frame = 0; frame < 180; frame++) {
            await step()
            const { frameMs, physicsMs, drawCalls, triangles } = game.performance
            frames.push({ frameMs, physicsMs, drawCalls, triangles, scale: renderer.getPixelRatio() })
            if (timer && frame % 5 === 4 && !pending) {
              pending = renderer.resolveTimestampsAsync()
                .then(ms => { if (Number.isFinite(ms) && ms > 0) gpu.push(ms) })
                .catch(() => {})
                .finally(() => { pending = undefined })
            }
          }
          await pending
        } finally {
          renderer.backend.trackTimestamp = false
        }
        const canvas = renderer.domElement
        return { frames, gpu, canvas: [canvas.width, canvas.height], memoryBefore,
          memoryAfter: performance.memory?.usedJSHeapSize ?? null, graphicsMemory: renderer.info.memory }
      })
      const stats = metric => {
        const data = sample.frames.map(frame => frame[metric])
        return { p50: quantile(data, 0.5), p95: quantile(data, 0.95), p99: quantile(data, 0.99) }
      }
      const row = { platform, level, run, density, load, ...setup, ...sample, errors,
        frame: stats('frameMs'), physics: stats('physicsMs'), calls: stats('drawCalls'),
        triangles: stats('triangles'), scale: stats('scale'), gpuP50: quantile(sample.gpu, 0.5), gpuP95: quantile(sample.gpu, 0.95) }
      await page.screenshot({ path: `${output}/${platform}-${run}-density-${density}.png`, timeout: 45000 })
      if (run === 1 && process.env.MIRA_CONIFER_CONTACT === '1') {
        row.contact = await driveContact(page, `${output}/${platform}-contact.png`)
      }
      rows.push(row)
      await writeFile(`${output}/${platform}.json`, JSON.stringify(rows, null, 2))
      console.log(JSON.stringify({ platform, level, run, density, load, ...setup, frame: row.frame,
        physics: row.physics, calls: row.calls, triangles: row.triangles, scale: row.scale,
        gpuP50: row.gpuP50, gpuP95: row.gpuP95, errors }))
    } finally {
      await page.close()
    }
  }
} finally {
  await browser?.close()
  await app.close()
}
