/**
 * Mushroom grotto captures (#37): a grotto on each of three worlds, with the buggy beside it
 * for scale, by day, at dusk and at night. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/grotto-shots.mjs http://127.0.0.1:5631/ /tmp/out <treatment 1..3> [frames,stats,builds] [--phone|--desktop] [--worlds=swamp,archipelago,alpine]
 *
 * `frames`: per world, a wide view by day, dusk and night and a close view under the caps at
 * night; 1440x900 and 390x844 by default. `stats` (first world, desktop): mushrooms and
 * stands drawn at each graphics level, and the draw calls and triangles the grottos add.
 * `builds` (desktop): shader modules and pipelines built on entering the first world with
 * grottos off and with them on, and when dusk arrives with a grotto in view. Writes
 * report-<size>.json beside the PNGs.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5631/', out = '/tmp/pico/grottos', treatmentArg = '1', list = 'frames', ...flags] = process.argv.slice(2)
const treatment = Number(treatmentArg)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const worlds = (flags.find(f => f.startsWith('--worlds='))?.slice(9) ?? 'swamp,archipelago,alpine').split(',')
const wants = list.split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('grotto-shots: deadline reached, giving up'); process.exit(2) }, 45 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** Count what the GPU is asked to build from now on. */
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device
    if (window.gpuBuilt || !device) { window.gpuBuilt ??= { modules: 0, pipelines: 0, counted: false }; return }
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: true }
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
    }
  }
  /** The grotto with the most mushrooms, and the buggy parked beside it. `back` metres from it, `up` above its ground. */
  window.frameGrotto = (back, up, lookUp) => {
    const t = s.terrain, sites = t.grottos?.layout?.() ?? []
    if (!sites.length) return null
    const site = [...sites].sort((a, b) => b.plants.length - a.plants.length)[0]
    const y = t.heightAt(site.x, site.z)
    // From the side the ground is lowest between, so no rise hides the stand.
    let best = null
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * Math.PI * 2
      let top = -Infinity
      for (let k = 1; k <= 6; k++) top = Math.max(top, t.heightAt(site.x + Math.cos(a) * back * k / 6, site.z + Math.sin(a) * back * k / 6))
      if (!best || top < best.top) best = { a, top }
    }
    const a = best.a, cx = site.x + Math.cos(a) * back, cz = site.z + Math.sin(a) * back
    s.camera.setCinematicPose(new V(cx, Math.max(t.heightAt(cx, cz) + 1.2, y + up), cz), new V(site.x, y + lookUp, site.z), 55)
    // The buggy to one side of the line of sight, 11 m from the middle, side on to the camera.
    const bx = site.x + Math.cos(a + 0.75) * 11, bz = site.z + Math.sin(a + 0.75) * 11
    s.player.teleport(new V(bx, t.heightAt(bx, bz) + 1, bz), a)
    s.game.input.external.brakes = true
    const tallest = Math.max(...site.plants.map(p => p.scale)) * 3
    return { sites: sites.length, plants: site.plants.length, tallest: +tallest.toFixed(1), at: [site.x, y, site.z].map(n => +n.toFixed(1)) }
  }
  window.grottoStats = () => {
    const g = s.terrain.grottos, m = s.game.performance
    let stands = 0, shown = 0
    s.game.scene.getObjectByName('grottos')?.traverse(o => { if (o.isInstancedMesh) { stands++; if (o.visible) shown++ } })
    return { mushrooms: g?.count ?? 0, standsInView: shown, standsInWorld: stands, draws: m.drawCalls, triangles: m.triangles }
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone', report = {}
    const open = async (world, grottos) => {
      const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${world}&seed=1&gfx=4`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
      await page.evaluate(helpers)
      await page.evaluate((grottos) => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        // One time of day everywhere: by default the hour turns with the place on the tile.
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
        s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
        if (grottos) s.params.set('world.grottos', grottos)
        window.hideUi()
      }, grottos)
      // Long enough for the start-up veil to lift and everything to settle.
      await ticks(page, 480)
      return { page, errors }
    }
    const hour = async (page, h) => { await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), h); await ticks(page, 240) }

    if (wants.includes('frames')) for (const world of worlds) {
      const { page, errors } = await open(world, treatment)
      const shots = []
      let info = null
      for (const [light, h] of [['day', 13], ['dusk', 17.9], ['night', 23]]) {
        info = await page.evaluate(() => window.frameGrotto(24, 5.5, 3))
        if (!info) break
        await hour(page, h)
        const path = `${out}/${world}-${size}-${light}-wide.png`
        await page.screenshot({ path })
        shots.push(path)
      }
      if (info) {
        // Under the caps, looking up at the gills.
        await page.evaluate(() => window.frameGrotto(7, 1.3, 4.5))
        await ticks(page, 300)
        const path = `${out}/${world}-${size}-night-under.png`
        await page.screenshot({ path })
        shots.push(path)
      }
      report[world] = { info, shots, errors: errors.slice(0, 8) }
      console.log(`frames ${size} ${world} ${JSON.stringify(info)} frames=${shots.length} errors=${errors.length}`)
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
      await page.close()
    }

    if (wants.includes('stats') && !phone) {
      const { page } = await open(worlds[0], treatment)
      await page.evaluate(() => window.frameGrotto(24, 5.5, 3))
      const rows = []
      for (let level = 0; level <= 5; level++) {
        await page.evaluate((level) => window.mira.params.set('gfx.quality', level), level)
        await ticks(page, 300)
        const on = await page.evaluate(() => window.grottoStats())
        // The same view without them: what they add.
        await page.evaluate(() => { window.mira.game.scene.getObjectByName('grottos').visible = false })
        await ticks(page, 20)
        const off = await page.evaluate(() => window.grottoStats())
        await page.evaluate(() => { window.mira.game.scene.getObjectByName('grottos').visible = true })
        const row = { level, mushrooms: on.mushrooms, standsInView: on.standsInView, standsInWorld: on.standsInWorld, drawsAdded: on.draws - off.draws, trianglesAdded: on.triangles - off.triangles }
        rows.push(row)
        console.log(`stats ${worlds[0]} ${JSON.stringify(row)}`)
      }
      report.stats = rows
      await page.close()
    }

    if (wants.includes('builds') && !phone) {
      // Entering a world from another: once with grottos off, once with them on, each on a fresh page.
      const from = worlds[1] ?? 'archipelago', to = worlds[0]
      const rows = []
      for (const grottos of [0, treatment]) {
        const { page } = await open(from, grottos)
        await page.evaluate(() => window.countBuilds())
        const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await page.evaluate((to) => window.mira.planets.applyPlanet(to, 1), to)
        await ticks(page, 900)
        const entered = await page.evaluate(() => ({ ...window.gpuBuilt }))
        // A grotto in view by day, then dusk and night arrive.
        const info = await page.evaluate(() => window.frameGrotto?.(24, 5.5, 3))
        await ticks(page, 600)
        const settled = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await hour(page, 17.9); await hour(page, 23)
        const dark = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const row = {
          grottos, counted: entered.counted, grottoInView: !!info,
          onEntering: { modules: entered.modules - before.modules, pipelines: entered.pipelines - before.pipelines },
          onFirstView: { modules: settled.modules - entered.modules, pipelines: settled.pipelines - entered.pipelines },
          asDuskAndNightArrive: { modules: dark.modules - settled.modules, pipelines: dark.pipelines - settled.pipelines },
        }
        rows.push(row)
        console.log(`builds ${from}->${to} ${JSON.stringify(row)}`)
        await page.close()
      }
      report.builds = rows
    }
    await writeFile(`${out}/report-${size}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
