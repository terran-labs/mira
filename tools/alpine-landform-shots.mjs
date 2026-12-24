/**
 * Glaciated range captures (#1009): today's Alpine world and the looks proposed for it, from the
 * same poses at the same hour and level. A capture for review, not a check.
 *
 *   MIRA_ROOM_PORT=8841 tools/heavy.sh node tools/alpine-landform-shots.mjs /tmp/out \
 *     [--seeds=349433] [--sizes=desktop,phone] [--looks=today,a,b,c] [--port=5233]
 *
 * Poses are the owner's own, 24 December 2026, on seed 349433: the Buggy's place on the meadow
 * looking at the peaks, the jet's place over the range, and one from the air. They are fixed in
 * world space, so every look is seen from the same spot; the eye is only lifted where a look's
 * ground stands higher than the pose.
 * Desktop 1280 x 720 at level 4, phone 390 x 844 at level 2, WebGPU. Serves this checkout and stops
 * the server when done; the whole job has a deadline.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-1009/frames', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const seeds = opt('seeds', '349433').split(',').map(Number)
const sizes = opt('sizes', 'desktop,phone').split(',')
const looks = opt('looks', 'today,a,b,c').split(',')
const port = Number(opt('port', '5233'))
const hour = Number(opt('hour', '10.5'))
const VIEW = { desktop: { width: 1280, height: 720, level: 4 }, phone: { width: 390, height: 844, level: 2 } }
/** The looks, as world settings over a fresh Alpine world. */
const LOOKS = {
  today: 'terrain.alpineGeomorph=1',
  a: 'terrain.alpineGeomorph=2,terrain.alpineSummit=210,terrain.alpineRock=0.85',
  b: 'terrain.alpineGeomorph=2,terrain.alpineSummit=170,terrain.alpineRock=0.5',
  c: 'terrain.alpineGeomorph=2,terrain.alpineSummit=135,terrain.alpineRock=0.15',
}
/** Eye, the way it looks (x, z) and its pitch, and the field of view. */
const POSES = {
  buggy: { eye: [-624, 19, 579], dir: [0.562, -0.827], pitch: 0.1, fov: 62 },
  jet: { eye: [-170, 313, -465], dir: [0.81, 0.59], pitch: -0.3, fov: 70 },
  air: { eye: [-950, 430, 950], dir: [0.63, -0.77], pitch: -0.33, fov: 70 },
}
setTimeout(() => { console.log('alpine-landform-shots: deadline reached'); process.exit(2) }, 40 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// A fresh Alpine world (lobby selection) stamps these at creation; a bare world link does not, so
// put them in the world code. Read from the source so the capture never drifts from the game.
const sierraSource = await readFile(new URL('../shared/alpineSierra.ts', import.meta.url), 'utf8')
const sierra = [...sierraSource.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)':\s*([-0-9.]+)/g)]
  .filter(m => m[1] !== 'terrain.alpineGeomorph').map(m => `${m[1]}=${m[2]}`).join(',')

const { createServer } = await import('vite')
const server = await createServer({ server: { port, host: '127.0.0.1', strictPort: true }, cacheDir: '/tmp/mira-1009/vite-cache', logLevel: 'warn' })
await server.listen()
const base = `http://127.0.0.1:${port}/`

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
  window.pose = (p) => {
    const t = s.terrain
    // Keep the eye above this look's ground, which may stand higher than the ground the pose was taken on.
    const eye = new V(p.eye[0], Math.max(p.eye[1], t.heightAt(p.eye[0], p.eye[2]) + 2.5), p.eye[2])
    const target = new V(eye.x + p.dir[0] * 600, eye.y + p.pitch * 600, eye.z + p.dir[1] * 600)
    s.camera.setCinematicPose(eye, target, p.fov)
    s.game.input.external.brakes = true
    return { eye: [eye.x, eye.y, eye.z].map(v => +v.toFixed(1)), ground: +t.heightAt(p.eye[0], p.eye[2]).toFixed(1) }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const seed of seeds) for (const size of sizes) for (const look of looks) {
    const view = VIEW[size]
    const page = await browser.newPage({ viewport: { width: view.width, height: view.height }, deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone' })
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
    for (const [name, p] of [['arrival', null], ...Object.entries(POSES)]) {
      const pose = p ? await page.evaluate(p => window.pose(p), p) : 'chase'
      // The camera eases to its pose, the ground refines round it and the exposure settles.
      await ticks(page, p ? 240 : 30)
      const file = `${name}-seed${seed}-${size}-${look}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const level = await page.evaluate(() => window.mira.game.quality.governor.level)
      const row = { file, seed, size, look, level, hour, world, pose, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
console.log(`alpine-landform-shots: ${report.length} frames, ${report.filter(r => r.errors.length).length} with errors`)
