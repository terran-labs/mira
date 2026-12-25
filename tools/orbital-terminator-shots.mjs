/**
 * Round-planet day and night captures (#358): the terminator from orbit, the sun clear of the
 * planet, the sun going behind it, moons and stars below the level of the eye, and the ground,
 * with sky.orbitalTerminator off and on. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/orbital-terminator-shots.mjs /tmp/out [shots] [--desktop|--phone] [--webgl|--webgpu]
 *     [--planets=alpine,volcanic,archipelago] [--term=0,1] [--look=1] [--query=...] [--dist=<built checkout>]
 *     [--custom=name:hour:height:pitch:toSun]   pitch may be `sun` to look straight at the sun
 *     [--set=id:value,...] [--numbers] [--eval=<page script>] [--tag=name]
 *
 * `shots` is a comma list of names from SHOTS below (default all). Each is taken at 1440x900 and
 * 390x844, on WebGPU and WebGL 2, unless a flag narrows it. Serves this checkout itself and stops
 * it when done. Writes a report beside the PNGs: per frame, shader modules and pipelines built
 * while the pose was held, per page those built by switching the setting on and off in play
 * (0 is right for both), and console errors.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira358', list = 'all', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const planets = flag('planets', 'alpine,volcanic,archipelago').split(',')
const terms = flag('term', '0,1').split(',').map(Number)
const look = Number(flag('look', '1'))
// --set=id:value,id:value sets parameters once the page is in play (the beta's previews, a slider).
const sets = flag('set', '').split(',').filter(Boolean).map(pair => { const [id, value] = pair.split(':'); return [id, Number(value)] })
const dist = flag('dist'), extraQuery = flag('query', ''), tag = flag('tag', '')
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('orbital-terminator-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()

/**
 * name: hour, camera height (0 for the ground beside spawn pad 0), pitch in degrees (0 level,
 * negative down, or 'sun' to look straight at the sun), `toSun` 1 to face the sun's bearing
 * and -1 away from it.
 */
const SHOTS = {
  'orbit-noon': { hour: 12.5, height: 1200, pitch: -50, toSun: 1 },
  'orbit-terminator': { hour: 16.6, height: 1200, pitch: -62, toSun: -1 },
  'orbit-terminator-sunward': { hour: 19.4, height: 1200, pitch: -58, toSun: 1 },
  'orbit-sun-clear': { hour: 19.8, height: 1200, pitch: 'sun', toSun: 1 },
  'orbit-sun-limb': { hour: 22.1, height: 1200, pitch: 'sun', toSun: 1 },
  'orbit-night': { hour: 0.5, height: 1200, pitch: -40, toSun: -1 },
  'mid-dusk': { hour: 17.8, height: 400, pitch: -28, toSun: 1 },
  'mid-terminator': { hour: 18.4, height: 400, pitch: -40, toSun: -1 },
  'ground-day': { hour: 13, height: 0, pitch: 24, toSun: 1 },
  'ground-dusk': { hour: 17.7, height: 0, pitch: 14, toSun: 1 },
  'ground-night': { hour: 23.5, height: 0, pitch: 30, toSun: -1 },
}
for (const f of flags.filter(f => f.startsWith('--custom='))) {
  const [name, hour, height, pitch, toSun] = f.slice(9).split(':')
  SHOTS[name] = { hour: +hour, height: +height, pitch: pitch === 'sun' ? 'sun' : +pitch, toSun: +toSun }
}
const names = list === 'all' ? Object.keys(SHOTS).filter(n => !flags.some(f => f.startsWith(`--custom=${n}:`))) : list.split(',')
for (const n of names) if (!SHOTS[n]) { console.log(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`); process.exit(1) }
await mkdir(out, { recursive: true })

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

/** Wait for drawn frames, not simulation ticks: on a loaded machine a headless page draws far fewer of them, and the temporal history needs its share. */
const frames = (page, n) => page.evaluate(n => new Promise(done => { let left = n; const step = () => (--left <= 0 ? done() : requestAnimationFrame(step)); requestAnimationFrame(step) }), n)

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
  /** The sun's direction, from the sky's own uniform. */
  window.sunNow = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value
    return [d.x, d.y, d.z]
  }
  window.pose = ({ height, pitch, toSun }) => {
    const t = s.terrain, [sx, sy, sz] = window.sunNow(), l = Math.hypot(sx, sz) || 1, bx = sx / l, bz = sz / l
    const pad = t.spawnPoint(0).position
    const x = height > 0 ? 0 : pad.x - bz * 30, z = height > 0 ? 0 : pad.z + bx * 30
    const y = height > 0 ? height : t.heightAt(x, z) + 12
    const eye = new V(x, y, z)
    const p = pitch === 'sun' ? 0 : pitch * Math.PI / 180
    const at = pitch === 'sun'
      ? new V(x + sx * 1000, y + sy * 1000, z + sz * 1000)
      : new V(x + bx * toSun * Math.cos(p) * 1000, y + Math.sin(p) * 1000, z + bz * toSun * Math.cos(p) * 1000)
    s.camera.setCinematicPose(eye, at, 60)
    s.game.input.external.brakes = true
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) for (const planet of planets) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}?planet=${planet}&seed=4&autoplay=1&vehicle=jet&daydream=0&room=term-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}${extraQuery ? '&' + extraQuery : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'orbital-terminator-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(helpers)
    await page.evaluate(({ look, sets }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      // One sun for the whole world, so a shot's hour means the same wherever the camera is.
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      params.set('sky.planetaryAtmo', 1)
      params.set('sky.sunLook', look)
      for (const [id, value] of sets) params.set(id, value)
      window.hideUi(); window.countBuilds()
    }, { look, sets })
    // Whatever the page was showing, switching the setting on and off in play must build nothing.
    await ticks(page, 30)
    const start = await page.evaluate(() => { const v = window.mira.params.get('sky.orbitalTerminator').value; window.gpuBuilt.modules = 0; window.gpuBuilt.pipelines = 0; return v })
    for (const v of [1 - start, start, 1, 0]) { await page.evaluate(v => window.mira.params.set('sky.orbitalTerminator', v), v); await ticks(page, 20) }
    const switched = await page.evaluate(() => ({ ...window.gpuBuilt }))
    const switchRow = { file: `(switching on and off, ${planet})`, backend: actual, size, newModules: switched.modules, newPipelines: switched.pipelines, counted: switched.counted, errors: errors.splice(0) }
    report.push(switchRow)
    console.log(JSON.stringify(switchRow))
    for (const name of names) {
      const shot = SHOTS[name]
      for (const term of terms) {
        await page.evaluate(({ shot, term }) => {
          const { params } = window.mira
          params.set('sky.orbitalTerminator', term)
          params.set('sun.timeOfDay', shot.hour)
        }, { shot, term })
        await ticks(page, 5)
        const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await page.evaluate(shot => window.pose(shot), shot)
        // The camera eases to its pose and the exposure settles.
        await ticks(page, 210)
        const drawStart = Date.now()
        await frames(page, 90)
        const frameMs = Math.round((Date.now() - drawStart) / 90)
        if (flag('eval')) console.log('eval:', JSON.stringify(await page.evaluate(flag('eval'))))
        const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const info = await page.evaluate(() => ({ y: +window.mira.game.camera.position.y.toFixed(1), level: window.mira.game.quality.governor.level, sunY: +window.sunNow()[1].toFixed(3) }))
        if (flags.includes('--numbers') && term) console.log('numbers:', JSON.stringify(await page.evaluate(() => { const t = window.__miraTerminator, r = v => +(+v).toPrecision(3); return { sun: t.sun.map(r), night: t.night.map(r), camLight: t.camLight.map(r), nightLight: t.nightLight.map(r), keys: Array.from(t.sunKeys).map(r), ambient: t.ambientKeys.map(r), camAmbient: r(t.camAmbient), invR: t.invR, clearance: r(t.sunClearance), grade: r(t.gradeHeight), exposure: r(window.mira.game.renderer.toneMappingExposure) } })))
        const file = `${planet}-${name}-term${term}-${size}-${actual}${tag ? '-' + tag : ''}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = { file, backend: actual, size, frameMs, ...info, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await stop()
}
await writeFile(`${out}/report-${sizes.join('+')}-${backends.join('+')}${tag ? '-' + tag : ''}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines)
console.log(`orbital-terminator-shots: ${report.length} frames, ${bad.length} with errors or builds`)
process.exit(0)
