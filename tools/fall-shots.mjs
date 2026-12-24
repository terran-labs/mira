/**
 * Frames of falling snow, rain, ash and diamond dust (#954), for review. A capture, not a check of the look.
 *
 *   node tools/fall-shots.mjs <url of a dev server of this checkout> <out> [takes] [--clip] [--webgl]
 *
 * `takes` is a comma list of the names in TAKES below (default all). It needs the dev server, not a built
 * page: it asks the game's own modules what they hold. Room sockets are refused, so nobody else is in view.
 *
 *   phone   Alpine at phone size, Cinematic, the pose tools/cloud-shots.mjs takes for the desktop
 *   drive   from the seat of a Buggy at speed on an Alpine road, Ultra
 *   rain    Archipelago          dust   Ice, toward the sun
 *   ash     Volcanic, down the wind from the crater and looking back at it, then up the wind, where none falls
 *
 * Each take is filmed once per preview from the same place at the same moment, through the game's own filming
 * handle (?capture=1, Game.beginCapture), so two frames differ in `weather.fall` alone and a slow machine changes
 * nothing. Everything has been running for seconds before the first recorded frame: parked vehicles have
 * settled, and the Buggy is holding its speed. `--clip` also writes the drive as mp4 (needs ffmpeg).
 *
 * Prints a PASS or FAIL line for each thing a frame must be to be worth looking at (a phone page on the phone
 * profile, the flakes drawn, no curtain where there may be none, the Buggy already under way) and writes them with
 * each frame's numbers to report.json. Exits 1 on any FAIL.
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { placeAtStart } from './lib/cinema-look.mjs'

const words = process.argv.slice(2).filter(a => !a.startsWith('--')), flags = process.argv.slice(2).filter(a => a.startsWith('--'))
const [base, out, list = 'all'] = words
if (!base || !out) { console.error('usage: fall-shots.mjs <dev server url> <out> [phone,drive,rain,ash,dust] [--clip] [--webgl]'); process.exit(2) }
const clip = flags.includes('--clip'), webgl = flags.includes('--webgl')
// The whole job is bounded: a hung page must not hold the machine.
setTimeout(() => { console.log('fall-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

// A phone-sized window is not a phone page: src/core/device.ts calls a page a phone by its user agent.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const PAGES = {
  desktop: { viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 },
  phone: { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT },
}
const PROFILE = { desktop: 'desktop', phone: 'mobile' }
const FPS = 60, EPOCH = Date.UTC(2026, 11, 24, 18, 0, 0)

/**
 * `hold` is weather.fallHold: below 0 the fall follows the weather. `pitch` and `yaw` (degrees from the sun's
 * bearing) aim from beside the first pad, as cloud-shots does. `falls` false: nothing may be drawn there.
 */
const TAKES = {
  phone: { size: 'phone', level: 4, planet: 'alpine', hour: 10.5, hold: 0.9, previews: [0, 1, 3], shots: [{ name: 'alpine', pitch: 2, yaw: 100 }] },
  drive: { size: 'desktop', level: 5, planet: 'alpine', hour: 10.5, hold: 0.9, previews: [0, 1, 2, 3], drive: { speed: 15, lead: 8, film: 3 } },
  rain: { size: 'desktop', level: 5, planet: 'archipelago', hour: 14.5, hold: 0.9, previews: [0, 2], shots: [{ name: 'archipelago', pitch: 2, yaw: 140 }] },
  ash: { size: 'desktop', level: 5, planet: 'volcanic', hour: 15, hold: -1, previews: [0, 2], shots: [{ name: 'volcanic-downwind', ash: 'down' }, { name: 'volcanic-upwind', ash: 'up', falls: false }] },
  dust: { size: 'desktop', level: 5, planet: 'ice', hour: 9, hold: 0.9, previews: [0, 2], shots: [{ name: 'ice', pitch: 4, yaw: 20 }] },
}
const names = list === 'all' ? Object.keys(TAKES) : list.split(',')
for (const n of names) if (!TAKES[n]) { console.error(`unknown take ${n}; known: ${Object.keys(TAKES).join(', ')}`); process.exit(2) }
await mkdir(out, { recursive: true })

const checks = [], frames = []
const check = (ok, what) => { checks.push({ ok: !!ok, what }); console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); return !!ok }

/** Everything the page does, on window.fallShots. Runs in the page by its source, so it is self-contained. */
async function helpers({ fps, epoch }) {
  const s = window.mira, g = s.game, V = g.camera.position.constructor
  const [{ fallNow }, wind, ashFall, { resolvedQualityProfile }, { recipeIdForLook }] = await Promise.all([
    import('/src/world/weather/fall/weatherHere.ts'), import('/src/world/weather/wind.ts'), import('/src/world/weather/fall/ashFall.ts'),
    import('/src/core/quality.ts'), import('/shared/recipes.ts'),
  ])
  const pause = ms => new Promise(ok => setTimeout(ok, ms))
  const busy = () => (g.performance.pipelinesFresh ?? 0) > 0 || g.quality.isLoading || s.terrain.ready === false || (s.terrain.preparing?.size ?? 0) > 0 ||
    s.player?.object?.userData?.materializing === true || !!document.querySelector('.quality-change-veil')
  const dry = (x, z) => { const l = s.terrain.liquidHeightAt?.(x, z); return !(Number.isFinite(l) && l > s.terrain.heightAt(x, z) - 0.2) }
  let road = null, sum = 0
  const say = () => {
    const seen = name => { const m = g.scene.getObjectByName(name); return m ? { drawn: m.visible, count: m.geometry.instanceCount } : null }
    const v = s.player.body.linvel(), c = g.camera.position
    return { preview: s.params.get('weather.fall').value, amount: +fallNow.amount.toFixed(3), flakes: seen('falling-flakes'), curtains: seen('falling-curtains'),
      level: g.quality.governor.level, backend: g.backend, speed: +Math.hypot(v.x, v.y, v.z).toFixed(2), vy: +v.y.toFixed(2), throttle: +(g.input.external.z ?? 0).toFixed(2),
      grounded: s.player.wheelsGrounded, camera: [c.x, c.y, c.z].map(n => +n.toFixed(1)) }
  }
  /** Keeps to the road and holds the speed, with the stick and throttle a player has. */
  const steer = () => {
    if (!road) return
    const p = s.player.body.translation(), q = s.player.body.rotation(), v = s.player.body.linvel(), pts = road.points
    while (road.at < pts.length - 1 && Math.hypot(pts[road.at].x - p.x, pts[road.at].z - p.z) < 14) road.at++
    const dx = pts[road.at].x - p.x, dz = pts[road.at].z - p.z, fx = -2 * (q.x * q.z + q.y * q.w), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
    const clamp = (n, lo, hi) => Math.max(lo, Math.min(hi, n)), ext = g.input.external
    ext.x = clamp(Math.atan2(fx * dz - fz * dx, fx * dx + fz * dz) / 0.5, -1, 1)
    const short = road.speed - Math.hypot(v.x, v.y, v.z)
    if (Math.abs(short) < 1.5) sum = clamp(sum + short * 0.4 / fps, 0, 1)
    ext.z = clamp(sum + short * 0.5, 0, 1)
  }
  window.fallShots = {
    say,
    world: () => ({ profile: resolvedQualityProfile(), recipe: recipeIdForLook(s.params.get('terrain.look').value), backend: g.backend }),
    /** Nothing still building, streaming or arriving, for a second and a half. False if that never came. */
    async settle(maxMs = 90000) {
      for (let calm = 0, waited = 0; waited < maxMs; waited += 100) { await pause(100); calm = busy() ? 0 : calm + 1; if (calm >= 15) return true }
      return false
    },
    /** Where the wind blows at the moment every take is filmed. */
    async windThen() {
      await g.beginCapture({ epochMs: epoch, seed: 'fall-954' })
      try { g.stepFrame(1000 / fps); return { heading: wind.prevailingWindHeading(), strength: wind.prevailingWindStrength() } } finally { g.endCapture() }
    },
    /** Eye and target of a still, from beside the first pad or from the ash's own plume. */
    aim(shot, blow) {
      const t = s.terrain, a = (shot.yaw ?? 0) * Math.PI / 180, p = (shot.pitch ?? 0) * Math.PI / 180
      if (!shot.ash) {
        let sky = null
        g.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
        const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1, sx = d.x / l, sz = d.z / l
        const bx = sx * Math.cos(a) - sz * Math.sin(a), bz = sx * Math.sin(a) + sz * Math.cos(a), pad = t.spawnPoint(0).position
        const x = pad.x - bz * 30, z = pad.z + bx * 30, y = t.heightAt(x, z) + 12
        return { eye: [x, y, z], look: [x + bx * Math.cos(p) * 12, y + Math.sin(p) * 12, z + bz * Math.cos(p) * 12], park: null }
      }
      const field = ashFall.ashField(t), crater = t.summit(), down = shot.ash === 'down'
      let best = null
      for (let far = 260; far <= 800; far += 30) for (let off = -0.6; off <= 0.6; off += 0.1) {
        const h = blow.heading + (down ? 0 : Math.PI) + off, x = crater.x + Math.cos(h) * far, z = crater.z + Math.sin(h) * far
        if (!dry(x, z)) continue
        const share = ashFall.ashShare(field, x, z, blow.heading, blow.strength, t.wrapSize)
        // Far enough back to see the mountain: thick ash down the wind, none at all up it.
        const good = down ? share - Math.abs(far - 420) / 1500 : -share * 10 - Math.abs(far - 600) / 1500
        if (!best || good > best.good) best = { good, x, z, share }
      }
      if (!best) throw new Error('no dry ground to stand on')
      const y = t.heightAt(best.x, best.z) + 8, dx = crater.x - best.x, dz = crater.z - best.z, l = Math.hypot(dx, dz), rise = Math.min(0.5, (crater.rimHeight - y) / l)
      // The vehicle waits behind the camera, so the ground round here is the ground in play.
      return { eye: [best.x, y, best.z], look: [best.x + dx / l * 12, y + rise * 12, best.z + dz / l * 12], park: { x: best.x - dx / l * 20, z: best.z - dz / l * 20 }, share: +best.share.toFixed(3) }
    },
    /** The straightest dry stretch of road, a high one before a low one: more snow falls above the snow line. */
    stretch({ speed, lead, film }) {
      const t = s.terrain, need = speed * (lead + film) + 50, found = []
      for (const path of t.roadPaths?.() ?? []) for (let i = 0; i < path.points.length - 3; i += 3) {
        const pts = [path.points[i]]
        let long = 0, turn = 0, high = 0, ok = true, was = null
        for (let k = i + 1; k < path.points.length && long < need && ok; k++) {
          const a = path.points[k - 1], b = path.points[k], dx = b.x - a.x, dz = b.z - a.z, d = Math.hypot(dx, dz)
          if (d < 0.01) continue
          const h = Math.atan2(dx, dz)
          if (was !== null) turn += Math.abs(Math.atan2(Math.sin(h - was), Math.cos(h - was)))
          was = h; long += d; high += b.y * d; pts.push(b)
          ok = d < 40 && dry(b.x, b.z) && Math.abs(b.y - a.y) / d < 0.2
        }
        if (ok && long >= need) found.push({ pts, turn, high: high / long, kind: path.kind })
      }
      if (!found.length) throw new Error('no dry stretch of road long enough')
      const straight = Math.min(...found.map(f => f.turn)), best = found.filter(f => f.turn < straight + 0.35).sort((a, b) => b.high - a.high)[0]
      const [a, b] = [best.pts[0], best.pts[Math.min(3, best.pts.length - 1)]]
      return { points: best.pts.map(p => ({ x: p.x, z: p.z })), start: { x: a.x, z: a.z, heading: Math.atan2(a.x - b.x, a.z - b.z) }, turn: +best.turn.toFixed(2), high: +best.high.toFixed(0), kind: best.kind, speed }
    },
    place(at) { g.input.external.brakes = true; window.placeAtStart(s, at) },
    pose({ eye, look }) { s.camera.setCinematicPose(new V(...eye), new V(...look), 60) },
    ride(on) { s.params.set('camera.mode', on ? 1 : 0) },
    async begin(along) {
      await g.beginCapture({ epochMs: epoch, seed: 'fall-954' })
      sum = 0; road = along ? { ...along, at: 1 } : null
      g.input.external.brakes = !along
      if (along) { window.placeAtStart(s, along.start); s.camera.snapBehind() }
    },
    /** Moves the world on by `count` frames, waiting out anything that builds. Returns what each frame held if asked. */
    async run(count, note) {
      const rows = []
      for (let i = 0; i < count; i++) {
        steer()
        g.stepFrame(1000 / fps)
        if (note) rows.push(say())
        if (i % 6 === 5) for (let waited = 0; waited < 10000; waited += 15) { await pause(15); if (!((g.performance.pipelinesFresh ?? 0) > 0) && s.terrain.ready !== false && !((s.terrain.preparing?.size ?? 0) > 0)) break }
      }
      return rows
    },
    /** One more frame, as PNG. */
    async shot() {
      steer()
      if (!g.stepFrame(1000 / fps, { grab: true })) throw new Error('the frame was not drawn')
      const f = await g.captureFrame('rgba'), data = new Uint8ClampedArray(f.pixels)
      for (let i = 3; i < data.length; i += 4) data[i] = 255
      const canvas = new OffscreenCanvas(f.width, f.height)
      canvas.getContext('2d').putImageData(new ImageData(data, f.width, f.height), 0, 0)
      const blob = await canvas.convertToBlob({ type: 'image/png' })
      const url = await new Promise((ok, fail) => { const r = new FileReader(); r.onload = () => ok(r.result); r.onerror = () => fail(r.error); r.readAsDataURL(blob) })
      return { png: url.slice(url.indexOf(',') + 1), row: { width: f.width, height: f.height, ...say() } }
    },
    /** The vehicle stands on its brakes until the next take. */
    end() { road = null; for (const k of Object.keys(g.input.external)) delete g.input.external[k]; g.input.external.brakes = true; g.endCapture() },
  }
}

const call = (page, name, ...args) => page.evaluate(([name, args]) => window.fallShots[name](...args), [name, args])

async function save(page, file, facts) {
  const { png, row } = await call(page, 'shot')
  await writeFile(join(out, file), Buffer.from(png, 'base64'))
  frames.push({ file, ...facts, ...row })
  console.log(`FRAME ${file} ${JSON.stringify(row)}`)
  return row
}

/** What has to be true of a frame before anybody judges it. */
function judge(tag, row, { preview, size, falls }) {
  if (preview === 0) { check(!row.flakes && !row.curtains, `${tag}: nothing of the fall exists when it is off`); return }
  check(falls ? row.flakes?.drawn && row.amount > 0.05 : !row.flakes?.drawn, `${tag}: flakes ${falls ? 'drawn' : 'absent'} (amount ${row.amount})`)
  const may = preview >= 2 && size === 'desktop' && row.backend === 'webgpu'
  if (!may) check(!row.curtains, `${tag}: no curtains here`)
}

/** Opens the world, holds its settings still and returns a page ready to film. */
async function open(browser, take, errors) {
  const context = await browser.newContext(PAGES[take.size])
  await context.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(e.message))
  page.on('console', m => {
    // There may be no room server beside the dev server; what the page asks of one is noise here.
    if (m.type() !== 'error' || /WebSocket/.test(m.text()) || /\/(ws|presence|public-worlds|public-rooms|e)(\?|$)/.test(m.location().url ?? '')) return
    errors.push(m.text().slice(0, 300))
  })
  const url = new URL(base)
  const query = { capture: 1, autoplay: 1, planet: take.planet, seed: 4, vehicle: 'buggy', daydream: 0, gfx: take.level, room: `fall-${Date.now().toString(36)}`, ...webgl ? { webgl: 1 } : {} }
  for (const [k, v] of Object.entries(query)) url.searchParams.set(k, String(v))
  await page.goto(url.href)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 300000 })
  await page.evaluate(`window.placeAtStart = ${placeAtStart}`)
  await page.evaluate(helpers, { fps: FPS, epoch: EPOCH })
  await page.evaluate(({ level, hour, hold }) => {
    const { game, params } = window.mira
    game.quality.setAuto(false); game.quality.setLevel(level)
    const held = { 'sun.dayLength': 0, 'sun.spatialScale': 0, 'sun.timeOfDay': hour, 'bots.keepCount': true, 'bots.count': 0, 'daydream.seconds': 0, 'weather.fallHold': hold }
    for (const [id, value] of Object.entries(held)) params.set(id, value)
  }, take)
  await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), take.level, { timeout: 120000 })
  return { context, page }
}

/** Another preview, built behind the settings veil and then left until nothing is building. */
async function preview(page, value) {
  await page.evaluate(v => { window.mira.params.set('weather.fall', v) }, value)
  await page.waitForTimeout(400)
  if (!await call(page, 'settle')) throw new Error(`preview ${value} never settled`)
}

async function filmStills(page, name, take) {
  const blow = take.shots.some(s => s.ash) ? await call(page, 'windThen') : null
  for (const shot of take.shots) {
    const at = await page.evaluate(({ shot, blow }) => window.fallShots.aim(shot, blow), { shot, blow })
    console.log(`AIM ${shot.name} ${JSON.stringify({ ...at, wind: blow })}`)
    if (at.park) await call(page, 'place', at.park)
    await call(page, 'pose', at)
    for (const value of take.previews) {
      await preview(page, value)
      await call(page, 'begin', null)
      try {
        // The camera, the exposure and the parked vehicle come to rest, and the fall has long been falling.
        await call(page, 'run', 4 * FPS)
        const tag = `${name}-${shot.name}-${value}`
        // Two frames a third of a second apart, to see which way it falls.
        const row = await save(page, `${tag}-a.png`, { take: name })
        await call(page, 'run', FPS / 3)
        await save(page, `${tag}-b.png`, { take: name })
        judge(tag, row, { preview: value, size: take.size, falls: shot.falls !== false })
        check(row.speed < 0.2, `${tag}: the parked vehicle is at rest (${row.speed} m/s)`)
      } finally { await call(page, 'end') }
    }
  }
}

async function filmDrive(page, name, take) {
  const along = await call(page, 'stretch', take.drive), { speed, lead, film } = take.drive
  console.log(`ROAD ${JSON.stringify({ kind: along.kind, start: along.start, turn: along.turn, high: along.high, points: along.points.length })}`)
  await call(page, 'place', along.start)
  await call(page, 'ride', true)
  for (const value of take.previews) {
    await preview(page, value)
    await call(page, 'begin', along)
    const tag = `${name}-alpine-${value}`
    try {
      await call(page, 'run', lead * FPS)
      const rows = []
      let encoder = null
      if (clip) {
        encoder = spawn(process.env.FFMPEG ?? 'ffmpeg', ['-y', '-loglevel', 'error', '-f', 'image2pipe', '-framerate', String(FPS / 2), '-c:v', 'png', '-i', '-', '-c:v', 'libx264', '-crf', '15', '-pix_fmt', 'yuv420p', '-movflags', '+faststart', join(out, `${tag}.mp4`)], { stdio: ['pipe', 'inherit', 'inherit'] })
        encoder.stdin.on('error', () => {})
        encoder.once('error', e => { check(false, `${tag}: clip (${e.message})`); encoder = null })
      }
      const first = await save(page, `${tag}-0s.png`, { take: name })
      rows.push(first)
      for (let i = 1; i <= film; i++) {
        const file = `${tag}-${i}s.png`
        if (clip) {
          for (let k = 0; k < FPS / 2; k++) {
            rows.push(...await call(page, 'run', 1, true))
            const { png, row } = await call(page, 'shot')
            rows.push(row)
            const bytes = Buffer.from(png, 'base64')
            if (encoder && !encoder.stdin.write(bytes)) await new Promise(ok => encoder.stdin.once('drain', ok))
            if (k === FPS / 2 - 1) { await writeFile(join(out, file), bytes); frames.push({ file, take: name, ...row }) }
          }
        } else { rows.push(...await call(page, 'run', FPS - 1, true)); await save(page, file, { take: name }) }
      }
      if (encoder) { const done = new Promise(ok => encoder.once('exit', ok)); encoder.stdin.end(); check(await done === 0, `${tag}: clip written`) }
      judge(tag, first, { preview: value, size: take.size, falls: true })
      // The filming rule: the vehicle was already doing this before the first recorded frame.
      const second = rows.slice(0, FPS), speeds = second.map(r => r.speed), slow = Math.min(...speeds), fast = Math.max(...speeds)
      check(slow > speed * 0.8 && (fast - slow) / fast < 0.1, `${tag}: under way from the first frame (${slow} to ${fast} m/s in the first second)`)
      check(Math.max(...second.map(r => Math.abs(r.vy))) < 3, `${tag}: no drop or bounce in the first second`)
    } finally { await call(page, 'end') }
  }
  await call(page, 'ride', false)
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const name of names) {
    const take = TAKES[name], errors = [], began = Date.now()
    let context = null
    try {
      const opened = await open(browser, take, errors)
      context = opened.context
      const { page } = opened, world = await call(page, 'world')
      if (!check(world.profile === PROFILE[take.size], `${name}: the page runs the ${PROFILE[take.size]} profile (${world.profile})`)) throw new Error('wrong profile, so its frames would prove nothing')
      if (!check(world.recipe === take.planet, `${name}: the world is ${take.planet} (${world.recipe})`)) throw new Error('wrong world')
      if (!check(world.backend === (webgl ? 'webgl' : 'webgpu'), `${name}: the backend is ${webgl ? 'webgl' : 'webgpu'} (${world.backend})`)) throw new Error('wrong backend')
      await call(page, 'settle')
      if (take.drive) await filmDrive(page, name, take)
      else await filmStills(page, name, take)
    } catch (e) { check(false, `${name}: finished (${String(e.message).split('\n')[0]})`) }
    check(errors.length === 0, `${name}: no page errors${errors.length ? `: ${[...new Set(errors)].slice(0, 4).join(' | ')}` : ''}`)
    await context?.close()
    console.log(`TAKE ${name} ${Math.round((Date.now() - began) / 1000)} s`)
  }
} finally { await browser.close() }
await writeFile(join(out, 'report.json'), JSON.stringify({ checks, frames }, null, 1))
const failed = checks.filter(c => !c.ok).length
console.log(`fall-shots: ${frames.length} frames, ${checks.length - failed} passed, ${failed} failed`)
process.exit(failed ? 1 : 0)
