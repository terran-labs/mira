/**
 * Volcano summit captures (#309): each summit style of a world from the air, from the far side,
 * from the rim road, down into the crater and from straight overhead, beside the summit as
 * shipped (style 0). A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/peak-shots.mjs <built checkout> <out dir> [--worlds=obsidian.1,volcanic.1] [--styles=0,1,2,3] [--only=desktop-webgpu,desktop-webgl,phone-webgpu] [--hour=15] [--production] [--drive]
 *
 * Per world, style, backend (WebGPU, WebGL 2) and size (1440x900, 390x844): the frames, the node
 * graphs and pipelines built after entry (none is right) and the page's errors, in report.json
 * beside the PNGs.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', out = '/tmp/pico/peak-309', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const worlds = flag('worlds', 'obsidian.1,volcanic.1').split(',')
const styles = flag('styles', '0,1,2,3').split(',').map(Number)
const only = flag('only', 'desktop-webgpu').split(',')
const hour = Number(flag('hour', '15'))
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('peak-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page: the views of this world's summit, from its terrain data alone. */
const planViews = () => {
  const t = window.mira.terrain, d = t.data, v = d.layout.volcano, top = d.layout.summitHeight
  const rho = v.calderaRadius * 1.45 + 4
  // The side the lava leaves by: the breach when there is one, else the first river's source.
  const src = d.lava.rivers.find((r) => r.overflow)?.points.at(-1) ?? d.lava.rivers[0]?.points[0] ?? { x: v.x + 1, z: v.z }
  const l = Math.hypot(src.x - v.x, src.z - v.z) || 1, bx = (src.x - v.x) / l, bz = (src.z - v.z) / l
  const turn = (deg) => { const a = deg * Math.PI / 180; return [bx * Math.cos(a) - bz * Math.sin(a), bx * Math.sin(a) + bz * Math.cos(a)] }
  const at = (deg, r, y) => { const [x, z] = turn(deg); return [v.x + x * r, y, v.z + z * r] }
  const lake = d.lava.lake?.surface ?? top - 10
  return [
    // The whole mountain with the lava side toward the camera.
    { name: 'aerial-wide', camera: at(35, 540, top + 230), target: [v.x, top - 40, v.z] },
    // The far side: the back of the crown against the sky.
    { name: 'aerial-back', camera: at(205, 470, top + 120), target: [v.x, top + 10, v.z] },
    // Low and close: the rim peaks as a silhouette.
    { name: 'crown-close', camera: at(115, 330, top + 28), target: [v.x, top + 40, v.z] },
    // From the rim road, a driver's height above it, looking round the crown and into the crater.
    { name: 'rim-road', camera: at(150, rho, t.heightAt(...at(150, rho, 0).filter((_, i) => i !== 1)) + 3), target: at(95, rho * 1.5, top + 22) },
    { name: 'rim-across', camera: at(170, rho - 14, top + 9), target: at(-10, rho * 1.2, top - 6) },
    // Down into the crater from over the breach.
    { name: 'crater', camera: at(8, rho * 1.25, top + 70), target: [v.x, lake, v.z] },
    // Straight down: the drainage as the map shows it.
    { name: 'overhead', camera: [v.x, top + 520, v.z + 1], target: [v.x, 0, v.z] },
  ]
}

const app = await serveStable({ dir, port: 0 })
// A beta host name, so the page takes the beta defaults (shared/channel.ts): cliff subdivision and
// the other previews are on, as the owner sees them. `--production` captures the production page.
const base = `http://${flags.includes('--production') ? '127.0.0.1' : 'beta.localhost'}:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  const runs = []
  for (const world of worlds) for (const style of styles) for (const key of only) runs.push({ world, style, size: key.split('-')[0], backend: key.split('-')[1] })
  for (const run of runs) {
    const phone = run.size === 'phone'
    const label = `${run.world.replace('.', '')}-style${run.style}-${run.size}-${run.backend}`
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // The static server answers no POST (the game's own reports home): not the page's fault.
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    // A real entry: the style is part of the world the link names, so the summit is built and its
    // materials warmed with everything else before the veil lifts, as a player's would be. The
    // other terrain previews are named too, so every style is seen as a beta room has it.
    const link = `${run.world}~terrain.macroShapes=1,terrain.peakStyle=${run.style},terrain.riverSeating=1`
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${link}&gfx=${phone ? 2 : 4}&daydream=0${run.backend === 'webgl' ? '&webgl=1' : ''}`)
    const row = { ...run, label, shots: [], errors }
    try {
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      row.setting = await page.evaluate(() => ({
        peakStyle: window.mira.terrain.data.settings.peakStyle, cliffSubdiv: window.mira.params.get('terrain.cliffSubdiv')?.value,
        riverSeating: window.mira.terrain.data.settings.riverSeating, rivers: window.mira.terrain.data.lava.rivers.length,
        backend: window.mira.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl',
      }))
      // From here on anything the renderer builds is built in play.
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
      }, hour)
      await ticks(page, 240)
      const views = await page.evaluate(planViews)
      for (const view of views) {
        await page.evaluate((view) => {
          const s = window.mira, V = s.game.camera.position.constructor
          s.camera.setCinematicPose(new V(...view.camera), new V(...view.target), 55)
        }, view)
        // The camera eases to its pose: wait until it has arrived, then for the frame to settle.
        await page.waitForFunction((view) => {
          const c = window.mira.game.camera.position
          return Math.hypot(c.x - view.camera[0], c.y - view.camera[1], c.z - view.camera[2]) < 0.5
        }, view, { timeout: 60000 }).catch(() => { errors.push(`camera did not reach ${view.name}`) })
        await ticks(page, 120)
        const path = `${out}/${label}-${view.name}.png`
        await page.screenshot({ path })
        row.shots.push(path)
      }
      if (flags.includes('--drive')) {
        // One real drive: the buggy set down on the climb 60 points below the rim, driven up the
        // last of it and round the rim road by steering at the road's own points. It must keep to
        // the road: stay within its width, upright, and get most of the way round.
        row.drive = await page.evaluate(async () => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
          const [climb, rim] = [t.data.roads.find((r) => r.kind === 'volcano'), t.data.roads.find((r) => r.kind === 'rim')]
          const tail = climb.points.slice(-60), end = tail.at(-1)
          // Round the rim from the end of the climb, the longer way.
          let join = 0
          rim.points.forEach((p, i) => { if (Math.hypot(p.x - end.x, p.z - end.z) < Math.hypot(rim.points[join].x - end.x, rim.points[join].z - end.z)) join = i })
          const round = join < rim.points.length / 2 ? rim.points.slice(join) : rim.points.slice(0, join + 1).reverse()
          const route = [...tail, ...round.slice(3)]
          const a = route[0], b = route[2]
          s.camera.clearCinematicPose?.()
          s.player.teleport(new V(a.x, t.heightAt(a.x, a.z) + 1, a.z), Math.atan2(-(b.x - a.x), -(b.z - a.z)))
          delete s.game.input.external.brakes
          let at = 0, worstOff = 0, worstAt = 0, lowestUp = 1, lowestAt = 0, sign = 1, lastGap = Infinity, worse = 0
          const from = s.game.tick
          const trace = []
          await new Promise((done) => {
            const step = () => {
              const p = s.player.body.translation(), v = s.player.body.linvel(), q = s.player.body.rotation()
              while (at < route.length - 1 && Math.hypot(route[at].x - p.x, route[at].z - p.z) < 9) at++
              const g = route[at], dx = g.x - p.x, dz = g.z - p.z, l = Math.hypot(dx, dz) || 1, sp = Math.hypot(v.x, v.z)
              // Steer by the turn from the way it is moving to the way to the next point.
              const cross = sp > 1 ? (v.x * dz - v.z * dx) / (sp * l) : 0
              // The steering axis's hand is found by trying: if the gap keeps growing, it is the other one.
              if (l > lastGap + 0.01) { if (++worse > 45) { sign = -sign; worse = 0 } } else worse = 0
              lastGap = l
              s.game.input.external.x = Math.max(-1, Math.min(1, sign * cross * 2.5))
              // An unhurried pace: the climb meets the rim road at a right angle, and this driver is no racer.
              s.game.input.external.y = sp > 9 ? 0 : 1
              s.game.input.external.brakes = sp > 11
              let off = Infinity
              for (const r of route) off = Math.min(off, Math.hypot(r.x - p.x, r.z - p.z))
              if (off > worstOff) { worstOff = off; worstAt = at }
              const up = 1 - 2 * (q.x * q.x + q.z * q.z)
              if (up < lowestUp) { lowestUp = up; lowestAt = at }
              if ((s.game.tick - from) % 60 === 0) trace.push([at, +off.toFixed(1), +up.toFixed(2), +sp.toFixed(1), +p.y.toFixed(1), +t.heightAt(p.x, p.z).toFixed(1), +route[at].y.toFixed(1), sign])
              if (at >= route.length - 1 || s.game.tick - from > 60 * 120) { s.game.input.external.x = 0; s.game.input.external.y = 0; s.game.input.external.brakes = true; done() } else requestAnimationFrame(step)
            }
            step()
          })
          return { reached: at, of: route.length - 1, worstOffRoad: +worstOff.toFixed(1), worstAtPoint: worstAt, lowestUp: +lowestUp.toFixed(2), lowestUpAtPoint: lowestAt, seconds: +((s.game.tick - from) / 60).toFixed(0), trace }
        })
      }
      row.builtInPlay = await page.evaluate(() => window.__built)
    } catch (e) {
      errors.push(`capture: ${e.message}`)
    }
    report.push(row)
    if (errors.length || row.builtInPlay?.length || !row.shots.length) failed = true
    if (row.drive) console.log(`${label}: drive ${JSON.stringify({ ...row.drive, trace: undefined })}`)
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
console.log(failed ? 'PEAK SHOTS: builds in play or errors, see above' : 'PEAK SHOTS: clean')
process.exit(failed ? 1 : 0)
