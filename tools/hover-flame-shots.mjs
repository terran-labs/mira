/**
 * Hovercraft rear thrust captures (#342): the flame from the side, straight behind (the chase
 * view, and nearer to read the fans) and rear three-quarter, at idle and full throttle, by day and by night, with
 * `hover.rearGlow` at 0 (the flame as it was) and at its default, at desktop and phone size.
 * A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/hover-flame-shots.mjs http://127.0.0.1:5442/ /tmp/pico/hover-flame [webgpu,webgl] [desktop,phone] [glow]
 *
 * The game's loop is stopped and stepped on a virtual clock, so each pair of frames (glow off,
 * glow on) is the same instant: same flicker, same fan angle. Writes
 * `<out>/<backend>-<size>-<view>-<off|on>.png` (the whole frame), `...-crop.png` (the craft's
 * tail, enlarged), `sheet.png` (every crop, off beside on) and `frames.json`, which holds, for
 * each view, how many pixels of the tail crop differ between off and on and by how much: the
 * side view's should be none.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5442/', out = '/tmp/pico/hover-flame', backendsArg = 'webgpu,webgl', sizesArg = 'desktop,phone', glowArg = ''] = process.argv.slice(2)
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
const backends = backendsArg.split(','), sizes = sizesArg.split(',')
/**
 * Each view: the eye, as an offset from the rear nozzle in the craft's own frame (metres; +X to
 * its right, +Z astern), looking at a point `aim` metres astern of the nozzle; throttle and hour.
 * `behind` is where the chase camera rides at speed on level ground, with its field of view; `close` is nearer, to read the fans.
 */
const BEHIND = { eye: [0, .5, 7], aim: 0, fov: 80 }, CLOSE = { eye: [0, .45, 3], aim: 0 }, SIDE = { eye: [6.5, .5, .7], aim: .7 }, QUARTER = { eye: [4.2, 1, 4.2], aim: .3 }
const VIEWS = [
  { name: 'side-full-day', ...SIDE, throttle: 1, hour: 13 },
  { name: 'side-full-night', ...SIDE, throttle: 1, hour: 0 },
  { name: 'behind-idle-day', ...BEHIND, throttle: 0, hour: 13 },
  { name: 'behind-full-day', ...BEHIND, throttle: 1, hour: 13 },
  { name: 'behind-idle-night', ...BEHIND, throttle: 0, hour: 0 },
  { name: 'behind-full-night', ...BEHIND, throttle: 1, hour: 0 },
  { name: 'close-full-day', ...CLOSE, throttle: 1, hour: 13 },
  { name: 'close-full-night', ...CLOSE, throttle: 1, hour: 0 },
  { name: 'quarter-full-day', ...QUARTER, throttle: 1, hour: 13 },
  { name: 'quarter-full-night', ...QUARTER, throttle: 1, hour: 0 },
]
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('hover-flame-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, g = s.game
  const V = g.camera.position.constructor
  /** A gentle dry patch near the start. */
  window.findLand = () => {
    const t = s.terrain, p = s.player.body.translation()
    let land = null
    for (let r = 0; r < 1600; r += 12) {
      const n = Math.max(8, Math.round(r / 6))
      for (let i = 0; i < n; i++) {
        const a = (i / n) * Math.PI * 2, x = p.x + Math.cos(a) * r, z = p.z + Math.sin(a) * r
        const h = t.heightAt(x, z), liquid = t.liquidHeightAt?.(x, z) ?? -Infinity
        if (Number.isFinite(liquid) && liquid > h - 1.5) continue
        let rough = 0
        for (let k = 0; k < 8; k++) { const b = (k / 8) * Math.PI * 2; rough += Math.abs(t.heightAt(x + Math.cos(b) * 14, z + Math.sin(b) * 14) - h) }
        if (!land || rough < land.rough) land = { x, z, y: h + 1.2, rough }
      }
      if (land && land.rough < 2.5) break
    }
    return land
  }
  /** The rear thrust takes this throttle whatever the controls say, with no steering. */
  window.forceThrottle = 0
  const study = s.player.study, update = study.update.bind(study)
  study.update = (steer, throttle, braking, running, ...rest) => update(0, window.forceThrottle, false, true, ...rest)
  window.park = spot => {
    s.player.teleport(new V(spot.x, spot.y, spot.z), 0.6)
    s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  }
  /**
   * Put the camera where a view asks, at once, with the clock held: a frame drawn with no time
   * passing leaves it there (the cinematic pose eases by time, and only lifts a camera that is
   * under the ground).
   */
  window.view = (eye, aim, fov = 55) => {
    const o = s.player.object, n = study.rear; o.updateMatrixWorld(true)
    const e = o.localToWorld(new V(n.x + eye[0], n.y + eye[1], n.z + eye[2])), a = o.localToWorld(new V(n.x, n.y, n.z + aim))
    s.camera.setCinematicPose(e, a, fov)
    s.camera.cinematic.look.copy(a)
    g.camera.position.copy(e); g.camera.fov = fov; g.camera.updateProjectionMatrix()
  }
  /** Where the rear nozzle and the end of a full flame are on screen, CSS pixels. */
  window.tail = () => {
    const o = s.player.object, n = study.rear
    const to = (x, y, z) => { const p = o.localToWorld(new V(x, y, z)).project(g.camera); return [(p.x + 1) / 2 * innerWidth, (1 - p.y) / 2 * innerHeight] }
    return { nozzle: to(n.x, n.y, n.z), end: to(n.x, n.y, n.z + 1.5) }
  }
  /** Stop the game's loop and step it by hand on a virtual clock (see the file's header). */
  const real = performance.now.bind(performance)
  let virtual = 0
  window.holdClock = () => { g.renderer.setAnimationLoop(null); virtual = real(); performance.now = () => virtual }
  window.stepFrames = n => { for (let i = 0; i < n; i++) { virtual += 1000 / 60; g.frame() } }
  window.freeClock = () => { performance.now = real; g.last = real(); g.renderer.setAnimationLoop(() => g.frame()) }
  /** Two compositor frames, so the frame just drawn is the one a screenshot sees. */
  window.shown = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  const canvas = document.querySelector('canvas')
  for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 90000 })
}

/** The tail's crop, enlarged, and how it differs from another frame's same crop. */
async function crop(tool, file, clip, against) {
  return tool.evaluate(async ({ data, clip, other }) => {
    const load = async d => { const im = new Image(); im.src = 'data:image/png;base64,' + d; await im.decode(); return im }
    const draw = im => { const c = document.createElement('canvas'); c.width = 480; c.height = 360; const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, clip.x, clip.y, clip.w, clip.h, 0, 0, 480, 360); return c }
    const a = draw(await load(data))
    let diff = null
    if (other) {
      const pa = a.getContext('2d').getImageData(0, 0, 480, 360).data, pb = draw(await load(other)).getContext('2d').getImageData(0, 0, 480, 360).data
      let changed = 0, most = 0, gain = 0
      for (let i = 0; i < pa.length; i += 4) {
        const d = Math.max(Math.abs(pa[i] - pb[i]), Math.abs(pa[i + 1] - pb[i + 1]), Math.abs(pa[i + 2] - pb[i + 2]))
        if (d > 2) changed++
        most = Math.max(most, d); gain += (pa[i] + pa[i + 1] + pa[i + 2]) - (pb[i] + pb[i + 1] + pb[i + 2])
      }
      diff = { changedShare: +(changed / (pa.length / 4)).toFixed(4), most, meanGain: +(gain / (pa.length / 4) / 3).toFixed(2) }
    }
    return { png: a.toDataURL().split(',')[1], diff }
  }, { data: (await readFile(file)).toString('base64'), clip, other: against ? (await readFile(against)).toString('base64') : null })
}

async function sheet(tool, tiles, cols, path) {
  const png = await tool.evaluate(async ({ tiles, cols }) => {
    const tw = 320, th = 240
    const c = document.createElement('canvas'); c.width = cols * tw; c.height = Math.ceil(tiles.length / cols) * th
    const ctx = c.getContext('2d'); ctx.fillStyle = '#10151c'; ctx.fillRect(0, 0, c.width, c.height)
    for (let i = 0; i < tiles.length; i++) {
      const im = new Image(); im.src = 'data:image/png;base64,' + tiles[i].data; await im.decode()
      const x = (i % cols) * tw, y = Math.floor(i / cols) * th
      ctx.drawImage(im, x, y, tw, th)
      ctx.font = '12px monospace'; ctx.fillStyle = 'rgba(0,0,0,.65)'; ctx.fillRect(x, y, ctx.measureText(tiles[i].label).width + 10, 17)
      ctx.fillStyle = 'white'; ctx.fillText(tiles[i].label, x + 5, y + 12)
    }
    return c.toDataURL().split(',')[1]
  }, { tiles, cols })
  await writeFile(path, Buffer.from(png, 'base64'))
}

const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = [], tiles = []
try {
  const tool = await browser.newPage()
  for (const backend of backends) for (const size of sizes) {
    const { width, height } = SIZES[size]
    const page = await browser.newPage({ ...(size === 'phone' ? PHONE : {}), viewport: { width, height }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=hovercraft&planet=archipelago&seed=1&gfx=4&freeze=1${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'hover-flame-shots')
    await endArrival(page)
    const start = await page.evaluate(() => {
      const s = window.mira
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0)
      return { backend: s.game.renderer.backend?.constructor?.name, glow: s.params.get('hover.rearGlow')?.value ?? null }
    })
    await page.evaluate(helpers)
    const on = glowArg === '' ? start.glow : Number(glowArg)
    const spot = await page.evaluate(() => window.findLand())
    console.log(`${backend} ${size} start ${JSON.stringify(start)} spot ${JSON.stringify(spot)}`)
    await page.evaluate(spot => window.park(spot), spot)
    // The craft is still arriving for some seconds after the first ticks, longer on WebGL 2.
    await ticks(page, 1200)
    for (const v of VIEWS) {
      await page.evaluate(({ v, spot }) => { window.mira.params.set('sun.timeOfDay', v.hour); window.forceThrottle = v.throttle; window.park(spot) }, { v, spot })
      await ticks(page, 180)
      const tail = await page.evaluate(v => { window.holdClock(); for (let i = 0; i < 3; i++) { window.view(v.eye, v.aim, v.fov); window.mira.game.frame() } return window.tail() }, v)
      // The crop: a 4:3 window on the tail, wide enough for the flame from this angle.
      const cx = (tail.nozzle[0] + tail.end[0]) / 2, cy = (tail.nozzle[1] + tail.end[1]) / 2
      const w = Math.min(width, Math.max(v.eye[2] > 6 ? 160 : 300, Math.abs(tail.end[0] - tail.nozzle[0]) * 1.5)), h = w * .75
      const clip = { x: Math.max(0, Math.min(width - w, cx - w / 2)), y: Math.max(0, Math.min(height - h, cy - h / 2)), w, h }
      const files = {}
      for (const [label, glow] of [['off', 0], ['on', on]]) {
        // No time passes between the two: the same instant, drawn with and without the glow.
        // A few frames each, so anything that accumulates over frames has settled.
        await page.evaluate(({ glow, v }) => { window.mira.params.set('hover.rearGlow', glow); for (let i = 0; i < 6; i++) { window.view(v.eye, v.aim, v.fov); window.mira.game.frame() } }, { glow, v })
        // A stopped loop presents late: draw the same instant again and let the compositor catch
        // up, or the screenshot holds the frame before this one.
        for (let i = 0; i < 2; i++) {
          await page.evaluate(() => window.shown())
          await page.evaluate(v => { window.view(v.eye, v.aim, v.fov); window.mira.game.frame() }, v)
          await page.waitForTimeout(120)
        }
        files[label] = `${out}/${backend}-${size}-${v.name}-${label}.png`
        await page.screenshot({ path: files[label] })
      }
      const off = await crop(tool, files.off, clip), lit = await crop(tool, files.on, clip, files.off)
      await writeFile(files.off.replace('.png', '-crop.png'), Buffer.from(off.png, 'base64'))
      await writeFile(files.on.replace('.png', '-crop.png'), Buffer.from(lit.png, 'base64'))
      tiles.push({ label: `${backend} ${size} ${v.name} glow 0`, data: off.png }, { label: `${backend} ${size} ${v.name} glow ${on}`, data: lit.png })
      report.push({ backend: start.backend, size, view: v.name, glow: on, diff: lit.diff })
      console.log(`${backend} ${size} ${v.name}: ${JSON.stringify(lit.diff)}`)
      await page.evaluate(() => { window.mira.camera.clearCinematicPose(); window.freeClock() })
    }
    if (errors.length) console.log(`${backend} ${size} errors:\n  ${[...new Set(errors)].slice(0, 12).join('\n  ')}`)
    report.push({ backend: start.backend, size, errors: [...new Set(errors)] })
    await page.close()
  }
  await sheet(tool, tiles, 4, `${out}/sheet.png`)
  await writeFile(`${out}/frames.json`, JSON.stringify(report, null, 1))
} finally { await browser.close() }
