/**
 * Alpine geomorphology captures (#807): matched before (terrain.alpineGeomorph=0) and after (=1)
 * frames of a fresh Alpine world from fixed poses. A capture for review, not a check.
 *
 *   MIRA_ROOM_PORT=8841 tools/heavy.sh node tools/alpine-geomorph-shots.mjs /tmp/out \
 *     [--seeds=4,7] [--sizes=desktop,phone] [--modes=0,1] [--port=5231]
 *
 * Poses, each computed from the world's own layout so before and after match exactly:
 *  - arrival: the game's own chase camera on the pad.
 *  - lake: 9 m over the primary lake near its shore, looking across it at the range with the most
 *    mountain beyond it (the central horn excluded).
 *  - valley: 120 m over the lake's far shore, looking at the same range.
 * Desktop 1280 x 720 at level 4, phone 390 x 844 at level 2, WebGPU. Serves this checkout and stops
 * the server when done; the whole job has a deadline.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira-807-rd1/frames', ...flags] = process.argv.slice(2)
const opt = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const seeds = opt('seeds', '4').split(',').map(Number)
const sizes = opt('sizes', 'desktop,phone').split(',')
const modes = opt('modes', '0,1').split(',').map(Number)
const port = Number(opt('port', '5231'))
const VIEW = { desktop: { width: 1280, height: 720, level: 4 }, phone: { width: 390, height: 844, level: 2 } }
setTimeout(() => { console.log('alpine-geomorph-shots: deadline reached'); process.exit(2) }, 35 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// A fresh Alpine world (lobby selection) stamps these at creation; a bare world link does not, so
// put them in the world code. Read from the source so the capture never drifts from the game.
const sierraSource = await readFile(new URL('../shared/alpineSierra.ts', import.meta.url), 'utf8')
const sierra = [...sierraSource.matchAll(/'([a-zA-Z]+\.[a-zA-Z]+)':\s*([-0-9.]+)/g)].map(m => `${m[1]}=${m[2]}`).join(',')

const { createServer } = await import('vite')
const server = await createServer({ server: { port, host: '127.0.0.1', strictPort: true }, cacheDir: '/tmp/mira-807-rd1/vite-cache', logLevel: 'warn' })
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
  window.sunBearing = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    if (!sky) return [0, 0, 1]
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.y, d.z / l]
  }
  /** Poses from this world's own layout: the primary lake and the highest range beyond it. */
  window.plan = () => {
    const t = s.terrain, data = t.data, volcano = data.layout.volcano
    const lake = (data.inlandLakes ?? []).find(l => l.primary) ?? data.inlandLakes?.[0] ?? { x: data.layout.spawns[0].x, z: data.layout.spawns[0].z, radius: 40, surface: 14 }
    // The bearing from the lake with the most mountain between 250 and 900 m, the central horn excluded.
    let best = null
    for (let a = 0; a < 72; a++) {
      const ang = a / 72 * Math.PI * 2, dx = Math.sin(ang), dz = Math.cos(ang)
      let score = 0
      for (let r = 250; r <= 900; r += 50) {
        const x = lake.x + dx * r, z = lake.z + dz * r
        if (Math.hypot(x - volcano.x, z - volcano.z) < volcano.radius * 1.2) continue
        score += Math.max(0, t.heightAt(x, z) - lake.surface)
      }
      if (!best || score > best.score) best = { score, dx, dz }
    }
    const shoreX = lake.x - best.dx * (lake.radius + 18), shoreZ = lake.z - best.dz * (lake.radius + 18)
    const ground = (x, z) => t.heightAt(x, z)
    return {
      // Over the water just inside the near shore, clear of the shore's grass and trees, looking
      // across the lake at the range.
      lake: { eye: [lake.x - best.dx * lake.radius * 0.8, lake.surface + 9, lake.z - best.dz * lake.radius * 0.8], target: [lake.x + best.dx * 620, lake.surface + 110, lake.z + best.dz * 620], fov: 62 },
      valley: { eye: [shoreX, lake.surface + 120, shoreZ], target: [lake.x + best.dx * 700, lake.surface + 110, lake.z + best.dz * 700], fov: 70 },
      view: [best.dx, best.dz],
    }
  }
  window.pose = (p) => {
    const t = s.terrain
    // Keep the eye above this world's ground, which may differ from the world the pose was planned in.
    const eye = new V(p.eye[0], Math.max(p.eye[1], t.heightAt(p.eye[0], p.eye[2]) + 2.5), p.eye[2])
    s.camera.setCinematicPose(eye, new V(...p.target), p.fov)
    s.game.input.external.brakes = true
    return { eye: [eye.x, eye.y, eye.z].map(v => +v.toFixed(1)), target: p.target.map(v => +v.toFixed(1)) }
  }
}

const report = []
/** Poses planned in the first (before) world of each seed and size, reused for the after world. */
const plans = {}
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const seed of seeds) for (const size of sizes) for (const mode of modes) {
    const view = VIEW[size]
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: { width: view.width, height: view.height }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    const room = `geo807-${seed}-${size}-${mode}-${Date.now().toString(36)}`
    await page.goto(`${base}?world=alpine.${seed}~${sierra},terrain.alpineGeomorph=${mode}&autoplay=1&vehicle=buggy&daydream=0&gfx=${view.level}&room=${room}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, size === 'phone', 'alpine-geomorph-shots')
    const world = await page.evaluate(() => {
      const d = window.mira.terrain.data
      return { geomorph: d.settings.alpineGeomorph ?? 0, revision: d.settings.alpineRevision ?? 0, relief: d.settings.alpineRelief, ms: d.timings.alpineGeomorph ?? 0, backend: window.mira.game.backend }
    })
    await page.evaluate(helpers)
    await page.evaluate(level => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      game.quality.setLevel(level)
      params.set('sun.dayLength', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      window.hideUi()
    }, view.level)
    // The game's own arrival: the chase camera behind the vehicle on the pad.
    await ticks(page, 240)
    const shots = [['arrival', null]]
    const key = `${seed}-${size}`
    if (!plans[key]) {
      const plan = await page.evaluate(() => window.plan())
      // An hour that lights the range from the side or behind the camera, never into the sun.
      let hour = 10.5, bestDot = Infinity
      for (const h of [8.5, 10, 11.5, 13, 14.5, 16]) {
        await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), h)
        await ticks(page, 3)
        const [sx, sy, sz] = await page.evaluate(() => window.sunBearing())
        const dot = sx * plan.view[0] + sz * plan.view[1]
        if (sy > 0.15 && Math.abs(dot + 0.35) < bestDot) { bestDot = Math.abs(dot + 0.35); hour = h }
      }
      plans[key] = { ...plan, hour }
    }
    const plan = plans[key]
    await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), plan.hour)
    shots.push(['lake', plan.lake], ['valley', plan.valley])
    for (const [name, p] of shots) {
      const pose = p ? await page.evaluate(p => window.pose(p), p) : 'chase'
      // The camera eases to its pose, the ground refines round it and the exposure settles.
      await ticks(page, p ? 240 : 30)
      const file = `${name}-seed${seed}-${size}-${mode ? 'after' : 'before'}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const level = await page.evaluate(() => window.mira.game.quality.governor.level)
      const row = { file, seed, size, mode, level, hour: plan.hour, world, pose, errors: errors.splice(0) }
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
console.log(`alpine-geomorph-shots: ${report.length} frames, ${report.filter(r => r.errors.length).length} with errors`)
