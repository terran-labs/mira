import './lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { writeFile, mkdir } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'
import { quantile } from './quality-frame-cost.mjs'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', output = '/tmp/mira-conifer-study', platform = 'desktop'] = process.argv.slice(2)
const phone = platform === 'phone-viewport'
const contactOnly = process.env.MIRA_CONIFER_CONTACT_ONLY === '1'
const formsOnly = process.env.MIRA_CONIFER_FORMS_ONLY === '1'
const level = phone ? 2 : 3
const time = new Date('2026-12-10T19:38:00Z')
await mkdir(output, { recursive: true })
const app = await serveStable({ dir, port: 0, channel: 'beta' })
let browser
const rows = []

async function captureForms(page, output) {
  const poses = await page.evaluate(() => {
    const { terrain, game } = window.mira
    const M = game.camera.matrix.constructor, V = game.camera.position.constructor
    const matrix = new M()
    const seen = []
    for (const [form, detail] of terrain.trees.coniferStudyGeometries) {
      let best
      for (const [mesh, pair] of terrain.trees.coniferStudyLods) {
        if (pair !== detail) continue
        for (let i = 0; i < mesh.count; i++) {
          mesh.getMatrixAt(i, matrix)
          const root = new V().setFromMatrixPosition(matrix)
          for (const [dx, dz] of [[12, 12], [12, -12], [-12, 12], [-12, -12]]) {
            const ex = root.x + dx, ez = root.z + dz
            const ground = terrain.renderHeightAt(ex, ez)
            const ey = Math.max(ground + 3.3, root.y + 3.5)
            const look = new V(root.x, root.y + 3.6, root.z)
            let blocked = 0
            for (let k = 1; k < 12; k++) {
              const t = k / 12
              const y = ey + (look.y - ey) * t
              const h = terrain.renderHeightAt(ex + (look.x - ex) * t, ez + (look.z - ez) * t)
              blocked = Math.max(blocked, h - y)
            }
            const score = 25 * blocked + Math.abs(ground - root.y)
            if (!best || score < best.score) best = { form, eye: [ex, ey, ez], look: look.toArray(), score }
          }
        }
      }
      if (best) seen.push(best)
    }
    return seen
  })
  await page.evaluate(() => {
    const { camera, game } = window.mira
    const original = camera.update
    const canvas = game.renderer.domElement
    const hud = Array.from(document.body.querySelectorAll('*'))
      .filter(element => element !== canvas && !element.contains(canvas))
      .map(element => [element, element.style.visibility])
    for (const [element] of hud) element.style.visibility = 'hidden'
    camera.update = function (dt) {
      original.call(this, dt)
      const pose = window.coniferFormPose
      if (!pose) return
      const c = game.camera
      c.position.set(...pose.eye)
      c.up.set(0, 1, 0)
      c.lookAt(...pose.look)
      c.fov = 54
      c.updateProjectionMatrix()
      c.updateMatrixWorld()
    }
    window.restoreConiferFormCamera = () => {
      for (const [element, visibility] of hud) element.style.visibility = visibility
      camera.update = original
      delete window.coniferFormPose
      delete window.restoreConiferFormCamera
    }
  })
  try {
    for (const pose of poses) {
      const actual = await page.evaluate(async pose => {
        window.coniferFormPose = pose
        for (let frame = 0; frame < 30; frame++) await new Promise(requestAnimationFrame)
        return window.mira.game.camera.position.toArray()
      }, pose)
      pose.actual = actual
      await page.screenshot({ path: `${output}/${pose.form}.png`, timeout: 45000 })
    }
  } finally {
    await page.evaluate(() => window.restoreConiferFormCamera())
  }
  return poses
}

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
    // Use one conifer on a flat patch of the same world. Nearby trunks and ledges
    // confounded the original drive through the grove.
    const meadow = terrain.alpineValleyRoute().find(p => {
      if (p.y > 29 || Math.hypot(p.x - 143, p.z - 44) > 130) return false
      for (const radius of [4, 8, 12]) for (let i = 0; i < 8; i++) {
        const angle = i * Math.PI / 4
        const x = p.x + radius * Math.cos(angle), z = p.z + radius * Math.sin(angle)
        if (Math.abs(terrain.heightAt(x, z) - p.y) > 0.85 || terrain.liquidKindAt(x, z)) return false
      }
      return true
    })
    if (!meadow) return { status: 'no flat dry contact fixture' }
    const originalTrees = terrain.data.trees
    const studyTree = new Float32Array([meadow.x, terrain.heightAt(meadow.x, meadow.z), meadow.z, 1.14, 0])
    terrain.data.trees = studyTree
    terrain.trees.rebuild()
    // Read the exact shared rendered and collider transforms after planting.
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
        if (mid.y - center < 0.6 || mid.y - center > 2.25 || Math.abs(base - center) > 0.6
            || Math.abs(twigGround - center) > 0.95) continue
        candidates.push({ mesh, slot, anchor, mid, twig, cross })
      }
    }
    const first = candidates[0]
    if (!first) {
      terrain.data.trees = originalTrees
      terrain.trees.rebuild()
      return { status: 'no reachable lower limb on the flat fixture' }
    }
    const { mesh, slot, anchor, mid, twig, cross } = first
    const rotate = new Q(), rest = new Q(), pos = new V(), size = new V()
    mesh.getMatrixAt(slot, matrix)
    matrix.decompose(pos, rest, size)
    const run = async (name, target, fromDistance, measureBend = true) => {
      const start = target.clone().addScaledVector(cross, fromDistance)
      const heading = Math.atan2(start.x - target.x, start.z - target.z)
      start.y = terrain.heightAt(start.x, start.z) + 1.15
      camera.clearCinematicPose()
      terrain.moveCollider(start.x, start.z)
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
        if (measureBend) {
          mesh.getMatrixAt(slot, matrix)
          matrix.decompose(pos, rotate, size)
          peakBend = Math.max(peakBend, rotate.angleTo(rest))
        }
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
      if (measureBend) {
        mesh.getMatrixAt(slot, matrix)
        matrix.decompose(pos, rotate, size)
      }
      input.brakes = false
      return { name, target: target.toArray(), initial, finish, peakBend,
        recoveredBend: measureBend ? rotate.angleTo(rest) : 0, closest, forwardMetres }
    }
    const trials = [await run('trunk', anchor, 7), await run('limb', mid, 7), await run('twig', twig, 7)]
    terrain.data.trees = new Float32Array(0)
    terrain.trees.rebuild()
    trials.push(await run('bare trunk path', anchor, 7, false))
    terrain.data.trees = studyTree
    terrain.trees.rebuild()
    const eye = mid.clone().addScaledVector(cross, 10)
    eye.y = terrain.heightAt(eye.x, eye.z) + 3.8
    camera.setCinematicPose(eye, anchor.clone().add(new V(0, 1.6, 0)), 52)
    await sampleFrames(35)
    return { status: 'sampled', fixture: Array.from(studyTree), trials }
  })
  await page.screenshot({ path: framePath, timeout: 45000 })
  return report
}

try {
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  for (const [run, density] of (contactOnly || formsOnly ? [2] : [0, 1, 2, 2, 1, 0]).entries()) {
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
      if (formsOnly) {
        const forms = await captureForms(page, output)
        await writeFile(`${output}/forms.json`, JSON.stringify({ ...setup, forms, errors }, null, 2))
        console.log(JSON.stringify({ ...setup, forms, errors }))
        continue
      }
      const cdp = await page.context().newCDPSession(page)
      await cdp.send('Performance.enable')
      const heapSize = async () => {
        const { metrics } = await cdp.send('Performance.getMetrics')
        return metrics.find(metric => metric.name === 'JSHeapUsedSize')?.value ?? null
      }
      const heapBefore = await heapSize()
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
      const heapAfter = await heapSize()
      await cdp.detach()
      const stats = metric => {
        const data = sample.frames.map(frame => frame[metric])
        return { p50: quantile(data, 0.5), p95: quantile(data, 0.95), p99: quantile(data, 0.99) }
      }
      const row = { platform, level, run, density, load, ...setup, ...sample, heapBefore, heapAfter, errors,
        frame: stats('frameMs'), physics: stats('physicsMs'), calls: stats('drawCalls'),
        triangles: stats('triangles'), scale: stats('scale'), gpuP50: quantile(sample.gpu, 0.5), gpuP95: quantile(sample.gpu, 0.95) }
      await page.screenshot({ path: `${output}/${platform}-${run}-density-${density}.png`, timeout: 45000 })
      if (contactOnly) row.forms = await captureForms(page, output)
      if (contactOnly || (run === 1 && process.env.MIRA_CONIFER_CONTACT === '1')) {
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
