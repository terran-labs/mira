/**
 * Issue 736: the owner's pose on Archipelago 8526, looking down at the sea from the air with the
 * Hovercraft sub under it, where vent bubbles drew crisp on top of the water. A capture for review,
 * not a check.
 *
 *   tools/heavy.sh node tools/water-bubbles-shots.mjs <base url> <out dir> <label> [--webgl]
 *
 * For each post graph (the preset's own, and `?post=base`, the reduced graph the owner's panel
 * showed) and each size (desktop 1440x900, phone 390x844), it sets his hour (local solar 5.45),
 * puts the sub at (-1006.3, -10.5, -110.5) and the camera at (-1012.6, 8.6, -109.6) looking down
 * (yaw -0.46, pitch -1.5), and takes one frame with the game paused. Each frame's file name and
 * the printed line carry the graph the renderer actually drew (`game.drawnPostTier`). It also
 * prints every visible transparent mesh within 80 m drawn after the water (render order above
 * -2) and whether it is registered under the water, so the bubbles can be named.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5736/', out = '/tmp/mira-736', label = 'after', ...flags] = process.argv.slice(2)
const webgl = flags.includes('--webgl')
// --below: the same spot from under the surface, 4 m down, looking down at the plumes.
const below = flags.includes('--below')
const EYE_Y = below ? -4 : 8.6
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('water-bubbles-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
try {
  for (const graph of below ? ['preset'] : ['preset', 'base']) for (const size of below ? ['desktop'] : ['desktop', 'phone']) {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error' && !/status of (404|405)/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=hovercraft&world=archipelago.8526&gfx=4&daydream=0${graph === 'base' ? '&post=base' : ''}${webgl ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, phone, 'water-bubbles-shots')
    await endArrival(page)
    const ticks = async n => {
      const from = await page.evaluate(() => window.mira.game.tick)
      await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
    }
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 5.45)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    })
    await ticks(300)
    await page.evaluate(y => { window.EYE_Y = y }, EYE_Y)
    await page.evaluate(() => {
      const s = window.mira, V = s.game.camera.position.constructor
      Object.assign(s.game.input.external, { x: 0, y: 0, z: 0 })
      s.player.teleport(new V(-1006.3, -10.5, -110.5), -0.46)
      s.player.wingsOpen = true
    })
    await ticks(240)
    await page.evaluate(() => {
      const s = window.mira, V = s.game.camera.position.constructor
      const eye = new V(-1012.6, window.EYE_Y, -109.6), yaw = -0.46, pitch = -1.5
      const look = new V(-Math.sin(yaw) * Math.cos(pitch), Math.sin(pitch), -Math.cos(yaw) * Math.cos(pitch))
      s.camera.setCinematicPose(eye, eye.clone().addScaledVector(look, 20), 55)
    })
    // A frame from the new eye first: the water sorts against where the camera is now.
    await ticks(60)
    const seen = await page.evaluate(() => {
      const s = window.mira, V = s.game.camera.position.constructor
      const eye = new V(-1012.6, window.EYE_Y, -109.6)
      const found = []
      s.game.scene.traverseVisible(o => {
        const m = o.material
        if (!m || !(Array.isArray(m) ? m.some(x => x.transparent) : m.transparent) || o.renderOrder <= -2) return
        o.updateWorldMatrix(true, false)
        const e = o.matrixWorld.elements
        const far = o.frustumCulled === false || Math.hypot(e[12] - eye.x, e[14] - eye.z) < 80
        if (far) found.push({ name: o.name || o.type, material: (Array.isArray(m) ? m[0] : m).name || '', order: o.renderOrder })
      })
      return found
    })
    await page.evaluate(() => window.mira.game.pause?.())
    const drawn = await page.evaluate(() => window.mira.game.drawnPostTier ?? 'unknown')
    const renderer = webgl ? 'webgl' : 'webgpu'
    const path = `${out}/${label}${below ? '-below' : ''}-${renderer}-graph-${drawn}-${size}.png`
    await page.screenshot({ path })
    report.push({ graph, drawn, size, renderer, path, transparentsAfterWater: seen, errors })
    console.log(`${label} ${renderer} asked ${graph}, drew graph ${drawn}, ${size}: ${path}; errors ${errors.length}`)
    for (const f of seen) console.log(`  after the water: ${f.name} (${f.material}) order ${f.order}`)
    for (const e of errors.slice(0, 3)) console.log('  ' + e.slice(0, 300))
    await page.close()
  }
} finally { await browser.close() }
await writeFile(`${out}/report-${label}${webgl ? '-webgl' : ''}.json`, JSON.stringify(report, null, 1))
