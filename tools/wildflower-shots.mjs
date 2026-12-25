/**
 * Wildflower captures (#313): the same meadow views with the wildflower preview off and on, on
 * Alpine and Archipelago, at desktop and phone size, on WebGPU and WebGL 2. A capture for
 * review, not a check.
 *
 *   tools/heavy.sh node tools/wildflower-shots.mjs http://beta.localhost:5713/ /tmp/out [--worlds=alpine,archipelago] [--sizes=desktop,phone] [--backends=webgpu,webgl] [--only=after]
 *
 * Use a `beta.` address so every other preview is at its beta value, as the owner sees it.
 * Per world the views are found once, with the preview on, and reused for every run: the
 * most flowered meadow near a mushroom grotto, or near the first pad on a world without one
 * (from the buggy's height, from close to the ground and from above, where a regular scatter
 * would show most), and the meadow beside the grotto itself. Each run also reports what the
 * GPU was asked to build while the camera moved about the meadow once it had settled there
 * (none is right), console errors, and what the ground cover draws. Writes report.json.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { placeVehicle } from './lib/place-vehicle.mjs'
import { worldToday } from './lib/world-link.mjs'

const [base = 'http://beta.localhost:5713/', out = '/tmp/pico/wildflowers', ...flags] = process.argv.slice(2)
const list = (name, all) => (flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? all).split(',')
const worlds = list('worlds', 'alpine,archipelago'), sizes = list('sizes', 'desktop,phone'), backends = list('backends', 'webgpu,webgl')
const states = list('only', 'before,after')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('wildflower-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}
/** Park the buggy `ahead` metres along a view and `side` metres across it, for scale. */
const parkBuggy = (page, { x, z, ax, az }, ahead, side) =>
  placeVehicle(page, { x: x + ax * ahead - az * side, z: z + az * ahead + ax * side, heading: Math.atan2(ax, az) + 0.9 })

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** Count what the GPU is asked to build from now on. */
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (gl) {
      // WebGL 2: a program is its pipeline, a shader its module.
      window.gpuBuilt = { modules: 0, pipelines: 0, backend: 'webgl2' }
      for (const [fn, key] of [['createShader', 'modules'], ['createProgram', 'pipelines']]) {
        const original = gl[fn].bind(gl)
        gl[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
      }
      return
    }
    window.gpuBuilt = { modules: 0, pipelines: 0, backend: device ? 'webgpu' : 'none' }
    if (!device) return
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
    }
  }
  /** The ground cover's own count of what it draws: plants per layer, and per shape of each layer. */
  window.coverStats = () => {
    const st = s.terrain.cover.stats(), m = s.game.performance
    return { drawn: st.drawn, near: st.near, shapes: st.shapes, draws: m?.drawCalls, triangles: m?.triangles }
  }
  /** Flowers within the full-shape distance of the camera: the meadow layer's count where the preview is on. */
  window.flowersNear = () => {
    const st = s.terrain.cover.stats(), i = st.shapes.findIndex((sh) => sh.length > 1)
    return i < 0 ? 0 : st.near[i]
  }
  window.lookFrom = (x, z, up, ax, az, ahead, lookUp) => {
    const t = s.terrain
    s.camera.setCinematicPose(new V(x, t.heightAt(x, z) + up, z), new V(x + ax * ahead, t.heightAt(x + ax * ahead, z + az * ahead) + lookUp, z + az * ahead), 55)
  }
  /** The most mushroomed grotto: a place `back` metres from it, on the side from which the ground between is lowest, facing it. */
  window.grottoView = (back) => {
    const t = s.terrain, sites = t.grottos?.layout?.() ?? []
    if (!sites.length) return null
    const site = [...sites].sort((a, b) => b.plants.length - a.plants.length)[0]
    let best = null
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * Math.PI * 2
      let top = -Infinity
      for (let k = 1; k <= 6; k++) top = Math.max(top, t.heightAt(site.x + Math.cos(a) * back * k / 6, site.z + Math.sin(a) * back * k / 6))
      if (!best || top < best.top) best = { a, top }
    }
    return { x: site.x + Math.cos(best.a) * back, z: site.z + Math.sin(best.a) * back, ax: -Math.cos(best.a), az: -Math.sin(best.a) }
  }
}

/** Find the views of a world, with the preview on: run once per world. */
async function findViews(page) {
  // Replant at once at each place tried.
  await page.evaluate(() => { window.mira.terrain.cover.sliceMs = 1000 })
  const grotto = await page.evaluate(() => window.grottoView(15))
  // Round the grotto where the world has one (the owner's view was beside one), else the first pad.
  const pad = grotto ?? await page.evaluate(() => { const p = window.mira.terrain.data.layout.spawns[0]; return { x: p.x, z: p.z } })
  let best = null
  for (let ring = 0; ring <= 3; ring++) for (let i = 0; i < (ring ? 6 : 1); i++) {
    const a = i / 6 * Math.PI * 2 + ring * 0.37
    const x = pad.x + Math.cos(a) * ring * 55, z = pad.z + Math.sin(a) * ring * 55
    await page.evaluate(([x, z]) => window.lookFrom(x, z, 1.8, 1, 0, 14, 0.3), [x, z])
    await ticks(page, 4)
    // Where the flowers stand round this place, read from the meadow layer's own slots, and the
    // standpoint and bearing with the most of them in frame on gentle ground.
    const pose = await page.evaluate(() => {
      const s = window.mira, t = s.terrain, cam = s.game.camera.position
      const layer = t.cover.layers.find((l) => l.batches.length > 1)
      if (!layer) return null
      const O = layer.slotOrigin, P = layer.slotParam, pts = []
      for (let k = 0; k < P.length / 4; k++) if (P[k * 4 + 1] > 0) pts.push([O[k * 3], O[k * 3 + 2]])
      let best = null
      for (let gx = -32; gx <= 32; gx += 8) for (let gz = -32; gz <= 32; gz += 8) {
        const x = cam.x + gx, z = cam.z + gz, h = t.heightAt(x, z)
        for (let d = 0; d < 12; d++) {
          const ax = Math.cos(d * Math.PI / 6), az = Math.sin(d * Math.PI / 6)
          // Gentle ground ahead, so the meadow fills the frame.
          const rise = Math.max(Math.abs(t.heightAt(x + ax * 10, z + az * 10) - h), Math.abs(t.heightAt(x + ax * 22, z + az * 22) - h) * 0.6)
          if (rise > 1.6) continue
          let score = 0
          for (const [px, pz] of pts) {
            const dx = px - x, dz = pz - z, dist = Math.hypot(dx, dz)
            if (dist < 3 || dist > 24 || (dx * ax + dz * az) / dist < 0.85) continue
            score += dist < 12 ? 2 : 1
          }
          if (!best || score > best.score) best = { x, z, ax, az, score }
        }
      }
      return best
    })
    if (pose && (!best || pose.score > best.score)) best = pose
  }
  if (!best) throw new Error('no meadow found near the grotto or pad')
  await page.evaluate(() => { window.mira.terrain.cover.sliceMs = 1.2 })
  return { meadow: best, grotto }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
const views = {}
try {
  /** A page in the world, settled: `on` is the preview. */
  const open = async (world, size, backend, on) => {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${worldToday(`${world}.1`, { 'terrain.wildflowers': on ? 1 : 0 })}&gfx=${phone ? 2 : 4}&daydream=0${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    await checkProfile(page, phone, 'wildflower-shots')
    await page.evaluate(helpers)
    const setting = await page.evaluate(() => {
      const s = window.mira
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      // One time of day everywhere: by default the hour turns with the place on the tile.
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
      s.params.set('weather.storminess', 0)
      window.hideUi()
      const value = (id) => { const p = s.params.get(id); return p?.value ?? p }
      return { wildflowers: value('terrain.wildflowers'), grottos: value('world.grottos'), host: location.hostname }
    })
    // Long enough for the start-up veil to lift and everything to settle.
    await ticks(page, 480)
    return { page, errors, setting }
  }
  for (const world of worlds) {
    // The views are found once, with the preview on, on a page of their own: the search visits
    // places the captures do not, and what it wakes there must not count against either run.
    const finder = await open(world, 'desktop', backends[0], true)
    views[world] = await findViews(finder.page)
    console.log(`views ${world} ${JSON.stringify(views[world])}`)
    await finder.page.close()
  }
  for (const world of worlds) for (const size of sizes) for (const backend of backends) for (const state of states) {
    const { page, errors, setting } = await open(world, size, backend, state === 'after')
    const { meadow, grotto } = views[world]
    const shots = [], stats = {}
    const settle = async () => {
      // Every layer replanted round the camera, then a little longer for the view to ease in.
      await ticks(page, 30)
      await page.waitForFunction(() => window.mira.terrain.cover.stats().settled, null, { timeout: 120000 })
      await ticks(page, 120)
    }
    const shoot = async (view) => {
      await settle()
      const path = `${out}/${world}-${size}-${backend}-${state}-${view}.png`
      await page.screenshot({ path })
      shots.push(path)
      stats[view] = await page.evaluate(() => window.coverStats())
    }
    await parkBuggy(page, meadow, 12, 4)
    await page.evaluate((m) => { window.lookFrom(m.x, m.z, 1.8, m.ax, m.az, 14, 0.3) }, meadow)
    await shoot('meadow')
    // Counted from here: the camera stays in this meadow, so what is built is the cover's.
    await page.evaluate(() => window.countBuilds())
    await page.evaluate((m) => window.lookFrom(m.x + m.ax * 4, m.z + m.az * 4, 0.8, m.ax, m.az, 3.5, 0.25), meadow)
    await shoot('close')
    await page.evaluate((m) => window.lookFrom(m.x - m.ax * 6, m.z - m.az * 6, 11, m.ax, m.az, 22, 0), meadow)
    await shoot('above')
    // A pass across the meadow at driving height, so plants change between their shapes on the way.
    for (let k = 1; k <= 4; k++) {
      await page.evaluate(([m, k]) => window.lookFrom(m.x + m.ax * k * 14, m.z + m.az * k * 14, 2.2, m.ax, m.az, 14, 0.3), [meadow, k])
      await ticks(page, 40)
    }
    await settle()
    const built = await page.evaluate(() => ({ ...window.gpuBuilt }))
    if (grotto) {
      await parkBuggy(page, grotto, 8, -3.5)
      await page.evaluate((g) => { window.lookFrom(g.x, g.z, 2.2, g.ax, g.az, 15, 1.2) }, grotto)
      await shoot('grotto')
    }
    const row = { world, size, backend, state, setting, built, errors: errors.slice(0, 8), stats, shots }
    report.push(row)
    console.log(`RUN ${world} ${size} ${backend} ${state} wildflowers=${setting.wildflowers} grottos=${setting.grottos} host=${setting.host} built=${JSON.stringify(built)} errors=${errors.length} frames=${shots.length} meadow=${JSON.stringify(stats.meadow)}`)
    for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify({ views, report }, null, 2))
  await browser.close()
}
