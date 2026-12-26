/**
 * Matched 3-way procedural WebGPU mood study capture for Mire (#1321).
 *
 * Captures 4 moods (baseline, option-a, option-b, option-c) x 3 solar hours (9.41, 18.2, 23.5)
 * x 2 devices (Desktop Cinematic 1280x720 gfx=4, Phone High 390x844 @2x gfx=3) = 24 matched WebGPU frames.
 *
 * Usage inside Nexus capture job:
 *   node tools/mire-mood-study.mjs "$NEXUS_OUT"
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const out = process.argv[2] || process.env.NEXUS_OUT || '/tmp/mire-1321-study'
await mkdir(out, { recursive: true })

// Bounded safety timer so a stalled page never holds a Nexus slot.
setTimeout(() => { console.log('mire-mood-study: deadline reached, exiting'); process.exit(2) }, 25 * 60 * 1000).unref()

let base = process.env.NEXUS_URL || ''
let stop = async () => {}
if (!base) {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}/`
  stop = () => server.close()
}

const DEVICES = [
  { key: 'desktop', phone: false, level: 4, context: { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 } },
  { key: 'phone', phone: true, level: 3, context: PHONE },
]

// Exact owner pose on Xaniys IV · Mire (seed 134752): Camera (-545.7, 41.6, -435.6), Yaw/pitch -0.29 / -3.05
const POSE = {
  eye: [-545.7, 41.6, -435.6],
  // Unit forward matching Yaw=-0.29 rad facing +Z/+X and slight upward pitch (+0.088 rad) over Mire hills & sky.
  dir: [0.285, 0.088, 0.954],
}

const HOURS = [
  { key: 'h0941', hour: 9.41, label: 'Morning 09:41 (Exact Owner Pose)' },
  { key: 'h1820', hour: 18.2, label: 'Dusk 18:20' },
  { key: 'h2350', hour: 23.5, label: 'Night 23:50' },
]

const MOODS = [
  { id: 0, key: 'baseline', label: 'Baseline (de9bce0af)' },
  { id: 1, key: 'option-a', label: 'Option A: Bayou Storm-Cathedral' },
  { id: 2, key: 'option-b', label: 'Option B: Bioluminescent Spore-Veil' },
  { id: 3, key: 'option-c', label: 'Option C: Primordial Sulphur-Fen' },
]

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

const installHelpers = () => {
  const s = window.mira
  const V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) {
      if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    }
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device, names: [] }
    if (!device) return
    const describe = (d) => `${d?.label ?? ''}${typeof d?.code === 'string' ? ` ${d.code.length}b` : ''}`
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const orig = device[fn].bind(device)
      device[fn] = (...args) => {
        window.gpuBuilt[key]++
        if (window.gpuBuilt.names.length < 40) window.gpuBuilt.names.push(`${fn}: ${describe(args[0])}`)
        return orig(...args)
      }
    }
  }
  window.setMirePose = ({ eye, dir }) => {
    const e = new V(eye[0], eye[1], eye[2])
    const t = new V(eye[0] + dir[0] * 12, eye[1] + dir[1] * 12, eye[2] + dir[2] * 12)
    s.camera.setCinematicPose(e, t, 60)
    s.game.input.external.brakes = true
  }
  window.readTelemetry = () => {
    const { game, params } = window.mira
    let sunY = NaN
    game.scene.traverse((o) => { if (o.sunDirection?.value && o.cloudCoverage) sunY = o.sunDirection.value.y })
    const r = game.renderer.info?.render
    return {
      backend: game.backend,
      mobile: game.quality?.governor?.mobile,
      level: game.quality?.governor?.level,
      look: params.get('terrain.look')?.value,
      mireMood: params.get('weather.mireMood')?.value,
      hour: params.get('sun.timeOfDay')?.value,
      sunY: Number.isFinite(sunY) ? +sunY.toFixed(3) : null,
      draws: r?.calls ?? r?.drawCalls ?? null,
      triangles: r?.triangles ?? null,
      cam: [+game.camera.position.x.toFixed(1), +game.camera.position.y.toFixed(1), +game.camera.position.z.toFixed(1)],
      rot: [+game.camera.rotation.y.toFixed(2), +game.camera.rotation.x.toFixed(2)],
    }
  }
}

const report = []
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

try {
  for (const dev of DEVICES) {
    const page = await browser.newPage(dev.context)
    const errors = []
    page.on('pageerror', (e) => errors.push(e.message))
    page.on('console', (m) => {
      if (m.type() !== 'error') return
      if (/WebSocket connection to .* failed/.test(m.text())) return
      errors.push(m.text())
    })
    const url = `${base}?planet=swamp&seed=134752&autoplay=1&vehicle=buggy&daydream=0&room=mire1321-${dev.key}-${Date.now().toString(36)}`
    await page.goto(url)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, dev.phone, `mire-1321-${dev.key}`)
    await page.evaluate(installHelpers)
    await page.evaluate((level) => {
      const { game } = window.mira
      game.quality.setAuto(false)
      game.quality.setLevel(level)
    }, dev.level)
    await page.waitForFunction((level) => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), dev.level, { timeout: 120000 })
    await page.evaluate(() => {
      const { params } = window.mira
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true)
      params.set('bots.count', 0)
      // Hide local player vehicle so all 3 hours & 4 moods show pure landscape/sky/mist without buggy occluding horizon.
      const active = window.mira.game.scene.userData.playerVehicleCache?.active
      if (active?.object) active.object.visible = false
      window.hideUi()
    })
    await page.evaluate((pose) => window.setMirePose(pose), POSE)
    await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
    await ticks(page, 90)
    await page.evaluate(() => window.countBuilds())

    for (const h of HOURS) {
      await page.evaluate((hour) => {
        window.mira.params.set('sun.timeOfDay', hour)
      }, h.hour)
      await ticks(page, 100)

      for (const mood of MOODS) {
        const before = await page.evaluate(() => ({ ...window.gpuBuilt, namesLen: window.gpuBuilt.names.length }))
        await page.evaluate((id) => {
          window.mira.params.set('weather.mireMood', id)
        }, mood.id)
        await ticks(page, 75)
        await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 60000 })
        await ticks(page, 25)
        const after = await page.evaluate(() => ({ ...window.gpuBuilt, names: [...window.gpuBuilt.names] }))
        const info = await page.evaluate(() => window.readTelemetry())
        const file = `mire-${mood.key}-${h.key}-${dev.key}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = {
          file,
          device: dev.key,
          hourKey: h.key,
          moodKey: mood.key,
          ...info,
          newModules: after.modules - before.modules,
          newPipelines: after.pipelines - before.pipelines,
          built: after.names.slice(before.namesLen),
          errors: errors.splice(0),
        }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await stop()
}

await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
const bad = report.filter((r) => r.errors.length > 0 || r.backend !== 'webgpu')
console.log(`mire-mood-study: ${report.length} frames captured, ${bad.length} with errors or non-webgpu`)
process.exit(bad.length > 0 ? 1 : 0)
