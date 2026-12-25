/**
 * Issue 825: clips of every gear effect, filmed the same way on any build, for a side by side review
 * (not a check). Films whatever built checkout it is given, through the game's own filming handle
 * (?capture=1, src/core/Game.ts beginCapture), so the simulation, the clock, Math.random and the sun
 * are the same on every run. Needs `npx vite build` in that checkout first.
 *
 *   node tools/gear-fx-clips.mjs --dir <built checkout> --out <folder> [--tag before] [--port 5825]
 *     [--part 1/3] [--skip-done] [--minutes 40]       films REVIEW, the set both builders share
 *     [--scenes tag,thunder,portal,wings,zorb] [--cams orbit,ride] [--times day,dusk,night]
 *     [--sizes desktop,phone] [--android] [--stills] [--probe]    any of the first four films that instead
 *   node tools/gear-fx-clips.mjs --dir <built checkout> --out <folder> --cockpits
 *   node tools/gear-fx-clips.mjs --dir <built checkout> --out <folder> --dash [--vehicles buggy,jet] [--fps 30] [--gear red]
 *
 * Alpine Sierra, seed 894493, revision 2. A Buggy crosses AT on frame 0 already holding its scene's
 * speed: it is set down `back` metres short of there and driven for `lead` seconds first. Each clip is
 * 8 s at 60 frames a second and starts from a fresh page, so nothing of one clip (Thunder's fireworks,
 * say) is left in the next. --cockpits takes stills from the driver's seat across one Plasma Tag shot,
 * for each vehicle in COCKPITS, at night, when a flash in the cabin is at its worst: the Buggy driving,
 * the others set down with no throttle at all (the Hovercraft still drifts a little on its cushion).
 * --dash films the view from the seat at speed with the trigger held, through the game's own firing:
 * the Buggy at 28 m/s, and the Jet in level flight at full throttle, about 110 m/s. A shot leaves on
 * a physics step and the camera is a drawn frame behind it, so this is where a shot can be taken for
 * somebody else's; its record counts the shots fired and those known to be from the seat.
 *
 * Issue 1075 adds the crossings (--scenes cross,crosswalk,crossangle): a linked pair is already standing
 * when the first frame is taken (cues before 0 run in the lead), and the Buggy drives through it at speed,
 * at walking pace and at a glancing angle. The way out faces on ahead, 18 m to the right. The trace then
 * also has the camera's place and the way it looks on every frame. --params '{"portal.crossingLook":1}'
 * chooses the camera's way through; a phone needs --phoneLevel 4 to draw a portal's far side.
 *
 * Writes <tag>-<scene>-<cam>-<time>-<size>.mp4, or numbered .png stills at the seconds listed in
 * SCENES, and a .json trace: per frame the vehicle's speed, vertical speed, throttle, wheels on
 * the ground and hub heights in the body's frame (metres: their change is the suspension's travel), and the
 * picture's brightness, 0 to 1: `mean` for all of it, `low` for the lower half, `glass` for the middle
 * of the view ahead (the windscreen in Ride) and `green`, how far green stands above red and blue there.
 */
import { chromium } from 'playwright-core'
import { WebSocketServer } from 'ws'
import { spawn } from 'node:child_process'
import { createHash, randomBytes } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdir, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { pageHoldLook, placeAtStart } from './lib/cinema-look.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const args = process.argv.slice(2)
const opt = (name, fallback) => { const i = args.indexOf('--' + name); return i < 0 ? fallback : args[i + 1] }
const has = (name) => args.includes('--' + name)
const list = (name, fallback) => String(opt(name, fallback)).split(',')

const FPS = Number(opt('fps', 60)), SECONDS = 8
const EPOCH = Date.UTC(2026, 11, 23, 12, 0, 0)
/** Where the vehicle is on the first frame: the owner's meadow. */
const AT = JSON.parse(opt('at', '{"x":332.5,"z":-570.2,"heading":3.927}'))
/** What the owner compares: size, time, camera, scene. Day only where a bright sky changes how it reads. */
const REVIEW = [
  ...['orbit', 'ride'].flatMap((cam) => ['tag', 'thunder', 'portal', 'wings', 'zorb'].map((name) => ['desktop', 'dusk', cam, name])),
  ['desktop', 'night', 'ride', 'tag'], ['desktop', 'day', 'orbit', 'tag'], ['desktop', 'day', 'orbit', 'portal'],
  ['phone', 'dusk', 'orbit', 'tag'], ['phone', 'dusk', 'ride', 'tag'],
]
/** Every vehicle any player can take, for the cockpit stills (Rey is admin only, the Tank is not offered). */
const COCKPITS = String(opt('vehicles', 'buggy,jet,hovercraft,cyber,omega')).split(',')
/** Orbit stands off the Buggy's right shoulder, so a shot is seen from the side as it leaves. Radians. */
const ORBIT = { yaw: Number(opt('yaw', 0.62)), pitch: Number(opt('pitch', -0.14)) }
const HOURS = { day: Number(opt('day', 10.5)), dusk: Number(opt('dusk', 17.7)), night: Number(opt('night', 18.6)) }
// With --android a phone take is drawn as an Android phone is: the game picks its phone quality
// profile from the user agent, and without it a phone-sized take gets the desktop one.
const ANDROID_UA = 'Mozilla/5.0 (Linux; Android 14; Pixel 6a) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { width: 1920, height: 1080, ratio: 1, level: Number(opt('level', 4)), touch: false },
  phone: { width: 390, height: 844, ratio: 2, level: Number(opt('phoneLevel', 2)), touch: true },
}
/**
 * Seconds from the first frame. `ahead` and `side` are metres along and across the Buggy's heading.
 * `speed` (m/s) is held by the throttle, as a driver would; `back` and `aside` (m) are how far short of
 * and beside the frame 0 spot it is set down, measured so that it crosses that spot on frame 0.
 */
const SCENES = {
  tag: { gear: 'beam', speed: 9, lead: 8, back: 71, aside: -0.3, stills: [0.82, 0.9, 1.1, 1.36, 3.0, 3.12, 5.3], cues: [
    { at: 0.8, shot: { ahead: 60 } }, { at: 1.05, shot: { ahead: 60, side: 3 } }, { at: 1.3, shot: { ahead: 60, side: -3 } },
    { at: 2.9, shot: { ahead: 16 } }, { at: 3.15, shot: { ahead: 16, side: 3 } },
    { at: 5.2, shot: { ahead: 200, up: 12 } }, { at: 5.45, shot: { ahead: 200, up: 12 } }, { at: 5.7, shot: { ahead: 200, up: 12 } }] },
  thunder: { gear: 'red', speed: 6.5, lead: 8, back: 53.9, aside: 0.1, stills: [1.4, 2.4, 3.03, 3.1, 3.25, 3.5, 4.0, 6.6], cues: [
    { at: 0.6, hold: true }, { at: 3.0, hold: false }, { at: 4.6, hold: true }, { at: 6.5, hold: false }] },
  portal: { gear: 'portal', speed: 10, lead: 8, back: 77, aside: -0.4, stills: [1.05, 1.3, 2.0, 2.4, 3.2, 4.5, 6.0], cues: [
    { at: 0.8, portal: { slot: 0, ahead: 48 } }, { at: 1.8, portal: { slot: 1, ahead: 48, side: 14 } }] },
  // A pair already open (issue 1075). `face` turns an opening from facing the driver, radians: half a turn faces on ahead.
  cross: { gear: 'portal', speed: 10, lead: 8, back: 77, aside: -0.4, stills: [0.5, 1.5, 2.3, 2.7, 2.9, 3.0, 3.1, 3.3, 4.0, 5.5], cues: [
    { at: -3, portal: { slot: 0, ahead: 60 } }, { at: -1.8, portal: { slot: 1, ahead: 48, side: 18, face: Math.PI } }] },
  // Uphill, the other way along the same ground: downhill the Buggy rolls faster than a walk with no throttle at all.
  crosswalk: { at: { ...AT, heading: AT.heading - Math.PI }, gear: 'portal', speed: 1.5, lead: 8, back: 12, aside: 0, stills: [0.5, 2.5, 3.2, 3.5, 3.8, 4.5, 6.0], cues: [
    { at: -3, portal: { slot: 0, ahead: 9.8 } }, { at: -1.8, portal: { slot: 1, ahead: 8, side: 18, face: Math.PI } }] },
  crossangle: { gear: 'portal', speed: 10, lead: 8, back: 77, aside: -0.4, stills: [0.5, 1.5, 2.3, 2.7, 2.9, 3.0, 3.1, 3.3, 4.0, 5.5], cues: [
    { at: -3, portal: { slot: 0, ahead: 60, face: 0.9 } }, { at: -1.8, portal: { slot: 1, ahead: 48, side: 18, face: Math.PI - 0.6 } }] },
  // At this speed the meadow runs out under a ramp, so Wings has the nearest open run found.
  wings: { at: { x: -491, z: -371.5, heading: 0 }, gear: 'beam', speed: 28, lead: 6, back: 116.5, aside: 0, stills: [1.3, 2.0, 3.5, 5.0, 6.7], cues: [{ at: 1, wings: true }, { at: 6.4, wings: false }] },
  cockpit: { gear: 'beam', throttle: 0.35, lead: 4, stills: [0.7, 0.8, 0.817, 0.834, 0.85, 0.867, 0.884, 0.95], cues: [{ at: 0.8, shot: { ahead: 60 } }] },
  // Thunder into the ground close by, for the light it throws there.
  glow: { gear: 'red', speed: 6.5, lead: 8, back: 53.9, aside: 0.1, stills: [0.9, 0.95, 1, 1.05, 1.1, 1.2, 1.3, 1.5], cues: [{ at: 0.8, shot: { ahead: 13, side: 5 }, red: true }] },
  zorb: { gear: 'beam', speed: 11, lead: 8, back: 83.1, aside: -0.1, stills: [1.2, 1.6, 2.5, 4.0, 6.3], cues: [{ at: 1, zorb: true }, { at: 6, zorb: false }] },
}

/** Thunder (--gear red) charges while the trigger is held and leaves as it is let go. */
const DASH_GEAR = opt('gear', 'beam')
const TRIGGER = DASH_GEAR === 'red' ? [{ at: 0.3, fire: true }, { at: 2, fire: false }] : [{ at: 0.5, fire: true }, { at: 3.5, fire: false }]
/** --dash, by vehicle. `air` is metres off the ground and `launch` the speed it is set flying at. */
const DASH = {
  buggy: { ...SCENES.wings, gear: DASH_GEAR, seconds: 4, cues: TRIGGER },
  jet: { gear: DASH_GEAR, throttle: 1, air: 300, launch: 105, lead: 4, seconds: 4, stills: [], cues: TRIGGER },
}

const out = resolve(opt('out', '/tmp/mira825/clips')), dir = resolve(opt('dir', join(here, '..'))), tag = opt('tag', 'now')
const port = Number(opt('port', 5825))
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('gear-fx-clips: deadline reached'); process.exit(2) }, Number(opt('minutes', 40)) * 60000).unref()

// The portal gun is not open to every player yet. This run's own room and its portal pages share a key
// made here, held in memory and never written or shown; it opens nothing anywhere else.
const runKey = randomBytes(32).toString('base64url')
const server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)],
  { stdio: ['ignore', 'pipe', 'inherit'], env: { ...process.env, CREATOR_KEY_SHA256: createHash('sha256').update(runKey).digest('hex') } })
console.log(`server pid ${server.pid} on ${port}: ${dir}`)
process.once('exit', () => server.kill())
await new Promise((ok, fail) => {
  server.stdout.on('data', (d) => String(d).includes('listening') && ok())
  server.once('exit', (code) => fail(new Error(`the server exited with ${code}`)))
})

/** Where a scene's vehicle is set down, `back` short of its frame 0 spot along its heading and `aside` to the right. */
function startOf(scene) {
  const at = scene.at ?? AT, back = scene.back ?? 0, aside = scene.aside ?? 0, fx = -Math.sin(at.heading), fz = -Math.cos(at.heading)
  return { x: at.x - fx * back - fz * aside, z: at.z - fz * back + fx * aside, heading: at.heading }
}

/** The first second: the filming rule wants a speed held within 3%, and nothing settling. */
function firstSecond(trace) {
  const rows = trace.slice(0, FPS), span = (list) => [Math.min(...list), Math.max(...list)], [slow, fast] = span(rows.map((r) => r.speed))
  const hubs = rows[0].wheels.map((_, k) => rows.map((r) => r.wheels[k]))
  // A craft without wheels says so: an empty list or a nought would read as no travel measured.
  const none = hubs.length ? null : 'no wheels'
  return {
    speed: [slow, fast], speedChange: fast > 0.5 ? +((fast - slow) / fast).toFixed(4) : 0, vy: Math.max(...rows.map((r) => Math.abs(r.vy))), throttle: span(rows.map((r) => r.throttle)),
    grounded: span(rows.map((r) => r.grounded)), travel: none ?? hubs.map((h) => { const [a, b] = span(h); return +(b - a).toFixed(4) }),
    travelInAFrame: none ?? +Math.max(0, ...hubs.flatMap((h) => h.slice(1).map((y, i) => Math.abs(y - h[i])))).toFixed(4),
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

/** In the page: the whole clip. Frames go to the sink as RGB; the trace comes back. */
async function film({ scene, cam, orbit, start, fps, seconds, epoch, hour, sink, still }) {
  const s = window.mira, net = window.miraNet, g = s.game, wall = window.__cinemaWall
  const V = g.camera.position.constructor
  g.captureHidesMarkers = false
  s.params.set('camera.mode', cam === 'ride' ? 1 : 0)
  s.params.set('gear.portalGun', scene.gear === 'portal')
  net.gear.select(scene.gear)
  await s.capture.begin({ epochMs: epoch, seed: 'mira-825' })
  s.params.set('sun.timeOfDay', hour)
  window.__placeAtStart(s, start)
  if (scene.air) {
    g.input.state.special = true
    s.player.body.setLinvel({ x: -Math.sin(start.heading) * scene.launch, y: 0, z: -Math.cos(start.heading) * scene.launch }, true)
  }
  s.camera.snapBehind()
  const ext = g.input.external, dt = 1000 / fps, trace = []
  ext.z = scene.throttle ?? 0
  // Hold the scene's speed with the throttle alone. The sum (what the slope and drag need) only
  // gathers near that speed, so the run up to it does not overshoot.
  let sum = 0
  const drive = () => {
    // Level flight: the nose is eased against whatever climb or sink there is.
    if (scene.air) ext.y = Math.max(-0.3, Math.min(0.3, s.player.body.linvel().y * 0.03))
    if (!scene.speed) return
    const v = s.player.body.linvel(), short = scene.speed - Math.hypot(v.x, v.y, v.z), clamp = (n) => Math.max(0, Math.min(1, n))
    if (Math.abs(short) < 1.5) sum = clamp(sum + short * 0.4 / fps)
    ext.z = clamp(sum + short * 0.5)
  }
  const cues = scene.cues.slice(), clicks = new Set(scene.stills.map((t) => Math.round(t * fps)))
  const where = (d) => {
    const p = s.player.body.translation(), q = s.player.body.rotation()
    const f = new V(0, 0, -1).applyQuaternion(q); f.y = 0; f.normalize()
    const x = p.x + f.x * d.ahead - f.z * (d.side ?? 0), z = p.z + f.z * d.ahead + f.x * (d.side ?? 0)
    return { x, y: d.up === undefined ? s.terrain.heightAt(x, z) : p.y + d.up, z, f }
  }
  const run = (c) => {
    if (c.shot) net.fire(undefined, where(c.shot), c.red ? 'red' : undefined)
    if (c.fire !== undefined) ext.fire = c.fire
    if (c.hold !== undefined) ext.fire = c.hold
    if (c.wings !== undefined) g.input.state.special = c.wings
    if (c.zorb !== undefined) g.input.toggleZorb()
    if (c.portal) {
      const w = where(c.portal)
      // Faces turned back to the driver unless the cue turns one, 0.35 m clear of the ground's own lift.
      const a = c.portal.face ?? 0, ca = Math.cos(a), sa = Math.sin(a)
      const pose = { p: [w.x, w.y + window.__portalLift, w.z], n: [-w.f.x * ca + w.f.z * sa, 0, -w.f.x * sa - w.f.z * ca], up: [0, 1, 0] }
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
  for (let i = 0; i < scene.lead * fps; i++) {
    // A cue before 0 is part of the scene as it stands on the first frame.
    while (cues.length && cues[0].at < 0 && (scene.lead + cues[0].at) * fps <= i) run(cues.shift())
    hold(); drive(); s.capture.step(dt); if (i % 6 === 0) await waitBuilt() }
  const socket = new WebSocket(sink); socket.binaryType = 'arraybuffer'
  await new Promise((ok, fail) => { socket.onopen = ok; socket.onerror = () => fail(new Error('no sink')) })
  let ack = null; socket.onmessage = () => { const a = ack; ack = null; a?.() }
  const send = (data) => new Promise((ok) => { ack = ok; socket.send(data) })
  let sending = null, built = 0
  const before = window.__built?.length ?? 0
  const fired = new Map()
  try {
    for (let i = 0; i < seconds * fps; i++) {
      while (cues.length && cues[0].at * fps <= i) run(cues.shift())
      const shoot = !still || clicks.has(i)
      hold(); drive()
      if (!s.capture.step(dt, { grab: shoot })) throw new Error(`frame ${i} was not drawn`)
      built += g.performance.pipelinesFresh ?? 0
      for (const p of net.lasers.shots) if (p.shooter === net.id) fired.set(p.id, p.ride === true)
      const v = s.player.body.linvel(), row = { i, speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), vy: +v.y.toFixed(3), throttle: +ext.z.toFixed(3),
        grounded: s.player.wheelsGrounded, wheels: s.player.getWaterWheels().map((w) => +w.y.toFixed(4)) }
      if (i === 0) { const p = s.player.body.translation(); row.at = [p.x, p.y, p.z].map((n) => +n.toFixed(2)) }
      if (scene.gear === 'portal') {
        // Where the camera is and the way it looks, for reading a crossing frame by frame.
        const e = g.camera.matrixWorld.elements, p = s.player.body.translation()
        row.cam = [e[12], e[13], e[14]].map((n) => +n.toFixed(3)); row.look = [-e[8], -e[9], -e[10]].map((n) => +n.toFixed(4)); row.pos = [p.x, p.y, p.z].map((n) => +n.toFixed(3))
      }
      if (shoot) {
        const f = await s.capture.frame('rgb'), px = f.pixels, w = f.width, h = f.height
        let all = 0, low = 0, glass = 0, green = 0, n = 0, m = 0, k = 0
        for (let y = 2; y < h; y += 8) for (let x = 2; x < w; x += 8) {
          const o = (y * w + x) * 3, l = (px[o] * 0.2126 + px[o + 1] * 0.7152 + px[o + 2] * 0.0722) / 255
          all += l; n++; if (y > h / 2) { low += l; m++ }
          if (y > h * 0.05 && y < h * 0.52 && x > w * 0.4 && x < w * 0.6) { glass += l; green += (px[o + 1] - (px[o] + px[o + 2]) / 2) / 255; k++ }
        }
        row.mean = +(all / n).toFixed(4); row.low = +(low / m).toFixed(4); row.glass = +(glass / k).toFixed(4); row.green = +(green / k).toFixed(4)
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
  return { trace, built, names: window.__built?.slice(before) ?? null, builtBefore: before, kind: s.player.kind, fired: fired.size, fromSeat: [...fired.values()].filter(Boolean).length }
}

/** In the page: how smooth and open the ground is each way from AT, for choosing its heading. */
function probe(start) {
  const s = window.mira, t = s.terrain, H = (x, z) => t.heightAt(x, z), found = []
  for (let k = 0; k < 32; k++) {
    const a = k * Math.PI / 16, fx = -Math.sin(a), fz = -Math.cos(a)
    let rough = 0, last = H(start.x, start.z), slope = 0, open = 0
    for (let d = 5; d <= 400; d += 5) {
      const x = start.x + fx * d, z = start.z + fz * d, h = H(x, z), liquid = t.liquidHeightAt?.(x, z)
      if ((Number.isFinite(liquid) && liquid > h - 0.5) || Math.abs(h - last) / 5 > 0.4) break
      const g = (h - last) / 5; rough += Math.abs(g - slope) + Math.abs(H(x + fz * 8, z - fx * 8) - H(x - fz * 8, z + fx * 8)) / 160
      slope = g; last = h; open = d
    }
    found.push({ heading: +a.toFixed(3), open, rough: +(rough / Math.max(1, open / 100)).toFixed(3), rise: +(last - H(start.x, start.z)).toFixed(1) })
  }
  return { ground: H(start.x, start.z), revision: s.params.get('terrain.alpineRevision')?.value, headings: found.sort((a, b) => b.open - a.open || a.rough - b.rough).slice(0, 12) }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows'] })
let failed = 0
try {
  const cockpits = has('cockpits'), dash = has('dash')
  const review = !cockpits && !dash && !['scenes', 'cams', 'times', 'sizes', 'probe'].some(has)
  const [part, parts] = String(opt('part', '1/1')).split('/').map(Number)
  const mine = REVIEW.filter((_, i) => i % parts === part - 1)
  for (const sizeName of review ? [...new Set(mine.map((r) => r[0]))] : list('sizes', cockpits || dash ? 'desktop' : 'desktop,phone')) {
    const size = SIZES[sizeName]
    const context = await browser.newContext({ viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.ratio, isMobile: size.touch, hasTouch: size.touch, ...(size.touch && has('android') ? { userAgent: ANDROID_UA } : {}) })
    await context.addInitScript(() => { const now = performance.now.bind(performance); window.__cinemaWall = () => now()
      // Every pipeline the page builds, by name, so one built in view can be told.
      const built = window.__built = [], D = window.GPUDevice?.prototype
      for (const name of ['createRenderPipeline', 'createRenderPipelineAsync']) if (D?.[name]) { const make = D[name]; D[name] = function (d) { built.push(d.label); return make.call(this, d) } }
    })
    const takes = []
    if (review) takes.push(...mine.filter((r) => r[0] === sizeName).map(([, time, cam, name]) => ({ time, cam, name, vehicle: 'buggy' })))
    else if (cockpits) for (const time of list('times', 'night')) for (const vehicle of COCKPITS) takes.push({ time, cam: 'ride', name: 'cockpit', vehicle })
    else if (dash) for (const time of list('times', 'night')) for (const vehicle of list('vehicles', 'buggy,jet')) takes.push({ time, cam: 'ride', name: 'dash', vehicle })
    else for (const time of list('times', 'day,dusk')) for (const cam of list('cams', 'orbit,ride')) for (const name of list('scenes', 'tag,thunder,portal,wings,zorb')) takes.push({ time, cam, name, vehicle: 'buggy' })
    for (const { time, cam, name, vehicle } of takes) {
      const clip = `${tag}-${cockpits || dash ? `${name}-${vehicle}${dash && DASH_GEAR === 'red' ? '-thunder' : ''}` : name}-${cam}-${time}-${sizeName}${FPS === 60 ? '' : `-${FPS}fps`}`, t0 = Date.now(), still = cockpits || has('stills')
      const scene = dash ? DASH[vehicle] : cockpits && vehicle !== 'buggy' ? { ...SCENES[name], throttle: 0 } : SCENES[name]
      if (has('skip-done') && existsSync(join(out, `${clip}.json`))) continue
      const w = size.width * size.ratio, h = size.height * size.ratio
      // A fresh page each time: Thunder's fireworks would otherwise burst in the next clip's sky.
      const page = await context.newPage(), errors = []
      if (scene.gear === 'portal') await page.addInitScript((key) => { try { localStorage.setItem('mira.creatorKey', key) } catch { /* no storage: the take fails on its first portal */ } }, runKey)
      page.on('pageerror', (e) => errors.push(e.message))
      page.on('console', (m) => { if (m.type() === 'error' || /validation|device lost/i.test(m.text())) errors.push(m.text().slice(0, 300)) })
      const room = `gear-${Date.now().toString(36)}-${sizeName}`
      await page.goto(`http://127.0.0.1:${port}/?capture=1&autoplay=1&planet=alpine&seed=894493&vehicle=${vehicle}&daydream=0&gfx=${size.level}&room=${room}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet && window.mira.game.tick > 30, null, { timeout: 180000 })
      const held = await page.evaluate(pageHoldLook, { look: {
        'gfx.auto': false, 'gfx.quality': size.level, 'daydream.seconds': 0, 'bots.count': 0, 'weather.storminess': 0,
        'sun.dayLength': 0, 'sun.spatialScale': 0, 'sun.timeOfDay': HOURS[time], 'terrain.alpineRevision': 2, 'camera.autoFollow': false, 'camera.distance': 6, ...JSON.parse(opt('params', '{}')) } })
      await page.evaluate(`window.__placeAtStart = ${placeAtStart}; window.__portalLift = ${opt('portalLift', 2.6)}`)
      console.log(`${sizeName}: room after ${held.waitedMs} ms, missing ${held.missing.join(',') || 'none'}, settled ${await page.evaluate(settle, { quiet: 15, max: 120000 })} ms`)
      if (has('probe')) { console.log(JSON.stringify(await page.evaluate(probe, AT), null, 1)); await page.close(); break }
      await page.evaluate((r) => window.mira.game.renderer.setPixelRatio(r), size.ratio)
      const wss = new WebSocketServer({ host: '127.0.0.1', port: 0, maxPayload: w * h * 3 + 1024 })
      await new Promise((ok) => wss.once('listening', ok))
      const input = ['-y', '-loglevel', 'error', '-f', 'rawvideo', '-pix_fmt', 'rgb24', '-s', `${w}x${h}`, '-r', String(FPS), '-i', '-']
      const ff = spawn(process.env.FFMPEG ?? 'ffmpeg', still ? [...input, '-fps_mode', 'passthrough', join(out, `${clip}-%02d.png`)]
        : [...input, '-c:v', 'libx264', '-preset', 'fast', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, `${clip}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
      const ended = new Promise((ok) => ff.once('exit', ok))
      wss.on('connection', (ws) => ws.on('message', (data) => { const next = () => ws.send('ok'); ff.stdin.write(data) ? next() : ff.stdin.once('drain', next) }))
      try {
        const r = await page.evaluate(film, { scene, cam, orbit: ORBIT, start: { ...startOf(scene), ...(scene.air ? { clearance: scene.air } : {}) }, fps: FPS, seconds: scene.seconds ?? SECONDS, epoch: EPOCH, hour: HOURS[time], sink: `ws://127.0.0.1:${wss.address().port}`, still })
        ff.stdin.end(); const code = await ended
        // The largest jump of the view ahead over the six frames before it: in Ride, a flash in the glass.
        const lit = r.trace.filter((x) => x.glass !== undefined), jump = { by: 0, at: 0 }
        for (let i = 6; i < lit.length && !still; i++) {
          const by = lit[i].glass - lit.slice(i - 6, i).map((x) => x.glass).sort((a, b) => a - b)[3]
          if (by > jump.by) { jump.by = +by.toFixed(4); jump.at = lit[i].i }
        }
        // What the take was drawn as. A phone-sized take is a phone's only with a phone's user agent and
        // the phone quality profile resolved from it; otherwise it shows the layout and nothing more.
        const device = await page.evaluate(() => {
          // What the game itself resolved (QualityController), not what this tool asked for.
          const q = window.mira.game.quality.governor
          return { userAgent: navigator.userAgent, profile: q?.mobile === true ? 'mobile' : q?.mobile === false ? 'desktop' : 'unknown', level: q?.level, portalView: window.mira.params.get('portal.viewSize')?.value }
        })
        const layoutOnly = sizeName === 'phone' && !(/Android/.test(device.userAgent) && device.profile === 'mobile')
        const report = { clip, code, kind: r.kind, fired: r.fired, fromSeat: r.fromSeat, glassJump: jump, seconds: (Date.now() - t0) / 1000, builtInView: r.built, builtNames: r.names, builtBefore: r.builtBefore, at: r.trace[0].at, firstSecond: firstSecond(r.trace), device, ...(layoutOnly ? { layoutOnly } : {}), errors: errors.splice(0) }
        console.log(JSON.stringify(report))
        await writeFile(join(out, `${clip}.json`), JSON.stringify({ ...report, start: startOf(scene), vehicle, hour: HOURS[time], stills: scene.stills, trace: r.trace }))
      } catch (e) { failed++; ff.stdin.end(); console.log(`${clip} FAILED ${e.message} ${errors.splice(0).join(' | ')}`) }
      wss.close(); await page.close()
    }
    await context.close()
  }
} finally { await browser.close(); server.kill() }
process.exitCode = failed ? 1 : 0
