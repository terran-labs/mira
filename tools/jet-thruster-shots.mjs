/**
 * Jet hover thruster captures (#367): the belly ports from the chase view, from the side and
 * from under at an angle, at idle hover, under a climb and during a catch, by day and by night;
 * the rear cones in forward flight; and the hovercraft's pad fields, which must not change. At
 * desktop and phone size, on WebGPU and WebGL 2, on the beta channel (where `jet.repulsors` is on).
 * A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/jet-thruster-shots.mjs shoot <snapshot> <out> [webgpu,webgl] [desktop,phone] [views]
 *   tools/heavy.sh node tools/jet-thruster-shots.mjs sheet <before out> <after out> <sheet.png>
 *
 * `shoot` serves <snapshot>/dist itself (tools/serve-stable.mjs, stopped when it ends) and writes
 * `<out>/<backend>-<size>-<view>.png` (the whole frame), `...-crop.png` (the thrusters, enlarged)
 * and `frames.json`: the console and page errors, and every node graph and pipeline built after
 * entry. `views` is a pattern that keeps only the views whose names match it. `sheet` lays two runs' crops side by side, before beside after, one sheet per backend
 * and size beside <sheet.png> and all of them in <sheet.png>.
 *
 * The game's loop is stopped and stepped on a virtual clock. The jet is held in the air and its
 * model is given the throttle, lift and repulsor load a view asks for, whatever the physics
 * says, so two builds are compared in the same state.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [mode, ...rest] = process.argv.slice(2)
const SIZES = { desktop: { width: 1440, height: 900, dpr: 1, gfx: 4 }, phone: { width: 390, height: 844, dpr: 2, gfx: 2 } }
/**
 * Each camera: the eye and the point it looks at, in the craft's own frame (metres; +X to its
 * right, +Z astern), and `span`, half the width in metres of the crop round that point.
 */
const CHASE = { eye: [0, 2.4, 9], aim: [0, -.6, 0], span: 3.4 }
const SIDE = { eye: [7.5, -.5, -.3], aim: [0, -1.1, -.3], span: 3 }
const UNDER = { eye: [3.4, -1.9, 2.6], aim: [0, -.5, -.2], span: 2.4 }
/** The jet's states: throttle, lift (0..1, steers the ports' push) and repulsor load, as Jet.ts gives them to its model. */
const IDLE = { throttle: 0, lift: 0, load: .35 }, CLIMB = { throttle: 1, lift: 1, load: 1.35 }, CATCH = { throttle: .2, lift: .2, load: 2.05 }
const JET_VIEWS = []
for (const [time, hour] of [['day', 13], ['night', 0]]) {
  for (const [state, s] of [['idle', IDLE], ['climb', CLIMB]]) for (const [cam, c] of [['chase', CHASE], ['side', SIDE], ['under', UNDER]]) {
    JET_VIEWS.push({ name: `jet-${cam}-${state}-${time}`, ...c, ...s, hover: true, hour, height: 5 })
  }
  JET_VIEWS.push({ name: `jet-under-catch-${time}`, ...UNDER, ...CATCH, hover: true, hour, height: 5 })
  JET_VIEWS.push({ name: `jet-chase-low-climb-${time}`, ...CHASE, ...CLIMB, hover: true, hour, height: .9 })
  JET_VIEWS.push({ name: `jet-flight-${time}`, eye: [6, 1.6, 8], aim: [0, 0, 3], span: 5, throttle: 1, lift: 0, load: 0, hover: false, hour, height: 5 })
}
const HOVER_VIEWS = [['day', 13], ['night', 0]].map(([time, hour]) => ({ name: `hovercraft-pads-${time}`, eye: [3.4, .25, 2.6], aim: [0, -.15, 0], span: 2.2, hour }))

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
  /** Hold the player's craft at a point, and (a jet) give its model a state whatever the physics says. */
  window.pin = null; window.force = null
  window.forceJet = () => {
    const model = s.player.model, update = model.update.bind(model)
    model.update = (gear, throttle, controls, hover, dt, grounded, wash, load, tailFold) => {
      const f = window.force
      return f ? update(f.hover ? 1 : 0, f.throttle, controls, f.hover, dt, false, { pitch: 0, rollYaw: 0, lift: f.lift }, f.load, tailFold)
        : update(gear, throttle, controls, hover, dt, grounded, wash, load, tailFold)
    }
  }
  const hold = () => {
    const p = window.pin; if (!p) return
    s.player.teleport(new V(p.x, p.y, p.z), .6)
    s.player.body.setLinvel({ x: 0, y: 0, z: 0 }, true); s.player.body.setAngvel({ x: 0, y: 0, z: 0 }, true)
  }
  window.view = (eye, aim, fov = 55) => {
    const o = s.player.object; o.updateMatrixWorld(true)
    const e = o.localToWorld(new V(...eye)), a = o.localToWorld(new V(...aim))
    s.camera.setCinematicPose(e, a, fov)
    s.camera.cinematic.look.copy(a)
    g.camera.position.copy(e); g.camera.fov = fov; g.camera.updateProjectionMatrix()
  }
  /** The crop: where `aim` is on screen and how many CSS pixels a metre across the view is there. */
  window.frameOf = aim => {
    const o = s.player.object, c = g.camera; c.updateMatrixWorld(true)
    const a = o.localToWorld(new V(...aim)), right = new V(1, 0, 0).applyQuaternion(c.quaternion)
    const to = p => { const q = p.clone().project(c); return [(q.x + 1) / 2 * innerWidth, (1 - q.y) / 2 * innerHeight] }
    const at = to(a), beside = to(a.clone().add(right))
    return { at, perMetre: Math.hypot(beside[0] - at[0], beside[1] - at[1]) }
  }
  /** Stop the game's loop and step it by hand on a virtual clock (see the file's header). */
  const real = performance.now.bind(performance)
  let virtual = 0
  window.holdClock = () => { g.renderer.setAnimationLoop(null); virtual = real(); performance.now = () => virtual }
  window.stepFrames = (n, v) => { for (let i = 0; i < n; i++) { virtual += 1000 / 60; hold(); if (v) window.view(v.eye, v.aim); g.frame() } }
  /** Two compositor frames, so the frame just drawn is the one a screenshot sees. */
  window.shown = () => new Promise(done => requestAnimationFrame(() => requestAnimationFrame(() => done())))
  const canvas = document.querySelector('canvas')
  for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
}

/** Count every node graph and pipeline built from now on (as tools/gl-error-probe.mjs does). */
const watchBuilds = () => {
  const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
  const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
  window.__built = []; window.__phase = 'entry'
  const record = what => window.__built.push({ phase: window.__phase, what })
  b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
  b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

async function crop(tool, file, clip) {
  return tool.evaluate(async ({ data, clip }) => {
    const im = new Image(); im.src = 'data:image/png;base64,' + data; await im.decode()
    const c = document.createElement('canvas'); c.width = 480; c.height = 360
    const x = c.getContext('2d'); x.imageSmoothingQuality = 'high'; x.drawImage(im, clip.x, clip.y, clip.w, clip.h, 0, 0, 480, 360)
    return c.toDataURL().split(',')[1]
  }, { data: (await readFile(file)).toString('base64'), clip })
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
      ctx.font = '11px monospace'; ctx.fillStyle = 'rgba(0,0,0,.65)'; ctx.fillRect(x, y, ctx.measureText(tiles[i].label).width + 10, 16)
      ctx.fillStyle = 'white'; ctx.fillText(tiles[i].label, x + 5, y + 12)
    }
    return c.toDataURL().split(',')[1]
  }, { tiles, cols })
  await writeFile(path, Buffer.from(png, 'base64'))
}

// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('jet-thruster-shots: deadline reached, giving up'); process.exit(2) }, 28 * 60 * 1000).unref()
const browser = await chromium.launch({ channel: 'chrome', headless: !process.env.HEADED, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
let app
try {
  const tool = await browser.newPage()
  if (mode === 'sheet') {
    const [before, after, path] = rest
    const all = []
    for (const backend of ['webgpu', 'webgl']) for (const size of ['desktop', 'phone']) {
      const tiles = []
      for (const v of [...JET_VIEWS, ...HOVER_VIEWS]) for (const [label, dir] of [['before', before], ['after', after]]) {
        const data = await readFile(`${dir}/${backend}-${size}-${v.name}-crop.png`).then(b => b.toString('base64'), () => null)
        if (data) tiles.push({ label: `${label} ${backend} ${size} ${v.name}`, data })
      }
      if (!tiles.length) continue
      await sheet(tool, tiles, 4, path.replace(/\.png$/, `-${backend}-${size}.png`))
      all.push(...tiles)
      console.log(`sheet ${backend} ${size}: ${tiles.length} tiles`)
    }
    await sheet(tool, all, 8, path)
    console.log(`sheet: ${all.length} tiles in ${path}`)
  } else if (mode === 'shoot') {
    const [dir = '.', out = '/tmp/mira367/shots', backendsArg = 'webgpu,webgl', sizesArg = 'desktop,phone', only = ''] = rest
    const wanted = v => new RegExp(only).test(v.name)
    await mkdir(out, { recursive: true })
    app = await serveStable({ dir, port: 0 })
    const base = `http://beta.localhost:${app.server.address().port}/`
    const report = []
    for (const backend of backendsArg.split(',')) for (const size of sizesArg.split(',')) {
      const { width, height, dpr, gfx } = SIZES[size]
      const page = await browser.newPage({ ...(size === 'phone' ? PHONE : {}), viewport: { width, height }, deviceScaleFactor: dpr })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=jet&planet=archipelago&seed=1&gfx=${gfx}&freeze=1&daydream=0${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 10, null, { timeout: 180000 })
      await checkProfile(page, size === 'phone', 'jet-thruster-shots')
      await endArrival(page)
      await page.evaluate(watchBuilds)
      const start = await page.evaluate(() => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0)
        return { backend: s.game.renderer.backend.device ? 'webgpu' : 'webgl', repulsors: s.params.get('jet.repulsors')?.value ?? null }
      })
      if (start.backend !== backend) throw new Error(`Expected ${backend}, got ${start.backend}`)
      await page.evaluate(helpers)
      const spot = await page.evaluate(() => window.findLand())
      console.log(`${backend} ${size} start ${JSON.stringify(start)} spot ${JSON.stringify(spot)}`)
      // The craft is still arriving for some seconds after the first ticks, longer on WebGL 2.
      await ticks(page, 900)
      const shoot = async (v, pin) => {
        const frame = await page.evaluate(({ v, pin }) => {
          window.mira.params.set('sun.timeOfDay', v.hour)
          window.pin = pin; window.force = v.load === undefined ? null : v
          window.__phase = v.name
          // Long enough for the plume's ease, the exposure and the hour to settle.
          window.stepFrames(100, v)
          return window.frameOf(v.aim)
        }, { v, pin })
        // A stopped loop presents late: draw the same instant again and let the compositor catch
        // up, or the screenshot holds the frame before this one.
        for (let i = 0; i < 2; i++) {
          await page.evaluate(() => window.shown())
          await page.evaluate(v => window.stepFrames(1, v), v)
          await page.waitForTimeout(120)
        }
        const file = `${out}/${backend}-${size}-${v.name}.png`
        await page.screenshot({ path: file })
        // A 4:3 window round the aim, `span` metres to each side, in the screenshot's own pixels.
        const w = Math.min(width, 2 * v.span * frame.perMetre), h = Math.min(height, w * .75)
        const clip = { x: Math.max(0, Math.min(width - w, frame.at[0] - w / 2)) * dpr, y: Math.max(0, Math.min(height - h, frame.at[1] - h / 2)) * dpr, w: w * dpr, h: h * dpr }
        await writeFile(file.replace('.png', '-crop.png'), Buffer.from(await crop(tool, file, clip), 'base64'))
        console.log(`shot ${backend} ${size} ${v.name}`)
      }
      await page.evaluate(() => { window.forceJet(); window.holdClock() })
      for (const v of JET_VIEWS.filter(wanted)) await shoot(v, { x: spot.x, y: spot.y + v.height, z: spot.z })
      // The hovercraft rides on its own pads over the same spot; nothing is forced.
      await page.evaluate(() => { window.pin = null; window.force = null; window.__phase = 'switch to hovercraft'; window.mira.camera.clearCinematicPose(); window.mira.swapVehicle('hovercraft') })
      await page.evaluate(() => window.stepFrames(240))
      await page.evaluate(spot => { const s = window.mira, V = s.game.camera.position.constructor; s.player.teleport(new V(spot.x, spot.y, spot.z), .6); window.stepFrames(360) }, spot)
      for (const v of HOVER_VIEWS.filter(wanted)) await shoot(v, null)
      const built = await page.evaluate(() => window.__built)
      const unique = [...new Set(errors)]
      const thruster = built.filter(b => /thruster/.test(b.what))
      const inJet = built.filter(b => b.phase.startsWith('jet-'))
      console.log(`RESULT ${backend} ${size}: ${unique.length} errors, ${thruster.length} thruster builds after entry, ${inJet.length} builds during jet views, ${built.length} builds after entry in all`)
      if (unique.length) console.log(`  ${unique.slice(0, 12).join('\n  ')}`)
      if (built.length) console.log(`  ${[...new Set(built.map(b => `${b.phase}: ${b.what}`))].slice(0, 40).join('\n  ')}`)
      report.push({ backend, size, start, errors: unique, built })
      await page.close()
    }
    await writeFile(`${out}/frames.json`, JSON.stringify(report, null, 1))
  } else throw new Error('usage: jet-thruster-shots.mjs shoot <snapshot> <out> [backends] [sizes] | sheet <before> <after> <sheet.png>')
} finally {
  await browser.close()
  await new Promise(done => app ? app.server.close(done) : done())
}
