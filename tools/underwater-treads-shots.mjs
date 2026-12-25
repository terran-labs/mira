/**
 * Tyre mark captures for issue #331: a buggy driven along a sea bed about 5 m down on the
 * Desert and the Archipelago, and over dry Desert sand, at desktop and phone size on WebGPU and
 * WebGL 2. A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/underwater-treads-shots.mjs <built checkout> <out dir> <label> [backends] [planet] [params JSON]
 *
 * Serves the checkout's production build itself, so nothing is left running. Counts console
 * errors and every node graph and pipeline built after entry (the build-in-view rule,
 * docs/PERFORMANCE-STANDARDS.md), and writes <label>-shots.json beside the PNGs. Run it on two
 * checkouts with two labels for a before and after.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', out = '/tmp/mira331-frames', label = 'after', backendArg = 'webgpu,webgl', worldArg = '', paramArg = '{}'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('underwater-treads-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const WORLDS = [{ planet: 'desert', seed: 4, dry: true }, { planet: 'archipelago', seed: 17, dry: false }]
const SIZES = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** A straight run over sand: under 4 to 6 m of water (`wet`), or well clear of any. Runs in the page. */
const findRun = ({ wet, length }) => {
  const t = window.mira.terrain, half = t.data.size * 0.45
  const depth = (x, z) => (t.liquidHeightAt?.(x, z) ?? -Infinity) - t.heightAt(x, z)
  const ok = (x, z) => {
    if (t.surfaceAt(x, z) !== 'sand') return false
    const d = depth(x, z)
    return wet ? d > 3.5 && d < 6 && t.liquidKindAt(x, z) === 'water' : d < -3
  }
  let best = null
  for (let x = -half; x <= half; x += 24) for (let z = -half; z <= half; z += 24) {
    if (!ok(x, z)) continue
    for (let a = 0; a < 8; a++) {
      const h = a * Math.PI / 4, dx = -Math.sin(h), dz = -Math.cos(h)
      let good = true, rough = 0, last = t.heightAt(x, z)
      for (let s = 4; s <= length && good; s += 4) {
        const px = x + dx * s, pz = z + dz * s, y = t.heightAt(px, pz)
        good = ok(px, pz); rough += Math.abs(y - last); last = y
      }
      if (good && (!best || rough < best.rough)) best = { x, z, heading: h, rough, depth: depth(x, z) }
    }
  }
  return best
}

/** Put the buggy at the start of a run and hold the throttle. Runs in the page. */
const startRun = ({ run, throttle }) => {
  const s = window.mira, V = s.game.camera.position.constructor
  clearInterval(window.__drive); clearInterval(window.__aim)
  s.camera.clearCinematicPose?.(0)
  s.player.teleport(new V(run.x, s.terrain.heightAt(run.x, run.z) + 0.9, run.z), run.heading)
  window.__drive = setInterval(() => { s.game.input.external.y = throttle; s.game.input.external.x = 0 }, 16)
}

/**
 * Aim the camera at the track just laid. The camera eases to a pose over a few seconds, so the
 * views of the buggy itself follow it (re-aimed every 50 ms) and the views of its track stand
 * still while it drives on. Runs in the page.
 */
const pose = ({ run, view }) => {
  const s = window.mira, V = s.game.camera.position.constructor, p = s.player.object.position
  const ground = (x, z) => s.terrain.heightAt(x, z)
  clearInterval(window.__aim)
  let position
  const aim = () => {
    // Along the track actually driven (a buoyant buggy drifts off the planned line): from the
    // buggy back toward where the run began.
    let bx = run.x - p.x, bz = run.z - p.z
    const bl = Math.hypot(bx, bz) || 1
    bx /= bl; bz /= bl
    const sx = bz, sz = -bx
    // `back` metres behind the buggy along its track, `side` metres to one side, `up` above the ground there.
    const at = (back, side, up) => { const x = p.x + bx * back + sx * side, z = p.z + bz * back + sz * side; return new V(x, ground(x, z) + up, z) }
    let target, fov = 55
    // Standing on the track behind the buggy, looking along it as the buggy drives off into the distance.
    if (view === 'back') { position = at(14, 1.3, 1.7); target = at(-30, 0, 0.4) }
    // Beside the track, looking across it and along it into the distance.
    else if (view === 'across') { position = at(12, 7, 2.3); target = at(-22, -2, 0.2) }
    // Beside the wheels: what they stir up. The eased camera trails a moving aim by about half a
    // second, so both followed views are aimed that far ahead of where they should settle.
    else if (view === 'wheels') { position = at(-3, 5.5, 1.1); target = at(-2.5, 0, 0.5); fov = 50 }
    // Over the fresh track just behind the wheels: the groove close up.
    else { position = at(0.4, 0.5, 1.5); target = at(4, 1.0, 0); fov = 45 }
    s.camera.setCinematicPose(position, target, fov)
  }
  aim()
  if (view === 'wheels' || view === 'close') window.__aim = setInterval(aim, 50)
  const q = s.player.body.linvel()
  let marks = -1
  s.game.scene.traverse(o => { if (o.userData?.ribbon?.capacity === 1024) marks = o.userData.ribbon.used })
  return { speed: +Math.hypot(q.x, q.y, q.z).toFixed(1), above: +(p.y - ground(p.x, p.z)).toFixed(2), grounded: s.player.wheelsGrounded ?? null, marks, cameraDepth: +((s.terrain.liquidHeightAt?.(position.x, position.z) ?? -Infinity) - position.y).toFixed(1) }
}

const app = await serveStable({ dir, port: 0 })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = { label, dir, shots: [], pages: [] }
let failed = false
try {
  // A page of its own for each size: a desktop page made narrow still runs the desktop game (#1135).
  for (const backend of backendArg.split(',')) for (const world of WORLDS) for (const size of Object.keys(SIZES)) {
    if (worldArg && world.planet !== worldArg) continue
    const page = await browser.newPage({ ...(size === 'phone' ? PHONE : {}), viewport: SIZES[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.goto(`http://127.0.0.1:${app.server.address().port}/?autoplay=1&vehicle=buggy&planet=${world.planet}&seed=${world.seed}&gfx=4&daydream=0&room=t331-${label}-${backend}-${size}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10 && window.mira.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, size === 'phone', 'underwater-treads-shots')
    await endArrival(page)
    const start = await page.evaluate((extra) => {
      const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
      window.__built = []
      const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
      b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
      b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
      s.game.quality.setAuto(false)
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      for (const [id, value] of Object.entries(extra)) s.params.set(id, value)
      s.params.set('sun.timeOfDay', 13); s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('weather.storminess', 0)
      const canvas = document.querySelector('canvas')
      for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      return { backend: b.constructor?.name, level: s.game.quality.governor.level, size: s.terrain.data.size }
    }, JSON.parse(paramArg))
    console.log(`${label} ${backend} ${world.planet}:${world.seed} ${size} start ${JSON.stringify(start)}`)
    await ticks(page, 120)
    const scenes = [{ name: `${world.planet}-seabed`, wet: true, views: ['wheels', 'close', 'back', 'across'] }]
    if (world.dry) scenes.push({ name: `${world.planet}-dry`, wet: false, views: ['close', 'back'] })
    for (const scene of scenes) {
      // The longest straight run the world has: the Desert's sea is small.
      let run = null
      for (const length of scene.wet ? [150, 110, 80] : [260, 180]) if (!run) run = await page.evaluate(findRun, { wet: scene.wet, length })
      if (!run) { failed = true; console.log(`${scene.name}: no run found`); continue }
      console.log(`${scene.name}: run ${JSON.stringify(run)}`)
      await page.evaluate(startRun, { run, throttle: 0.8 })
      // Long enough to lay a track that reaches into the distance, short enough to still be on the run.
      await page.waitForTimeout(scene.wet ? 5000 : 4000)
      for (const view of size === 'phone' ? scene.views.filter(v => v !== 'close' || !scene.wet) : scene.views) {
        const state = await page.evaluate(pose, { run, view })
        // The camera's ease to a pose, and for a standing view the buggy's drive on into the distance.
        await page.waitForTimeout(3200)
        const file = `${out}/${label}-${backend}-${scene.name}-${size}-${view}.png`
        await page.screenshot({ path: file })
        report.shots.push({ file, backend, scene: scene.name, size, view, ...state })
        console.log(`${file} ${JSON.stringify(state)}`)
      }
      await page.evaluate(() => { clearInterval(window.__drive); clearInterval(window.__aim); window.mira.camera.clearCinematicPose?.(0) })
    }
    const built = await page.evaluate(() => window.__built)
    report.pages.push({ backend, world: world.planet, size, renderer: start.backend, errors, built })
    console.log(`${label} ${backend} ${world.planet} ${size}: console errors ${errors.length}, built after entry ${built.length}`)
    for (const e of errors) console.log(`  ${e.slice(0, 300)}`)
    for (const b of built) console.log(`  ${b}`)
    // Builds are reported, not failed on: this tool teleports across the map, which
    // play does not. Compare the list with a run on main.
    if (errors.length) failed = true
    await page.close()
  }
} finally {
  await writeFile(`${out}/${label}-shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
  await app.close()
}
process.exit(failed ? 1 : 0)
