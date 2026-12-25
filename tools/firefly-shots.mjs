/**
 * Firefly night frames (#369): one swarm on each planet that has fireflies, seen from the
 * grass, from above and from beside its thickest part, at desktop and phone size. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/firefly-shots.mjs http://127.0.0.1:5713/ /tmp/out [alpine,archipelago,swamp] [--spots=/tmp/spots.json] [--phone|--desktop]
 *
 * Without --spots it looks for the thickest swarm near the start on each planet and writes
 * spots.json beside the PNGs; with --spots it stands where that file says, so two builds can
 * be compared from the same ground. Prints, per view, how many flies are drawn and how high
 * the highest flies.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [base = 'http://127.0.0.1:5713/', out = '/tmp/pico/fireflies', list = 'alpine,archipelago,swamp', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const spotsFile = flags.find(f => f.startsWith('--spots='))?.split('=')[1]
const spots = spotsFile ? JSON.parse(await readFile(spotsFile, 'utf8')) : {}
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('firefly-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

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
  /** Every fly planted round the camera: where its cell is and how high it flies (0 as shipped). */
  window.flies = () => {
    const all = []
    s.game.scene.traverse(o => {
      if (o.name !== 'fireflies' || !o.visible) return
      const a = o.geometry.getAttribute('aOrigin'), p = o.geometry.getAttribute('aParam')
      const count = Math.min(a.count, o.geometry.instanceCount ?? 0)
      for (let i = 0; i < count; i++) if (p.getY(i) > 0) all.push({ x: a.getX(i), z: a.getZ(i), lift: p.getW(i) })
    })
    return all
  }
  window.eye = (x, z, up) => new window.V3(x, t.heightAt(x, z) + up, z)
  /** Level dry ground near the start, nearest first. */
  window.meadows = () => {
    const p = s.player.body.translation(), found = []
    for (let r = 30; r < 700; r += 45) for (let i = 0; i < Math.max(6, Math.round(r / 22)); i++) {
      const a = (i / Math.max(6, Math.round(r / 22))) * Math.PI * 2 + r, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r
      const h = t.heightAt(x, z)
      if (t.liquidKindAt?.(x, z)) continue
      let rough = 0
      for (let k = 0; k < 8; k++) {
        const b = (k / 8) * Math.PI * 2, qx = x + Math.cos(b) * 20, qz = z + Math.sin(b) * 20
        if (t.liquidKindAt?.(qx, qz)) rough += 1
        rough = Math.max(rough, Math.abs(t.heightAt(qx, qz) - h) / 20)
      }
      if (rough < 0.12) found.push({ x, z })
    }
    return found
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const planet of list.split(',')) for (const size of sizes) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=1&gfx=4`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'firefly-shots')
    await page.evaluate(helpers)
    await page.evaluate(() => {
      const s = window.mira
      s.game.quality?.setAuto?.(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 23.5)
      s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
      s.params.set('terrain.fireflyGlades', 1)
      s.game.input.external.brakes = true
      window.hideUi()
    })
    await ticks(page, 90)

    if (!spots[planet]) {
      // The meadow with the most flies planted within the ground cover's reach of it.
      const meadows = await page.evaluate(() => window.meadows())
      let best = null
      for (const m of meadows.slice(0, 60)) {
        await page.evaluate(m => window.mira.camera.setCinematicPose(window.eye(m.x, m.z, 3), window.eye(m.x + 10, m.z, 3), 60), m)
        await ticks(page, 25)
        const n = await page.evaluate(m => window.flies().filter(f => Math.hypot(f.x - m.x, f.z - m.z) < 45).length, m)
        if (!best || n > best.n) best = { ...m, n }
      }
      if (!best) throw new Error(`no level ground found on ${planet}`)
      // Face the side of the swarm with the most flies.
      await page.evaluate(m => window.mira.camera.setCinematicPose(window.eye(m.x, m.z, 3), window.eye(m.x + 10, m.z, 3), 60), best)
      await ticks(page, 40)
      const way = await page.evaluate(m => {
        const all = window.flies()
        let best = { a: 0, n: -1 }
        for (let i = 0; i < 16; i++) {
          const a = i / 16 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a)
          const n = all.filter(f => { const fx = f.x - m.x, fz = f.z - m.z, d = Math.hypot(fx, fz); return d > 4 && d < 50 && (fx * dx + fz * dz) / d > 0.8 }).length
          if (n > best.n) best = { a, n }
        }
        return best.a
      }, best)
      spots[planet] = { x: +best.x.toFixed(1), z: +best.z.toFixed(1), a: +way.toFixed(3) }
      console.log(`spot ${planet} ${JSON.stringify(spots[planet])} flies within 45 m: ${best.n}`)
    }

    const spot = spots[planet]
    const views = {
      // Standing in the swarm, looking along it and a little up.
      close: { back: 0, up: 2.2, ahead: 30, lift: 7, fov: 62 },
      // From the air behind it: thick and thin ground side by side, and how high the flies reach.
      // The ground cover plants flies only round the camera, so this stays within their reach.
      wide: { back: 30, up: 15, ahead: 6, lift: 1, fov: 70 },
      // A heart from just outside it: the thick core, its column, and the thin ground beyond.
      heart: { back: 16, up: 2.6, ahead: 4, lift: 5, fov: 62 },
    }
    // The thickest eight metres of this build's swarm within reach of the spot, for the third view.
    await page.evaluate(spot => window.mira.camera.setCinematicPose(window.eye(spot.x, spot.z, 3), window.eye(spot.x + 10, spot.z, 3), 60), spot)
    await ticks(page, 60)
    const heart = await page.evaluate(spot => {
      const all = window.flies().filter(f => Math.hypot(f.x - spot.x, f.z - spot.z) < 40)
      let best = null
      for (const c of all) {
        const n = all.filter(f => Math.hypot(f.x - c.x, f.z - c.z) < 8).length
        if (!best || n > best.n) best = { x: c.x, z: c.z, n }
      }
      return best
    }, spot)
    console.log(`${planet} ${size} thickest 8 m radius: ${heart?.n ?? 0} flies`)
    for (const [name, v] of Object.entries(heart ? views : { close: views.close, wide: views.wide })) {
      await page.evaluate(({ spot, v, heart, name }) => {
        const at = name === 'heart' ? heart : spot
        const dx = Math.cos(spot.a), dz = Math.sin(spot.a)
        window.mira.camera.setCinematicPose(window.eye(at.x - dx * v.back, at.z - dz * v.back, v.up), window.eye(at.x + dx * v.ahead, at.z + dz * v.ahead, v.lift), v.fov)
      }, { spot, v, heart, name })
      await ticks(page, 240)
      const stats = await page.evaluate(spot => {
        const all = window.flies().filter(f => Math.hypot(f.x - spot.x, f.z - spot.z) < 60)
        const height = window.mira.params.get('fireflies.height').value
        return { flies: all.length, highestM: +(height * Math.max(0, ...all.map(f => f.lift))).toFixed(1) }
      }, spot)
      // Three frames a few seconds apart: only a share of the flies is lit at any moment.
      for (let k = 0; k < 3; k++) {
        const file = `${out}/${planet}-${name}-${size}-${k}.png`
        await page.screenshot({ path: file })
        await ticks(page, 100)
      }
      console.log(`${planet} ${name} ${size} ${JSON.stringify(stats)}`)
      report.push({ planet, view: name, size, ...stats, errors: errors.slice(0, 6) })
    }
    if (errors.length) console.log(`${planet} ${size} errors: ${errors.slice(0, 6).join(' | ')}`)
    await page.close()
  }
} finally {
  await browser.close()
}
if (!spotsFile) await writeFile(`${out}/spots.json`, JSON.stringify(spots, null, 2))
await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 2))
