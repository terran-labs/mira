/**
 * Distant lava captures (#311): the lava sea from a hillside, from the air and from high up, by
 * day and by night, with each value of lava.farTexture from one fixed camera. A capture for
 * review, not a check.
 *
 *   tools/heavy.sh node tools/far-lava-shots.mjs /tmp/out [--desktop|--phone] [--webgl|--webgpu] [--planets=obsidian,volcanic] [--poses=a,b] [--styles=0,1,2,3] [--seed=4] [--set=id:value,...] [--tag=name]
 *
 * Each pose is taken at 1440x900 and 390x844, on WebGPU and WebGL 2, unless a flag narrows it.
 * Serves this checkout itself (the dev server) and stops it when done. Writes a report beside
 * the PNGs: per frame, shader modules and pipelines built while the look was switched and held
 * (0 is right: the look is a uniform), and console errors.
 *
 * `--cost` takes no pictures. It holds two cameras where the sea fills the view (one inside the
 * band where the near and the distant pattern are both drawn, one past it) and times frames
 * under each look in the order 0 1 2 3 3 2 1 0, twice, with the frame rate uncapped: the median
 * interval between animation frames, which is the whole frame (script, draw and GPU), on this
 * machine. A number to report beside the machine's load, not a check.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/pico/far-lava-311', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const planets = flag('planets', 'obsidian,volcanic').split(',')
const styles = flag('styles', '0,1,2,3').split(',').map(Number)
const seed = flag('seed', '4')
// Parameters to set before any frame, for looking into something: --set=sky.planetaryAtmo:0,lava.farScale:1.5
const overrides = flag('set', '').split(',').filter(Boolean).map(pair => pair.split(':'))
const tag = flag('tag', '')
const cost = flags.includes('--cost')
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('far-lava-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

/**
 * name: hour (the planet's own when not given), and where the camera stands. `overlook` is the highest ground 120 to 320 m inland
 * of the coast, looking out to sea. Otherwise `height` above the sea, `over` metres seaward of
 * the coast (negative is inland) and `reach`, how far out along the sea the camera looks.
 * The planet is small (about 800 m in radius as drawn), so from 1600 m it is a ball below.
 */
const POSES = {
  // For --cost: straight down on open sea, inside the blend band and past it.
  'cost-band': { height: 600, over: 420, reach: 1 },
  'cost-far': { height: 1500, over: 420, reach: 1 },
  'overlook-day': { overlook: true },
  'aerial-day': { height: 400, over: -120, reach: 900 },
  'summit-day': { height: 800, over: -60, reach: 700 },
  'high-day': { height: 1600, over: 0, reach: 500 },
  'orbit-day': { height: 3000, over: 0, reach: 300 },
  'overlook-night': { hour: 0.5, overlook: true },
  'aerial-night': { hour: 0.5, height: 400, over: -120, reach: 900 },
  'high-night': { hour: 0.5, height: 1600, over: 0, reach: 500 },
}
const poses = flag('poses', cost ? 'cost-band,cost-far' : Object.keys(POSES).filter(n => !n.startsWith('cost-')).join(',')).split(',')
for (const n of poses) if (!POSES[n]) { console.log(`unknown pose ${n}; known: ${Object.keys(POSES).join(', ')}`); process.exit(1) }
await mkdir(out, { recursive: true })

const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!(device || gl) }
    const wrap = (target, fn, key) => { const original = target[fn].bind(target); target[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) } }
    if (gl) { wrap(gl, 'createShader', 'modules'); wrap(gl, 'createProgram', 'pipelines') }
    else if (device) { wrap(device, 'createShaderModule', 'modules'); wrap(device, 'createRenderPipeline', 'pipelines'); wrap(device, 'createRenderPipelineAsync', 'pipelines') }
  }
  /** The bearing with the highest ground just inland of the coast: where an overlook is. */
  window.findCoast = () => {
    const t = s.terrain, sea = Number(s.params.get('world.lavaAltitude')?.value ?? 0)
    let best = null
    for (let i = 0; i < 32; i++) {
      const a = (i / 32) * Math.PI * 2, c = Math.cos(a), n = Math.sin(a)
      let coast = 0
      // The world is a tile that wraps: past half its width a bearing is walking back onto land.
      for (let r = t.size / 2 - 10; r > 100; r -= 10) if (t.heightAt(c * r, n * r) > sea + 0.5) { coast = r; break }
      if (!coast) continue
      for (let r = coast - 260; r <= coast - 60; r += 10) {
        const h = t.heightAt(c * r, n * r) - sea
        if (!best || h > best.rise) best = { a, coast, r, rise: h, sea }
      }
    }
    return best
  }
  window.pose = (shot, at) => {
    const t = s.terrain, c = Math.cos(at.a), n = Math.sin(at.a)
    const r = shot.overlook ? at.r : at.coast + shot.over
    const y = shot.overlook ? t.heightAt(c * r, n * r) + 8 : at.sea + shot.height
    const far = shot.overlook ? at.coast + 500 : r + shot.reach
    s.camera.setCinematicPose(new V(c * r, y, n * r), new V(c * far, shot.overlook ? at.sea - 60 : at.sea, n * far), 60)
    s.game.input.external.brakes = true
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', ...(cost ? ['--disable-gpu-vsync', '--disable-frame-rate-limit'] : [])] })
try {
  for (const backend of backends) for (const size of sizes) for (const planet of planets) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}?planet=${planet}&seed=${seed}&autoplay=1&vehicle=jet&daydream=0&room=farlava-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'far-lava-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(helpers)
    const at = await page.evaluate(overrides => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      // A day pose is taken at the planet's own hour, the light its sea is usually seen in.
      window.dayHour = Number(params.get('sun.timeOfDay').value)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      // The page is local, so it starts on production defaults; the beta's sky is what the owner sees.
      params.set('sky.planetaryAtmo', 1)
      for (const [id, value] of overrides) params.set(id, Number(value))
      window.hideUi(); window.countBuilds()
      return window.findCoast()
    }, overrides)
    if (!at) { console.log(`${planet}: no coast found`); await page.close(); continue }
    console.log(`${planet} ${size} ${actual}: coast ${JSON.stringify(at)}`)
    // Every look once before any frame is counted, so each has drawn.
    for (const v of [1, 2, 3, 0]) { await page.evaluate(v => window.mira.params.set('lava.farTexture', v), v); await ticks(page, 20) }
    for (const name of poses) {
      const shot = POSES[name]
      await page.evaluate(({ shot, at }) => { window.mira.params.set('sun.timeOfDay', shot.hour ?? window.dayHour); window.pose(shot, at) }, { shot, at })
      // The camera eases to its pose and the exposure settles.
      await ticks(page, 360)
      if (cost) {
        const samples = new Map(styles.map(v => [v, []]))
        for (const style of [...styles, ...styles.toReversed(), ...styles, ...styles.toReversed()]) {
          await page.evaluate(v => window.mira.params.set('lava.farTexture', v), style)
          await ticks(page, 30)
          samples.get(style).push(await page.evaluate(() => new Promise(done => {
            const times = []; let last = performance.now()
            const tick = now => { times.push(now - last); last = now; if (times.length < 400) requestAnimationFrame(tick); else { times.sort((a, b) => a - b); done(+times[200].toFixed(3)) } }
            requestAnimationFrame(tick)
          })))
        }
        for (const [style, list] of samples) {
          const row = { planet, pose: name, style, backend: actual, size, level: await page.evaluate(() => window.mira.game.quality.governor.level), medianFrameMs: list, mean: +(list.reduce((a, b) => a + b, 0) / list.length).toFixed(3), errors: errors.splice(0) }
          report.push(row)
          console.log(JSON.stringify(row))
        }
        continue
      }
      for (const style of styles) {
        const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await page.evaluate(v => window.mira.params.set('lava.farTexture', v), style)
        await ticks(page, 40)
        const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const info = await page.evaluate(() => ({ y: +window.mira.game.camera.position.y.toFixed(1), level: window.mira.game.quality.governor.level }))
        const file = `${planet}-${name}-style${style}-${size}-${actual}${tag ? '-' + tag : ''}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = { file, planet, pose: name, style, backend: actual, size, ...info, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
await writeFile(`${out}/${cost ? 'cost' : 'report'}-${sizes.join('+')}-${backends.join('+')}-${planets.join('+')}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines)
console.log(`far-lava-shots: ${report.length} ${cost ? 'timings' : 'frames'}, ${bad.length} with errors or builds, load ${(await import('node:os')).loadavg()[0].toFixed(1)}`)
process.exit(0)
