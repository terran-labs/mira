/**
 * Daylight climb captures (#556): the weekly video's sunrise climb on Alpine seed 7, with the
 * film's own clock (sun.timeOfDay 23.8 and the spatial sun at x 640, local 07:18), looking
 * toward the sun at a set of heights from the ground to orbit, plus a fine sweep of the sky's
 * brightness and the stars' gain through the climb to show any step. A capture for review,
 * not a check.
 *
 *   tools/heavy.sh node tools/daylight-climb-shots.mjs /tmp/out [--desktop|--phone] [--tag=name] [--no-sweep] [--set=id=value] [--query=a=b]
 *     [--at=x,z] [--heights=a,b] [--pitches=a,b] [--face=dx,dz] [--fov=deg]
 *
 * Serves this checkout with a private vite cache and stops it when done. Writes PNGs and
 * report.json (per frame: height, sun elevation, the air left at the camera, star gains and
 * the mean colour of the upper sky).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import sharp from 'sharp'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira-556-climb', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const tag = flags.find(f => f.startsWith('--tag='))?.slice(6) ?? 'run'
const extraQuery = flags.find(f => f.startsWith('--query='))?.slice(8) ?? ''
const sweep = !flags.includes('--no-sweep')
// Settings for the run, applied locally after boot: --set=sky.upperDaylight=1 (repeatable).
const sets = flags.filter(f => f.startsWith('--set=')).map(f => { const [k, v] = f.slice(6).split('='); return [k, Number(v)] })
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
setTimeout(() => { console.log('daylight-climb-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

// The film's pose (tools/scenes/cinema/w50/18b-cold-open-sunrise.json on cinema/scenes-w50-sky).
// --at=x,z --heights=a,b --pitches=a,b move the stills (cold open 18d: --at=645,2156 --heights=500,520,536 --pitches=6,35,88).
const list = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3).split(',').map(Number) ?? fallback
const [X, Z] = list('at', [640, 845]), TIME = 23.8
// The film's clock (scene epochMs 1796774400000), so the sun's season is the same in every run.
const EPOCH = 1796774400
// Heights for stills: ground, the film's blue, black and dark reports, the shell top, orbit.
const STILLS = list('heights', [0, 300, 420, 520, 650, 900, 1600])
// Report which settings were live.
const WATCH = ['sky.upperDaylight', 'sky.upperDaylightFrom', 'sky.upperDaylightTo', 'sky.planetaryAtmo', 'sky.orbitalTerminator']
const PITCHES = list('pitches', [6, 35])
// --face=dx,dz looks along a fixed ground bearing instead of the sun's (cold open 18d flies heading 0: --face=0,-1).
const FACE = list('face', null)
const [FOV] = list('fov', [50])
const SWEEP = Array.from({ length: 57 }, (_, i) => 200 + i * 25) // 200 to 1600 m

await mkdir(out, { recursive: true })
const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, cacheDir: '/tmp/mira-556-climb-vite-cache', logLevel: 'warn' })
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

const helpers = async () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.atmoMod = await import('/src/world/sky/planetaryAtmo.ts')
  window.dayMod = await import('/src/world/sky/dayCycle.ts')
  window.pinClock = epoch => window.dayMod.setDayClock(() => epoch)
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.skyMesh = () => { let sky = null; s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o }); return sky }
  window.sunNow = () => { const d = window.skyMesh().sunDirection.value, l = Math.hypot(d.x, d.z) || 1; return [d.x / l, d.z / l, d.y] }
  window.pose = (x, y, z, pitchDeg, face, fov = 50) => {
    const [bx, bz] = face ? [face[0] / Math.hypot(...face), face[1] / Math.hypot(...face)] : window.sunNow(), p = pitchDeg * Math.PI / 180
    const eye = new V(x, y, z)
    s.camera.setCinematicPose(eye, new V(x + bx * Math.cos(p) * 1000, y + Math.sin(p) * 1000, z + bz * Math.cos(p) * 1000), fov)
    s.game.input.external.brakes = true
  }
  window.state = () => {
    const a = window.atmoMod.atmoLive, sky = window.skyMesh(), sun = window.sunNow()
    return {
      y: +s.game.camera.position.y.toFixed(1), sunDeg: +(Math.asin(sun[2]) * 180 / Math.PI).toFixed(2),
      air: +a.air.toFixed(4), shell: a.height, starGain: +a.starGain.toFixed(4),
      daylightStarGain: +(sky.daylightStarGain?.value ?? NaN).toFixed(4), starFieldGain: +(sky.starFieldGain?.value ?? NaN).toFixed(4),
      exposure: +s.game.renderer.toneMappingExposure.toFixed(3), level: s.game.quality.governor.level, lift: +(a.daylightLift ?? 0).toFixed(3),
    }
  }
}

/** Mean sRGB of the upper third of the frame (sky only at these poses), and its brightest 1% (stars). */
const skyStats = async (png) => {
  const img = sharp(png)
  const { width, height } = await img.metadata()
  const { data, info } = await img.extract({ left: 0, top: 0, width, height: Math.floor(height / 3) }).raw().toBuffer({ resolveWithObject: true })
  const ch = info.channels, n = data.length / ch
  let r = 0, g = 0, b = 0
  const lum = new Float32Array(n)
  for (let i = 0; i < n; i++) { r += data[i * ch]; g += data[i * ch + 1]; b += data[i * ch + 2]; lum[i] = 0.2126 * data[i * ch] + 0.7152 * data[i * ch + 1] + 0.0722 * data[i * ch + 2] }
  const sorted = Array.from(lum).sort((p, q) => p - q)
  return { rgb: [Math.round(r / n), Math.round(g / n), Math.round(b / n)], p50: Math.round(sorted[Math.floor(n * 0.5)]), p99: Math.round(sorted[Math.floor(n * 0.99)]), p999: Math.round(sorted[Math.floor(n * 0.999)]) }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}?planet=alpine&seed=7&autoplay=1&vehicle=jet&daydream=0&room=climb-${size}-${Date.now().toString(36)}${extraQuery ? '&' + extraQuery : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, size === 'phone', 'daylight-climb-shots')
    await page.evaluate(helpers)
    await page.evaluate(({ TIME, sets }) => {
      const { params, game } = window.mira
      for (const [k, v] of sets) params.set(k, v, 'local')
      game.quality.setAuto(false); game.quality.setLevel(5)
      params.set('sun.dayLength', 0); params.set('sun.timeOfDay', TIME)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      params.set('daydream.seconds', 0, 'local')
      window.hideUi()
    }, { TIME, sets })
    await ticks(page, 30)
    await page.evaluate(e => window.pinClock(e), EPOCH)
    const backend = await page.evaluate(() => window.mira.game.backend)
    for (const h of STILLS) for (const pitch of PITCHES) {
      await page.evaluate(e => window.pinClock(e), EPOCH)
      const y = h === 0 ? await page.evaluate(({ X, Z }) => Math.max(window.mira.terrain.heightAt(X, Z), 0) + 30, { X, Z }) : h
      await page.evaluate(({ X, y, Z, pitch, FACE, FOV }) => window.pose(X, y, Z, pitch, FACE, FOV), { X, y, Z, pitch, FACE, FOV })
      await ticks(page, 150)
      const file = `${tag}-${size}-y${h}-p${pitch}.png`
      const png = await page.screenshot({ path: `${out}/${file}` })
      const row = { kind: 'still', file, size, backend, pitch, ...(await page.evaluate(() => window.state())), sky: await skyStats(png), errors: errors.splice(0) }
      report.push(row); console.log(JSON.stringify(row))
    }
    if (sweep && size === 'desktop') {
      for (const y of SWEEP) {
        await page.evaluate(({ X, y, Z, EPOCH }) => { window.pinClock(EPOCH); window.pose(X, y, Z, 20) }, { X, y, Z, EPOCH })
        await ticks(page, 45)
        const png = await page.screenshot()
        const row = { kind: 'sweep', size, backend, y, ...(await page.evaluate(() => window.state())), sky: await skyStats(png), errors: errors.splice(0) }
        report.push(row); console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
await writeFile(`${out}/report-${tag}.json`, JSON.stringify(report, null, 1))
console.log(`daylight-climb-shots: ${report.length} frames, ${report.filter(r => r.errors.length).length} with errors`)
process.exit(0)
