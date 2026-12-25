/**
 * The waterline invariant: where the lens is at the sea's surface, the line the game computes and
 * the edge where the drawn water stops agree within MAX_PX pixels across the screen.
 *
 *   tools/heavy.sh node tools/waterline-agreement.mjs <out> <checkout> [--webgl] [--sizes 1280x800,390x844]
 *
 * For each sea (calm, waves), pose (level; pitched 15 degrees down; rolled 20 degrees) and ten lens
 * heights from +0.10 to -0.10 m about the physical surface, two frames with the waterline probe
 * (water/drawnSurface.ts waterlineProbe): mode 1, the sheet paints pixels whose near-plane point
 * is under the drawn sea red, so the computed line is the red region's edge; mode 2, the sea paints
 * its fragments at the near plane green, which is where the near plane cuts the mesh: the drawn
 * edge. Per screen column, the distance from the green band's centre to the nearest red edge.
 * Columns where either is missing (the line is off screen, or the cut is hidden) are skipped and
 * counted. Fails if any frame's 95th percentile exceeds MAX_PX, or if a sea and pose is measured at
 * no height at all: a run that saw no waterline has shown nothing.
 *
 * Filmed at midnight with the exposure held: the eye's adaptation washes the red marker to orange and
 * the green one to white, and the scene itself stays black behind them.
 *
 * Runs on the Tropic. It used Alpine until the Sierra (#762) left that world without open deep sea.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'

const MAX_PX = 3
/** A frame counts as measured from this share of its columns: fewer are bubbles and specks. */
const MIN_COLUMNS = 0.05
const argv = process.argv.slice(2)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const [out, dir] = argv
const webgl = argv.includes('--webgl')
const sizes = opt('--sizes', '1280x800,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { width: w, height: h } })
const HEIGHTS = [0.1, 0.07, 0.05, 0.03, 0.01, -0.01, -0.03, -0.05, -0.07, -0.1]
const POSES_ALL = { level: { pitch: 0, roll: 0 }, pitched: { pitch: -15, roll: 0 }, rolled: { pitch: -4, roll: 20 } }
// --shots sea:pose:height,...: no check; plain frames (no probe) at these poses, for judging by eye.
const shotList = (opt('--shots', '') || '').split(',').filter(Boolean).map((t) => { const [sea, pose, h] = t.split(':'); return { sea, pose, h: Number(h) } })
// --quick: one sea and pose, for checking the check.
const quick = argv.includes('--quick')
const POSES = quick ? { level: POSES_ALL.level } : POSES_ALL
const SEAS_ALL = { calm: 0, waves: null }
const SEAS = quick ? { calm: 0 } : SEAS_ALL
let saved = 0
await mkdir(out, { recursive: true })
const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error('port not ours')
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const report = { backend: webgl ? 'webgl2' : 'webgpu', maxPx: MAX_PX, frames: [], errors: [], builds: {} }

for (const viewport of sizes) {
  const phone = viewport.width < viewport.height
  const ctx = await browser.newContext(phone ? { viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(e.message))
  await page.goto(`http://127.0.0.1:${port}/?autoplay=1&vehicle=buggy&planet=archipelago&seed=4&room=wla${Date.now().toString(36)}&daydream=0${webgl ? '&webgl=1' : ''}`)
  await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing, null, { timeout: 240000 })
  await page.evaluate(() => {
    const s = window.mira
    s.params.set('bots.count', 0); s.params.set('sun.dayLength', 0)
    // The hour is the planet's: without spatialScale 0 the spot's own hour depends on where it lies.
    s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 0); s.params.set('sky.autoExposure', 0)
    const q = s.game.quality; q.setAuto?.(false); q.setLevel(3)
    // No post effects: set after quality.setLevel, which enables post.on and post.bloom from level 1 upward.
    s.params.set('post.on', false); s.params.set('post.bloom', 0)
    // Snap test pose and preserve roll after ChaseCamera.update (cinematic mode eases and resets up to (0, 1, 0)).
    const camSys = s.camera, camUpdate = camSys.update.bind(camSys)
    window.wlaPose = null
    camSys.update = (dt) => {
      camUpdate(dt)
      const p = window.wlaPose
      if (p) {
        const c = s.game.camera
        c.position.set(p.x, p.y, p.z)
        c.up.set(Math.sin(p.roll), Math.cos(p.roll), 0)
        c.lookAt(p.lx, p.ly, p.lz)
        c.fov = 60
        c.updateProjectionMatrix()
      }
    }
    const canvas = s.game.canvas ?? document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
    // The most open sea on the world: the place whose shallowest point within 200 m, along x and z,
    // is deepest. Shallow water would break the waves and hide the cut.
    const t = s.terrain, size = t.wrapSize
    const depth = (x, z) => (t.liquidKindAt(x, z) === 'water' ? t.liquidHeightAt(x, z) - t.heightAt(x, z) : -1)
    let best = 0
    for (let gx = -size / 2; gx < size / 2; gx += 32) for (let gz = -size / 2; gz < size / 2; gz += 32) {
      let least = depth(gx, gz)
      for (let k = -200; k <= 200 && least > best; k += 50) least = Math.min(least, depth(gx + k, gz), depth(gx, gz + k))
      if (least > best) { best = least; window.wlaSpot = { x: gx, z: gz, depth: least } }
    }
    if (best < 8) throw new Error(`no open sea: the best place is ${best.toFixed(1)} m deep`)
    // Shader work, to show the probe builds nothing during the run after the first switch.
    const b = s.game.renderer.backend
    let work = 0
    for (const key of ['createRenderPipeline', 'createProgram']) { if (typeof b[key] !== 'function') continue; const o = b[key].bind(b); b[key] = (...a) => { work++; return o(...a) } }
    window.wlaWork = () => work
    // The lens exactly where it is put: the lens rule (WaterEffects.applyLens) would hold it clear
    // of the surface or ease it across, so two frames would show the line in different places.
    const fx = s.game.systems?.find?.((x) => x.waterline)
    if (fx) fx.applyLens = () => {}
    // The shaders' clock (three's NodeFrame time) runs on wall time even while the game is paused,
    // and the sea's visual detail moves with it: a few hundred milliseconds between two frames move
    // the line by tens of pixels at the near plane. Hold it while the two probe frames are drawn.
    const nf = s.game.renderer._nodes?.nodeFrame ?? s.game.renderer.nodes?.nodeFrame
    if (nf) { const update = nf.update.bind(nf); nf.update = () => { update(); if (window.wlaTime != null) nf.time = window.wlaTime } }
    window.wlaNodeFrame = nf
    // The swell's phases follow the room's clock (net ServerClock, wall time). Hold it while the
    // two probe frames are drawn, so the swell is the same in both. (Holding the page's own clocks
    // instead stops the game drawing at all.)
    const clock = window.miraNet?.clock
    if (clock) { const now = clock.now.bind(clock); clock.now = () => window.wlaClock ?? now() }
    window.wlaFreeze = (on) => { window.wlaClock = on && clock ? clock.now() : null }
  })
  await page.waitForTimeout(6000)
  await page.waitForFunction(() => !window.mira.shell.qualityVeil, null, { timeout: 120000 })
  report.spot = await page.evaluate(() => window.wlaSpot)
  report.drawn = await page.evaluate(() => window.mira.game.backend)
  console.log('spot', JSON.stringify(report.spot), 'drawing with', report.drawn)
  // No post effects: set after quality level transition settles so async preset application cannot re-enable bloom.
  await page.evaluate(() => { window.mira.params.set('post.on', false); window.mira.params.set('post.bloom', 0) })
  await page.waitForTimeout(300)
  // Count shader work from here on: the level change above prepares its own, as in play.
  const work0 = await page.evaluate(() => window.wlaWork())
  // One frame of the game, then held: both probe frames show the same waves.
  const step = () => page.evaluate(async () => {
    const g = window.mira.game
    g.resume()
    for (let i = 0; i < 2; i++) await new Promise((r) => requestAnimationFrame(r))
    g.pause()
  })
  // Edge rows per column from a screenshot, decoded in the page.
  const analyse = (png, kind) => page.evaluate(async ({ b64, kind }) => {
    const img = new Image(); img.src = `data:image/png;base64,${b64}`; await img.decode()
    const c = document.createElement('canvas'); c.width = img.width; c.height = img.height
    const g = c.getContext('2d'); g.drawImage(img, 0, 0)
    const d = g.getImageData(0, 0, c.width, c.height).data, rows = []
    for (let x = 0; x < c.width; x++) {
      const hits = []
      for (let y = 1; y < c.height; y++) {
        const i = (y * c.width + x) * 4, j = ((y - 1) * c.width + x) * 4
        if (kind === 'red') { const a = d[i] > 128 && d[i] - Math.max(d[i + 1], d[i + 2]) > 80, b = d[j] > 128 && d[j] - Math.max(d[j + 1], d[j + 2]) > 80; if (a !== b) hits.push(y) }
        else if (d[i + 1] > 100 && d[i + 1] - Math.max(d[i], d[i + 2]) > 50) hits.push(y)
      }
      // The green band lies against the cut on the drawn side: its pixel nearest the line is the cut.
      rows.push(hits)
    }
    return { width: c.width, rows }
  }, { b64: png.toString('base64'), kind })
  if (shotList.length) {
    for (const { sea, pose, h } of shotList) {
      await page.evaluate((h) => { const p = window.mira.params; p.set('water.waveHeight', h ?? p.get('water.waveHeight').def.default) }, SEAS_ALL[sea])
      // Pin the clocks first, while the game runs: the waves stand still at the same instant in
      // every build, the lens is placed against that surface, and the lens-wide blend settles on it.
      await page.evaluate(() => { window.wlaClock = 4000; window.wlaTime = 50 })
      await page.waitForTimeout(500)
      await page.evaluate(({ h, pose }) => {
        const s = window.mira, t = s.terrain, at = window.wlaSpot, V = s.game.camera.position.constructor
        const y = t.liquidHeightAt(at.x, at.z) + h, pitch = (pose.pitch * Math.PI) / 180, roll = (pose.roll * Math.PI) / 180
        const lx = at.x, ly = y + Math.tan(pitch) * 50, lz = at.z - 50
        s.player.teleport({ x: at.x + 300, y: t.heightAt(at.x + 300, at.z) + 3, z: at.z }, 0)
        window.wlaPose = { x: at.x, y, z: at.z, lx, ly, lz, roll }
        s.game.camera.up.set(Math.sin(roll), Math.cos(roll), 0)
        s.camera.setCinematicPose(new V(at.x, y, at.z), new V(lx, ly, lz), 60)
      }, { h, pose: POSES_ALL[pose] })
      await page.waitForTimeout(3000)
      await page.screenshot({ path: `${out}/${report.backend}-${viewport.width}x${viewport.height}-${sea}-${pose}-${h}.png` })
      await page.evaluate(() => { window.wlaClock = null; window.wlaTime = null })
    }
    await ctx.close()
    continue
  }
  for (const [seaName, height] of Object.entries(SEAS)) {
    await page.evaluate((h) => { const p = window.mira.params; p.set('water.waveHeight', h ?? p.get('water.waveHeight').def.default) }, height)
    for (const [poseName, pose] of Object.entries(POSES)) {
      for (const h of HEIGHTS) {
        await page.evaluate(({ h, pose }) => {
          const s = window.mira, t = s.terrain, at = window.wlaSpot, V = s.game.camera.position.constructor
          const y = t.liquidHeightAt(at.x, at.z) + h, pitch = (pose.pitch * Math.PI) / 180, roll = (pose.roll * Math.PI) / 180
          const lx = at.x, ly = y + Math.tan(pitch) * 50, lz = at.z - 50
          s.player.teleport({ x: at.x + 300, y: t.heightAt(at.x + 300, at.z) + 3, z: at.z }, 0)
          window.wlaPose = { x: at.x, y, z: at.z, lx, ly, lz, roll }
          s.game.camera.up.set(Math.sin(roll), Math.cos(roll), 0)
          s.camera.setCinematicPose(new V(at.x, y, at.z), new V(lx, ly, lz), 60)
        }, { h, pose })
        await page.waitForTimeout(350)
        const shots = {}
        await page.evaluate(() => { window.wlaTime = window.wlaNodeFrame?.time ?? null; window.wlaFreeze(true) })
        for (const mode of [1, 2]) {
          await page.evaluate((m) => window.__miraWaterlineProbe(m), mode)
          await step()
          shots[mode] = await page.screenshot()
        }
        await page.evaluate(() => { window.__miraWaterlineProbe(0); window.wlaTime = null; window.wlaFreeze(false); window.mira.game.resume() })
        const red = await analyse(shots[1], 'red'), green = await analyse(shots[2], 'green')
        const gaps = [], bands = []
        let skipped = 0
        for (let x = 0; x < red.width; x++) {
          const g = green.rows[x], r = red.rows[x]
          if (!g.length || !r.length) { skipped++; continue }
          // The band's two edges: one is the cut, the other lies 2 per cent of the near distance into
          // the water. The gap is to the nearer edge, so a line inside the band is not read as 0.
          const top = g[0], bottom = g[g.length - 1]
          bands.push(bottom - top + 1)
          let best = Infinity
          for (const a of r) best = Math.min(best, Math.abs(a - top), Math.abs(a - bottom))
          gaps.push(best)
        }
        gaps.sort((a, b) => a - b)
        const seen = gaps.length >= red.width * MIN_COLUMNS
        const at = (q) => (seen ? gaps[Math.min(gaps.length - 1, Math.floor(gaps.length * q))] : null)
        const limitPx = MAX_PX * (phone ? 2 : 1)
        const name = `${report.backend}-${viewport.width}x${viewport.height}-${seaName}-${poseName}-${h >= 0 ? '+' : ''}${h.toFixed(2)}m`
        bands.sort((a, b) => a - b)
        const row = { name, group: `${viewport.width}x${viewport.height}-${seaName}-${poseName}`, columns: gaps.length, skipped, p50: at(0.5), p95: at(0.95), max: seen ? gaps.at(-1) : null, limitPx, bandPx: bands.length ? bands[Math.floor(bands.length / 2)] : null }
        row.pass = row.p95 === null || row.p95 <= limitPx
        if (row.p95 === null) {
          // What each marker showed on its own, and the state it was drawn in: which of the two is missing.
          row.redColumns = red.rows.filter((x) => x.length).length; row.greenColumns = green.rows.filter((x) => x.length).length
          row.state = await page.evaluate(() => { const s = window.mira, p = s.params; return { level: s.game.quality.level, post: p.get('post.on').value, hour: p.get('sun.timeOfDay').value, exposure: s.game.renderer.toneMappingExposure, camera: s.game.camera.position.toArray(), surface: s.terrain.liquidHeightAt(window.wlaSpot.x, window.wlaSpot.z) } })
        }
        if (row.p95 === null && saved < 12) { saved++; await writeFile(`${out}/${name}-red.png`, shots[1]); await writeFile(`${out}/${name}-green.png`, shots[2]) }
        if (!row.pass) { await writeFile(`${out}/${name}-red.png`, shots[1]); await writeFile(`${out}/${name}-green.png`, shots[2]) }
        report.frames.push(row)
        console.log(JSON.stringify(row))
      }
    }
  }
  report.builds[`${viewport.width}x${viewport.height}`] = (await page.evaluate(() => window.wlaWork())) - work0
  await ctx.close()
}
await browser.close()
await new Promise((r) => app.server.close(r))
const measured = report.frames.filter((f) => f.p95 !== null)
const unseen = [...new Set(report.frames.map((f) => f.group))].filter((g) => !measured.some((f) => f.group === g))
report.summary = { frames: report.frames.length, measured: measured.length, failed: report.frames.filter((f) => !f.pass).length, worstP95: Math.max(0, ...measured.map((f) => f.p95)), unseen }
await writeFile(`${out}/report-${report.backend}.json`, JSON.stringify(report, null, 1))
console.log(JSON.stringify(report.summary), 'errors', report.errors.length)
process.exit(report.summary.failed || (!shotList.length && (unseen.length || !measured.length)) ? 1 : 0)
