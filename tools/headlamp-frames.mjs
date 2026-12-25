/**
 * Frames of the physical headlamps (#304), and the shaders built while they change.
 *
 *   tools/heavy.sh node tools/headlamp-frames.mjs <out> <name=checkout> [--webgl] [--beta] [--sizes 1440x900,390x844] [--vehicles buggy,hovercraft,jet]
 *
 * The checkout holds a `dist` (npm run build). On the Archipelago with no bots and the interface
 * hidden, for each vehicle and size, from a three-quarter view of its nose:
 *   day-old, day       midday, lamps dark: the shipped lamp faces, then the chrome and lenses
 *   *-macro            the same with one lamp filling the frame
 *   night-old, night   the darkest hour, lamps lit: as shipped, then the lit projector and glare
 *   night-wide         the same from the chase camera's distance
 *   night-behind       from behind the nose: no glare may show
 *   night-cockpit      from the seat: nothing of the lamps in the view ahead
 *   night-zorb         sealed in the Zorb: lamps dark
 *   sea-old, sea       held on the sea bed at night, lamps lit under water, seen from under water
 *   sea-day            the same by day: a submerged lamp burns at any hour
 * and one contact sheet per vehicle and size, old above new.
 *
 * Shader work (node graphs built and pipelines requested, as tools/gl-error-probe.mjs counts
 * them) is counted from the moment play begins to the end: across the preview going on and off,
 * day and night, the cockpit, the Zorb, the lamps switched off and on, and the camera and the
 * vehicle going under the sea. Builds of the lamps' own draws are listed apart from any other.
 * `--beta` loads the page as beta.localhost, which the game takes for the beta channel: the
 * preview is then on from the first frame, as on beta.mira.cc, with every other beta preview. 390x844 is a touch phone (hasTouch, isMobile, DPR 2).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const out = argv[0]
const [name, dir] = (argv.slice(1).find((a) => a.includes('=') && !a.startsWith('--')) ?? '').split('=')
if (!out || !dir) { console.error('usage: headlamp-frames.mjs <out> <name=checkout> [--webgl] [--sizes WxH,...] [--vehicles a,b]'); process.exit(2) }
const webgl = flag('--webgl'), beta = flag('--beta')
const sizes = opt('--sizes', '1440x900,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { width: w, height: h } })
const vehicles = opt('--vehicles', 'buggy,hovercraft,jet').split(',')
await mkdir(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error(`port ${port} is not ours`)
const report = { build: name, backend: webgl ? 'webgl2' : 'webgpu', channel: beta ? 'beta' : 'production', frames: [], builtInPlay: {}, errors: [], lamps: {} }

/** Load the game with `vehicle`, the preview off, and find the day, the night and a place in the sea. */
async function open(viewport, vehicle) {
  const phone = viewport.width < viewport.height
  const ctx = await browser.newContext(phone ? { ...PHONE, viewport } : { viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(`${vehicle} ${viewport.width}: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') report.errors.push(`${vehicle} ${viewport.width} console: ${m.text().slice(0, 300)}`) })
  await page.goto(`http://${beta ? 'beta.localhost' : '127.0.0.1'}:${port}/?autoplay=1&vehicle=${vehicle}&planet=archipelago&seed=4&room=hl${Date.now().toString(36)}&daydream=0${webgl ? '&webgl=1' : ''}`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  await checkProfile(page, phone, 'headlamp-frames')
  await endArrival(page)
  await countBuilds(page)
  await page.waitForFunction(() => window.mira.game.tick > 30, null, { timeout: 60000 })
  report.previewAtEntry = await page.evaluate(() => window.mira.params.get('light.headlampOptics').value)
  await page.waitForTimeout(2000)
  const state = await page.evaluate(async () => {
    const s = window.mira
    window.__hlPhase = 'setup'
    s.game.quality.setAuto?.(false)
    s.params.set('light.headlampOptics', 0)
    s.params.set('bots.count', 0); s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('daydream.seconds', 0)
    const canvas = s.game.canvas ?? document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
    // The camera is put under the surface by hand: the lens rule would lift it clear.
    const fx = s.game.systems?.find?.((x) => x.waterline); if (fx) fx.applyLens = () => {}
    const t = s.terrain, size = t.wrapSize ?? t.size, depth = (x, z) => t.liquidHeightAt(x, z) - t.heightAt(x, z)
    const height = s.params.get('water.waveHeight').value
    s.params.set('water.waveHeight', 0)
    let spot = null
    for (const [lo, hi, far] of [[3, 12, 40], [2, 20, 25], [1, 40, 10]]) {
      for (let gx = -size / 2; gx < size / 2 && !spot; gx += 8) for (let gz = -size / 2; gz < size / 2 && !spot; gz += 8) {
        const d = depth(gx, gz)
        if (!(d > 5 && d < 7) || t.liquidKindAt?.(gx, gz) === 'lava') continue
        let ok = true
        for (let a = 0; a < 8 && ok; a++) for (const r of [10, 25, 40]) { if (r > far) continue; const dd = depth(gx + Math.cos(a * Math.PI / 4) * r, gz + Math.sin(a * Math.PI / 4) * r); if (!(dd > lo && dd < hi)) ok = false }
        if (ok) spot = { x: gx, z: gz, depth: d }
      }
      if (spot) break
    }
    s.params.set('water.waveHeight', height)
    window.hlSpot = spot
    // The sun's height depends on where on the world the vehicle is: search the hours.
    const sky = s.game.scene.children.find((o) => 'sunDirection' in o)
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) }
    let night = { hour: 0, sun: Infinity }, day = { hour: 0, sun: -Infinity }
    for (let h = 0; h < 24; h++) {
      s.params.set('sun.timeOfDay', h); s.params.set('sun.dayLength', 0); await frames(8)
      const y = sky.sunDirection.value.y
      if (y < night.sun) night = { hour: h, sun: +y.toFixed(3) }
      if (y > day.sun) day = { hour: h, sun: +y.toFixed(3) }
    }
    window.hlHours = { night: night.hour, day: day.hour }
    s.params.set('sun.timeOfDay', day.hour); s.params.set('sun.dayLength', 0)
    return { backend: s.game.renderer.backend.device ? 'webgpu' : 'webgl2', spot, night, day }
  })
  if (state.backend !== report.backend) throw new Error(`asked for ${report.backend}, got ${state.backend}`)
  if (!state.spot) throw new Error('no open shallow water found')
  if (!(state.night.sun < -0.2)) throw new Error(`no night found: ${JSON.stringify(state.night)}`)
  report.hours = { night: state.night, day: state.day }
  await page.waitForTimeout(3000)
  return page
}

/** Count node graphs and pipelines built from now on (tools/gl-error-probe.mjs). */
async function countBuilds(page) {
  await page.evaluate(() => {
    const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
    const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
    window.__hlBuilt = []; window.__hlPhase = 'entry'
    const record = (what) => window.__hlBuilt.push({ phase: window.__hlPhase, what })
    b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
    b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
  })
}
const phase = (page, p) => page.evaluate((p) => { window.__hlPhase = p }, p)
const set = (page, id, value) => page.evaluate(([id, value]) => window.mira.params.set(id, value), [id, value])
const hour = async (page, which) => { await page.evaluate((which) => { const s = window.mira; s.params.set('sun.timeOfDay', window.hlHours[which]); s.params.set('sun.dayLength', 0) }, which); await page.waitForTimeout(2500) }

/** Hold the vehicle on the sea bed at the spot, facing +x. */
async function sink(page) {
  await page.evaluate(() => {
    const s = window.mira, t = s.terrain, at = window.hlSpot, bed = t.heightAt(at.x, at.z)
    s.player.teleport({ x: at.x, y: bed + 1.4, z: at.z }, -Math.PI / 2)
    const body = s.player.body
    const hold = () => {
      const p = body.translation()
      body.setTranslation({ x: at.x, y: Math.min(p.y, bed + 1.4), z: at.z }, true)
      body.setLinvel({ x: 0, y: Math.min(0, body.linvel().y), z: 0 }, true)
      body.setAngvel({ x: 0, y: 0, z: 0 }, true)
      window.hlHold = requestAnimationFrame(hold)
    }
    hold()
  })
  await page.waitForTimeout(4000)
}

/** Pose the camera round the nose: `view` is 'close', 'wide' or 'behind'. */
async function pose(page, view) {
  await page.evaluate((view) => {
    const s = window.mira, V = s.game.camera.position.constructor
    const o = s.player.object ?? s.player.vehicle?.object
    const p = o.position, f = new V(0, 0, -1).applyQuaternion(o.quaternion).setY(0).normalize(), r = new V(-f.z, 0, f.x)
    const jet = s.player.kind === 'jet'
    // The nose: about where the lamps are.
    const nose = new V().copy(p).addScaledVector(f, jet ? 2.2 : 1.7).setY(p.y + (jet ? 0 : 0.3))
    let from, look = nose, fov = 60
    if (view === 'macro') {
      // One lamp filling the frame: the right-hand beam origin, from just ahead and outboard of it.
      const world = s.game.systems.find((x) => x.headlamps), lamp = new V()
      ;[...world.vehicles.values()][0].lampPoints[2].getWorldPosition(lamp)
      look = lamp; fov = 20
      from = new V().copy(lamp).addScaledVector(f, 1.5).addScaledVector(r, 0.75).setY(lamp.y + 0.3)
    } else if (view === 'close') from = new V().copy(nose).addScaledVector(f, 1.9).addScaledVector(r, 1.25).setY(nose.y + 0.45)
    else if (view === 'wide') from = new V().copy(nose).addScaledVector(f, 7).addScaledVector(r, 4).setY(nose.y + 2)
    else from = new V().copy(nose).addScaledVector(f, -6.5).addScaledVector(r, 2.5).setY(nose.y + 2.2)
    s.camera.setCinematicPose(from, look, fov)
  }, view)
  await page.waitForFunction(() => { const s = window.mira, c = s.camera.cinematic, cam = s.game.camera; return !c || (Math.hypot(cam.position.x - c.position.x, cam.position.z - c.position.z) < 0.05 && c.look.distanceTo(c.target) < 0.1) }, null, { timeout: 60000, polling: 250 }).catch(() => {})
  await page.waitForTimeout(2000)
}

async function shoot(page, viewport, vehicle, view) {
  const file = `${out}/${name}${beta ? '-beta' : ''}-${report.backend}-${viewport.width}x${viewport.height}-${vehicle}-${view}.png`
  await page.waitForTimeout(700)
  await page.screenshot({ path: file })
  const state = await page.evaluate(() => {
    const s = window.mira, c = s.game.camera.position, p = (s.player.object ?? s.player.vehicle.object).position, t = s.terrain
    const sky = s.game.scene.children.find((o) => 'sunDirection' in o)
    const fxw = s.game.systems?.find?.((x) => x.headlamps)
    return { hour: +Number(s.params.get('sun.timeOfDay').value).toFixed(2), sunHeight: +(sky?.sunDirection?.value.y ?? NaN).toFixed(2), cameraAboveSea: +(c.y - t.liquidHeightAt(c.x, c.z)).toFixed(2), vehicleAboveSea: +(p.y - t.liquidHeightAt(p.x, p.z)).toFixed(2), preview: s.params.get('light.headlampOptics').value, drawn: fxw ? Object.fromEntries(['housing', 'pods', 'glare'].map((k) => { const m = fxw.headlamps[k], a = m.instanceMatrix.array; let n = 0; for (let i = 0; i < m.count; i++) if (Math.abs(a[i * 16]) + Math.abs(a[i * 16 + 1]) + Math.abs(a[i * 16 + 2]) > 0) n++; return [k, n] })) : null, calls: s.game.renderer.info?.render?.drawCalls ?? null, triangles: s.game.renderer.info?.render?.triangles ?? null }
  })
  report.frames.push({ file, vehicle, view, size: `${viewport.width}x${viewport.height}`, ...state })
  return file
}

/** One image of `rows` of frames, by the browser: no image library is needed. */
async function sheet(file, rows, width) {
  const page = await browser.newPage({ viewport: { width, height: 800 } })
  const cell = Math.floor(width / rows[0].length)
  const data = await Promise.all(rows.map((row) => Promise.all(row.map(async (f) => `data:image/png;base64,${(await readFile(f.file)).toString('base64')}`))))
  await page.setContent(`<body style="margin:0;background:#111;font:12px sans-serif;color:#ddd">${rows.map((row, i) => `<div style="display:flex">${row.map((f, k) => `<figure style="margin:0;width:${cell}px"><img src="${data[i][k]}" style="width:100%;display:block"><figcaption style="padding:3px 6px">${f.label}</figcaption></figure>`).join('')}</div>`).join('')}</body>`)
  await page.waitForTimeout(300)
  await page.screenshot({ path: file, fullPage: true })
  await page.close()
}

for (const viewport of sizes) for (const vehicle of vehicles) {
  const key = `${vehicle} ${viewport.width}x${viewport.height}`
  const page = await open(viewport, vehicle)
  const shots = {}
  const take = async (view) => { shots[view] = { file: await shoot(page, viewport, vehicle, view), label: `${vehicle} ${view}` } }
  await pose(page, 'close')
  await page.waitForTimeout(1500)
  await phase(page, 'day, preview off'); await take('day-old'); await pose(page, 'macro'); await take('day-old-macro')
  // The jet's beam origin moves to its pods with the preview: pose again after the switch.
  await phase(page, 'preview on'); await set(page, 'light.headlampOptics', 1); await page.waitForTimeout(1500); await pose(page, 'macro'); await take('day-macro'); await pose(page, 'close'); await take('day')
  await phase(page, 'night'); await hour(page, 'night'); await take('night'); await pose(page, 'macro'); await take('night-macro')
  await phase(page, 'night wide'); await pose(page, 'wide'); await take('night-wide')
  await phase(page, 'night behind'); await pose(page, 'behind'); await take('night-behind')
  // From the seat: no lens, glare or streak may sit in the view ahead.
  await phase(page, 'cockpit')
  const mode = await page.evaluate(() => { const s = window.mira, was = s.params.get('camera.mode').value; s.camera.clearCinematicPose(0); s.params.set('camera.mode', 1); return was })
  await page.waitForTimeout(2500); await take('night-cockpit')
  await page.evaluate((mode) => window.mira.params.set('camera.mode', mode), mode)
  // Sealed in the Zorb: lamps dark, nothing left glowing outside the ball.
  await phase(page, 'zorb'); await page.keyboard.press('KeyZ'); await page.waitForTimeout(2500); await pose(page, 'close'); await take('night-zorb')
  report.zorbed = { ...report.zorbed, [key]: await page.evaluate(() => !!window.mira.player.zorbed) }
  await page.keyboard.press('KeyZ'); await page.waitForTimeout(3500)
  await phase(page, 'lamps off and on'); await pose(page, 'close')
  await set(page, 'light.headlights', false); await page.waitForTimeout(1200); await set(page, 'light.headlights', true); await page.waitForTimeout(1200)
  await phase(page, 'night, preview off'); await set(page, 'light.headlampOptics', 0); await page.waitForTimeout(1200); await pose(page, 'close'); await take('night-old')
  await phase(page, 'sea bed, preview off'); await sink(page); await pose(page, 'close'); await take('sea-old')
  await phase(page, 'sea bed, preview on'); await set(page, 'light.headlampOptics', 1); await page.waitForTimeout(1500); await pose(page, 'close'); await take('sea'); await pose(page, 'macro'); await take('sea-macro')
  await phase(page, 'sea bed by day'); await hour(page, 'day'); await pose(page, 'close'); await take('sea-day')
  report.builtInPlay[key] = await page.evaluate(() => window.__hlBuilt.slice())
  // What the lamps add: the batch's own geometry and draws, read from the scene.
  report.lamps[key] = await page.evaluate(() => {
    const w = window.mira.game.systems?.find?.((x) => x.headlamps)
    if (!w) return null
    const h = w.headlamps, tris = (m) => m.geometry.index.count / 3
    return { trianglesPerLamp: tris(h.housing), trianglesPerPod: tris(h.pods), trianglesPerGlare: tris(h.glare), draws: [h.housing, h.pods, h.glare, h.glareBeyond].filter((m) => m.visible && (m.parent?.visible ?? true)).map((m) => m.name), written: { ...h.drawn } }
  })
  await sheet(`${out}/${name}${beta ? '-beta' : ''}-${report.backend}-${viewport.width}x${viewport.height}-${vehicle}-sheet.png`, [[shots['day-old'], shots['day-old-macro'], shots['night-old'], shots['sea-old']], [shots.day, shots['day-macro'], shots.night, shots.sea], [shots['night-wide'], shots['night-macro'], shots['night-behind'], shots['sea-macro']], [shots['night-cockpit'], shots['night-zorb'], shots['sea-day'], shots['sea-macro']]], viewport.width < viewport.height ? 1170 : 2160)
  await page.context().close()
}

// Every preview-off frame on one sheet per size: no lamp, pod or glare of the preview may show in any.
for (const viewport of sizes) {
  const size = `${viewport.width}x${viewport.height}`
  const row = (view) => report.frames.filter((f) => f.size === size && f.view === view).map((f) => ({ file: f.file, label: `${f.vehicle} ${view}, preview off` }))
  await sheet(`${out}/${name}${beta ? '-beta' : ''}-${report.backend}-${size}-preview-off-sheet.png`, [row('day-old'), row('night-old'), row('sea-old')], viewport.width < viewport.height ? 1170 : 2160)
}

await browser.close()
await app.close?.()
app.server.close()
await writeFile(`${out}/${name}${beta ? '-beta' : ''}-${report.backend}-report.json`, JSON.stringify(report, null, 2))
for (const [k, built] of Object.entries(report.builtInPlay)) {
  const lamps = built.filter((b) => /headlamp/.test(b.what))
  console.log(`${report.backend} ${report.channel} ${k}: preview at entry ${report.previewAtEntry}; headlamp builds in play ${lamps.length}${lamps.length ? ' ' + JSON.stringify(lamps) : ''}; all builds in play ${built.length}${built.length ? ' ' + JSON.stringify(built) : ''}`)
}
for (const [k, l] of Object.entries(report.lamps)) console.log(`${report.backend} ${k}: lamps ${JSON.stringify(l)}`)
for (const f of report.frames) console.log(`${f.file} preview ${f.preview}, hour ${f.hour}, sun height ${f.sunHeight}, camera ${f.cameraAboveSea} m and vehicle ${f.vehicleAboveSea} m from the sea, draw calls ${f.calls}, triangles ${f.triangles}`)
const leaked = report.frames.filter((f) => !(f.preview > 0) && f.drawn && (f.drawn.housing > 0 || f.drawn.pods > 0 || f.drawn.glare > 0))
console.log(`frames with lamp instances left in the batch while the preview is off: ${leaked.length}${leaked.length ? ' ' + JSON.stringify(leaked.map((f) => f.file)) : ''}`)
console.log(`page and console errors: ${report.errors.length}${report.errors.length ? ' ' + JSON.stringify(report.errors) : ''}`)
process.exit(0)
