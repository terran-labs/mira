/**
 * Alpine road look captures (#319): each `terrain.alpineRoadLook` value from the driving seat in
 * meadow, from the driving seat above the snowline, from a jet's height over a mountain road, and
 * at dusk. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/alpine-road-shots.mjs /tmp/out [shots] [--desktop|--phone] [--webgl|--webgpu] [--looks=0,1,2,3] [--seed=4]
 *     [--from=x,z,dx,dz] [--link=alpine.4~terrain.alpineRevision=2,v=1]
 *
 * `shots` is a comma list of names from SHOTS below (default all). --from pins the junction and
 * plinth shots to a point and a direction of travel (world x and z, and a heading that need not
 * be a unit vector) in place of the causeway's own first point, so the same ground can be framed
 * on two builds whose monument road leaves the network at different places (#1060). --link gives
 * the whole world link in place of the one built from --seed. That default is the Alpine world
 * players get today (terrain.alpineRevision=2, the Sierra preset, at link version 1; raise the
 * v when shared/worldLinkVersion.ts gains a row): until 24 December 2026 it left the revision
 * out, and a link without it opens the Alpine ground of before Sierra, a different landscape, so
 * frames taken then are of old ground. Serves this
 * checkout itself and stops it when done; where NEXUS_URL is set (a capture job on Nexus, which
 * serves the checkout already) it uses that server and starts none. Writes a report beside the PNGs: per frame, shader modules and
 * pipelines built while the pose was held, per page those built by switching between the looks
 * in play (0 is right for both), and console errors.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/pico/alpine-roads-319/frames', list = 'all', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const looks = (flags.find(f => f.startsWith('--looks='))?.slice(8) ?? '1').split(',').map(Number)
const seed = flags.find(f => f.startsWith('--seed='))?.slice(7) ?? '4'
const tag = flags.find(f => f.startsWith('--tag='))?.slice(6) ?? ''
const link = flags.find(f => f.startsWith('--link='))?.slice(7) ?? `alpine.${seed}~terrain.alpineRevision=2,v=1,terrain.massifStyle=1,terrain.planetRouteStyles=1`
const from = flags.find(f => f.startsWith('--from='))?.slice(7).split(',').map(Number)
if (from && (from.length !== 4 || from.some(v => !Number.isFinite(v)) || !(Math.hypot(from[2], from[3]) > 0))) { console.log('--from wants x,z,dx,dz'); process.exit(1) }
const VIEW = { desktop: { viewport: { width: 1440, height: 900 } }, phone: PHONE }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('alpine-road-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

/**
 * name: where on the road network (`low` the lowest stretch, `high` the highest, `mid` between),
 * the hour, the eye's height above the road, how far back along the road it stands from the
 * point it looks at, and `toSun` to look along the road toward the sun's side (for sheen).
 */
const SHOTS = {
  plinth: { at: 'plinth', hour: 13, up: 5, back: 26 },
  junction: { at: 'junction', hour: 13, up: 18, back: 26 },
  // A driver on the far side of the valley road, about to turn onto the monument road (#1060).
  'junction-drive': { at: 'junction', hour: 13, up: 2.4, back: 26 },
  'drive-meadow': { at: 'low', hour: 13, up: 2.4, back: 16, toSun: false },
  'drive-snow': { at: 'high', hour: 13, up: 2.6, back: 16, toSun: false },
  'aerial-pass': { at: 'mid', hour: 14, up: 138, back: 150, toSun: false },
  'aerial-snow': { at: 'high', hour: 14, up: 120, back: 120, toSun: false },
  'dusk-road': { at: 'mid', hour: 17.7, up: 3.2, back: 22, toSun: true },
  'night-road': { at: 'mid', hour: 21.5, up: 3.2, back: 22, toSun: false },
}
const names = list === 'all' ? Object.keys(SHOTS) : list.split(',')
for (const n of names) if (!SHOTS[n]) { console.log(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`); process.exit(1) }
await mkdir(out, { recursive: true })

let server = null
let base = process.env.NEXUS_URL
if (!base) {
  const { createServer } = await import('vite')
  server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
  await server.listen()
  base = `http://127.0.0.1:${server.httpServer.address().port}/`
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
  window.sunBearing = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.z / l]
  }
  /** Road stretches, each a point with the road's direction there, clear of pads and water. */
  window.roadSpots = () => {
    const t = s.terrain, data = t.data, spots = []
    const pads = data.layout.spawns
    for (const road of data.roads) {
      if (road.kind !== 'volcano') continue
      const pts = road.points
      for (let i = 12; i < pts.length - 12; i += 3) {
        const a = pts[i - 6], b = pts[i + 6], here = pts[i]
        const len = Math.hypot(b.x - a.x, b.z - a.z)
        if (len < 20) continue
        if (pads.some(pad => Math.hypot(pad.x - here.x, pad.z - here.z) < 60)) continue
        const y = t.heightAt(here.x, here.z)
        if (Math.abs(y - here.y) > 1.5) continue
        // A gentle bend reads better than a dead straight: how far the middle sits off the chord.
        const bend = Math.abs((b.x - a.x) * (a.z - here.z) - (a.x - here.x) * (b.z - a.z)) / len
        spots.push({ x: here.x, y, z: here.z, dx: (b.x - a.x) / len, dz: (b.z - a.z) / len, bend })
      }
    }
    spots.sort((p, q) => p.y - q.y)
    return spots
  }
  window.pose = ({ at, up, back, toSun, from }) => {
    const spots = window.roadSpots()
    const n = spots.length
    // The lowest and highest tenths, or the middle fifth; within it, the stretch with a gentle bend.
    const band = at === 'low' ? spots.slice(Math.floor(n * 0.04), Math.ceil(n * 0.14)) : at === 'high' ? spots.slice(Math.floor(n * 0.9)) : spots.slice(Math.floor(n * 0.5), Math.ceil(n * 0.7))
    let spot = band.reduce((best, c) => Math.abs(c.bend - 2.5) < Math.abs(best.bend - 2.5) ? c : best, band[0])
    if (at === 'junction' || at === 'plinth') {
      const pts = s.terrain.data.roads.find(r => r.surface === 'causeway').points
      const origin = pts[0], end = pts.at(-1), dist = Math.hypot(end.x - origin.x, end.z - origin.z)
      const plinth = pts[Math.max(0, pts.length - 1 - Math.ceil(s.terrain.data.monument.radius / 4))]
      spot = { ...(at === 'junction' ? origin : plinth), dx: (end.x - origin.x) / dist, dz: (end.z - origin.z) / dist }
      if (from) {
        const l = Math.hypot(from[2], from[3])
        spot = { x: from[0], y: s.terrain.heightAt(from[0], from[1]), z: from[1], dx: from[2] / l, dz: from[3] / l }
      }
    }
    let { dx, dz } = spot
    if (toSun) { const [bx, bz] = window.sunBearing(); if (dx * bx + dz * bz < 0) { dx = -dx; dz = -dz } }
    const ex = spot.x - dx * back, ez = spot.z - dz * back
    const eye = new V(ex, Math.max(s.terrain.heightAt(ex, ez) + Math.min(up, 3), spot.y + up), ez)
    // Look a little past the spot so the road runs up the frame.
    const ahead = up > 50 ? 0 : 14
    s.camera.setCinematicPose(eye, new V(spot.x + dx * ahead, spot.y + (up > 50 ? 0 : 0.6), spot.z + dz * ahead), up > 50 ? 60 : 62)
    s.game.input.external.brakes = true
    return { x: +spot.x.toFixed(1), y: +spot.y.toFixed(1), z: +spot.z.toFixed(1), spots: n }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) {
    const page = await browser.newPage(VIEW[size])
    const errors = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => { if (m.type() === 'error') { errors.push(m.text()); console.error(m.text()) } })
    await page.goto(`${base}?world=${link}&autoplay=1&vehicle=jet&daydream=0&room=roads-${backend}-${size}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'alpine-road-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    if (actual !== backend) throw new Error('Backend fallback to ' + actual)
    await page.evaluate(() => {
      if (!window.mira.terrain.data.layout.massif) throw new Error('Classic terrain in switchback capture')
    })
    await page.evaluate(helpers)
    await page.evaluate(() => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      window.hideUi(); window.countBuilds()
    })
    // Switching between the looks in play must build nothing.
    await page.evaluate(() => { window.mira.params.set('sun.timeOfDay', 13); window.pose({ at: 'low', up: 2.4, back: 16 }) })
    await ticks(page, 20)

    for (const v of [1, 2, 3, 4, 0, 1]) { await page.evaluate(v => window.mira.params.set('terrain.alpineRoadLook', v), v); await ticks(page, 4) }
    const switched = await page.evaluate(() => ({ ...window.gpuBuilt }))
    const switchRow = { file: '(switching between looks)', backend: actual, size, newModules: switched.modules, newPipelines: switched.pipelines, counted: switched.counted, errors: errors.splice(0) }
    report.push(switchRow)
    console.log(JSON.stringify(switchRow))
    for (const name of names) {
      const shot = SHOTS[name]
      await page.evaluate(shot => window.mira.params.set('sun.timeOfDay', shot.hour), shot)
      await ticks(page, 5)
      const spot = await page.evaluate(shot => window.pose(shot), { ...shot, from })
      // The camera eases to its pose, the ground refines round it and the exposure settles.
      await ticks(page, 240)
      for (const look of looks) {
        await page.evaluate(look => window.mira.params.set('terrain.alpineRoadLook', look), look)
        await ticks(page, 8)
        const after = await page.evaluate(() => {
          const gl = window.mira.game.renderer.backend?.gl
          if (gl && gl.getError() !== gl.NO_ERROR) throw new Error('WebGL error during capture')
          return { ...window.gpuBuilt }
        })
        const level = await page.evaluate(() => window.mira.game.quality.governor.level)
        const file = `${name}-look${look}-${size}-${actual}${tag ? '-' + tag : ''}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = { file, backend: actual, size, level, spot, newModules: after.modules, newPipelines: after.pipelines, counted: after.counted, errors: errors.splice(0) }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server?.close()
}
await writeFile(`${out}/report-${sizes.join('+')}-${backends.join('+')}${tag ? '-' + tag : ''}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => !r.counted || r.errors.length || r.newModules || r.newPipelines)
console.log(`alpine-road-shots: ${report.length} rows, ${bad.length} with errors or builds`)
process.exitCode = bad.length ? 1 : 0
