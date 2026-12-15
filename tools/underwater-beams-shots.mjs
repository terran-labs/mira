/**
 * Issue 732: headlight beams under water. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/underwater-beams-shots.mjs http://127.0.0.1:5617/ /tmp/out [hovercraft,buggy,omega,jet,cyber] [4,3] [--phone|--desktop] [--tag=before] [--day] [--air]
 *
 * The owner's pose on beta v26.12.1509: Archipelago seed 8526, local solar hour 1.86 (night),
 * the vehicle at 717.4, -25.7, 788.7, 25 m down, the camera at 708.8, -24.4, 788.8 looking at it.
 * Each vehicle is placed there and settled before anything is shot (a Hovercraft submerged that
 * deep takes its winged sub form). `--day` shoots at solar hour 13.9. `--air` shoots the same
 * vehicles parked on land by night in the world's haze instead, the above-water pair for #728.
 *
 * Per shot it records the headlight cone meshes' visibility and instance count, the lamp
 * depth, and the level, to trace-<tag>.json beside the frames.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-732/shots', kindsArg = 'hovercraft,buggy,omega,jet,cyber', levelsArg = '4,3', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const tag = flags.find(f => f.startsWith('--tag='))?.split('=')[1] ?? 'now'
const day = flags.includes('--day'), air = flags.includes('--air')
const kinds = kindsArg.split(','), levels = levelsArg.split(',').map(Number)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('underwater-beams-shots: deadline reached'); process.exit(2) }, 40 * 60 * 1000).unref()

const VEHICLE = { x: 717.4, y: -25.7, z: 788.7 }, CAMERA = { x: 708.8, y: -24.4, z: 788.8 }
const trace = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone'
    for (const kind of kinds) {
      const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, deviceScaleFactor: phone ? 2 : 1 })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=${kind}&world=archipelago.8526&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
      await page.evaluate(({ hour }) => {
        const s = window.mira
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', hour)
        s.params.set('weather.storminess', 0)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      }, { hour: day ? 13.9 : 1.86 })
      const ticks = async n => {
        const from = await page.evaluate(() => window.mira.game.tick)
        await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
      }
      for (const level of levels) {
        await page.evaluate(l => window.mira.game.quality.setLevel(l), level)
        await page.waitForFunction(l => window.mira.game.quality.governor.level === l && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })
        // Place and settle: under water at his pose, or (--air) on the nearest land at night.
        await page.evaluate(({ V0, C0, air }) => {
          const s = window.mira, V = s.game.camera.position.constructor, t = s.terrain
          let v = V0, c = C0
          if (air) {
            // Walk east from his pose until dry ground, then park there facing west, the camera behind.
            for (let x = V0.x; x < V0.x + 900; x += 4) if (t.heightAt(x, V0.z) > 1.5) { const y = t.heightAt(x + 6, V0.z) + 1.5; v = { x: x + 6, y, z: V0.z }; c = { x: x + 14.6, y: y + 1.3, z: V0.z + 0.1 }; break }
          }
          s.player.teleport(new V(v.x, v.y, v.z), -Math.PI / 2)
          window.frameBeams = () => s.camera.setCinematicPose(new V(c.x, c.y, c.z), new V(v.x - 6, v.y - 0.5, v.z), 60)
          window.frameBeams()
        }, { V0: VEHICLE, C0: CAMERA, air })
        await ticks(240)
        const probe = await page.evaluate(() => {
          const s = window.mira, found = {}
          s.game.scene.traverse(o => {
            if (o.name === 'headlight-cones' || o.name === 'headlight-cones-beyond-water') found[o.name] = { visible: o.visible, count: o.count ?? o.geometry?.instanceCount ?? null }
          })
          const p = s.player.body.translation()
          return { cones: found, vehicle: [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)], headlights: s.params.get('light.headlights')?.value ?? null, froxelSlices: s.params.get('post.froxelSlices')?.value ?? null }
        })
        await page.evaluate(() => { window.frameBeams(); window.mira.game.pause?.() })
        await page.waitForTimeout(300)
        const path = `${out}/${tag}-${air ? 'air' : day ? 'day' : 'night'}-${kind}-L${level}-${size}.png`
        await page.screenshot({ path })
        await page.evaluate(() => window.mira.game.resume?.())
        trace.push({ tag, kind, level, size, day, air, path, ...probe, errors: errors.length })
        console.log(`${kind} L${level} ${size}: ${JSON.stringify(probe)}`)
      }
      await page.close()
    }
  }
} finally { await browser.close() }
await writeFile(`${out}/trace-${tag}-${air ? 'air' : day ? 'day' : 'night'}.json`, JSON.stringify(trace, null, 1))
