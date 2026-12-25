/**
 * Frames of the film at the waterline (issue 278; water/drawnSurface.ts, water/waterline.ts,
 * fx/post/PostChain.ts): the lens held half in and half out of the sea by day, at dusk and at
 * night, and the shaders built while it crosses.
 *
 *   tools/heavy.sh node tools/waterline-meniscus-frames.mjs <out> <name=checkout> [<name=checkout> ...]
 *       [--webgl] [--sizes 1440x900,390x844] [--levels 4,1] [--hours 12,18.5,23] [--builds] [--probe]
 *       [--set water.meniscusBlur=0,water.waveHeight=0] [--tag name]
 *
 * Each checkout holds a `dist` (npm run build). Archipelago 4, open sea, no bots, interface
 * hidden, the default waves. The lens rule (WaterEffects.applyLens) is switched off, since it
 * holds the lens clear of the surface or eases it across, so the lens can be put where the line
 * crosses near mid height: the waterline probe (drawnSurface.ts waterlineProbe) shows how much of
 * the middle column is under water, and the lens is raised or lowered until that is WET_SHARE. A
 * swell crosses the whole lens in a fraction of a second, so for that the sea is held as
 * tools/waterline-agreement.mjs holds it: the room's clock and the shaders' clock stopped, the game
 * paused and stepped two frames at a time. Per frame a whole view and its middle column at full
 * size, where a glow or a dash would show.
 *
 * --set     parameters to set before the frames, for telling the film's parts apart; --tag names
 *           the frames of such a run.
 * --builds  after settling in air, counts node graphs built and pipelines requested while the lens
 *           goes air, split, under, split, air. Any is a build in view.
 * --probe   the night view three more ways, to tell a glow that follows the pixel grid from one
 *           that follows the scene behind the line: a calm sea level, a calm sea rolled 1.5
 *           degrees, and the waves with post.bloom at 0.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const out = argv[0]
// Checkouts are the arguments before the first flag: a flag's own value may hold an `=` too.
const firstFlag = argv.findIndex((a) => a.startsWith('--'))
const builds = argv.slice(1, firstFlag < 0 ? undefined : firstFlag).filter((a) => a.includes('=')).map((a) => { const [name, dir] = a.split('='); return { name, dir } })
if (!out || !builds.length) throw new Error('usage: waterline-meniscus-frames.mjs <out> <name=checkout> ...')
const webgl = argv.includes('--webgl')
const backend = webgl ? 'webgl2' : 'webgpu'
const sizes = opt('--sizes', '1440x900,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { width: w, height: h } })
const levels = opt('--levels', '4,1').split(',').map(Number)
const hours = opt('--hours', '12,18.5,23').split(',').map(Number)
/** Lens height above the physical surface a split view starts from, metres. */
const AT_SURFACE = 0
/** Share of the middle column under water in a frame. */
const WET_SHARE = 0.4
const sets = opt('--set', '').split(',').filter(Boolean).map((s) => { const [id, v] = s.split('='); return [id, Number(v)] })
const runTag = opt('--tag', '')
const hourName = (h) => (h >= 21 || h < 5 ? 'night' : h >= 17 ? 'dusk' : 'day')
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const report = { errors: [], frames: [], builds: [] }

/** Hold the lens at `height` metres above the physical surface, rolled `roll` degrees. */
const pose = (page, height, roll = 0) => page.evaluate(({ height, roll }) => {
  const s = window.mira, t = s.terrain, at = window.wmfSpot, V = s.game.camera.position.constructor
  const y = t.liquidHeightAt(at.x, at.z) + height, r = (roll * Math.PI) / 180
  s.player.teleport({ x: at.x + 300, y: t.heightAt(at.x + 300, at.z) + 3, z: at.z }, 0)
  s.game.camera.up.set(Math.sin(r), Math.cos(r), 0)
  window.wmfPose = { height, roll }
  s.camera.setCinematicPose(new V(at.x, y, at.z), new V(at.x, y - 2, at.z - 50), 60)
}, { height, roll })

/** Hold the sea (the room's clock moves the swell, the shaders' clock its fine detail) and pause the game, or release both. */
const hold = (page, on) => page.evaluate((on) => {
  window.wmfClock = on ? window.wmfNow() : null
  window.wmfTime = on ? window.wmfNodeFrame?.time ?? null : null
  if (on) window.mira.game.pause(); else window.mira.game.resume()
}, on)
/** Two frames of the game with the sea held, then paused again. */
const step = (page) => page.evaluate(async () => {
  const g = window.mira.game
  g.resume()
  for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
  g.pause()
})
/** With the sea held, move the lens until WET_SHARE of the middle column is under water. */
async function seatLine(page, viewport, roll = 0) {
  const x = Math.round(viewport.width / 2)
  for (let i = 0; i < 6; i++) {
    await page.evaluate(() => window.__miraWaterlineProbe(1))
    await step(page)
    // The probe's red pixels in the middle column, decoded in the page.
    const png = (await page.screenshot({ clip: { x, y: 0, width: 1, height: viewport.height } })).toString('base64')
    const share = await page.evaluate(async (b64) => {
      const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode()
      const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
      const g = c.getContext('2d'); g.drawImage(img, 0, 0)
      const d = g.getImageData(0, 0, c.width, c.height).data
      let wet = 0
      // Red as the tone mapper leaves it: it may come out orange at a high exposure, never grey.
      for (let y = 0; y < c.height; y++) { const i = y * c.width * 4; if (d[i] > 90 && d[i] > d[i + 1] * 1.5 && d[i] > d[i + 2] * 1.5) wet++ }
      return wet / c.height
    }, png)
    await page.evaluate(() => window.__miraWaterlineProbe(0))
    console.error('  line: wet share', share.toFixed(2))
    if (Math.abs(share - WET_SHARE) < 0.04) break
    // The near plane's height in metres: the lens rises by the share of it that is too wet.
    const lift = await page.evaluate((excess) => { const c = window.mira.game.camera; return excess * 2 * c.near * Math.tan((c.fov * Math.PI) / 360) }, share - WET_SHARE)
    const at = await page.evaluate(() => window.wmfPose)
    await pose(page, Math.max(-0.3, Math.min(0.3, at.height + lift)), roll)
  }
  await step(page)
}

async function shoot(page, viewport, name) {
  await page.screenshot({ path: `${out}/${name}.png` })
  // The middle column at full size: the whole view is scaled down when it is looked at.
  const h = viewport.height, w = Math.min(720, viewport.width)
  await page.screenshot({ path: `${out}/${name}-line.png`, clip: { x: Math.round((viewport.width - w) / 2), y: 0, width: w, height: h } })
  report.frames.push(name)
}

for (const build of builds) {
  const app = await serveStable({ dir: build.dir, port: 0 })
  const port = app.server.address().port
  if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error(`port ${port} is not ours`)
  for (const viewport of sizes) for (const level of levels) {
    const phone = viewport.width < viewport.height
    const ctx = await browser.newContext(phone ? { ...PHONE, viewport } : { viewport })
    const page = await ctx.newPage()
    page.on('pageerror', (e) => report.errors.push(`${build.name}: ${e.message}`))
    try {
      await page.goto(`http://127.0.0.1:${port}/?autoplay=1&vehicle=buggy&planet=archipelago&seed=4&room=wmf${Date.now().toString(36)}&daydream=0${webgl ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
      await checkProfile(page, phone, 'waterline-meniscus-frames')
      await endArrival(page)
      const drawn = await page.evaluate(() => window.mira.game.backend)
      await page.evaluate((level) => {
        const s = window.mira
        for (const [id, value] of Object.entries({ 'bots.count': 0, 'sun.dayLength': 0, 'daydream.seconds': 0, 'sun.timeOfDay': 12 })) s.params.set(id, value)
        const q = s.game.quality; q.setAuto?.(false); q.setLevel(level)
        const canvas = s.game.canvas ?? document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
        // Open sea, 10 to 30 m deep for 100 m round, so the bed shows below the line.
        const t = s.terrain, size = t.wrapSize
        const depth = (x, z) => (t.liquidKindAt(x, z) === 'water' ? t.liquidHeightAt(x, z) - t.heightAt(x, z) : -1)
        outer: for (let gx = -size / 2; gx < size / 2; gx += 32) for (let gz = -size / 2; gz < size / 2; gz += 32) {
          let ok = depth(gx, gz) > 10 && depth(gx, gz) < 30
          for (let k = -100; k <= 100 && ok; k += 25) ok = depth(gx + k, gz) > 6 && depth(gx, gz + k) > 6
          if (ok) { window.wmfSpot = { x: gx, z: gz }; break outer }
        }
        if (!window.wmfSpot) throw new Error('no open sea 10 to 30 m deep')
        const fx = s.game.systems?.find?.((x) => x.waterline)
        if (fx) fx.applyLens = () => {}
        const nf = s.game.renderer._nodes?.nodeFrame ?? s.game.renderer.nodes?.nodeFrame
        if (nf) { const update = nf.update.bind(nf); nf.update = () => { update(); if (window.wmfTime != null) nf.time = window.wmfTime } }
        window.wmfNodeFrame = nf
        const clock = window.miraNet?.clock, now = clock ? clock.now.bind(clock) : () => 0
        if (clock) clock.now = () => window.wmfClock ?? now()
        window.wmfNow = now
      }, level)
      await page.waitForFunction(() => !window.mira.shell.qualityVeil, null, { timeout: 120000 })
      const tag = `${build.name}${runTag ? '-' + runTag : ''}-${backend}-${viewport.width}x${viewport.height}-level${level}`
      await page.evaluate((sets) => { for (const [id, v] of sets) window.mira.params.set(id, v) }, sets)
      console.error(tag, 'drawing with', drawn)
      await pose(page, AT_SURFACE)
      await page.waitForTimeout(5000)
      for (const hour of hours) {
        await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), hour)
        await page.waitForTimeout(4000)
        await hold(page, true)
        await seatLine(page, viewport)
        await shoot(page, viewport, `${tag}-${hourName(hour)}`)
        await hold(page, false)
      }
      if (argv.includes('--probe')) {
        await page.evaluate(() => window.mira.params.set('sun.timeOfDay', 23))
        const calm = (h) => page.evaluate((h) => { const p = window.mira.params; p.set('water.waveHeight', h ?? p.get('water.waveHeight').def.default) }, h)
        await calm(0); await pose(page, AT_SURFACE, 0); await page.waitForTimeout(4000)
        await hold(page, true); await seatLine(page, viewport); await shoot(page, viewport, `${tag}-probe-calm-level`)
        await pose(page, AT_SURFACE, 1.5); await seatLine(page, viewport, 1.5); await shoot(page, viewport, `${tag}-probe-calm-rolled`)
        await hold(page, false)
        await calm(null); await pose(page, AT_SURFACE, 0)
        await page.evaluate(() => window.mira.params.set('post.bloom', 0))
        await page.waitForTimeout(6000)
        await page.waitForFunction(() => !window.mira.shell.qualityVeil, null, { timeout: 120000 })
        await hold(page, true); await seatLine(page, viewport); await shoot(page, viewport, `${tag}-probe-no-glow`)
        await hold(page, false)
      }
      if (argv.includes('--builds')) {
        await page.evaluate(() => window.mira.params.set('sun.timeOfDay', 12))
        await pose(page, 3)
        await page.waitForTimeout(8000)
        await page.evaluate(() => {
          const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
          const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
          window.wmfBuilt = []
          window.wmfPhase = 'air'
          const record = (what) => window.wmfBuilt.push({ phase: window.wmfPhase, what })
          b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
          b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
        })
        await page.waitForTimeout(3000)
        for (const [phase, height] of [['split going down', AT_SURFACE], ['under', -1], ['split coming up', AT_SURFACE], ['air again', 3]]) {
          await page.evaluate((p) => { window.wmfPhase = p }, phase)
          await pose(page, height)
          await page.waitForTimeout(4000)
        }
        const built = await page.evaluate(() => window.wmfBuilt)
        const byPhase = {}
        for (const b of built) (byPhase[b.phase] ??= []).push(b.what)
        report.builds.push({ tag, drawn, built: built.length, byPhase })
        console.log(`builds in play ${tag} (${drawn}): ${built.length} ${JSON.stringify(byPhase)}`)
      }
    } finally { await ctx.close() }
  }
  await new Promise((r) => app.server.close(r))
}
await browser.close()
await writeFile(`${out}/report-${backend}.json`, JSON.stringify(report, null, 1))
console.log(`frames: ${report.frames.length}; errors: ${report.errors.length}`, report.errors.slice(0, 5))
process.exit(report.errors.length ? 1 : 0)
