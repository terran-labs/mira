/**
 * Planetary atmosphere captures (#284): the sky from the ground, from a jet's hover height
 * and from high above, with sky.planetaryAtmo off and on. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/planetary-atmo-shots.mjs /tmp/out [shots] [--desktop|--phone] [--webgl|--webgpu] [--dist=<built checkout>]
 *
 * `shots` is a comma list of names from SHOTS below (default all). Each is taken at 1440x900
 * and 390x844, on WebGPU and WebGL 2, unless a flag narrows it. Serves this checkout itself
 * (the dev server, or a built one with --dist) and stops it when done. Writes report.json
 * beside the PNGs: per frame, shader modules and pipelines built while the pose was held, and
 * per page those built by switching the atmosphere on and off in play (0 is right for both),
 * and console errors.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/pico/spherical-atmo-284', list = 'all', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const dist = flags.find(f => f.startsWith('--dist='))?.slice(7)
const extraQuery = flags.find(f => f.startsWith('--query='))?.slice(8) ?? ''
// Page script run once the pose is set, for looking into something: --eval='...'
const evalJs = flags.find(f => f.startsWith('--eval='))?.slice(7)
const tag = flags.find(f => f.startsWith('--tag='))?.slice(6) ?? ''
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('planetary-atmo-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

/**
 * name: planet, hour, camera height above the sphere (0 for the ground view from spawn pad 0),
 * pitch in degrees (0 level, negative down), `toSun` 1 to face the sun's bearing and -1 away,
 * and `atmo` values to take it with.
 */
const SHOTS = {
  'ground-archipelago-day': { planet: 'archipelago', hour: 12.5, height: 0, pitch: 38, toSun: 1, atmo: [0, 1] },
  'ground-archipelago-sunset': { planet: 'archipelago', hour: 17.6, height: 0, pitch: 32, toSun: 1, atmo: [0, 1] },
  'ground-archipelago-dusk': { planet: 'archipelago', hour: 18.3, height: 0, pitch: 32, toSun: 1, atmo: [0, 1] },
  'ground-archipelago-night': { planet: 'archipelago', hour: 23.5, height: 0, pitch: 40, toSun: -1, atmo: [0, 1] },
  'ground-desert-day': { planet: 'desert', hour: 13, height: 0, pitch: 38, toSun: 1, atmo: [0, 1] },
  'ground-moon-day': { planet: 'moon', hour: 13, height: 0, pitch: 38, toSun: 1, atmo: [0, 1] },
  'hover511-level-sun': { planet: 'archipelago', hour: 14, height: 511, pitch: 0, toSun: 1, atmo: [0, 1] },
  'hover511-down': { planet: 'archipelago', hour: 14, height: 511, pitch: -32, toSun: 1, atmo: [0, 1] },
  'high1000-down': { planet: 'archipelago', hour: 14, height: 1000, pitch: -38, toSun: 1, atmo: [0, 1] },
  'high1000-sunset': { planet: 'archipelago', hour: 17.9, height: 1000, pitch: -30, toSun: 1, atmo: [1] },
  'hover511-pad': { planet: 'archipelago', hour: 14, height: 511, pitch: -75, toSun: 1, overPad: true, atmo: [0, 1] },
  'hover200-pad': { planet: 'archipelago', hour: 14, height: 200, pitch: -40, toSun: -1, overPad: true, atmo: [0, 1] },
  'hover511-moon': { planet: 'moon', hour: 13, height: 511, pitch: -25, toSun: 1, atmo: [1] },
  'hover511-volcanic': { planet: 'volcanic', hour: 15, height: 511, pitch: -25, toSun: 1, atmo: [1] },
}
// A one-off pose for looking into something: --custom=name:planet:hour:height:pitch:toSun[:pad]
for (const f of flags.filter(f => f.startsWith('--custom='))) {
  const [name, planet, hour, height, pitch, toSun, pad] = f.slice(9).split(':')
  SHOTS[name] = { planet, hour: +hour, height: +height, pitch: +pitch, toSun: +toSun, overPad: pad === 'pad', atmo: [1] }
}
const names = list === 'all' ? Object.keys(SHOTS).filter(n => !flags.some(f => f.startsWith(`--custom=${n}:`))) : list.split(',')
for (const n of names) if (!SHOTS[n]) { console.log(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`); process.exit(1) }
await mkdir(out, { recursive: true })

// Serve this checkout: the dev server by default, a built one with --dist.
let base, stop
if (dist) {
  const { serveStable } = await import('./serve-stable.mjs')
  const app = await serveStable({ dir: dist, port: 0 })
  base = `http://127.0.0.1:${app.server.address().port}/`
  stop = () => new Promise(done => app.server.close(done))
} else {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}/`
  stop = () => server.close()
}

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
  /** The sun's bearing on the ground plane, from the sky's own uniform. */
  window.sunBearing = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.z / l, d.y]
  }
  window.pose = ({ height, pitch, toSun, overPad }) => {
    const t = s.terrain, [bx, bz] = window.sunBearing()
    const pad = t.spawnPoint(0).position
    // On the ground: beside the pad, clear of the vehicle on it.
    const x = height > 0 ? (overPad ? pad.x : 0) : pad.x - bz * 30, z = height > 0 ? (overPad ? pad.z : 0) : pad.z + bx * 30
    const y = height > 0 ? height : t.heightAt(x, z) + 12
    const p = pitch * Math.PI / 180
    const eye = new V(x, y, z)
    s.camera.setCinematicPose(eye, new V(x + bx * toSun * Math.cos(p) * 1000, y + Math.sin(p) * 1000, z + bz * toSun * Math.cos(p) * 1000), 60)
    s.game.input.external.brakes = true
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) {
    const byPlanet = Map.groupBy(names, n => SHOTS[n].planet)
    for (const [planet, shots] of byPlanet) {
      const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
      await page.goto(`${base}?planet=${planet}&seed=4&autoplay=1&vehicle=jet&daydream=0&room=atmo-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}${extraQuery ? '&' + extraQuery : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      await checkProfile(page, size === 'phone', 'planetary-atmo-shots')
      const actual = await page.evaluate(() => window.mira.game.backend)
      await page.evaluate(helpers)
      await page.evaluate(() => {
        const { params, game } = window.mira
        game.quality.setAuto(false)
        params.set('sun.dayLength', 0)
        // One sun for the whole world, so a shot's hour means the same wherever the camera is.
        params.set('sun.spatialScale', 0)
        params.set('bots.keepCount', true); params.set('bots.count', 0)
        window.hideUi(); window.countBuilds()
      })
      // Both values once before any frame is counted, so each has drawn.
      // Whatever the page was showing, switching the atmosphere on and off in play must build nothing.
      const start = await page.evaluate(() => { const v = window.mira.params.get('sky.planetaryAtmo').value; window.gpuBuilt.modules = 0; window.gpuBuilt.pipelines = 0; return v })
      for (const v of [1 - start, start, 1, 0]) { await page.evaluate(v => window.mira.params.set('sky.planetaryAtmo', v), v); await ticks(page, 20) }
      const switched = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const switchRow = { file: `(switching on and off, ${planet})`, backend: actual, size, newModules: switched.modules, newPipelines: switched.pipelines, counted: switched.counted, errors: errors.splice(0) }
      report.push(switchRow)
      console.log(JSON.stringify(switchRow))
      for (const name of shots) {
        const shot = SHOTS[name]
        for (const atmo of shot.atmo) {
          await page.evaluate(({ shot, atmo }) => {
            const { params } = window.mira
            params.set('sky.planetaryAtmo', atmo)
            params.set('sun.timeOfDay', shot.hour)
          }, { shot, atmo })
          await ticks(page, 5)
          const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
          await page.evaluate(shot => window.pose(shot), shot)
          if (evalJs) console.log('eval:', JSON.stringify(await page.evaluate(evalJs)))
          // The camera eases to its pose and the exposure settles.
          await ticks(page, 150)
          await ticks(page, 60)
          const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
          const info = await page.evaluate(() => ({ y: +window.mira.game.camera.position.y.toFixed(1), level: window.mira.game.quality.governor.level, sunY: +window.sunBearing()[2].toFixed(3) }))
          const file = `${name}-atmo${atmo}-${size}-${actual}${tag ? '-' + tag : ''}.png`
          await page.screenshot({ path: `${out}/${file}` })
          const row = { file, backend: actual, size, ...info, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
          report.push(row)
          console.log(JSON.stringify(row))
        }
      }
      await page.close()
    }
  }
} finally {
  await browser.close()
  await stop()
}
await writeFile(`${out}/report-${list === 'all' ? 'all' : names.length + 'shots'}-${sizes.join('+')}-${backends.join('+')}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines)
console.log(`planetary-atmo-shots: ${report.length} frames, ${bad.length} with errors or builds`)
process.exit(0)
