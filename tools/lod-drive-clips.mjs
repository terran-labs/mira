/**
 * Issue 1015: a drive toward a Tropic grove, filmed the same way on any build, so a level of
 * detail change can be compared before and after (a capture for review, not a check). Films
 * whatever built checkout it is given, through the game's own filming handle (?capture=1,
 * src/core/Game.ts beginCapture), so the simulation, the clock and Math.random are the same on
 * every run. Needs `npx vite build` in that checkout first.
 *
 *   node tools/lod-drive-clips.mjs --dir <built checkout> --out <folder> --tag before
 *     [--sizes desktop,phone] [--levels 3] [--stills] [--heading 1.2] [--speed 9] [--seconds 12]
 *     [--params '{"lod.fadeSeconds":0}'] [--port 5915] [--minutes 40]
 *
 * Arriquis Tropic, seed 751482, from the owner's report of 24 December 2026: a Buggy near
 * (-344.4, -448.3), driving toward the grove. The heading is the open, drivable line with the
 * most plants ahead of it (printed, so a second run can be given the same one with --heading).
 * The Buggy is set down `back` metres short of the owner's spot and driven for `lead` seconds
 * first, so it is already holding its speed on frame 0.
 *
 * Writes <tag>-grove-<size>-L<level>.mp4 (or numbered .png stills once a second with --stills)
 * and a .json trace: per frame the vehicle's speed, vertical speed, throttle, wheels on the
 * ground and hub heights (metres: their change is the suspension's travel); every sixth frame
 * the flora's own counts; and the pipelines built while filming, which should be none.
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

const FPS = Number(opt('fps', 60)), SECONDS = Number(opt('seconds', 12))
const EPOCH = Date.UTC(2026, 11, 24, 12, 0, 0)
const SEED = opt('seed', '751482')
/** The owner's spot. */
const AT = JSON.parse(opt('at', '{"x":-344.4,"z":-448.3}'))
const SCENE = { speed: Number(opt('speed', 9)), lead: Number(opt('lead', 8)), back: Number(opt('back', 60)) }
// A phone-sized window is not a phone page: src/core/device.ts calls a page a phone by its user
// agent, so the phone takes carry one, and each take checks the profile the game chose.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { width: 1920, height: 1080, ratio: 1, touch: false },
  phone: { width: 390, height: 844, ratio: 2, touch: true },
}
const out = resolve(opt('out', '/tmp/mira-1015/clips')), dir = resolve(opt('dir', join(here, '..'))), tag = opt('tag', 'now')
const port = Number(opt('port', 5915)), still = has('stills')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('lod-drive-clips: deadline reached'); process.exit(2) }, Number(opt('minutes', 40)) * 60000).unref()

const server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
console.log(`server pid ${server.pid} on ${port}: ${dir}`)
process.once('exit', () => server.kill())
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => String(d).includes('listening') && ok())
  server.once('exit', (code) => fail(new Error(`the server exited with ${code}`)))
})

/** The first second: the filming rule wants a speed held within 3%, and nothing settling. */
function firstSecond(trace) {
  const rows = trace.slice(0, FPS), span = (list) => [Math.min(...list), Math.max(...list)], [slow, fast] = span(rows.map((r) => r.speed))
  const hubs = rows[0].wheels.map((_, k) => rows.map((r) => r.wheels[k]))
  return {
    speed: [slow, fast], speedChange: fast > 0.5 ? +((fast - slow) / fast).toFixed(4) : 0, vy: Math.max(...rows.map((r) => Math.abs(r.vy))), throttle: span(rows.map((r) => r.throttle)),
    grounded: span(rows.map((r) => r.grounded)), travel: hubs.map((h) => { const [a, b] = span(h); return +(b - a).toFixed(4) }),
  }
}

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

/**
 * In the page: the heading from AT with the most plants ahead on open ground. A plant counts
 * between 40 and 260 m away and within 14 degrees of the line; the ground must be dry and
 * gentle for `ahead` metres forward and `back` metres behind.
 */
function aim({ at, back, ahead }) {
  const s = window.mira, t = s.terrain, sites = [...s.terrain.tropicFlora.getLayout().canopy, ...s.terrain.tropicFlora.getLayout().lagoon]
  const open = (fx, fz, far) => {
    let last = t.heightAt(at.x, at.z)
    for (let d = 4; d <= far; d += 4) {
      const x = at.x + fx * d, z = at.z + fz * d, h = t.heightAt(x, z), liquid = t.liquidHeightAt?.(x, z)
      if ((Number.isFinite(liquid) && liquid > h - 0.3) || Math.abs(h - last) / 4 > 0.35) return d - 4
      last = h
    }
    return far
  }
  const found = []
  for (let k = 0; k < 72; k++) {
    const heading = k * Math.PI / 36, fx = -Math.sin(heading), fz = -Math.cos(heading)
    let plants = 0, nearest = Infinity
    for (const site of sites) {
      const dx = site.x - at.x, dz = site.z - at.z, d = Math.hypot(dx, dz)
      if (d < 40 || d > 260) continue
      if ((dx * fx + dz * fz) / d > Math.cos(14 * Math.PI / 180)) { plants++; nearest = Math.min(nearest, d) }
    }
    // Nothing planted on the line itself: a trunk in the way stops the Buggy dead (the first take
    // of 24 December drove into a tree fern eighteen metres from where it was set down).
    let clear = Infinity
    for (const site of s.terrain.tropicFlora.getLayout().canopy) {
      const dx = site.x - at.x, dz = site.z - at.z, along = dx * fx + dz * fz
      if (along < -back - 6 || along > ahead + 6) continue
      // A fig's prop roots stand well out from its trunk.
      clear = Math.min(clear, Math.abs(dx * fz - dz * fx) - (site.kind === 'cathedral-fig' ? 4 : 1.2) * site.scale)
    }
    found.push({ heading: +heading.toFixed(4), plants, nearest: +nearest.toFixed(1), ahead: open(fx, fz, ahead), behind: open(-fx, -fz, back), clear: +Math.min(99, clear).toFixed(1) })
  }
  const fit = found.filter((f) => f.ahead >= ahead && f.behind >= back && f.clear >= 2).sort((a, b) => b.plants - a.plants)
  return { best: fit[0] ?? null, widest: found.filter((f) => f.ahead >= ahead && f.behind >= back).sort((a, b) => b.clear - a.clear).slice(0, 5), top: found.sort((a, b) => b.plants - a.plants).slice(0, 8), planted: sites.length }
}

/** In the page: the whole clip. Frames go to the sink as RGB; the trace comes back. */
async function film({ scene, start, fps, seconds, epoch, hour, sink, still }) {
  const s = window.mira, g = s.game, wall = window.__cinemaWall
  s.params.set('camera.mode', 0)
  await s.capture.begin({ epochMs: epoch, seed: 'mira-1015' })
  s.params.set('sun.timeOfDay', hour)
  window.__placeAtStart(s, start)
  s.camera.snapBehind()
  const ext = g.input.external, dt = 1000 / fps, trace = []
  // Hold the scene's speed with the throttle, and the line with the wheel, as a driver would:
  // left alone the Buggy drifts metres off a 60 m run-up on a cross slope, and into a trunk
  // (the third take of 24 December). It steers at a point 15 m further along the line.
  let sum = 0
  const fx = -Math.sin(start.heading), fz = -Math.cos(start.heading)
  const drive = () => {
    const pos = s.player.body.translation(), q = s.player.body.rotation()
    const along = (pos.x - start.x) * fx + (pos.z - start.z) * fz + 15
    const dx = start.x + fx * along - pos.x, dz = start.z + fz * along - pos.z
    const hx = -2 * (q.x * q.z + q.y * q.w), hz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    ext.x = Math.max(-1, Math.min(1, Math.atan2(hx * dz - hz * dx, hx * dx + hz * dz) / 0.35))
    const v = s.player.body.linvel(), short = scene.speed - Math.hypot(v.x, v.y, v.z), clamp = (n) => Math.max(0, Math.min(1, n))
    if (Math.abs(short) < 1.5) sum = clamp(sum + short * 0.4 / fps)
    ext.z = clamp(sum + short * 0.5)
  }
  const waitBuilt = async () => {
    const t = wall()
    while (((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false) && wall() - t < 10000) await new Promise((ok) => setTimeout(ok, 15))
  }
  for (let i = 0; i < scene.lead * fps; i++) { drive(); s.capture.step(dt); if (i % 6 === 0) await waitBuilt() }
  const socket = new WebSocket(sink); socket.binaryType = 'arraybuffer'
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('no sink')) })
  let ack = null; socket.onmessage = () => { const a = ack; ack = null; a?.() }
  const send = (data) => new Promise((ok) => { ack = ok; socket.send(data) })
  let sending = null, built = 0
  const before = window.__built?.length ?? 0
  try {
    for (let i = 0; i < seconds * fps; i++) {
      const shoot = !still || i % fps === 0
      drive()
      if (!s.capture.step(dt, { grab: shoot })) throw new Error(`frame ${i} was not drawn`)
      built += g.performance.pipelinesFresh ?? 0
      const v = s.player.body.linvel(), row = { i, speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), vy: +v.y.toFixed(3), throttle: +ext.z.toFixed(3),
        grounded: s.player.wheelsGrounded, wheels: s.player.getWaterWheels().map((w) => +w.y.toFixed(4)) }
      if (i % 6 === 0) {
        const p = s.player.body.translation(); row.at = [p.x, p.y, p.z].map((n) => +n.toFixed(2))
        row.flora = Object.fromEntries(Object.entries(s.terrain.tropicFlora.getStats()).filter(([, n]) => typeof n === 'number').map(([k, n]) => [k, +n.toFixed(2)]))
      }
      if (shoot) {
        const f = await s.capture.frame('rgb')
        if (sending) await sending
        sending = send(f.pixels); if (!window.__size) window.__size = [f.width, f.height]
      }
      trace.push(row)
    }
    await sending
  } finally {
    for (const k of Object.keys(ext)) delete ext[k]
    socket.close(); s.capture.end()
  }
  return { trace, built, names: window.__built?.slice(before) ?? null, builtBefore: before, backend: g.backend, level: g.quality.governor.level }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] })
let failed = 0
try {
  for (const sizeName of String(opt('sizes', 'desktop,phone')).split(',')) {
    const size = SIZES[sizeName]
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio, isMobile: size.touch, hasTouch: size.touch, ...(size.touch ? { userAgent: PHONE_AGENT } : {}) })
    await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now()
      // Every pipeline the page builds, by name, so one built in view can be told.
      const built = window.__built = [], D = window.GPUDevice?.prototype
      for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) if (D?.[name]) { const make = D[name]; D[name] = function (d) { built.push(d.label); return make.call(this, d) } }
    })
    for (const level of String(opt('levels', '3')).split(',').map(Number)) {
      const clip = `${tag}-grove-${sizeName}-L${level}`, t0 = Date.now()
      const w = size.width * size.ratio, h = size.height * size.ratio
      const page = await context.newPage(), errors = []
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' || /validation|device lost/i.test(m.text())) errors.push(m.text().slice(0, 300)) })
      const room = `lod1015-${Date.now().toString(36)}-${sizeName}`
      await page.goto(`http://127.0.0.1:${port}/?capture=1&autoplay=1&planet=archipelago&seed=${SEED}&vehicle=buggy&daydream=0&gfx=${level}&room=${room}`)
      try {
        await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 300000 })
        const held = await page.evaluate(pageHoldLook, { look: {
          'gfx.auto': false, 'gfx.quality': level, 'daydream.seconds': 0, 'bots.count': 0, 'weather.storminess': 0,
          'sun.dayLength': 0, 'sun.spatialScale': 0, 'sun.timeOfDay': Number(opt('hour', 14)), 'camera.autoFollow': false, 'camera.distance': 6, ...JSON.parse(opt('params', '{}')) } })
        await page.evaluate(`window.__placeAtStart = ${placeAtStart}`)
        console.log(`${clip}: room after ${held.waitedMs} ms, missing ${held.missing.join(',') || 'none'}, settled ${await page.evaluate(settle, { quiet: 15, max: 120000 })} ms`)
        // The flora holds the profile it was built for; a built page offers no other way to read it.
        const profile = await page.evaluate(() => (window.mira.terrain.tropicFlora.mobile ? 'mobile' : 'desktop'))
        if (profile !== (size.touch ? 'mobile' : 'desktop')) throw new Error(`the game runs its ${profile} profile on a ${sizeName} page`)
        // Stand at the owner's spot first, so the layout around it is the one in play.
        await page.evaluate(({ at }) => window.__placeAtStart(window.mira, at), { at: AT })
        await page.evaluate(settle, { quiet: 10, max: 60000 })
        const aimed = await page.evaluate(aim, { at: AT, back: SCENE.back + 8, ahead: SCENE.speed * SECONDS + 12 })
        console.log(`${clip}: aim ${JSON.stringify(aimed)}`)
        // Two metres clear of every trunk if a line offers it; otherwise the widest there is, and the take's own speed check decides.
        const line = aimed.best ?? aimed.widest[0]
        if (opt('heading') === undefined && !line) throw new Error('no open line toward the plants from here')
        const heading = opt('heading') !== undefined ? Number(opt('heading')) : line.heading
        const start = { x: AT.x + Math.sin(heading) * SCENE.back, z: AT.z + Math.cos(heading) * SCENE.back, heading }
        await page.evaluate((r) => window.mira.game.renderer.setPixelRatio(r), size.ratio)
        const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: w * h * 3 + 1024 })
        await new Promise((ok) => wss.once('listening', ok))
        const input = ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', String(FPS), '-i', '-']
        const ff = spawn(process.env.FFMPEG ?? 'ffmpeg', still ? [...input, '-fps_mode', 'passthrough', join(out, `${clip}-%02d.png`)]
          : [...input, '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, `${clip}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
        const ended = new Promise((ok) => ff.once('exit', ok))
        wss.on('connection', (ws) => ws.on('message', (data) => { const next = () => ws.send('ok'); ff.stdin.write(data) ? next() : ff.stdin.once('drain', next) }))
        try {
          const r = await page.evaluate(film, { scene: SCENE, start, fps: FPS, seconds: SECONDS, epoch: EPOCH, hour: Number(opt('hour', 14)), sink: `ws://127.0.0.1:${wss.address().port}`, still })
          ff.stdin.end(); const code = await ended
          const off = Math.max(...r.trace.filter((x) => x.at).map((x) => Math.abs((x.at[0] - start.x) * -Math.cos(heading) - (x.at[2] - start.z) * -Math.sin(heading))))
          const report = { clip, code, profile, offLine: +off.toFixed(2), backend: r.backend, level: r.level, heading, start, seconds: (Date.now() - t0) / 1000, builtInView: r.built, builtNames: r.names, builtBefore: r.builtBefore,
            at: r.trace[0].at, firstSecond: firstSecond(r.trace), floraFirst: r.trace[0].flora, floraLast: r.trace.filter((x) => x.flora).at(-1).flora, errors: errors.splice(0) }
          console.log(JSON.stringify(report))
          // The filming rule: already under way on frame 0, at the scene's speed, and not slowing.
          const [slow] = report.firstSecond.speed, last = r.trace.at(-1).speed
          if (slow < SCENE.speed * 0.9 || last < SCENE.speed * 0.7) { failed++; console.log(`${clip} REFUSED: ${slow} m/s in the first second and ${last} m/s at the end, the scene asks for ${SCENE.speed}`) }
          await writeFile(join(out, `${clip}.json`), JSON.stringify({ ...report, aimed, trace: r.trace }))
        } finally { ff.stdin.end(); wss.close() }
      } catch (e) { failed++; console.log(`${clip} FAILED ${e.message} ${errors.splice(0).join(' | ')}`) }
      await page.close()
    }
    await context.close()
  }
} finally { await browser.close(); server.kill() }
process.exitCode = failed ? 1 : 0
