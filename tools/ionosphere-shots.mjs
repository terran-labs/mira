/**
 * Ionosphere aurora captures (#345): the aurora's shell from the ground, entering its base,
 * inside it looking along and across the curtains, and from above round the planet's edge.
 * A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/ionosphere-shots.mjs /tmp/out [planet:style,...] [--desktop|--phone] [--webgl|--webgpu] [--dist=<built checkout>] [--shots=a,b] [--off]
 *
 * The second argument is a comma list of planet:style pairs (default alpine:1, Alpine's beta
 * look). Each is taken at 1440x900 and 390x844, on WebGPU and WebGL 2, unless a flag narrows
 * it. `--off` also takes each pose with sky.ionosphereAurora 0 (the dome's aurora, as shipped).
 * Serves this checkout itself (the dev server, or a built one with --dist) and stops it when
 * done. Writes report.json beside the PNGs: per page, shader modules and pipelines built by
 * switching the setting on and off and by the climb through every pose (0 is right for
 * both), and console errors.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira345', list = 'alpine:1', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const dist = flags.find(f => f.startsWith('--dist='))?.slice(7)
const only = flags.find(f => f.startsWith('--shots='))?.slice(8).split(',')
const withOff = flags.includes('--off')
const tag = flags.find(f => f.startsWith('--tag='))?.slice(6) ?? ''
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('ionosphere-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

/**
 * name: camera height above the sphere (0 for the ground view beside spawn pad 0), pitch in
 * degrees (0 level, negative down), and `turn`: degrees round from the pole's bearing (0
 * faces the pole, across the curtains; 90 looks along them).
 */
const SHOTS = {
  'ground-10m': { height: 0, pitch: 34, turn: 0 },
  'base-480m': { height: 480, pitch: 12, turn: 0 },
  'inside-620m-across': { height: 620, pitch: 4, turn: 0 },
  'inside-620m-along': { height: 620, pitch: 4, turn: 90 },
  'orbit-1250m': { height: 1250, pitch: -50, turn: 0 },
}
const names = only ?? Object.keys(SHOTS)
for (const n of names) if (!SHOTS[n]) { console.log(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`); process.exit(1) }
const worlds = list.split(',').map(pair => { const [planet, style = '0'] = pair.split(':'); return { planet, style: +style } })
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
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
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
  window.skyMesh = () => { let sky = null; s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o }); return sky }
  window.pose = ({ height, pitch, turn }) => {
    const t = s.terrain, sky = window.skyMesh(), pole = sky.aurora.pole.value
    const a = turn * Math.PI / 180, bx = pole.x * Math.cos(a) - pole.y * Math.sin(a), bz = pole.x * Math.sin(a) + pole.y * Math.cos(a)
    const pad = t.spawnPoint(0).position
    // On the ground: beside the pad, clear of the vehicle on it.
    const x = height > 0 ? 0 : pad.x - bz * 30, z = height > 0 ? 0 : pad.z + bx * 30
    const y = height > 0 ? height : t.heightAt(x, z) + 10
    const p = pitch * Math.PI / 180
    s.camera.setCinematicPose(new V(x, y, z), new V(x + bx * Math.cos(p) * 1000, y + Math.sin(p) * 1000, z + bz * Math.cos(p) * 1000), 60)
    s.game.input.external.brakes = true
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) for (const { planet, style } of worlds) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}?planet=${planet}&seed=4&autoplay=1&vehicle=jet&daydream=0&room=iono-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'ionosphere-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(helpers)
    await page.evaluate(style => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      // One sun for the whole world, so midnight is midnight wherever the camera is.
      params.set('sun.spatialScale', 0)
      params.set('sun.timeOfDay', 0.2)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      params.set('sky.planetaryAtmo', 1)
      params.set('sky.ionosphereAurora', 1)
      params.set('sky.auroraStyle', style)
      // Every night has one, so the capture does not wait for a rare night.
      params.set('weather.auroraFrequency', 1)
      window.hideUi(); window.countBuilds()
    }, style)
    // A night's aurora comes out over about ten seconds, and the old curtains over a cycle.
    await page.evaluate(() => window.pose({ height: 0, pitch: 34, turn: 0 }))
    await ticks(page, 1300)
    // Switching it off and on in play must build nothing: both forms are in the sky's one shader.
    await page.evaluate(() => { window.gpuBuilt.modules = 0; window.gpuBuilt.pipelines = 0 })
    for (const v of [0, 1, 0, 1]) { await page.evaluate(v => window.mira.params.set('sky.ionosphereAurora', v), v); await ticks(page, 20) }
    const switched = await page.evaluate(() => ({ ...window.gpuBuilt }))
    const info = await page.evaluate(() => { const sky = window.skyMesh(); return { level: window.mira.game.quality.governor.level, gate: +sky.aurora.gate.value.toFixed(3), shell: sky.iono.shell.value.toArray().map(v => +v.toFixed(3)) } })
    const head = { file: `(switching on and off, ${planet} style ${style})`, backend: actual, size, ...info, newModules: switched.modules, newPipelines: switched.pipelines, counted: switched.counted, errors: errors.splice(0) }
    report.push(head)
    console.log(JSON.stringify(head))
    for (const name of names) for (const on of withOff ? [1, 0] : [1]) {
      await page.evaluate(on => window.mira.params.set('sky.ionosphereAurora', on), on)
      const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
      await page.evaluate(shot => window.pose(shot), SHOTS[name])
      // The camera eases to its pose and the exposure settles.
      await ticks(page, 210)
      const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const y = await page.evaluate(() => +window.mira.game.camera.position.y.toFixed(1))
      const file = `${name}-${planet}-style${style}${on ? '' : '-dome'}-${size}-${actual}${tag ? '-' + tag : ''}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = { file, backend: actual, size, y, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    await page.close()
  }
} finally {
  await browser.close()
  await stop()
}
await writeFile(`${out}/report-${worlds.map(w => w.planet + w.style).join('+')}-${sizes.join('+')}-${backends.join('+')}${tag ? '-' + tag : ''}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines)
console.log(`ionosphere-shots: ${report.length} rows, ${bad.length} with errors or builds`)
process.exit(0)
