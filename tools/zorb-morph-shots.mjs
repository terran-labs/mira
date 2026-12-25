/**
 * Zorb morph captures (#226): the buggy's wings to Zorb and back, frame by frame, for each
 * `zorb.morph` style, on land and on water, at desktop and phone size. A capture for review,
 * not a blocking check.
 *
 *   tools/heavy.sh node tools/zorb-morph-shots.mjs http://127.0.0.1:5411/ /tmp/pico/zorb-morph frames [0,1,2,3] [desktop,phone] [land,water]
 *   tools/heavy.sh node tools/zorb-morph-shots.mjs http://127.0.0.1:5411/ /tmp/pico/zorb-morph cost   [0,1,2,3] [desktop,phone]
 *
 * `frames` stops the game's own loop and steps it on a virtual clock, one sixtieth of a second
 * a frame, so a quarter-second morph is photographed at its real pace however slow a
 * screenshot is. Each sequence starts with the wings open, presses X (wings fold, ball opens),
 * lets it settle, then presses Space (ball closes, wings open). Writes
 * `<out>/<style>/<size>-<scene>-<open|close>-NN.png`, a contact sheet per sequence, and
 * `frames.json` with what the ball and the car did at each frame.
 *
 * `cost` runs in real time: frame intervals and the game's own frame time with the ball open
 * and idle, and through repeated morphs, and how many shader modules and pipelines the GPU was
 * asked to build once play had settled (it should be none). Writes `cost.json`.
 *
 * Against a build without `zorb.morph` (main) only style 0 means anything.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5411/', out = '/tmp/pico/zorb-morph', mode = 'frames', stylesArg = '0,1,2,3', sizesArg = 'desktop,phone', scenesArg = 'land,water'] = process.argv.slice(2)
const NAMES = ['classic', 'meridian-fold', 'lattice-bloom', 'petal-unfurl']
const SIZES = { desktop: { width: 1440, height: 900, back: 19 }, phone: { width: 390, height: 844, back: 30 } }
const styles = stylesArg.split(',').map(Number), sizes = sizesArg.split(','), scenes = scenesArg.split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('zorb-morph-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 90000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, g = s.game
  const V = g.camera.position.constructor
  /** A gentle dry patch near the start, and a patch of water 6 to 30 m deep. */
  window.findSpots = () => {
    const t = s.terrain, p = s.player.body.translation()
    let land = null, water = null
    for (let r = 0; r < 1600; r += 12) {
      const n = Math.max(8, Math.round(r / 6))
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r
        const h = t.heightAt(x, z), liquid = t.liquidHeightAt?.(x, z) ?? -Infinity
        if (Number.isFinite(liquid) && liquid > h) {
          if (!water && t.liquidKindAt?.(x, z) === 'water' && liquid - h > 6 && liquid - h < 30) water = { x, z, y: liquid + 0.6 }
          continue
        }
        if (Number.isFinite(liquid) && liquid > h - 1.5) continue
        let rough = 0
        for (let k = 0; k < 8; k++) { const b = (k / 8) * Math.PI * 2; rough += Math.abs(t.heightAt(x + Math.cos(b) * 14, z + Math.sin(b) * 14) - h) }
        if (!land || rough < land.rough) land = { x, z, y: h + 1.2, rough }
      }
      if (water && land && land.rough < 2.5) break
    }
    return { land, water }
  }
  /** Park the buggy at a spot with everything stowed, and fix the camera on it. */
  window.park = (spot, back) => {
    const st = g.input.state
    st.zorb = false; st.special = false
    s.player.zorb.remove()
    s.player.teleport(new V(spot.x, spot.y, spot.z), 0.6)
    s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
    // Three quarters from behind, level with the middle of an open ball.
    const a = 0.6 + 0.7
    const eye = new V(spot.x + Math.sin(a) * back, spot.y + 4.2, spot.z + Math.cos(a) * back)
    const floor = Math.max(s.terrain.heightAt(eye.x, eye.z), s.terrain.liquidHeightAt?.(eye.x, eye.z) ?? -Infinity)
    eye.y = Math.max(eye.y, floor + 1.5)
    s.camera.setCinematicPose(eye, new V(spot.x, spot.y + 3.4, spot.z), 55)
    window.cameraGoal = eye
  }
  /** How far the camera still is from the pose `park` asked for. */
  window.cameraOff = () => g.camera.position.distanceTo(window.cameraGoal)
  /** Over water a parked buggy sinks: hold it just above the surface for the morph to start from. */
  window.hover = spot => {
    s.player.teleport(new V(spot.x, spot.y + 1.6, spot.z), 0.6)
    s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  }
  /** What the ball and the car are doing now. */
  window.morphState = () => {
    const v = s.player, p = v.body.translation(), l = v.body.linvel(), q = v.body.rotation()
    const floor = Math.max(s.terrain.heightAt(p.x, p.z), s.terrain.liquidHeightAt?.(p.x, p.z) ?? -Infinity)
    const shield = g.scene.getObjectByName('zorb-shield')?.userData.zorbShield
    const r = n => +n.toFixed(3)
    return {
      zorb: v.input.zorb, ball: v.zorb.active, radius: r(v.zorb.radius), height: r(p.y - floor), vy: r(l.y), up: r(1 - 2 * (q.x * q.x + q.z * q.z)),
      wings: r(v.wingState ?? 0), wingsOpen: !!v.wingsOpen, wheels: v.wheelsGrounded, alpha: r(shield?.alpha ?? 0), fold: r(shield?.fold ?? 0), light: r(shield?.morphLight ?? 0),
      finite: [p.x, p.y, p.z, l.x, l.y, l.z, q.w].every(Number.isFinite),
    }
  }
  /** Stop the game's loop and step it by hand on a virtual clock (see the file's header). */
  const real = performance.now.bind(performance)
  let virtual = 0
  window.holdClock = () => { g.renderer.setAnimationLoop(null); virtual = real(); performance.now = () => virtual }
  window.stepFrames = n => { for (let i = 0; i < n; i++) { virtual += 1000 / 60; g.frame() } }
  window.freeClock = () => { performance.now = real; g.last = real(); g.renderer.setAnimationLoop(() => g.frame()) }
  /** Two compositor frames, so the frame just drawn is the one a screenshot sees. */
  window.shown = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  /** Count what the GPU is asked to build from here on. */
  const device = g.renderer.backend?.device
  window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device }
  if (device) for (const [name, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
    const original = device[name].bind(device)
    device[name] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
  }
  const canvas = document.querySelector('canvas')
  for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
}

async function open(browser, size) {
  const { width, height } = SIZES[size]
  const page = await browser.newPage({ ...(size === 'phone' ? PHONE : {}), viewport: { width, height }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.routeWebSocket(/\/ws/, socket => socket.close())
  await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=archipelago&seed=1&gfx=4&freeze=1`)
  await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
  await checkProfile(page, size === 'phone', 'zorb-morph-shots')
  await endArrival(page)
  const start = await page.evaluate(() => {
    const s = window.mira
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    s.params.set('sun.timeOfDay', 15.5); s.params.set('sun.dayLength', 0)
    s.params.set('weather.storminess', 0)
    return { backend: s.game.renderer.backend?.constructor?.name, morph: s.params.get('zorb.morph')?.value ?? null, time: s.params.get('zorb.morphTime')?.value ?? null }
  })
  await page.evaluate(helpers)
  const spots = await page.evaluate(() => window.findSpots())
  console.log(`${size} start ${JSON.stringify(start)} spots ${JSON.stringify(spots)}`)
  // Let the start-up's own shader work finish, with a ball opened and closed once in the
  // classic style, so what is counted afterwards is what the morphs themselves build.
  await page.evaluate(({ spot, back }) => { window.mira.params.set('zorb.morph', 0); window.park(spot, back) }, { spot: spots.land, back: SIZES[size].back })
  await ticks(page, 120)
  await page.evaluate(() => window.mira.game.input.toggleZorb()); await ticks(page, 150)
  await page.evaluate(() => window.mira.game.input.toggleZorb()); await ticks(page, 120)
  for (let i = 0, last = -1, quiet = 0; i < 30 && quiet < 3; i++) {
    await ticks(page, 60)
    const now = await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)
    quiet = now === last ? quiet + 1 : 0
    last = now
  }
  return { page, errors, spots, start }
}

/** Tile a sequence's frames into one labelled sheet. */
async function sheet(browser, files, labels, size, path) {
  const { width, height } = SIZES[size]
  const cols = size === 'phone' ? 8 : 4, tw = size === 'phone' ? 234 : 480, th = Math.round(tw * height / width)
  const page = await browser.newPage()
  const tiles = await Promise.all(files.map(async (file, i) => ({ label: labels[i], data: (await readFile(file)).toString('base64') })))
  const png = await page.evaluate(async ({ tiles, cols, tw, th }) => {
    const c = document.createElement('canvas'); c.width = cols * tw; c.height = Math.ceil(tiles.length / cols) * th
    const ctx = c.getContext('2d'); ctx.fillStyle = '#10151c'; ctx.fillRect(0, 0, c.width, c.height)
    for (let i = 0; i < tiles.length; i++) {
      const im = new Image(); im.src = 'data:image/png;base64,' + tiles[i].data; await im.decode()
      const x = (i % cols) * tw, y = Math.floor(i / cols) * th
      ctx.drawImage(im, x, y, tw, th)
      ctx.font = '13px monospace'; ctx.fillStyle = 'rgba(0,0,0,.6)'; ctx.fillRect(x, y, ctx.measureText(tiles[i].label).width + 10, 18)
      ctx.fillStyle = 'white'; ctx.fillText(tiles[i].label, x + 5, y + 13)
    }
    return c.toDataURL().split(',')[1]
  }, { tiles, cols, tw, th })
  await writeFile(path, Buffer.from(png, 'base64'))
  await page.close()
}

async function frames(browser) {
  const report = []
  for (const size of sizes) {
    const { page, errors, spots, start } = await open(browser, size)
    for (const style of styles) for (const scene of scenes) {
      const name = NAMES[style], dir = `${out}/${name}`
      await mkdir(dir, { recursive: true })
      const spot = spots[scene]
      if (!spot) { console.log(`${name} ${size} ${scene}: no spot found`); continue }
      const before = await page.evaluate(({ style, spot, back }) => { const b = { ...window.gpuBuilt }; window.mira.params.set('zorb.morph', style); window.park(spot, back); return b }, { style, spot, back: SIZES[size].back })
      await ticks(page, 150)
      // The camera eases to its pose; a long move from the last scene takes a while.
      await page.waitForFunction(() => window.cameraOff() < 0.3, null, { timeout: 60000 }).catch(() => console.log(`${name} ${size} ${scene}: camera still easing`))
      // Wings out before the ball: the morph starts from them.
      await page.evaluate(() => window.mira.game.input.pressSpecial())
      await ticks(page, 60)
      await page.evaluate(({ scene, spot }) => { if (scene === 'water') window.hover(spot); window.holdClock() }, { scene, spot })
      // Sample through the full tuned duration, including the first moving frame.
      const stride = Math.max(2, Math.ceil((start.time ?? 0.25) * 60 / 14))
      const pace = style === 0 ? { open: 15, close: 7 } : { open: stride, close: stride }
      for (const phase of ['open', 'close']) {
        const files = [], labels = [], rows = []
        for (let i = 0; i < 16; i++) {
          if (i === 1) await page.evaluate(phase => { const input = window.mira.game.input; if (phase === 'open') input.toggleZorb(); else input.pressSpecial() }, phase)
          if (i > 0) await page.evaluate(n => window.stepFrames(n), i === 1 ? 1 : pace[phase])
          else await page.evaluate(() => window.stepFrames(1))
          await page.evaluate(() => window.shown())
          const ms = i === 0 ? -1 : Math.round((1 + (i - 1) * pace[phase]) * 1000 / 60)
          const file = `${dir}/${size}-${scene}-${phase}-${String(i).padStart(2, '0')}.png`
          await page.screenshot({ path: file })
          const state = await page.evaluate(() => window.morphState())
          files.push(file); labels.push(i === 0 ? 'before' : `${ms} ms`); rows.push({ ms, ...state })
        }
        await sheet(browser, files, labels, size, `${dir}/${size}-${scene}-${phase}-sheet.png`)
        const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const row = { style, name, size, scene, phase, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0), frames: rows }
        report.push(row)
        const whole = rows.find(r => r.ms >= 0 && (phase === 'open' ? r.radius >= 5.2 : !r.ball))
        console.log(`${name} ${size} ${scene} ${phase}: ${phase === 'open' ? 'whole' : 'gone'} by ${whole ? whole.ms + ' ms' : 'not within the sequence'}, last ${JSON.stringify(rows.at(-1))} modules+${row.newModules} pipelines+${row.newPipelines} errors=${row.errors.length}`)
        for (const e of row.errors) console.log(`  ${e.slice(0, 300)}`)
        // Between the two halves: let the open ball settle, uncaptured.
        if (phase === 'open') await page.evaluate(() => window.stepFrames(240))
      }
      await page.evaluate(() => { window.stepFrames(60); window.freeClock() })
      await ticks(page, 30)
    }
    await page.close()
  }
  await writeFile(`${out}/frames-${sizes.join('-')}-${scenes.join('-')}.json`, JSON.stringify(report, null, 1))
}

async function cost(browser) {
  const report = []
  for (const size of sizes) {
    const { page, errors, spots } = await open(browser, size)
    for (const style of styles) {
      const before = await page.evaluate(({ style, spot, back }) => { const b = { ...window.gpuBuilt }; window.mira.params.set('zorb.morph', style); window.park(spot, back); return b }, { style, spot: spots.land, back: SIZES[size].back })
      await ticks(page, 150)
      // Frame intervals and the game's own frame time over `ms`, toggling the ball every `every` ms (0: never).
      const sample = (ms, every) => page.evaluate(({ ms, every }) => new Promise(done => {
        const g = window.mira.game, gaps = [], own = []
        let last = performance.now(), next = last + every
        const end = last + ms
        const tick = now => {
          gaps.push(now - last); own.push(g.performance.frameMs); last = now
          if (every && now >= next) { g.input.toggleZorb(); next += every }
          if (now < end) return requestAnimationFrame(tick)
          const stat = a => { const b = [...a].sort((x, y) => x - y); const at = q => +b[Math.min(b.length - 1, Math.floor(b.length * q))].toFixed(2); return { median: at(0.5), p95: at(0.95), max: at(1) } }
          done({ frames: gaps.length, interval: stat(gaps), frameMs: stat(own) })
        }
        requestAnimationFrame(tick)
      }), { ms, every })
      const closed = await sample(3000, 0)
      await page.evaluate(() => window.mira.game.input.toggleZorb()); await ticks(page, 250)
      const openIdle = await sample(3000, 0)
      // Twelve morphs back to back: open, close, open...
      const morphing = await sample(7200, style === 0 ? 1800 : 600)
      const after = await page.evaluate(() => { const st = window.mira.game.input.state; st.zorb = false; return { ...window.gpuBuilt } })
      await ticks(page, 150)
      const row = { style, name: NAMES[style], size, closed, openIdle, morphing, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    await page.close()
  }
  await writeFile(`${out}/cost-${sizes.join('-')}.json`, JSON.stringify(report, null, 1))
}

const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try { await (mode === 'cost' ? cost(browser) : frames(browser)) } finally { await browser.close() }
