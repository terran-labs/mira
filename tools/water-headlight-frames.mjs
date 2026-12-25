/**
 * Night frames of headlights at the water (#277), and the shaders built while they change.
 *
 *   tools/heavy.sh node tools/water-headlight-frames.mjs <out> <name=checkout> [--webgl] [--sizes 1440x900,390x844]
 *
 * The checkout holds a `dist` (npm run build). On the Archipelago at night, with no bots and the
 * interface hidden, for each size:
 *   below    a hovercraft afloat with its lamps on, seen from 4 m under the water ahead of it,
 *            looking up: no beam in the air may show through the sea
 *   above    the same hovercraft from behind and above, its lamps across open water: glints on
 *            the crests, no lit patch on the surface
 *   seabed   a buggy held on the bed in shallow water, seen from under water beside it: its beam
 *            and the lit bed
 * Each is taken at the player's default lamp brightness and again at full (`-bright`), where a
 * fault that the default hides would show.
 *
 * Shader work (node graphs built and pipelines requested, as tools/gl-error-probe.mjs counts
 * them) is counted from the first settled night frame to the end: across the lamps going off
 * and on, the camera going under the surface and back, and every pose above.
 * 390x844 is a touch phone (hasTouch, isMobile, DPR 2).
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const argv = process.argv.slice(2)
const flag = (n) => argv.includes(n)
const opt = (n, d) => { const i = argv.indexOf(n); return i >= 0 ? argv[i + 1] : d }
const out = argv[0]
const [name, dir] = (argv.slice(1).find((a) => a.includes('=') && !a.startsWith('--')) ?? '').split('=')
if (!out || !dir) { console.error('usage: water-headlight-frames.mjs <out> <name=checkout> [--webgl] [--sizes WxH,...]'); process.exit(2) }
const webgl = flag('--webgl')
const sizes = opt('--sizes', '1440x900,390x844').split(',').map((s) => { const [w, h] = s.split('x').map(Number); return { width: w, height: h } })
await mkdir(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
if (Number(execFileSync('lsof', ['-nP', `-iTCP:${port}`, '-sTCP:LISTEN', '-t']).toString().trim().split('\n')[0]) !== process.pid) throw new Error(`port ${port} is not ours`)
const report = { build: name, backend: webgl ? 'webgl2' : 'webgpu', frames: [], builtInPlay: {}, errors: [] }

/** Load the game with `vehicle`, at night, and start counting shader work once it has settled. */
async function open(viewport, vehicle) {
  const phone = viewport.width < viewport.height
  const ctx = await browser.newContext(phone ? { ...PHONE, viewport } : { viewport })
  const page = await ctx.newPage()
  page.on('pageerror', (e) => report.errors.push(`${vehicle} ${viewport.width}: ${e.message}`))
  await page.goto(`http://127.0.0.1:${port}/?autoplay=1&vehicle=${vehicle}&planet=archipelago&seed=4&room=whl${Date.now().toString(36)}&daydream=0${webgl ? '&webgl=1' : ''}`)
  await page.waitForFunction(() => window.mira?.game.tick > 30 && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  await checkProfile(page, phone, 'water-headlight-frames')
  await endArrival(page)
  const backend = await page.evaluate(() => {
    const s = window.mira
    s.game.quality.setAuto?.(false)
    // The hour first, then the stopped day: the other order leaves the hour the room had.
    s.params.set('bots.count', 0); s.params.set('sun.timeOfDay', 23); s.params.set('sun.dayLength', 0); s.params.set('daydream.seconds', 0)
    const canvas = s.game.canvas ?? document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (el !== canvas && !el.contains(canvas)) el.style.visibility = 'hidden'
    // The camera is put under the surface by hand: the lens rule would lift it clear.
    const fx = s.game.systems?.find?.((x) => x.waterline); if (fx) fx.applyLens = () => {}
    // Open water 5 to 7 m deep with at least 3 m of water for 40 m round: room for a beam, and a bed near enough to light.
    const height = s.params.get('water.waveHeight').value
    s.params.set('water.waveHeight', 0)
    const t = s.terrain, size = t.wrapSize ?? t.size, depth = (x, z) => t.liquidHeightAt(x, z) - t.heightAt(x, z)
    // Tried strictest first: the same spot on every load of this world.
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
    window.whlSpot = spot
    return s.game.renderer.backend.device ? 'webgpu' : 'webgl2'
  })
  if (backend !== report.backend) throw new Error(`asked for ${report.backend}, got ${backend}`)
  const spot = await page.evaluate(() => window.whlSpot)
  if (!spot) throw new Error('no open shallow water found')
  report.spot = spot
  return page
}

/** Count node graphs and pipelines built from now on (tools/gl-error-probe.mjs). */
async function countBuilds(page) {
  await page.evaluate(() => {
    const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
    const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
    window.__whlBuilt = []; window.__whlPhase = 'settle'
    const record = (what) => window.__whlBuilt.push({ phase: window.__whlPhase, what })
    b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { record('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
    b.createRenderPipeline = function (ro, ...args) { record('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
  })
}
const phase = (page, p) => page.evaluate((p) => { window.__whlPhase = p }, p)

/** Put the vehicle at the spot (`y` metres from the sea surface, or on the bed), heading along +x, and hold it if asked. */
async function place(page, where) {
  await page.evaluate(async (where) => {
    const s = window.mira, t = s.terrain, at = window.whlSpot
    const sea = t.liquidHeightAt(at.x, at.z), bed = t.heightAt(at.x, at.z)
    const y = where === 'bed' ? bed + 1.2 : sea + 1
    // Heading: forward is -z at heading 0; face +x.
    s.player.teleport({ x: at.x, y, z: at.z }, -Math.PI / 2)
    cancelAnimationFrame(window.whlHold ?? 0)
    if (where === 'bed') {
      // Let it settle on its wheels, then hold that pose: a buggy floats, and the frame is of one parked on the bed.
      const body = s.player.body
      const hold = () => {
        const p = body.translation()
        body.setTranslation({ x: at.x, y: Math.min(p.y, bed + 1.2), z: at.z }, true)
        body.setLinvel({ x: 0, y: Math.min(0, body.linvel().y), z: 0 }, true)
        body.setAngvel({ x: 0, y: 0, z: 0 }, true)
        window.whlHold = requestAnimationFrame(hold)
      }
      hold()
    }
  }, where)
  await page.waitForTimeout(1500)
  // Night here: the sun's height depends on where on the world the vehicle is, so the hour is
  // searched for, not assumed. The darkest whole hour, read from the sky a few frames after each is set.
  report.night = await page.evaluate(async () => {
    const s = window.mira, sky = s.game.scene.children.find((o) => 'sunDirection' in o)
    const frames = async (n) => { for (let i = 0; i < n; i++) await new Promise((r) => requestAnimationFrame(r)) }
    let best = { hour: 0, sunHeight: Infinity }
    for (let h = 0; h < 24; h++) { s.params.set('sun.timeOfDay', h); s.params.set('sun.dayLength', 0); await frames(8); const y = sky.sunDirection.value.y; if (y < best.sunHeight) best = { hour: h, sunHeight: +y.toFixed(3) } }
    s.params.set('sun.timeOfDay', best.hour); s.params.set('sun.dayLength', 0)
    return best
  })
  if (!(report.night.sunHeight < -0.2)) throw new Error(`no night found: ${JSON.stringify(report.night)}`)
  await page.waitForTimeout(4000)
}

/** Pose the camera for a view, relative to where the vehicle is and faces now. */
async function pose(page, view) {
  await page.evaluate((view) => {
    const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
    const o = s.player.object ?? s.player.vehicle?.object
    const p = o.position, f = new V(0, 0, -1).applyQuaternion(o.quaternion).setY(0).normalize(), r = new V(-f.z, 0, f.x)
    const sea = t.liquidHeightAt(p.x, p.z)
    let from, look
    if (view === 'below') {
      // Under the water ahead of the bow and to one side, looking back up at the craft and the air its lamps shine through.
      from = new V().copy(p).addScaledVector(f, 9).addScaledVector(r, 4).setY(sea - 4)
      look = new V().copy(p).addScaledVector(f, 3).setY(sea + 1)
    } else if (view === 'above') {
      from = new V().copy(p).addScaledVector(f, -9).addScaledVector(r, 3.5).setY(sea + 4.5)
      look = new V().copy(p).addScaledVector(f, 16).setY(sea)
    } else {
      // Under water beside and behind the buggy, a little over its roof, looking down its beam.
      from = new V().copy(p).addScaledVector(f, -7).addScaledVector(r, 4).setY(p.y + 2)
      look = new V().copy(p).addScaledVector(f, 10).setY(p.y - 0.5)
    }
    s.camera.setCinematicPose(from, look, 60)
  }, view)
  await page.waitForFunction(() => { const s = window.mira, c = s.camera.cinematic, cam = s.game.camera; return !c || (Math.hypot(cam.position.x - c.position.x, cam.position.z - c.position.z) < 0.05 && c.look.distanceTo(c.target) < 0.1) }, null, { timeout: 60000, polling: 250 }).catch(() => {})
  await page.waitForTimeout(2500)
}

async function shoot(page, viewport, view) {
  for (const [suffix, brightness] of [['', null], ['-bright', 1]]) {
    const before = await page.evaluate((b) => { const p = window.mira.params, was = p.get('light.headlightBrightness').value; if (b !== null) p.set('light.headlightBrightness', b); return was }, brightness)
    await page.waitForTimeout(600)
    const file = `${out}/${name}-${report.backend}-${viewport.width}x${viewport.height}-${view}${suffix}.png`
    await page.screenshot({ path: file })
    const state = await page.evaluate(() => { const s = window.mira, c = s.game.camera.position, p = (s.player.object ?? s.player.vehicle.object).position, t = s.terrain; const sky = s.game.scene.children.find((o) => 'sunDirection' in o); return { hour: +Number(s.params.get('sun.timeOfDay').value).toFixed(2), sunHeight: +(sky?.sunDirection?.value.y ?? NaN).toFixed(2), cameraAboveSea: +(c.y - t.liquidHeightAt(c.x, c.z)).toFixed(2), vehicleAboveSea: +(p.y - t.liquidHeightAt(p.x, p.z)).toFixed(2), vehicleAboveBed: +(p.y - t.heightAt(p.x, p.z)).toFixed(2) } })
    report.frames.push({ file, view, size: `${viewport.width}x${viewport.height}`, brightness: brightness ?? before, ...state })
    await page.evaluate((b) => window.mira.params.set('light.headlightBrightness', b), before)
  }
}

for (const viewport of sizes) {
  const key = `${viewport.width}x${viewport.height}`
  // The hovercraft: afloat, lamps across the water.
  let page = await open(viewport, 'hovercraft')
  await place(page, 'afloat')
  await pose(page, 'above')
  await countBuilds(page)
  await page.waitForTimeout(1500)
  await phase(page, 'above'); await shoot(page, viewport, 'above')
  await phase(page, 'lamps off and on')
  await page.evaluate(() => window.mira.params.set('light.headlights', false)); await page.waitForTimeout(1500)
  await page.evaluate(() => window.mira.params.set('light.headlights', true)); await page.waitForTimeout(1500)
  await phase(page, 'under the craft'); await pose(page, 'below'); await shoot(page, viewport, 'below')
  await phase(page, 'back above'); await pose(page, 'above')
  report.builtInPlay[`hovercraft ${key}`] = await page.evaluate(() => window.__whlBuilt.slice())
  await page.context().close()
  // The buggy: on the bed, lamps under water.
  page = await open(viewport, 'buggy')
  await place(page, 'bed')
  await pose(page, 'seabed')
  await countBuilds(page)
  await page.waitForTimeout(1500)
  await phase(page, 'seabed'); await shoot(page, viewport, 'seabed')
  await phase(page, 'lamps off and on')
  await page.evaluate(() => window.mira.params.set('light.headlights', false)); await page.waitForTimeout(1500)
  await page.evaluate(() => window.mira.params.set('light.headlights', true)); await page.waitForTimeout(1500)
  report.builtInPlay[`buggy ${key}`] = await page.evaluate(() => window.__whlBuilt.slice())
  await page.context().close()
}

await browser.close()
await app.close?.()
app.server.close()
await writeFile(`${out}/${name}-${report.backend}-report.json`, JSON.stringify(report, null, 2))
for (const [k, built] of Object.entries(report.builtInPlay)) console.log(`${report.backend} ${k}: built in play ${built.length}${built.length ? ' ' + JSON.stringify(built) : ''}`)
for (const f of report.frames) console.log(`${f.file} hour ${f.hour}, sun height ${f.sunHeight}, camera ${f.cameraAboveSea} m, vehicle ${f.vehicleAboveSea} m from the sea, ${f.vehicleAboveBed} m over the bed`)
if (report.errors.length) console.log('page errors:', report.errors)
process.exit(0)
