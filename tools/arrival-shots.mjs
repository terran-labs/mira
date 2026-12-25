/**
 * Arrival frames for #1104: what a visitor sees on the pad, with the welcome step off and on.
 * A capture for review, not a check.
 *
 *   node tools/arrival-shots.mjs <origin> <out folder> <world code> [<world code> ...]
 *
 * A world code is the game's own link for the world, for example `alpine.894493~terrain.alpineRevision=2,v=1`.
 * A bare `alpine.894493` is an old link and opens the old Alpine ground, which is not the world a visitor gets
 * today: the first take of these frames made that mistake. The report prints the revision it found.
 * The clock is pinned (`Date.now`) and the hour set after entry, so every frame is the same early afternoon;
 * the hour in a link alone left the first take at night.
 * For each world, at desktop and phone size, it enters the world twice from the same build:
 * once with `arrival.welcome=0` (the designed bearing, as before #1104) and once with it on.
 * Same world, pad, vehicle, hour and graphics level; the chase camera is where the game puts it.
 *
 * The phone page carries a phone's user agent: the game picks its phone profile by that, never by the window's
 * size. The report names the profile and the local solar hour it found, and a wrong profile counts as an error.
 *
 * The vehicle is parked. A frame is taken only after it has been at rest for a full second, and
 * the report beside the frames carries that second's speeds so a settle would show (AGENTS.md,
 * the filming principle). Uses the server it is given and starts none.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [origin, out, ...worlds] = process.argv.slice(2)
if (!origin || !out || !worlds.length) { console.log('usage: node tools/arrival-shots.mjs <origin> <out folder> <world code> ...'); process.exit(2) }
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a browser slot.
setTimeout(() => { console.log('arrival-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}
const motion = page => page.evaluate(() => {
  const v = window.mira.player.body.linvel()
  return { speed: +Math.hypot(v.x, v.z).toFixed(3), vertical: +v.y.toFixed(3) }
})

const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
// One instant for every page, so the sun and the season stand where they stood in the frame beside it.
const PINNED_NOW = Date.UTC(2026, 11, 22, 20, 0, 0)
const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const world of worlds) for (const size of Object.keys(VIEW)) for (const welcome of [0, 1]) {
    const context = await browser.newContext({ viewport: VIEW[size], deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone', ...(size === 'phone' ? { userAgent: PHONE_AGENT } : {}) })
    await context.addInitScript(t => { Date.now = () => t }, PINNED_NOW)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => { if (/validation error|uncaptured error|pipeline creation failed|exceeds the maximum|device was lost/i.test(m.text())) { errors.push(m.text()); console.error(m.text()) } })
    const code = `${world}${world.includes('~') ? ',' : '~'}arrival.welcome=${welcome}`
    const url = `${origin}?world=${encodeURIComponent(code)}&autoplay=1&vehicle=buggy&daydream=0&room=arrive-${size}-${welcome}-${Date.now().toString(36)}`
    await page.goto(url)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await page.evaluate(() => {
      window.mira.game.quality.setAuto(false)
      const { params } = window.mira
      params.set('sun.dayLength', 0); params.set('sun.spatialScale', 0); params.set('sun.timeOfDay', 13)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      window.mira.game.input.external.brakes = true
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    })
    // The arrival beam finishes, the vehicle settles on its suspension and the ground refines round it.
    await ticks(page, 600)
    // At rest for a full second before the frame: sixty ticks, each read.
    let trace = []
    for (let attempt = 0; attempt < 20; attempt++) {
      trace = []
      for (let i = 0; i < 12; i++) { trace.push(await motion(page)); await ticks(page, 5) }
      if (trace.every(m => m.speed < 0.05 && Math.abs(m.vertical) < 0.05)) break
    }
    const atRest = trace.every(m => m.speed < 0.05 && Math.abs(m.vertical) < 0.05)
    const facts = await page.evaluate(() => {
      const { terrain, player, game, params } = window.mira
      const pad = terrain.materializationPoint(), p = player.body.translation(), r = player.body.rotation()
      // The vehicle's heading from its forward axis: heading h faces (-sin h, -cos h).
      const fx = -2 * (r.w * r.y + r.x * r.z), fz = -(1 - 2 * (r.x * r.x + r.y * r.y))
      const deg = h => +(((h * 180 / Math.PI) % 360 + 360) % 360).toFixed(1)
      return {
        pad: { x: +pad.position.x.toFixed(1), z: +pad.position.z.toFixed(1), heading: deg(pad.heading) },
        vehicle: { x: +p.x.toFixed(1), y: +p.y.toFixed(2), z: +p.z.toFixed(1), heading: deg(Math.atan2(-fx, -fz)) },
        // Where the arrival camera stands, so the survey's camera eye rests on a measurement: its world position,
        // the pad's ground height, and from those its height over the pad's ground and its distance behind the pad.
        camera: (() => {
          const c = game.camera.position, ground = typeof terrain.heightAt === 'function' ? terrain.heightAt(pad.position.x, pad.position.z) : null
          return {
            x: +c.x.toFixed(2), y: +c.y.toFixed(2), z: +c.z.toFixed(2), padGround: ground === null ? null : +ground.toFixed(2),
            overPadGround: ground === null ? null : +(c.y - ground).toFixed(2), fromPad: +Math.hypot(c.x - pad.position.x, c.z - pad.position.z).toFixed(2),
            overVehicle: +(c.y - p.y).toFixed(2),
          }
        })(),
        level: game.quality.governor.level, backend: game.backend,
        seed: params.get('world.seed').value, revision: params.get('terrain.alpineRevision')?.value,
        welcome: params.get('arrival.welcome')?.value, hour: params.get('sun.timeOfDay')?.value,
      }
    })
    // The same module instances the page runs: the server given here is the dev server.
    const found = await page.evaluate(async () => ({
      profile: (await import('/src/core/quality.ts')).resolvedQualityProfile(),
      localHour: +(await import('/src/world/sky/localHour.ts')).localSolarHour.value.toFixed(2),
    }))
    if (found.profile !== (size === 'phone' ? 'mobile' : 'desktop')) errors.push(`the ${size} page runs the ${found.profile} profile`)
    const file = `${world.replace(/[^a-z0-9.]+/gi, '_')}-${welcome ? 'after' : 'before'}-${size}.png`
    await page.screenshot({ path: `${out}/${file}` })
    const row = { file, world, size, asked: welcome, atRest, ...found, ...facts, trace, errors }
    report.push(row)
    console.log(JSON.stringify(row))
    await context.close()
  }
} finally {
  await browser.close()
}
await writeFile(`${out}/arrival-shots.json`, JSON.stringify(report, null, 1))
// Before and after side by side, to hold against the survey's designed and arrival bearings for the same world.
for (const world of worlds) for (const size of Object.keys(VIEW)) {
  const [before, after] = [0, 1].map(w => report.find(r => r.world === world && r.size === size && r.asked === w))
  console.log(`FACING ${world} ${size}: before ${before?.pad.heading} after ${after?.pad.heading} revision ${after?.revision} local hour ${before?.localHour} / ${after?.localHour} profile ${after?.profile}`)
}
const bad = report.filter(r => !r.atRest || r.errors.length)
console.log(`arrival-shots: ${report.length} frames, ${bad.length} not at rest or with errors`)
process.exitCode = bad.length ? 1 : 0
