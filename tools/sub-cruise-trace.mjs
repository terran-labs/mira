/**
 * Issue 716: the winged sub under held throttle, traced in the real game. A capture for review,
 * not a check.
 *
 *   tools/heavy.sh node tools/sub-cruise-trace.mjs <base url> <out dir> <label> [--clip]
 *
 * On Archipelago seed 8526 it finds open water deep enough for a 30 s run along one heading, puts
 * the Hovercraft there as the sub at 5 m and at 25 m, settles it, then holds forward throttle at
 * 0.3, 0.6 and 1 for 30 s each. Every physics step (a system's postPhysics) it records pitch,
 * pitch rate, depth, forward speed and acceleration, the plane deflection, the drive spool and the
 * ballast tank; every drawn frame the drawn hull's pitch and the camera's position and pitch.
 * Writes `<out>/trace-<label>.json` and prints a summary per run: mean pitch per 5 s window, the
 * pitch trend, and how often pitch rate and forward acceleration change sign from one step to the
 * next. `--clip` also films 3 s of the chase camera at full throttle, 25 m down, one frame a
 * physics step (the game paused for each), as `<out>/clip-<label>.mp4` at 30 frames a second:
 * half speed, so a shake at the step rate stays visible.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile, rm } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'

const [base = 'http://127.0.0.1:5716/', out = '/tmp/mira-716/browser', label = 'run', ...flags] = process.argv.slice(2)
const clip = flags.includes('--clip')
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('sub-cruise-trace: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const url = `${base}?autoplay=1&vehicle=hovercraft&world=archipelago.8526&gfx=4&daydream=0`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
  await page.routeWebSocket(/\/ws/, socket => socket.close())
  await page.goto(url)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  const build = await page.evaluate(async () => { try { return await (await fetch('/build.json')).json() } catch { return null } })
  await page.evaluate(() => {
    const s = window.mira
    s.game.quality.setAuto(false)
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    s.params.set('sun.dayLength', 0); s.params.set('sun.timeOfDay', 13.9)
    s.params.set('weather.storminess', 0)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  })
  const ticks = async n => {
    const from = await page.evaluate(() => window.mira.game.tick)
    await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
  }
  await ticks(480)

  // Open water: a start and heading whose bed stays at least 35 m down (25 m of sub plus room
  // under the keel) for 760 m, the furthest 30 s at top speed carries it. The deepest point seen
  // is reported when no lane is found.
  const lane = await page.evaluate(() => {
    const t = window.mira.terrain
    const depthAt = (x, z) => (t.liquidKindAt?.(x, z) === 'water' ? t.liquidHeightAt(x, z) - t.heightAt(x, z) : -1)
    const half = Number.isFinite(t.size) ? t.size / 2 - 50 : 4000
    let deepest = { depth: -1 }
    for (let r = 0; r < 100; r++) for (let k = 0; k < 64; k++) {
      const x = Math.cos(k * 2.4) * r * 40, z = Math.sin(k * 2.4) * r * 40
      if (Math.abs(x) > half || Math.abs(z) > half) continue
      const here = depthAt(x, z)
      if (here > deepest.depth) deepest = { depth: here, x, z }
      if (here < 35) continue
      for (let h = 0; h < 16; h++) {
        const a = h * Math.PI / 8, dx = -Math.sin(a), dz = -Math.cos(a)
        let ok = true
        for (let d = 0; d <= 760 && ok; d += 20) {
          const px = x + dx * d, pz = z + dz * d
          ok = Math.abs(px) < half && Math.abs(pz) < half && depthAt(px, pz) >= 35
        }
        if (ok) return { x, z, heading: a, surface: t.liquidHeightAt(x, z) }
      }
    }
    return { deepest, size: t.size }
  })
  if (!lane || !Number.isFinite(lane.heading)) throw new Error(`no open water lane found: ${JSON.stringify(lane)}`)
  console.log(`lane ${JSON.stringify(lane)}`)

  await page.evaluate(() => {
    const s = window.mira, p = s.player, game = s.game
    const V = game.camera.position.constructor, Q = game.camera.quaternion.constructor
    window.V3 = V
    const q = new Q(), f = new V(), r = new V(), cf = new V()
    window.tr = { steps: [], frames: [], on: false }
    let prevAlong = NaN
    const pitchOf = quat => { f.set(0, 0, -1).applyQuaternion(quat); return Math.asin(Math.max(-1, Math.min(1, f.y))) * 180 / Math.PI }
    game.add({
      postPhysics() {
        if (!window.tr.on) return
        const b = p.body, rot = b.rotation(), w = b.angvel(), l = b.linvel(), pos = b.translation()
        q.set(rot.x, rot.y, rot.z, rot.w)
        f.set(0, 0, -1).applyQuaternion(q); r.set(1, 0, 0).applyQuaternion(q)
        const along = l.x * f.x + l.y * f.y + l.z * f.z
        const sp = p.subPhysics ?? {}
        const surface = s.terrain.liquidHeightAt(pos.x, pos.z)
        window.tr.steps.push([game.tick, +pitchOf(q).toFixed(4), +((w.x * r.x + w.y * r.y + w.z * r.z) * 180 / Math.PI).toFixed(4),
          +(surface - pos.y).toFixed(3), +along.toFixed(4), Number.isFinite(prevAlong) ? +((along - prevAlong) * 60).toFixed(4) : 0,
          +((sp.planeDeflection ?? 0) * 180 / Math.PI).toFixed(4), +(sp.drive ?? 0).toFixed(3), +(sp.tank ?? 0).toFixed(4), p.wingsOpen ? 1 : 0])
        prevAlong = along
      },
    })
    const frame = () => {
      if (window.tr.on) {
        const c = game.camera
        cf.set(0, 0, -1).applyQuaternion(c.quaternion)
        window.tr.frames.push([game.tick, +performance.now().toFixed(1), +pitchOf(p.object.quaternion).toFixed(4),
          +c.position.x.toFixed(3), +c.position.y.toFixed(3), +c.position.z.toFixed(3), +(Math.asin(cf.y) * 180 / Math.PI).toFixed(4)])
      }
      requestAnimationFrame(frame)
    }
    requestAnimationFrame(frame)
    window.place = (lane, depth) => {
      clearInterval(window.driver)
      Object.assign(game.input.external, { x: 0, y: 0, z: 0 })
      delete game.input.external.brakes
      p.teleport(new V(lane.x, lane.surface - depth, lane.z), lane.heading)
      p.wingsOpen = true
    }
    // Held throttle, re-sent every 100 ms: the game drops a held input if the page blurs.
    window.hold = y => { clearInterval(window.driver); window.driver = setInterval(() => { game.input.external.y = y; game.input.external.x = 0 }, 100) }
  }, lane)

  const runs = []
  for (const depth of [5, 25]) for (const throttle of [0.3, 0.6, 1]) {
    await page.evaluate(({ lane, depth }) => window.place(lane, depth), { lane, depth })
    await ticks(180)
    await page.evaluate(t => { window.tr.steps = []; window.tr.frames = []; window.tr.on = true; window.hold(t) }, throttle)
    await ticks(30 * 60)
    const tr = await page.evaluate(() => { window.tr.on = false; clearInterval(window.driver); window.mira.game.input.external.y = 0; return { steps: window.tr.steps, frames: window.tr.frames } })
    runs.push({ depth, throttle, ...tr })
    console.log(summary(depth, throttle, tr.steps, tr.frames))
  }
  await writeFile(`${out}/trace-${label}.json`, JSON.stringify({ url, build, lane, errors, columns: { steps: ['tick', 'pitch', 'pitchRate', 'depth', 'along', 'accel', 'plane', 'drive', 'tank', 'sub'], frames: ['tick', 'ms', 'drawnPitch', 'camX', 'camY', 'camZ', 'camPitch'] }, runs }))

  // What the owner approved, on the same build: E and Q from rest rise and sink near level; the
  // same under way carries the nose along the climb or dive; full throttle with E from 6 m down
  // porpoises out of the water and back. Per manoeuvre: peak nose up and down, height gained.
  const approved = []
  const manoeuvre = async (name, depth, throttle, trim, seconds, spinUp) => {
    await page.evaluate(({ lane, depth }) => window.place(lane, depth), { lane, depth })
    await ticks(180)
    if (spinUp) {
      await page.evaluate(t => window.hold(t), throttle)
      await ticks(spinUp * 60)
      // Back to the stated depth, keeping speed and pose: a build that drifts during the run-up
      // must not start its manoeuvre deeper or shallower than another (#716, the porpoise).
      await page.evaluate(({ lane, depth }) => {
        const b = window.mira.player.body, p = b.translation()
        b.setTranslation({ x: p.x, y: window.mira.terrain.liquidHeightAt(p.x, p.z) - depth, z: p.z }, true)
      }, { lane, depth })
    }
    await page.evaluate(({ throttle, trim }) => { window.tr.steps = []; window.tr.frames = []; window.tr.on = true; window.hold(throttle); window.trim = setInterval(() => { window.mira.game.input.external.z = trim }, 100) }, { throttle, trim })
    await ticks(seconds * 60)
    const steps = await page.evaluate(() => { window.tr.on = false; clearInterval(window.driver); clearInterval(window.trim); Object.assign(window.mira.game.input.external, { y: 0, z: 0 }); return window.tr.steps })
    const pitch = steps.map(r => r[1]), depthM = steps.map(r => r[3])
    const row = { name, peakUp: Math.max(...pitch), peakDown: Math.min(...pitch), rise: +(depthM[0] - Math.min(...depthM)).toFixed(2), sink: +(Math.max(...depthM) - depthM[0]).toFixed(2), aboveSurface: +Math.max(0, -Math.min(...depthM)).toFixed(2), steps }
    approved.push(row)
    console.log(`${name}: nose up to ${row.peakUp.toFixed(1)} deg, down to ${row.peakDown.toFixed(1)} deg, rose ${row.rise} m, sank ${row.sink} m, highest ${row.aboveSurface} m above the surface`)
  }
  await manoeuvre('rise from rest (E)', 25, 0, 1, 5, 0)
  await manoeuvre('sink from rest (Q)', 15, 0, -1, 5, 0)
  await manoeuvre('rise under way (E, throttle 0.6)', 25, .6, 1, 5, 12)
  await manoeuvre('dive under way (Q, throttle 0.6)', 15, .6, -1, 5, 12)
  await manoeuvre('porpoise (E, full throttle, from 6 m)', 6, 1, 1, 8, 12)
  await manoeuvre('porpoise (E, full throttle, from 11 m)', 11, 1, 1, 8, 12)
  await writeFile(`${out}/approved-${label}.json`, JSON.stringify(approved))

  if (clip) {
    // Full throttle, 25 m down, under way at speed before the first frame (the filming rule).
    await page.evaluate(lane => { window.place(lane, 25); window.hold(1) }, lane)
    await ticks(15 * 60)
    const frames = []
    for (let i = 0; i < 180; i++) {
      await page.evaluate(() => window.mira.game.pause?.())
      const path = `${out}/clip-${label}-${String(i).padStart(3, '0')}.png`
      await page.screenshot({ path })
      frames.push(path)
      await page.evaluate(() => window.mira.game.resume?.())
      await ticks(1)
    }
    const list = `${out}/list-${label}.txt`
    await writeFile(list, frames.map(f => `file '${f}'\nduration 0.0333`).join('\n'))
    execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-f', 'concat', '-safe', '0', '-i', list, '-vf', 'scale=960:-2,format=yuv420p', '-r', '30', `${out}/clip-${label}.mp4`])
    // Keep the first frame as a still; the rest live in the clip.
    for (const f of frames.slice(1)) await rm(f)
    await rm(list)
    console.log(`clip ${out}/clip-${label}.mp4`)
  }
  console.log(`build ${build?.version ?? '?'} ${build?.commit?.slice(0, 9) ?? ''}; errors ${errors.length}`)
  for (const e of errors.slice(0, 5)) console.log('  ' + e.slice(0, 300))
  await page.close()
} finally { await browser.close() }

function summary(depth, throttle, steps, frames) {
  const after = steps.filter((_, i) => i >= 600)
  const col = k => after.map(s => s[k])
  const mean = a => a.reduce((x, y) => x + y, 0) / a.length
  const sd = a => { const m = mean(a); return Math.sqrt(mean(a.map(v => (v - m) ** 2))) }
  const alternations = a => { let n = 0; for (let i = 2; i < a.length; i++) if ((a[i] - a[i - 1]) * (a[i - 1] - a[i - 2]) < 0) n++; return `${n}/${a.length - 2}` }
  const windows = []
  for (let i = 0; i + 300 <= steps.length; i += 300) windows.push(mean(steps.slice(i, i + 300).map(s => s[1])).toFixed(2))
  const pitch = col(1), t = after.map((_, i) => i / 60)
  const tm = mean(t), pm = mean(pitch)
  const trend = t.reduce((sum, v, i) => sum + (v - tm) * (pitch[i] - pm), 0) / t.reduce((sum, v) => sum + (v - tm) ** 2, 0)
  const drawn = frames.map(f => f[2]), cam = frames.map(f => f[6])
  return `depth ${depth} throttle ${throttle}: steps ${steps.length}, frames ${frames.length}, speed ${mean(col(4)).toFixed(2)} m/s, ` +
    `pitch per 5 s [${windows.join(' ')}] deg, trend ${(trend * 10).toFixed(3)} deg per 10 s, depth ${steps[0]?.[3]} to ${steps.at(-1)?.[3]} m, ` +
    `pitch rate sd ${sd(col(2)).toFixed(2)} deg/s, step-to-step sign changes: pitch rate ${alternations(col(2))}, accel ${alternations(col(5))}, ` +
    `plane ${alternations(col(6))} (sd ${sd(col(6)).toFixed(2)} deg); drawn pitch sd ${sd(drawn).toFixed(2)}, camera pitch sd ${sd(cam).toFixed(2)}`
}
