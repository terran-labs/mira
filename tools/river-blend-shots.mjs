/**
 * River seating and confluence captures (#289): each river of a world from the side on a steep
 * stretch, at its mouth in the pool, lake or sea it reaches, and where one leaves the summit
 * lake, with the setting on and off. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/river-blend-shots.mjs <built checkout> <out dir> [--worlds=volcanic.1,alpine.4] [--only=desktop-webgpu,phone-webgl] [--off]
 *
 * Per world, backend (WebGPU, WebGL 2) and size (1440x900, 390x844): the frames, the node
 * graphs and pipelines built after entry (none is right) and the page's errors, in
 * report.json beside the PNGs. `--off` adds the same views with `terrain.riverSeating` 0 on
 * desktop WebGPU, to compare.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [dir = '.', out = '/tmp/pico/river-blend-289', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const worlds = flag('worlds', 'volcanic.1,volcanic.2,alpine.4,archipelago.1').split(',')
const only = flag('only', 'desktop-webgpu,desktop-webgl,phone-webgpu,phone-webgl').split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('river-blend-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page: the views of this world's rivers, from its terrain data alone (the same with the setting on or off). */
const planViews = () => {
  const s = window.mira, t = s.terrain, lava = t.data.lava
  const views = []
  const ground = (x, z) => t.heightAt(x, z)
  const centre = lava.lake ?? { x: 0, z: 0 }
  // From downhill and a little to one side, looking back up at the river: off a mountain's
  // flank the ground falls away under the camera, so nothing stands between it and the river,
  // and a ribbon that hangs in the air shows the gap under it.
  const from = (p, out, aside, up, name) => {
    const l = Math.hypot(p.x - centre.x, p.z - centre.z) || 1, dx = (p.x - centre.x) / l, dz = (p.z - centre.z) / l
    const cx = p.x + dx * out - dz * aside, cz = p.z + dz * out + dx * aside
    const target = [p.x, ground(p.x, p.z) + 1, p.z]
    views.push({ name, camera: [cx, Math.max(ground(cx, cz) + 4, target[1] + up), cz], target, buggy: null })
  }
  lava.rivers.forEach((r, ri) => {
    const pts = r.points
    if (pts.length < 8) return
    // Where the planned line stood furthest above the ground, clear of the mouth.
    let worst = 2, hang = -Infinity
    for (let i = 0; i < pts.length - 6; i++) { const h = pts[i].y - ground(pts[i].x, pts[i].z); if (h > hang) { hang = h; worst = i } }
    if (ri < 3) from(pts[worst], 38, 22, 10, `river${ri}-flank`)
    // The mouth: from beyond the pool, looking back at where the river reaches the still liquid.
    if (ri < 3) from(pts[pts.length - 1], 34, 16, 13, `river${ri}-mouth`)
    if (r.overflow && lava.lake) {
      // Where it leaves the summit lake: from over the lake, looking out along it.
      let i = 0
      while (i < pts.length - 2 && Math.hypot(pts[i].x - lava.lake.x, pts[i].z - lava.lake.z) < lava.lake.radius) i++
      const p = pts[i], q = pts[0], l = Math.hypot(p.x - q.x, p.z - q.z) || 1, dx = (p.x - q.x) / l, dz = (p.z - q.z) / l
      views.push({ name: `river${ri}-lake-outlet`, camera: [p.x - dx * 26 - dz * 8, lava.lake.surface + 9, p.z - dz * 26 + dx * 8], target: [p.x + dx * 4, lava.lake.surface, p.z + dz * 4], buggy: null })
    }
  })
  return views
}

const app = await serveStable({ dir, port: 0 })
const base = `http://127.0.0.1:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  const runs = []
  for (const world of worlds) {
    for (const key of only) runs.push({ world, size: key.split('-')[0], backend: key.split('-')[1], seated: 1 })
    if (flags.includes('--off')) runs.push({ world, size: 'desktop', backend: 'webgpu', seated: 0 })
  }
  for (const run of runs) {
    const phone = run.size === 'phone'
    const label = `${run.world.replace('.', '')}-${run.size}-${run.backend}${run.seated ? '' : '-off'}`
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // The static server answers no POST (the game's own reports home): not the page's fault.
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    // A real entry: the setting is part of the world the link names, so the rivers are built and
    // their materials warmed with everything else before the veil lifts, as a player's would be.
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${run.world}~terrain.riverSeating=${run.seated}&gfx=${phone ? 2 : 4}&daydream=0${run.backend === 'webgl' ? '&webgl=1' : ''}`)
    const row = { ...run, label, shots: [], errors }
    try {
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      await checkProfile(page, phone, 'river-blend-shots')
      await endArrival(page)
      row.setting = await page.evaluate(() => ({ riverSeating: window.mira.terrain.data.settings.riverSeating, backend: window.mira.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl' }))
      // From here on anything the renderer builds is built in play.
      await page.evaluate(() => {
        const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
        const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
        window.__built = []
        b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
        b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13); s.params.set('weather.storminess', 0)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      })
      await ticks(page, 240)
      const views = await page.evaluate(planViews)
      for (const view of views) {
        await page.evaluate((view) => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
          if (view.buggy) { s.player.teleport(new V(view.buggy[0], t.heightAt(view.buggy[0], view.buggy[1]) + 1, view.buggy[1]), 0); s.game.input.external.brakes = true }
          s.camera.setCinematicPose(new V(...view.camera), new V(...view.target), 55)
        }, view)
        // The camera eases to its pose: wait until it has arrived, then for the frame to settle.
        await page.waitForFunction((view) => {
          const c = window.mira.game.camera.position
          return Math.hypot(c.x - view.camera[0], c.y - view.camera[1], c.z - view.camera[2]) < 0.2
        }, view, { timeout: 60000 }).catch(() => { errors.push(`camera did not reach ${view.name}`) })
        await ticks(page, 90)
        const path = `${out}/${label}-${view.name}.png`
        await page.screenshot({ path })
        row.shots.push(path)
      }
      row.builtInPlay = await page.evaluate(() => window.__built)
    } catch (e) {
      errors.push(`capture: ${e.message}`)
    }
    report.push(row)
    if (errors.length || row.builtInPlay?.length || !row.shots.length) failed = true
    console.log(`${label}: setting ${JSON.stringify(row.setting)} frames ${row.shots.length} built in play ${row.builtInPlay?.length ?? 'not counted'} errors ${errors.length}`)
    for (const b of (row.builtInPlay ?? []).slice(0, 12)) console.log(`  built: ${b}`)
    for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 400)}`)
    await page.close()
    await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
  await app.close?.()
}
console.log(failed ? 'RIVER BLEND SHOTS: builds in play or errors, see above' : 'RIVER BLEND SHOTS: clean')
process.exit(failed ? 1 : 0)
