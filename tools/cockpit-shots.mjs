/**
 * Cockpit captures (#213): what the driver sees. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/cockpit-shots.mjs http://127.0.0.1:5621/ /tmp/out [charge,survey] [--phone|--desktop] [--vehicles=buggy,jet] [--params=id=value,...]
 *
 * `charge`: the buggy's cockpit while Plasma Thunder charges (held at a third, two thirds and
 * full), by day and at night. `survey`: every vehicle's cockpit (or those named) looking
 * ahead, left and right, by day and at dusk. Both 1440x900 and 390x844 by default. `--params`
 * sets parameters before the frames, for a cockpit treatment behind one. Writes
 * shots-<size>.json beside the PNGs.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5621/', out = '/tmp/pico/cockpit', list = 'charge,survey', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const vehicles = (flag('vehicles') ?? 'buggy,jet,hovercraft').split(',')
const webgl = flags.includes('--webgl')
const preset = Object.fromEntries((flag('params') ?? '').split(',').filter(Boolean).map(p => { const [k, v] = p.split('='); return [k, Number.isNaN(Number(v)) ? v : Number(v)] }))
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('cockpit-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 90000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** Park the vehicle on flat dry ground near where it is, nose to the open horizon. */
  window.park = () => {
    const sea = t.liquidHeightAt?.(0, 0) ?? -Infinity, p = s.player.body.translation()
    let best = null
    for (let r = 20; r < 700 && !(best && best.rough < 0.03); r += 14) for (let i = 0; i < 24; i++) {
      const a = (i / 24) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r, h = t.heightAt(x, z)
      if (t.liquidKindAt?.(x, z) || h < sea + 2.5) continue
      let rough = 0
      for (let k = 0; k < 8; k++) { const b = (k / 8) * Math.PI * 2; rough = Math.max(rough, Math.abs(t.heightAt(x + Math.cos(b) * 10, z + Math.sin(b) * 10) - h) / 10) }
      if (!best || rough < best.rough) best = { x, z, h, rough }
    }
    window.spot = best
    s.player.teleport(new V(best.x, best.h + 1.2, best.z), 0)
    return best
  }
  /** Hold the cockpit camera turned `yaw` radians from straight ahead until told otherwise. */
  window.lookAside = (yaw) => {
    clearInterval(window.looker)
    const cam = s.camera
    const ahead = () => { const q = s.player.object.quaternion; return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)) }
    window.looker = setInterval(() => { cam.yaw = ahead() + yaw; cam.pitch = 0; cam.lastManual = cam.elapsed }, 8)
  }
  /** Hold Plasma Thunder's charge at `level` (0..1), or let it go with a negative level. */
  window.holdCharge = (level) => {
    clearInterval(window.charger)
    const red = window.miraNet?.bigRed
    if (!red) return false
    if (level < 0) { red.charge = -1; return true }
    window.charger = setInterval(() => { red.charge = level }, 4)
    return true
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone', report = {}
    const open = async (vehicle) => {
      const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      // Enter in another vehicle, then change to the one wanted with the settings already in
      // place: the game's own vehicle change makes and warms the new one, cockpit and all,
      // as it would for a player whose settings were chosen before they got in.
      const first = vehicle === 'buggy' ? 'jet' : 'buggy'
      await page.goto(`${base}?autoplay=1&vehicle=${first}&planet=archipelago&seed=1&gfx=4${webgl ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
      await page.evaluate(helpers)
      await page.evaluate((preset) => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
        for (const [k, v] of Object.entries(preset)) s.params.set(k, v)
        window.hideUi()
      }, preset)
      await ticks(page, 240)
      await page.evaluate((vehicle) => { window.mira.swapVehicle(vehicle) }, vehicle)
      await ticks(page, 600)
      // From here, whatever the GPU is asked to build is built in view.
      const builtBefore = await page.evaluate(() => {
        const s = window.mira, device = s.game.renderer.backend?.device, gl = s.game.renderer.backend?.gl
        window.gpuBuilt = { modules: 0, pipelines: 0, programs: 0, counted: device ? 'webgpu' : gl ? 'webgl' : 'none' }
        if (device) for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
          const original = device[fn].bind(device)
          device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
        } else if (gl) { const original = gl.linkProgram.bind(gl); gl.linkProgram = (...args) => { window.gpuBuilt.programs++; return original(...args) } }
        window.park()
        s.game.input.external.brakes = true
        s.params.set('camera.mode', 1)
        return window.gpuBuilt.counted
      })
      void builtBefore
      // Long enough for the start-up veil to lift and the camera to settle in the seat.
      await ticks(page, 480)
      return { page, errors }
    }
    const hour = async (page, h) => { await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), h); await ticks(page, 180) }
    for (const name of list.split(',')) {
      const shots = []
      if (name === 'charge') {
        const { page, errors } = await open('buggy')
        for (const [light, h] of [['day', 13], ['night', 23]]) {
          await hour(page, h)
          await page.evaluate(() => window.lookAside(0))
          for (const [label, level] of [['none', -1], ['third', 0.33], ['two-thirds', 0.66], ['full', 1]]) {
            const held = await page.evaluate((level) => window.holdCharge(level), level)
            await ticks(page, 50)
            const path = `${out}/charge-${size}-${light}-${label}.png`
            await page.screenshot({ path })
            shots.push(path)
            if (!held) console.log(`charge ${size}: no Plasma Thunder to hold on this page`)
          }
          // A second frame at full, a moment on: with the first, which way the spiral turns.
          await ticks(page, 8)
          const path = `${out}/charge-${size}-${light}-full-b.png`
          await page.screenshot({ path })
          shots.push(path)
          await page.evaluate(() => window.holdCharge(-1))
        }
        report[name] = { shots, errors: errors.slice(0, 8) }
        console.log(`charge ${size} frames=${shots.length} errors=${errors.length}`)
        for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
        await page.close()
      } else if (name === 'survey') {
        for (const vehicle of vehicles) {
          const { page, errors } = await open(vehicle)
          for (const [light, h] of [['day', 13], ['dusk', 17.9], ['night', 23]]) {
            await hour(page, h)
            for (const [view, yaw] of [['ahead', 0], ['left', 1.05], ['right', -1.05]]) {
              await page.evaluate((yaw) => window.lookAside(yaw), yaw)
              await ticks(page, 40)
              const path = `${out}/${vehicle}-${size}-${light}-${view}.png`
              await page.screenshot({ path })
              shots.push(path)
            }
          }
          if (vehicle === 'buggy' && !phone) {
            // Through the scope, and with Plasma Thunder charged: both must read over the bowl.
            await hour(page, 13)
            await page.evaluate(() => window.lookAside(0))
            await page.keyboard.down('KeyZ'); await ticks(page, 60)
            let path = `${out}/${vehicle}-${size}-day-scope.png`
            await page.screenshot({ path }); shots.push(path)
            await page.keyboard.up('KeyZ'); await ticks(page, 40)
            await hour(page, 23)
            await page.evaluate(() => window.holdCharge(1)); await ticks(page, 60)
            path = `${out}/${vehicle}-${size}-night-charge.png`
            await page.screenshot({ path }); shots.push(path)
            await page.evaluate(() => window.holdCharge(-1))
          }
          const built = await page.evaluate(() => ({ ...window.gpuBuilt }))
          console.log(`survey ${size} ${vehicle} builtInView=${JSON.stringify(built)} errors=${errors.length}`)
          for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
          await page.close()
        }
        report[name] = { shots }
      }
    }
    await writeFile(`${out}/shots-${size}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
