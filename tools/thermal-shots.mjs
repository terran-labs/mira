/**
 * Thermal frames (#376): one thermal column on each planet asked for, from a mid-air approach
 * and from beside it, by day and at night, on WebGPU and WebGL 2, at desktop and phone size.
 * A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/thermal-shots.mjs http://127.0.0.1:5776/ /tmp/out [desert,alpine] [webgpu,webgl] [desktop,phone]
 *
 * Localized thermals (the beta's look) are turned on. Prints, per page, how many shader modules
 * and pipelines were built after the world had loaded (none is right), and any page or console
 * error. Writes shots.json beside the PNGs.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [base = 'http://127.0.0.1:5776/', out = '/tmp/pico/thermals', planets = 'desert,alpine', backends = 'webgpu,webgl', sizes = 'desktop,phone'] = process.argv.slice(2)
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('thermal-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, t = s.terrain
  window.V3 = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!(device || gl) }
    const wrap = (target, fn, key) => { const original = target[fn].bind(target); target[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) } }
    if (gl) { wrap(gl, 'createShader', 'modules'); wrap(gl, 'createProgram', 'pipelines') }
    else if (device) { wrap(device, 'createShaderModule', 'modules'); wrap(device, 'createRenderPipeline', 'pipelines'); wrap(device, 'createRenderPipelineAsync', 'pipelines') }
  }
  /** Where the thermal nearest the start rises: over a hot spring, or over a vent on a volcanic world. */
  window.thermalFoot = () => {
    const p = s.player.body.translation(), feet = []
    for (const pool of t.data?.lava?.pools ?? []) if (pool.hotSpring) feet.push({ x: pool.x, y: pool.surface, z: pool.z })
    for (const v of t.vents?.() ?? []) { const level = t.liquidLevelAt?.(v.x, v.z); feet.push({ x: v.x, z: v.z, y: Number.isFinite(level) ? Math.max(v.y, level) : v.y }) }
    feet.sort((a, b) => Math.hypot(a.x - p.x, a.z - p.z) - Math.hypot(b.x - p.x, b.z - p.z))
    return feet[0] ? { ...feet[0], feet: feet.length } : null
  }
  /** How many thermal marks are drawn, and the widest of them in metres. */
  window.thermalMarks = () => {
    let count = 0, widest = 0
    s.game.scene.traverse(o => {
      if (o.name !== 'thermal-plumes' || !o.visible) return
      count = o.count
      const m = o.instanceMatrix.array
      for (let i = 0; i < o.count; i++) widest = Math.max(widest, Math.hypot(m[i * 16], m[i * 16 + 1], m[i * 16 + 2]), Math.hypot(m[i * 16 + 4], m[i * 16 + 5], m[i * 16 + 6]))
    })
    return { count, widestM: +widest.toFixed(2) }
  }
}

const SHOTS = [
  // From the air, a glider's approach: the whole column against the sky and the hills.
  { name: 'approach-day', hour: 13, back: 120, up: 60, look: 60, fov: 60 },
  // Beside it, looking up through it.
  { name: 'near-day', hour: 13, back: 48, up: 22, look: 34, fov: 62 },
  { name: 'near-dusk', hour: 19.2, back: 48, up: 22, look: 34, fov: 62 },
  { name: 'near-night', hour: 23.5, back: 48, up: 22, look: 34, fov: 62 },
]

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const planet of planets.split(',')) for (const backend of backends.split(',')) for (const size of sizes.split(',')) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=jet&planet=${planet}&seed=1&gfx=4${backend === 'webgl' ? '&webgl=1' : ''}`)
    // Past the covered entry: a frame taken under its veil is black.
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'thermal-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(helpers)
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality?.setAuto?.(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
      s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
      s.params.set('weather.localizedThermals', 1)
      s.game.input.external.brakes = true
      window.hideUi()
    })
    await ticks(page, 60)
    const foot = await page.evaluate(() => window.thermalFoot())
    if (!foot) { console.log(`${planet} ${backend} ${size}: no hot spring or vent, so no thermals to show`); await page.close(); continue }
    // Stand at the first view and let the ground and exposure settle before counting builds.
    const pose = shot => page.evaluate(({ foot, shot }) => {
      const V = window.V3, a = 0.6, x = foot.x + Math.cos(a) * shot.back, z = foot.z + Math.sin(a) * shot.back
      window.mira.params.set('sun.timeOfDay', shot.hour)
      // Never inside a hill: at least six metres over the ground where the camera stands.
      window.mira.camera.setCinematicPose(new V(x, Math.max(foot.y + shot.up, window.mira.terrain.heightAt(x, z) + 6), z), new V(foot.x, foot.y + shot.look, foot.z), shot.fov)
    }, { foot, shot })
    await pose(SHOTS[0])
    await ticks(page, 240)
    await page.evaluate(() => window.countBuilds())
    for (const shot of SHOTS) {
      await pose(shot)
      await ticks(page, 200)
      const marks = await page.evaluate(() => window.thermalMarks())
      // Two frames a moment apart: a sparkle is lit only now and then.
      for (let k = 0; k < 2; k++) {
        await page.screenshot({ path: `${out}/${planet}-${backend}-${size}-${shot.name}-${k}.png` })
        await ticks(page, 45)
      }
      console.log(`${planet} ${backend}(${actual}) ${size} ${shot.name} ${JSON.stringify(marks)}`)
      report.push({ planet, backend: actual, size, shot: shot.name, ...marks })
    }
    const built = await page.evaluate(() => ({ ...window.gpuBuilt }))
    console.log(`${planet} ${backend}(${actual}) ${size} built after load: ${JSON.stringify(built)} errors: ${errors.length ? errors.slice(0, 6).join(' | ') : 'none'}`)
    report.push({ planet, backend: actual, size, built, errors: errors.slice(0, 6) })
    await page.close()
  }
} finally {
  await browser.close()
}
await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 2))
