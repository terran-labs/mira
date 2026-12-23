/**
 * Issue 825: clips of every gear effect, filmed the same way on any build, for a side by side review
 * (not a check). Reads the game through the filming handle (?capture=1, src/core/Game.ts beginCapture),
 * so the simulation, the clock, Math.random and the sun are the same on every run.
 *
 *   node tools/gear-fx-clips.mjs --dir <checkout with dist/> --out <folder> [--port 5825] [--tag before]
 *     [--scenes tag,thunder,portal,wings,zorb] [--cams orbit,ride] [--times day,dusk]
 *     [--sizes desktop,phone] [--stills] [--probe]
 *
 * Alpine Sierra, seed 894493, revision 2; a Buggy already driving for LEAD seconds before frame 0.
 * Each clip is 8 s at 60 frames a second. Writes <tag>-<scene>-<cam>-<time>-<size>.mp4, the stills
 * named in SCENES, and a .json trace: per frame the Buggy's speed, vertical speed and throttle, and
 * the picture's mean and peak brightness (whole frame, and the lower half, which is the cabin in Ride).
 */
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pageHoldLook, placeAtStart } from './lib/cinema-look.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1] }
const has = (name) => args.includes('--' + name)
const list = (name, fallback) => String(opt(name, fallback)).split(',')

const FPS = 60, SECONDS = 8, LEAD = 4
const EPOCH = Date.UTC(2026, 11, 23, 12, 0, 0)
/** Where the Buggy is set down LEAD seconds before the first frame. */
const START = JSON.parse(opt('start', '{"x":-491,"z":-255,"heading":0}'))
/** Orbit stands off the Buggy's right shoulder, so a shot is seen from the side as it leaves. Radians. */
const ORBIT = { yaw: Number(opt('yaw', 0.62)), pitch: Number(opt('pitch', -0.14)) }
const HOURS = { day: Number(opt('day', 10.5)), dusk: Number(opt('dusk', 18.6)) }
const SIZES = {
  desktop: { width: 1920, height: 1080, ratio: 1, level: Number(opt('level', 4)), touch: false },
  phone: { width: 390, height: 844, ratio: 2, level: Number(opt('phoneLevel', 2)), touch: true },
}
/** Seconds from the first frame. `ahead` and `side` are metres along and across the Buggy's heading. */
const SCENES = {
  tag: { gear: 'beam', throttle: 0.45, stills: [0.82, 0.9, 1.1, 1.36, 3.0, 3.12, 5.3], cues: [
    { at: 0.8, shot: { ahead: 60 } }, { at: 1.05, shot: { ahead: 60, side: 3 } }, { at: 1.3, shot: { ahead: 60, side: -3 } },
    { at: 2.9, shot: { ahead: 16 } }, { at: 3.15, shot: { ahead: 16, side: 3 } },
    { at: 5.2, shot: { ahead: 200, up: 12 } }, { at: 5.45, shot: { ahead: 200, up: 12 } }, { at: 5.7, shot: { ahead: 200, up: 12 } }] },
  thunder: { gear: 'red', throttle: 0.35, stills: [1.4, 2.4, 3.03, 3.1, 3.25, 3.5, 4.0, 6.6], cues: [
    { at: 0.6, hold: true }, { at: 3.0, hold: false }, { at: 4.6, hold: true }, { at: 6.5, hold: false }] },
  portal: { gear: 'portal', throttle: 0.4, stills: [1.05, 1.3, 2.0, 2.4, 3.2, 4.5, 6.0], cues: [
    { at: 0.8, portal: { slot: 0, ahead: 48 } }, { at: 1.8, portal: { slot: 1, ahead: 48, side: 14 } }] },
  wings: { gear: 'beam', throttle: 1, stills: [1.3, 2.0, 3.5, 5.0, 6.7], cues: [{ at: 1, wings: true }, { at: 6.4, wings: false }] },
  zorb: { gear: 'beam', throttle: 0.5, stills: [1.2, 1.6, 2.5, 4.0, 6.3], cues: [{ at: 1, zorb: true }, { at: 6, zorb: false }] },
}

const out = resolve(opt('out', '/tmp/mira825/clips')), dir = resolve(opt('dir', join(here, '..'))), tag = opt('tag', 'now')
const port = Number(opt('port', 5825))
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('gear-fx-clips: deadline reached'); process.exit(2) }, Number(opt('minutes', 40)) * 60000).unref()

const server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
console.log(`server pid ${server.pid} on ${port}: ${dir}`)
process.once('exit', () => server.kill())
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => String(d).includes('listening') && ok())
  server.once('exit', (code) => fail(new Error(`the server exited with ${code}`)))
})

/** In the page: nothing still building, streaming or arriving, for `quiet` checks in a row. */
async function settle({ quiet, max }) {
  const s = window.mira, g = s.game, wall = window.__cinemaWall, start = wall()
  let calm = 0
  while (wall() - start < max) {
    await new Promise((ok) => setTimeout(ok, 100))
    const busy = (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading || s.terrain.ready === false ||
      (s.terrain.preparing?.size ?? 0) > 0 || s.player?.object?.userData?.materializing === true || document.querySelector('.quality-change-veil')
    calm = busy ? 0 : calm + 1
    if (calm >= quiet) return Math.round(wall() - start)
  }
  return -1
}

/** In the page: the whole clip. Frames go to the sink as RGB; the trace comes back. */
async function film({ scene, cam, orbit, start, fps, seconds, lead, epoch, hour, sink, still }) {
  const s = window.mira, net = window.miraNet, g = s.game, wall = window.__cinemaWall
  const V = g.camera.position.constructor
  g.captureHidesMarkers = false
  s.params.set('camera.mode', cam === 'ride' ? 1 : 0)
  net.gear.select(scene.gear)
  await s.capture.begin({ epochMs: epoch, seed: 'mira-825' })
  s.params.set('sun.timeOfDay', hour)
  window.__placeAtStart(s, start)
  s.camera.snapBehind()
  const ext = g.input.external, dt = 1000 / fps, trace = []
  ext.z = scene.throttle
  const cues = scene.cues.slice(), clicks = new Set(scene.stills.map((t) => Math.round(t * fps)))
  const where = (d) => {
    const p = s.player.body.translation(), q = s.player.body.rotation()
    const f = new V(0, 0, -1).applyQuaternion(q); f.y = 0; f.normalize()
    const x = p.x + f.x * d.ahead - f.z * (d.side ?? 0), z = p.z + f.z * d.ahead + f.x * (d.side ?? 0)
    return { x, y: d.up === undefined ? s.terrain.heightAt(x, z) : p.y + d.up, z, f }
  }
  const run = (c) => {
    if (c.shot) net.fire(undefined, where(c.shot))
    if (c.hold !== undefined) ext.fire = c.hold
    if (c.wings !== undefined) g.input.state.special = c.wings
    if (c.zorb !== undefined) g.input.toggleZorb()
    if (c.portal) {
      const w = where(c.portal)
      // Both faces turned back to the driver, 0.35 m clear of the ground's own lift.
      const pose = { p: [w.x, w.y + window.__portalLift, w.z], n: [-w.f.x, 0, -w.f.z], up: [0, 1, 0] }
      if (!net.portals.placeLocalPose(c.portal.slot, pose)) throw new Error('a portal was refused')
    }
  }
  const waitBuilt = async () => {
    const t = wall()
    while (((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false) && wall() - t < 10000) await new Promise((ok) => setTimeout(ok, 15))
  }
  // Orbit keeps its angle to the way the Buggy is going; the camera's own easing smooths the turn.
  const hold = () => {
    if (cam !== 'orbit') return
    const v = s.player.body.linvel()
    if (Math.hypot(v.x, v.z) < 1) return
    const turn = Math.atan2(-v.x, -v.z) + orbit.yaw - s.camera.yaw
    s.camera.yaw += Math.atan2(Math.sin(turn), Math.cos(turn)) * 0.05; s.camera.pitch = orbit.pitch
  }
  for (let i = 0; i < lead * fps; i++) {
    hold(); s.capture.step(dt); if (i % 6 === 0) await waitBuilt() }
  const socket = new WebSocket(sink); socket.binaryType = 'arraybuffer'
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('no sink')) })
  let ack = null; socket.onmessage = () => { const a = ack; ack = null; a?.() }
  const send = (data) => new Promise((ok) => { ack = ok; socket.send(data) })
  let sending = null, built = 0
  try {
    for (let i = 0; i < seconds * fps; i++) {
      while (cues.length && cues[0].at * fps <= i) run(cues.shift())
      const shoot = !still || clicks.has(i)
      hold()
      if (!s.capture.step(dt, { grab: shoot })) throw new Error(`frame ${i} was not drawn`)
      built += g.performance.pipelinesFresh ?? 0
      const v = s.player.body.linvel(), row = { i, speed: +Math.hypot(v.x, v.y, v.z).toFixed(2), vy: +v.y.toFixed(2), throttle: ext.z }
      if (shoot) {
        const f = await s.capture.frame('rgb'), px = f.pixels, w = f.width, h = f.height
        let all = 0, low = 0, white = 0, n = 0, m = 0
        for (let y = 2; y < h; y += 8) for (let x = 2; x < w; x += 8) {
          const o = (y * w + x) * 3, l = (px[o] * 0.2126 + px[o + 1] * 0.7152 + px[o + 2] * 0.0722) / 255
          all += l; n++; if (l > 0.92) white++; if (y > h / 2) { low += l; m++ }
        }
        row.mean = +(all / n).toFixed(4); row.low = +(low / m).toFixed(4); row.white = +(white / n).toFixed(4)
        if (sending) await sending
        sending = send(px); if (!window.__size) window.__size = [w, h]
      }
      trace.push(row)
    }
    await sending
  } finally {
    for (const k of Object.keys(ext)) delete ext[k]
    g.input.state.special = false; if (g.input.state.zorb) g.input.toggleZorb()
    net.portals.clearOwn(); socket.close(); s.capture.end()
  }
  return { trace, built }
}

/** In the page: the smoothest open run near the arrival pad, for choosing START. */
function probe() {
  const s = window.mira, t = s.terrain, p = s.player.body.translation(), found = []
  const H = (x, z) => t.heightAt(x, z)
  for (let gx = -900; gx <= 900; gx += 60) for (let gz = -900; gz <= 900; gz += 60) for (let k = 0; k < 16; k++) {
    const x0 = p.x + gx, z0 = p.z + gz, a = k * Math.PI / 8, fx = -Math.sin(a), fz = -Math.cos(a)
    let rough = 0, last = H(x0, z0), slope = 0, bad = false
    for (let d = 5; d <= 260; d += 5) {
      const x = x0 + fx * d, z = z0 + fz * d, h = H(x, z), liq = t.liquidHeightAt?.(x, z)
      if (Number.isFinite(liq) && liq > h - 0.5) { bad = true; break }
      const g = (h - last) / 5; rough += Math.abs(g - slope); slope = g; last = h
      rough += Math.abs(H(x + fz * 8, z - fx * 8) - H(x - fz * 8, z + fx * 8)) / 160
    }
    if (!bad) found.push({ x: Math.round(x0), z: Math.round(z0), heading: +a.toFixed(3), rough: +rough.toFixed(3), rise: +(last - H(x0, z0)).toFixed(1) })
  }
  return { spawn: [p.x, p.y, p.z], best: found.sort((a, b) => a.rough - b.rough).slice(0, 14), revision: s.params.get('terrain.alpineRevision')?.value, count: found.length }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] })
let failed = 0
try {
  for (const sizeName of list('sizes', 'desktop,phone')) {
    const size = SIZES[sizeName]
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio, isMobile: size.touch, hasTouch: size.touch })
    await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now() })
    for (const time of list('times', 'day,dusk')) for (const cam of list('cams', 'orbit,ride')) for (const name of list('scenes', Object.keys(SCENES).join(','))) {
      const clip = `${tag}-${name}-${cam}-${time}-${sizeName}`, t0 = Date.now(), scene = SCENES[name], still = has('stills')
      const w = size.width * size.ratio, h = size.height * size.ratio
      // A fresh page each time: Thunder's fireworks would otherwise burst in the next clip's sky.
      const page = await context.newPage(), errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' || /validation|device lost/i.test(m.text())) errors.push(m.text().slice(0, 300)) })
      const room = `gear-${Date.now().toString(36)}-${sizeName}`
      await page.goto(`http://127.0.0.1:${port}/?capture=1&autoplay=1&planet=alpine&seed=894493&vehicle=buggy&daydream=0&gfx=${size.level}&room=${room}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet && window.mira.game.tick > 30, null, { timeout: 180000 })
      const held = await page.evaluate(pageHoldLook, { look: {
        'gfx.auto': false, 'gfx.quality': size.level, 'daydream.seconds': 0, 'bots.count': 0, 'weather.storminess': 0,
        'sun.dayLength': 0, 'sun.spatialScale': 0, 'sun.timeOfDay': HOURS[time], 'terrain.alpineRevision': 2, 'camera.autoFollow': false, 'camera.distance': 8, ...JSON.parse(opt('params', '{}')) } })
      await page.evaluate(`window.__placeAtStart = ${placeAtStart}; window.__portalLift = ${opt('portalLift', 2.6)}`)
      console.log(`${sizeName}: room after ${held.waitedMs} ms, missing ${held.missing.join(',') || 'none'}, settled ${await page.evaluate(settle, { quiet: 15, max: 120000 })} ms`)
      if (has('probe')) { console.log(JSON.stringify(await page.evaluate(probe), null, 1)); continue }
      await page.evaluate((r) => window.mira.game.renderer.setPixelRatio(r), size.ratio)
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: w * h * 3 + 1024 })
      await new Promise((ok) => wss.once('listening', ok))
      const input = ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', String(FPS), '-i', '-']
      const ff = spawn(process.env.FFMPEG ?? 'ffmpeg', still ? [...input, '-fps_mode', 'passthrough', join(out, `${clip}-%02d.png`)]
        : [...input, '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, `${clip}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
      const ended = new Promise((ok) => ff.once('exit', ok))
      wss.on('connection', (ws) => ws.on('message', (data) => { const next = () => ws.send('ok'); ff.stdin.write(data) ? next() : ff.stdin.once('drain', next) }))
      try {
        const r = await page.evaluate(film, { scene, cam, orbit: ORBIT, start: START, fps: FPS, seconds: SECONDS, lead: LEAD, epoch: EPOCH, hour: HOURS[time], sink: `ws://127.0.0.1:${wss.address().port}`, still })
        ff.stdin.end(); const code = await ended
        const first = r.trace.slice(0, FPS), sp = first.map((x) => x.speed)
        // The largest jump of the lower half over the six frames before it: in Ride, the cabin lighting up.
        const lows = r.trace.filter((x) => x.low !== undefined), jump = { by: 0, at: 0 }
        for (let i = 6; i < lows.length && !still; i++) {
          const by = lows[i].low - lows.slice(i - 6, i).map((x) => x.low).sort((a, b) => a - b)[3]
          if (by > jump.by) { jump.by = +by.toFixed(4); jump.at = lows[i].i }
        }
        const report = { clip, code, lowerHalfJump: jump, seconds: (Date.now() - t0) / 1000, builtInView: r.built, firstSecond: { speed: [Math.min(...sp), Math.max(...sp)], vy: Math.max(...first.map((x) => Math.abs(x.vy))) }, errors: errors.splice(0) }
        console.log(JSON.stringify(report))
        await writeFile(join(out, `${clip}.json`), JSON.stringify({ ...report, start: START, hour: HOURS[time], stills: scene.stills, trace: r.trace }))
      } catch (e) { failed++; ff.stdin.end(); console.log(`${clip} FAILED ${e.message} ${errors.splice(0).join(' | ')}`) }
      wss.close(); await page.close()
    }
    await context.close()
  }
} finally { await browser.close(); server.kill() }
process.exitCode = failed ? 1 : 0
