/**
 * Cave mouth gallery (#817): the same mouths from the same places on any build, so two builds can
 * be laid side by side. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/cave-mouth-gallery.mjs <built checkout> <out dir> [--worlds=a,b] [--only=desktop,phone] [--mouths=2]
 *
 * The first world is the owner's of 24 December 2026 (Arriquis Tropic, seed 751482), with his
 * Buggy and his camera where he reported them, then two mouths on each planet kind. Per mouth:
 *   approach  from in front and a little to one side, the whole mouth and its hill
 *   lip       close on the foot of a side wall, where the ground, the cut and the wall meet
 *   far       from 320 m with a long lens, the mouth at its far level of detail
 * Poses come from the world's own data, which does not differ between builds of one terrain
 * revision, so a frame's name is its pose. Every vehicle is parked and settled before a frame.
 * Nothing of the interface is in a frame. report.json lists the frames, the page's errors and
 * anything the renderer built in play; the run fails on any error or pipeline failure.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', out = '/tmp/mira-817-gallery', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const OWNER = 'archipelago.751482~world.nameSeed=653362085'
const worlds = flag('worlds', [OWNER, 'alpine.1', 'ares.1', 'badlands.1', 'desert.1', 'ice.1', 'moon.1', 'obsidian.1', 'swamp.1', 'volcanic.1'].join(',')).split(',')
const only = flag('only', 'desktop,phone').split(',')
const mouthsPerWorld = Number(flag('mouths', '2'))
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('cave-mouth-gallery: deadline reached, giving up'); process.exit(2) }, 85 * 60 * 1000).unref()

const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** In-page: the mouths to visit and the views of each, from the world's terrain data. */
const planMouths = ({ owner, limit }) => {
  const t = window.mira.terrain, data = t.data
  const ground = (x, z) => t.heightAt(x, z)
  const mouths = []
  for (const [index, c] of (data.caverns ?? []).entries()) {
    if (!c.realHole) continue
    const kind = c.kind ?? 'cavern'
    const bend = (s) => { const k = Math.min(1, Math.max(0, (s - c.length * 0.2) / (c.length * 0.7))); return (c.bend ?? 0) * k * k * (3 - 2 * k) }
    const at = (s) => [c.x + s * c.dirX - bend(s) * c.dirZ, c.z + s * c.dirZ + bend(s) * c.dirX]
    const [x, z] = at(c.portal)
    mouths.push({ name: `${kind}${index}-entry`, x, z, floor: c.y, outX: -c.dirX, outZ: -c.dirZ, half: c.tunnelHalf })
    if (c.through && c.exitPortal !== undefined) {
      const [ex, ez] = at(c.exitPortal)
      mouths.push({ name: `${kind}${index}-exit`, x: ex, z: ez, floor: c.exitY ?? c.y, outX: c.dirX, outZ: c.dirZ, half: c.tunnelHalf })
    }
  }
  let chosen = mouths.slice(0, limit)
  const views = []
  if (owner) {
    // His mouth first, whichever end of whichever cave is nearest where his Buggy stood.
    const near = [...mouths].sort((a, b) => Math.hypot(a.x - 353.3, a.z + 298.7) - Math.hypot(b.x - 353.3, b.z + 298.7))[0]
    if (near) {
      chosen = [near, ...mouths.filter((m) => m !== near)].slice(0, limit + 1)
      views.push({
        name: 'owner-pose', park: [353.3, -298.7], face: [near.x, near.z],
        camera: [350.0, 26.0, -303.9], target: [353.3, ground(353.3, -298.7) + 2.2, -298.7], fov: 78,
      })
    }
  }
  for (const m of chosen) {
    const latX = -m.outZ, latZ = m.outX
    const p = (along, aside) => [m.x + m.outX * along + latX * aside, m.z + m.outZ * along + latZ * aside]
    const park = p(11, -2.5)
    {
      const [x, z] = p(19, 7)
      views.push({ name: `${m.name}-approach`, park, face: [m.x, m.z], camera: [x, Math.max(ground(x, z) + 2.6, m.floor + 3), z], target: [m.x, m.floor + 2, m.z], fov: 60 })
    }
    {
      const [x, z] = p(10, m.half + 1.5), [tx, tz] = p(0.5, m.half)
      views.push({ name: `${m.name}-lip`, park, face: [m.x, m.z], camera: [x, ground(x, z) + 2.4, z], target: [tx, m.floor + 1.0, tz], fov: 60 })
    }
    {
      const [x, z] = p(320, 40)
      views.push({ name: `${m.name}-far`, park, face: [m.x, m.z], camera: [x, Math.max(ground(x, z) + 25, m.floor + 40), z], target: [m.x, m.floor + 3, m.z], fov: 14 })
    }
  }
  return { views, realOpenings: mouths.length, caverns: (data.caverns ?? []).length }
}

const app = await serveStable({ dir, port: 0 })
const base = `http://beta.localhost:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  for (const world of worlds) {
    for (const size of only) {
      const phone = size === 'phone'
      const owner = world === OWNER
      const label = `${world.split('~')[0].replace('.', '')}-${size}`
      // A narrow window is not a phone: the game calls a page a phone by its user agent (src/core/device.ts).
      const page = await browser.newPage(phone
        ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
        : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
      // The static server answers no POST (the game's own reports home): not the page's fault.
      page.on('console', (m) => { if ((m.type() === 'error' || /pipeline|shader|wgsl|validation/i.test(m.text()) && m.type() === 'warning') && !/status of 405/.test(m.text())) errors.push(`console ${m.type()}: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, (socket) => socket.close())
      // gfx.profile = 1 (Mobile), from the store the game reads it from at start (quality.ts PROFILE_KEY).
      if (phone) await page.addInitScript(() => { try { localStorage.setItem('mira.graphics.profile', '1') } catch { /* The check below fails the take. */ } })
      // High on the desktop, as the owner had it; Medium on the phone, where phones start.
      await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${world}&gfx=${phone ? 2 : 3}&daydream=0`)
      const row = { world, size, label, shots: [], errors }
      try {
        await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
        await page.evaluate((hour) => {
          const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
          const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
          window.__built = []
          b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
          b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
          s.game.quality.setAuto(false)
          s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
          s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', hour); s.params.set('weather.storminess', 0)
          const canvas = document.querySelector('canvas')
          for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
        }, owner ? 17.48 : 15)
        await ticks(page, 120)
        const plan = await page.evaluate(planMouths, { owner, limit: mouthsPerWorld })
        row.realOpenings = plan.realOpenings; row.caverns = plan.caverns
        row.backend = await page.evaluate(() => (window.mira.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl'))
        // The profile the game itself resolved, read from what it says about the device. A phone
        // frame taken on the desktop profile is not a phone frame: the take fails.
        // The profile the game resolved, on a built page: the forced setting (1 is Mobile, quality.ts
        // resolvedQualityProfile) and a preset only the mobile table turns on below Cinematic
        // (sky.viewLut). A phone frame taken on the desktop profile is not a phone frame: the take fails.
        row.device = await page.evaluate(() => {
          const s = window.mira, forced = Number(s.params.get('gfx.profile')?.value), lut = Number(s.params.get('sky.viewLut')?.value)
          return { agentMobile: /Mobile/.test(navigator.userAgent), touch: navigator.maxTouchPoints, forced, viewLut: lut, profile: forced === 1 && lut > 0 ? 'mobile' : forced === 2 || !(lut > 0) ? 'desktop' : 'unknown' }
        })
        // The device class is the user agent's alone (src/core/device.ts): the phone page must carry the phone's.
        if (phone && !(row.device.agentMobile && row.device.touch > 0)) throw new Error('the phone page does not carry a phone user agent and touch')
        if (phone && row.device.profile !== 'mobile') throw new Error(`the game runs its ${row.device.profile} profile on a phone page (gfx.profile ${row.device.forced}, sky.viewLut ${row.device.viewLut})`)
        if (!phone && row.device.profile !== 'desktop') throw new Error(`the game runs its ${row.device.profile} profile on a desktop page`)
        let parkedAt = ''
        for (const view of plan.views) {
          const key = view.park.join(',')
          if (key !== parkedAt) {
            parkedAt = key
            // Park the Buggy by the mouth, nose toward it, and let it settle before any frame here.
            await page.evaluate((view) => {
              const s = window.mira, V = s.game.camera.position.constructor
              const [x, z] = view.park
              s.game.input.external.z = 0; s.game.input.external.x = 0; s.game.input.external.brakes = true
              s.player.teleport(new V(x, s.terrain.heightAt(x, z) + 1.2, z), Math.atan2(-(view.face[0] - x), -(view.face[1] - z)))
            }, view)
            await ticks(page, 240)
          }
          await page.evaluate((view) => {
            const s = window.mira, V = s.game.camera.position.constructor
            s.game.input.external.brakes = true
            s.camera.setCinematicPose(new V(...view.camera), new V(...view.target), view.fov)
          }, view)
          // The camera eases to its pose: wait until it has arrived, then for the frame to settle.
          await page.evaluate(() => { window.__cam = null; window.__still = 0 })
          await page.waitForFunction(() => {
            const c = window.mira.game.camera.position, last = window.__cam
            window.__still = last && Math.hypot(c.x - last[0], c.y - last[1], c.z - last[2]) < 0.002 ? window.__still + 1 : 0
            window.__cam = [c.x, c.y, c.z]
            return window.__still > 45
          }, null, { timeout: 90000, polling: 'raf' }).catch(() => { errors.push(`camera never came to rest at ${view.name}`) })
          await ticks(page, 120)
          // Where it came to rest, against where it was asked to be: more than 3 m off is not this view.
          view.cameraOff = await page.evaluate((view) => {
            const c = window.mira.game.camera.position
            return Math.hypot(c.x - view.camera[0], c.y - view.camera[1], c.z - view.camera[2])
          }, view)
          if (view.cameraOff > 3) errors.push(`${view.name}: the camera rested ${view.cameraOff.toFixed(1)} m from its pose`)
          // The Buggy's speed in the frame: a parked vehicle must be at rest (the filming principle).
          const speed = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) })
          if (speed > 0.15) errors.push(`${view.name}: the Buggy was moving at ${speed.toFixed(2)} m/s`)
          const path = `${out}/${label}-${view.name}.png`
          await page.screenshot({ path })
          row.shots.push({ path, view })
        }
        row.builtInPlay = await page.evaluate(() => window.__built)
      } catch (e) {
        errors.push(`capture: ${e.message}`)
      }
      report.push(row)
      if (errors.length || !row.shots.length) failed = true
      console.log(`${label}: ${row.backend ?? '?'} real openings ${row.realOpenings ?? '?'} of ${row.caverns ?? '?'} caverns, frames ${row.shots.length}, built in play ${row.builtInPlay?.length ?? 'not counted'}, errors ${errors.length}`)
      for (const b of (row.builtInPlay ?? []).slice(0, 12)) console.log(`  built: ${b}`)
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 400)}`)
      await page.close()
      await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
    }
  }
} finally {
  await browser.close()
  await app.close?.()
}
console.log(failed ? 'CAVE MOUTH GALLERY: errors, see above' : 'CAVE MOUTH GALLERY: clean')
process.exit(failed ? 1 : 0)
