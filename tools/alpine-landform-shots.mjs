/**
 * Glaciated range captures (#1009): today's Alpine world and the looks proposed for it, from the
 * same poses at the same hour and level. A capture for review, not a check.
 *
 *   MIRA_ROOM_PORT=8841 tools/heavy.sh node tools/alpine-landform-shots.mjs /tmp/out \
 *     [--seeds=349433] [--sizes=desktop,phone] [--looks=b,a,c,today] [--port=5233] [--url=http://127.0.0.1:5233/]
 *
 * With --url it uses a server that is already running and starts none of its own.
 *
 * Poses are the owner's own, 24 December 2026, on seed 349433: the Buggy's place on the meadow
 * looking at the peaks, the jet's place over the range, and one from the air. They are fixed in
 * world space, so every look is seen from the same spot; the eye is only lifted where a look's
 * ground stands higher than the pose. A fourth pose, "alp", is planned once a seed in the first look
 * captured: an eye 2.5 m over the highest open ground a Buggy reaches from the pad, looking at the
 * tallest rock near it. Its place is then reused for every other look.
 * Desktop 1280 x 720 at level 4, phone 390 x 844 at level 2, WebGPU. Serves this checkout and stops
 * the server when done; the whole job has a deadline.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1009/frames', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const seeds = opt('seeds', '349433').split(',').map(Number)
const sizes = opt('sizes', 'desktop,phone').split(',')
const looks = opt('looks', 'b,a,c,today').split(',')
const port = Number(opt('port', '5233'))
const hour = Number(opt('hour', '10.5'))
const VIEW = { desktop: { width: 1280, height: 720, level: 4 }, phone: { width: 915, height: 412, level: 2 } }
// A narrow window is not a phone: src/core/device.ts classes a page as a phone by its user agent alone.
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const givenUrl = opt('url', '')
/** The looks, as world settings over a fresh Alpine world. */
const LOOKS = {
  today: 'terrain.alpineGeomorph=1',
  a: 'terrain.alpineGeomorph=2,terrain.alpineSummit=230,terrain.alpineRock=0.85',
  b: 'terrain.alpineGeomorph=2,terrain.alpineSummit=200,terrain.alpineRock=0.5',
  c: 'terrain.alpineGeomorph=2,terrain.alpineSummit=170,terrain.alpineRock=0.15',
}
/** Eye, the way it looks (x, z) and its pitch, and the field of view. */
const POSES = {
  buggy: { eye: [-624, 19, 579], dir: [0.562, -0.827], pitch: 0.1, fov: 62 },
  // From the arrival pad of seed 349433 at a driver's eye height, four ways: what the player has of
  // the range on arriving, trees and all. (An earlier pose stood in a pond hollow and showed none.)
  padN: { eye: [-460.5, 0, 31.4], dir: [0, -1], pitch: 0.1, fov: 70 },
  padE: { eye: [-460.5, 0, 31.4], dir: [1, 0], pitch: 0.1, fov: 70 },
  padS: { eye: [-460.5, 0, 31.4], dir: [0, 1], pitch: 0.1, fov: 70 },
  padW: { eye: [-460.5, 0, 31.4], dir: [-1, 0], pitch: 0.1, fov: 70 },
  // Pitched as the two were drawn before the look target was brought near (about 35 degrees down).
  jet: { eye: [-170, 313, -465], dir: [0.81, 0.59], pitch: -0.69, fov: 70 },
  // The central peak whole, from the south: its two summits were tables here until 24 December 2026.
  centre: { eye: [-150, 200, 40], dir: [0.36, -0.93], pitch: -0.15, fov: 62 },
  air: { eye: [-950, 430, 950], dir: [0.63, -0.77], pitch: -0.69, fov: 70 },
}
setTimeout(() => { console.log('alpine-landform-shots: deadline reached'); process.exit(2) }, 40 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// A fresh Alpine world (lobby selection) stamps these at creation; a bare world link does not, so
// put them in the world code. Read from the source so the capture never drifts from the game.
const sierraSource = await readFile(new URL('../shared/alpineSierra.ts', import.meta.url), 'utf8')
const sierra = [...sierraSource.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)':\s*([-0-9.]+)/g)]
  .filter(m => m[1] !== 'terrain.alpineGeomorph').map(m => `${m[1]}=${m[2]}`).join(',')

let server = null
if (!givenUrl) {
  const { createServer } = await import('vite')
  server = await createServer({ server: { port, host: '127.0.0.1', strictPort: true }, cacheDir: '/tmp/mira-1009/vite-cache', logLevel: 'warn' })
  await server.listen()
}
const base = givenUrl ? givenUrl.replace(/\/*$/, '/') : `http://127.0.0.1:${port}/`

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
  /** The alp pose: the highest ground the Buggy reaches from the pad at 14 degrees, and the tallest rock within 450 m of it. */
  window.planAlp = () => {
    const t = s.terrain, d = t.data, n = d.resolution, m = n - 1, c = d.cell, half = d.size / 2, h = d.heights
    const wrap = i => ((i % m) + m) % m, at = (i, j) => h[wrap(j) * n + wrap(i)]
    const climb = Math.tan(14 * Math.PI / 180)
    const slope = (i, j) => Math.hypot(at(i + 1, j) - at(i - 1, j), at(i, j + 1) - at(i, j - 1)) / (2 * c)
    const pad = d.layout.spawns[0], v = d.layout.volcano
    const pi = wrap(Math.round((pad.x + half) / c)), pj = wrap(Math.round((pad.z + half) / c))
    const seen = new Uint8Array(m * m), queue = new Int32Array(m * m)
    let qa = 0, qb = 0, best = -1, bestY = -Infinity
    seen[pj * m + pi] = 1; queue[qb++] = pj * m + pi
    while (qa < qb) {
      const k = queue[qa++], i = k % m, j = (k - i) / m, y = at(i, j)
      const x = i * c - half, z = j * c - half
      if (y > bestY && Math.hypot(x - v.x, z - v.z) > v.radius * 1.5 && slope(i, j) < 0.12) { bestY = y; best = k }
      for (let dj = -1; dj <= 1; dj++) for (let di = -1; di <= 1; di++) {
        if (!di && !dj) continue
        const ii = wrap(i + di), jj = wrap(j + dj), r = jj * m + ii
        if (seen[r] || slope(ii, jj) > climb) continue
        if (Math.abs(at(ii, jj) - y) / (c * Math.hypot(di, dj)) > climb) continue
        seen[r] = 1; queue[qb++] = r
      }
    }
    if (best < 0) return null
    const bi = best % m, bj = (best - bi) / m, ex = bi * c - half, ez = bj * c - half
    let top = -Infinity, tx = 0, tz = 0
    for (let a = 0; a < 72; a++) for (let r = 120; r <= 450; r += 30) {
      const x = ex + Math.sin(a / 72 * Math.PI * 2) * r, z = ez + Math.cos(a / 72 * Math.PI * 2) * r
      if (Math.hypot(x - v.x, z - v.z) < v.radius * 1.2) continue
      const y = t.heightAt(x, z)
      if (y > top) { top = y; tx = x; tz = z }
    }
    const l = Math.hypot(tx - ex, tz - ez) || 1
    return { eye: [ex, 0, ez], dir: [(tx - ex) / l, (tz - ez) / l], pitch: 0.12, fov: 62, groundY: +bestY.toFixed(1), rockY: +top.toFixed(1) }
  }
  window.pose = (p) => {
    const t = s.terrain
    // Keep the eye above this look's ground, which may stand higher than the ground the pose was taken on.
    const eye = new V(p.eye[0], Math.max(p.eye[1], t.heightAt(p.eye[0], p.eye[2]) + 2.5), p.eye[2])
    // The camera looks at where its target is DRAWN, and the game draws the world round (curve.ts):
    // a target 600 m off sits 185 m under the eye on a 770 m planet, which pitched every pose about
    // 17 degrees down and cut the sky a wall would stand in. A target 30 m off is where it is.
    const target = new V(eye.x + p.dir[0] * 30, eye.y + p.pitch * 30, eye.z + p.dir[1] * 30)
    s.camera.setCinematicPose(eye, target, p.fov)
    s.game.input.external.brakes = true
    return { eye: [eye.x, eye.y, eye.z].map(v => +v.toFixed(1)), ground: +t.heightAt(p.eye[0], p.eye[2]).toFixed(1) }
  }
}

/**
 * Hold the sky at a local solar hour for the camera's position. The sky is drawn for where the camera
 * stands on the planet (Environment.ts: the room's hour plus the camera's longitude), so setting
 * sun.timeOfDay alone gave night frames from a morning setting. Throws when the hour cannot be reached.
 */
const holdLocalHour = async (page, want) => {
  let local = NaN
  for (let pass = 0; pass < 6; pass++) {
    local = await page.evaluate(async () => (await import('/src/world/sky/localHour.ts')).localSolarHour.value)
    const off = ((want - local + 36) % 24) - 12
    if (Math.abs(off) < 0.1) return +local.toFixed(2)
    await page.evaluate(off => {
      const { params } = window.mira
      params.set('sun.timeOfDay', (((Number(params.get('sun.timeOfDay').value) + off) % 24) + 24) % 24)
    }, off)
    await ticks(page, 30)
  }
  throw new Error(`the sky's local hour is ${local}, not ${want}`)
}

const report = []
/** The alp pose of each seed, planned in the first look captured. */
const alps = {}
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const seed of seeds) for (const size of sizes) for (const look of looks) {
    const view = VIEW[size]
    const context = await browser.newContext(size === 'phone'
      ? { viewport: { width: view.width, height: view.height }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_UA }
      : { viewport: { width: view.width, height: view.height }, deviceScaleFactor: 1 })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const room = `land1009-${seed}-${size}-${look}-${Date.now().toString(36)}`
    await page.goto(`${base}?world=alpine.${seed}~${sierra},${LOOKS[look]}&autoplay=1&vehicle=buggy&daydream=0&gfx=${view.level}&room=${room}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    const world = await page.evaluate(() => {
      const d = window.mira.terrain.data
      return {
        geomorph: d.settings.alpineGeomorph ?? 0, summit: d.settings.alpineSummit, rock: d.settings.alpineRock,
        ms: Math.round(d.timings.alpineGlaciated ?? d.timings.alpineGeomorph ?? 0), top: +d.layout.summitHeight.toFixed(1), backend: window.mira.game.backend,
      }
    })
    // A phone take that is not on the phone's quality profile is a desktop frame at phone size: refuse it.
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (size === 'phone' && profile !== 'mobile') throw new Error(`phone take resolved the '${profile}' quality profile, not 'mobile'`)
    world.profile = profile
    await page.evaluate(helpers)
    await page.evaluate(({ level, hour }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      game.quality.setLevel(level)
      params.set('sun.dayLength', 0)
      params.set('sun.timeOfDay', hour)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      window.hideUi()
    }, { level: view.level, hour })
    await ticks(page, 240)
    const key = `${seed}`
    if (!(key in alps)) alps[key] = await page.evaluate(() => window.planAlp())
    for (const [name, p] of [['arrival', null], ...Object.entries(POSES), ...(alps[key] ? [['alp', alps[key]]] : [])]) {
      const pose = p ? await page.evaluate(p => window.pose(p), p) : 'chase'
      // The camera eases to its pose, then the sky is set for where it stands, the ground refines
      // round it and the exposure settles.
      await ticks(page, 30)
      const localHour = await holdLocalHour(page, hour)
      await ticks(page, p ? 240 : 60)
      const file = `${name}-seed${seed}-${size}-${look}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const level = await page.evaluate(() => window.mira.game.quality.governor.level)
      const row = { file, seed, size, look, level, hour: localHour, world, pose, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    await context.close()
  }
} finally {
  await browser.close()
  if (server) await server.close()
}
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
console.log(`alpine-landform-shots: ${report.length} frames, ${report.filter(r => r.errors.length).length} with errors`)
