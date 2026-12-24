/**
 * Frames of the glowing wake (#958) for review: a hovercraft already under way along an
 * Archipelago shore, at dusk and at night, in each look, at desktop and phone size.
 *
 *   tools/heavy.sh node tools/sea-glow-shots.mjs <out> <checkout> [--sizes 1440x900,390x844] [--looks 0,1,2] [--times dusk,night] [--off]
 *
 * The checkout holds a `dist` (npm run build). For each size the page loads once; for each time
 * and look the craft is put back at the same start with the same speed, runs the same track past
 * a fixed camera, and the frame is taken when it reaches the same mark, so the frames match
 * except for what is being compared. `--off` adds a frame with the setting at 0 at each time.
 *
 * Nothing starts on frame one (AGENTS.md, filming principle): the craft has been running for
 * tens of metres at the shot. The report carries its speed, vertical speed and throttle over the
 * last second before each frame, and the run fails when it was still settling or speeding up.
 *
 * It also counts shader work (node graphs built and pipelines requested, as
 * tools/gl-error-probe.mjs counts them) from the first settled frame to the end: across the
 * setting going on and off, every look and both times. The glow must build nothing in view.
 * 390x844 is a touch phone (hasTouch, isMobile, DPR 2), which draws the phone sea.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const [out, dir] = argv
if (!out || !dir || out.startsWith('--') || dir.startsWith('--')) { console.error('usage: sea-glow-shots.mjs <out> <checkout> [--sizes WxH,...] [--looks 0,1,2] [--times dusk,night] [--off]'); process.exit(2) }
const sizes = opt('--sizes', '1440x900,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { width: w, height: h } })
const looks = opt('--looks', '0,1,2').split(',').map(Number)
const times = opt('--times', 'dusk,night').split(',')
const LOOK_NAMES = ['smooth', 'points', 'pale-core']
/** Metres along the track at which the frame is taken, and the craft's launch speed, m/s. */
const MARK = 46, LAUNCH = 9
await mkdir(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error(`port ${port} is not ours`)
const report = { frames: [], builtInPlay: {}, errors: [], track: {}, hours: {} }

async function open(viewport) {
  const phone = viewport.width < viewport.height
  const ctx = await browser.newContext(phone ? { viewport, hasTouch: true, isMobile: true, deviceScaleFactor: 2 } : { viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(`${viewport.width}: ${e.message}`))
  await page.goto(`http://127.0.0.1:${port}/?autoplay=1&vehicle=hovercraft&planet=archipelago&seed=4&room=sgl${Date.now().toString(36)}&daydream=0`)
  await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  const track = await page.evaluate(() => {
    const s = window.mira
    s.game.quality.setAuto?.(false)
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    const canvas = s.game.canvas ?? document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
    // A stretch of shore to run along: 1.2 to 2.2 m of water, the same depth band for 90 m along
    // the contour, dry land within 30 m on one side and deeper water on the other. Flat water
    // while searching, so the depth read is the bed's and the same spot is found on every load.
    const height = s.params.get('water.waveHeight').value
    s.params.set('water.waveHeight', 0)
    const t = s.terrain, size = t.wrapSize ?? t.size
    const depth = (x, z) => (t.liquidKindAt?.(x, z) === 'lava' ? NaN : t.liquidHeightAt(x, z) - t.heightAt(x, z))
    let found = null
    for (let gx = -size / 2; gx < size / 2 && !found; gx += 8) for (let gz = -size / 2; gz < size / 2 && !found; gz += 8) {
      const d = depth(gx, gz)
      if (!(d > 1.2 && d < 2.2)) continue
      const ddx = depth(gx + 4, gz) - depth(gx - 4, gz), ddz = depth(gx, gz + 4) - depth(gx, gz - 4)
      const g = Math.hypot(ddx, ddz)
      if (!(g > 0.05)) continue
      // sea: unit vector toward deeper water. along: the contour.
      const sea = { x: ddx / g, z: ddz / g }, along = { x: -sea.z, z: sea.x }
      let ok = true
      for (let k = -10; k <= 90 && ok; k += 5) { const dd = depth(gx + along.x * k, gz + along.z * k); if (!(dd > 0.8 && dd < 5)) ok = false }
      let land = false
      for (let k = 6; k <= 30; k += 3) if (depth(gx + along.x * 45 - sea.x * k, gz + along.z * 45 - sea.z * k) < 0) land = true
      const open = depth(gx + along.x * 60 + sea.x * 10, gz + along.z * 60 + sea.z * 10) > 1.5
      if (ok && land && open) found = { x: gx, z: gz, depth: d, along, sea }
    }
    s.params.set('water.waveHeight', height)
    window.sglTrack = found
    return found
  })
  if (!track) throw new Error('no stretch of shore found to run along')
  report.track[`${viewport.width}x${viewport.height}`] = track
  return page
}

/** The hours of this place's dusk and night: the sun's height depends on where on the world the craft is. */
async function findHours(page) {
  return page.evaluate(async () => {
    const s = window.mira, sky = s.game.scene.children.find((o) => 'sunDirection' in o)
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) }
    let night = { hour: 0, sunHeight: Infinity }, dusk = { hour: 0, sunHeight: Infinity, miss: Infinity }
    for (let h = 12; h < 36; h += 0.25) {
      s.params.set('sun.timeOfDay', h % 24); s.params.set('sun.dayLength', 0); await frames(6)
      const y = sky.sunDirection.value.y
      if (y < night.sunHeight) night = { hour: h % 24, sunHeight: +y.toFixed(3) }
      // Dusk: the sun just under the horizon on its way down, the sky still lit.
      const miss = Math.abs(y + 0.045)
      if (h < 24 && miss < dusk.miss) dusk = { hour: h % 24, sunHeight: +y.toFixed(3), miss }
    }
    return { night, dusk }
  })
}

/** Count node graphs and pipelines built from now on (tools/gl-error-probe.mjs). */
async function countBuilds(page) {
  await page.evaluate(() => {
    const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
    const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
    window.__sglBuilt = []; window.__sglPhase = 'settle'
    const record = (what) => window.__sglBuilt.push({ phase: window.__sglPhase, what })
    b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
    b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
  })
}

/** Run the track once and take the frame at the mark. */
async function run(page, viewport, time, hour, look, frequency) {
  const label = frequency > 0 ? LOOK_NAMES[look] : 'off'
  await page.evaluate(({ hour, look, frequency, phase, LAUNCH, MARK }) => {
    const s = window.mira, t = s.terrain, k = window.sglTrack, V = s.game.camera.position.constructor
    window.__sglPhase = phase
    // The hour first, then the stopped day: the other order leaves the hour the room had.
    s.params.set('sun.timeOfDay', hour); s.params.set('sun.dayLength', 0)
    s.params.set('weather.seaGlowFrequency', frequency); s.params.set('water.seaGlowLook', look)
    const sea = t.liquidHeightAt(k.x, k.z)
    // Forward is -z at heading 0.
    const heading = Math.atan2(-k.along.x, -k.along.z)
    s.player.teleport({ x: k.x, y: sea + 0.8, z: k.z }, heading)
    s.player.body.setLinvel({ x: k.along.x * LAUNCH, y: 0, z: k.along.z * LAUNCH }, true)
    // Full ahead through the same input a gamepad uses (tools/drive-capture.mjs does the same).
    s.game.input.external.x = 0; s.game.input.external.y = 1
    // A fixed camera ahead of the craft on the seaward side, low, looking back down the track:
    // the craft comes toward it with its wake behind and the shore break beyond.
    const at = (a, off, y) => new V(k.x + k.along.x * a + k.sea.x * off, sea + y, k.z + k.along.z * a + k.sea.z * off)
    s.camera.setCinematicPose(at(MARK + 15, 6, 2.6), at(MARK - 4, -3, 0.3), 55)
    window.sglTrace = []
    clearInterval(window.sglTimer)
    window.sglTimer = setInterval(() => {
      const p = s.player.body.translation(), v = s.player.body.linvel()
      window.sglTrace.push({ t: +s.game.time.toFixed(3), along: +((p.x - k.x) * k.along.x + (p.z - k.z) * k.along.z).toFixed(2), speed: +Math.hypot(v.x, v.z).toFixed(2), vy: +v.y.toFixed(3), throttle: s.game.input.external.y })
    }, 50)
  }, { hour, look, frequency, phase: `${time} ${label}`, LAUNCH, MARK })
  await page.waitForFunction((MARK) => { const tr = window.sglTrace; return tr.length > 0 && tr[tr.length - 1].along >= MARK }, MARK, { timeout: 180000, polling: 50 })
  const file = `${out}/${viewport.width}x${viewport.height}-${time}-${label}.png`
  await page.screenshot({ path: file })
  const state = await page.evaluate(() => {
    clearInterval(window.sglTimer)
    const s = window.mira, sky = s.game.scene.children.find((o) => 'sunDirection' in o)
    s.game.input.external.y = 0
    const tr = window.sglTrace, end = tr[tr.length - 1].t
    return { sunHeight: +(sky?.sunDirection?.value.y ?? NaN).toFixed(3), level: s.game.quality.level ?? null, lastSecond: tr.filter((x) => x.t >= end - 1) }
  })
  const last = state.lastSecond, speeds = last.map((x) => x.speed), vys = last.map((x) => Math.abs(x.vy))
  const steady = { samples: last.length, speedFrom: speeds[0], speedTo: speeds[speeds.length - 1], speedLeast: Math.min(...speeds), mostVertical: Math.max(...vys), throttle: last[0]?.throttle }
  // Under way, not arriving: moving the whole second, within a fifth of its final speed at its start.
  const underWay = steady.samples >= 3 && steady.speedLeast > 2 && Math.abs(steady.speedTo - steady.speedFrom) < 0.2 * steady.speedTo + 0.5 && steady.mostVertical < 1.5
  report.frames.push({ file, size: `${viewport.width}x${viewport.height}`, time, hour, look: label, frequency, sunHeight: state.sunHeight, level: state.level, underWay, steady })
  if (!underWay) report.errors.push(`${file}: the craft was not under way over the last second: ${JSON.stringify(steady)}`)
}

for (const viewport of sizes) {
  const key = `${viewport.width}x${viewport.height}`
  const page = await open(viewport)
  const hours = await findHours(page)
  report.hours[key] = hours
  if (!(hours.night.sunHeight < -0.2)) throw new Error(`no night found: ${JSON.stringify(hours)}`)
  // One run with the setting off first: the sea, the craft and every pipeline settle before the count starts.
  await run(page, viewport, 'warm', hours.night.hour, 0, 0)
  report.frames.pop()
  await countBuilds(page)
  for (const time of times) {
    const hour = hours[time].hour
    if (flag('--off')) await run(page, viewport, time, hour, 0, 0)
    for (const look of looks) await run(page, viewport, time, hour, look, 1)
  }
  report.builtInPlay[key] = await page.evaluate(() => window.__sglBuilt.slice())
  await page.context().close()
}

await browser.close()
await app.close?.()
app.server.close()
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 2))
for (const [k, built] of Object.entries(report.builtInPlay)) console.log(`${k}: built in play ${built.length}${built.length ? ' ' + JSON.stringify(built) : ''}`)
for (const f of report.frames) console.log(`${f.file} hour ${f.hour}, sun height ${f.sunHeight}, level ${f.level}, under way ${f.underWay} (${f.steady.speedFrom} to ${f.steady.speedTo} m/s, vertical ${f.steady.mostVertical} m/s)`)
if (report.errors.length) console.log('errors:', report.errors)
process.exit(report.errors.length ? 1 : 0)
