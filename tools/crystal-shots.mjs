/**
 * Seabed crystal captures (#314): the same crystal cluster with the translucent crystal preview
 * (`water.crystalTranslucency`) off and on, at desktop and phone size, on WebGPU and WebGL 2. A
 * capture for review, not a check.
 *
 *   tools/heavy.sh node tools/crystal-shots.mjs <built checkout> <out dir> [--world=alpine.4] [--sizes=desktop,phone] [--backends=webgpu,webgl] [--only=before,after] [--sheet=/tmp/sheet.png]
 *
 * Serves the checkout's production build itself (no server to start or stop) and loads it as
 * beta.localhost, so every other preview is at its beta value, as the owner sees it. The preview
 * is set in the address, so it is on (or off) from the first frame and its material is built
 * with the rest during entry. Per run: the cluster from a few metres at three times four seconds
 * apart (the inner light should have moved, the stone should not), its overlapping spires from
 * close, the seam where the spires leave their host rock, and the cluster at night at two
 * times. Each run reports console errors and what the GPU was asked to build after the first
 * frame of the cluster was on screen (none is right). Writes report.json and, with --sheet,
 * one image of every frame.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [dir = '.', out = '/tmp/mira-crystals-314', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const world = flag('world', 'alpine.4')
const sizes = flag('sizes', 'desktop,phone').split(','), backends = flag('backends', 'webgpu,webgl').split(',')
const states = flag('only', 'before,after').split(','), sheet = flag('sheet', '')
/** Seconds between two frames of the same view. */
const GAP_MS = 4000
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('crystal-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** Count what the GPU is asked to build from now on. */
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (gl) {
      // WebGL 2: a program is its pipeline, a shader its module.
      window.gpuBuilt = { modules: 0, pipelines: 0, backend: 'webgl2' }
      for (const [fn, key] of [['createShader', 'modules'], ['createProgram', 'pipelines']]) {
        const original = gl[fn].bind(gl)
        gl[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
      }
      return
    }
    window.gpuBuilt = { modules: 0, pipelines: 0, backend: device ? 'webgpu' : 'none' }
    if (!device) return
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
    }
  }
  /** The largest crystal cluster at about the depth of the owner's frame (46 m), not in the abyss. */
  window.findCrystal = () => {
    const inst = s.terrain.benthic.layout?.instances
    if (!inst) return null
    const sea = s.terrain.liquidLevelAt?.(0, 0)
    let best = null, count = 0
    for (let i = 0; i < inst.length; i += 7) {
      if (inst[i + 5] !== 10) continue
      count++
      // Not near the edge of the tile: the world repeats there, and a buggy parked across the
      // seam carries the camera a whole tile away.
      if (Math.max(Math.abs(inst[i]), Math.abs(inst[i + 2])) > s.terrain.data.size / 2 - 160) continue
      const f = { x: inst[i], y: inst[i + 1], z: inst[i + 2], scale: inst[i + 3], yaw: inst[i + 4], girth: inst[i + 6] }
      const depth = (Number.isFinite(sea) ? sea : 0) - f.y
      const score = f.scale * 3 - Math.abs(depth - 40) * 0.06
      if (!best || score > best.score) best = { ...f, depth, score }
    }
    return best && { ...best, count, size: 6.8 * best.scale }
  }
  /** What the reef draws its crystals with, for the report. */
  window.crystalMeshes = () => {
    const out = { spires: 0, transparent: 0, orders: [] }
    s.game.scene.traverse((o) => {
      if (o.name !== 'benthic-crystal') return
      out.spires++
      if (o.material.transparent) out.transparent++
      if (!out.orders.includes(o.renderOrder)) out.orders.push(o.renderOrder)
    })
    return out
  }
  /** Stand `dist` metres from the cluster on its sunlit side, `eye` metres above its foot, looking `look` metres up it. */
  window.lookAtCrystal = (t, dist, eye, look, fov) => {
    const ground = (x, z) => s.terrain.heightAt(x, z)
    // One bearing for every frame of every run, so before and after are the same view.
    const b = { x: -0.72, z: -0.69 }
    const cx = t.x + b.x * dist, cz = t.z + b.z * dist
    const position = new V(cx, Math.max(ground(cx, cz) + 2.2, t.y + eye), cz)
    // The buggy well out of frame, so its wake and lamps leave the cluster alone.
    const px = t.x + b.x * (dist + 45), pz = t.z + b.z * (dist + 45)
    s.player.teleport(new V(px, ground(px, pz) + 1, pz), 0)
    s.game.input.external.brakes = true
    s.camera.setCinematicPose(position, new V(t.x, t.y + look, t.z), fov)
    // The world repeats: the camera may stand on another image of the same place.
    const c = s.game.camera.position, size = s.terrain.data.size, wrap = (d) => d - size * Math.round(d / size)
    return { x: +position.x.toFixed(1), y: +position.y.toFixed(1), z: +position.z.toFixed(1), off: +Math.hypot(wrap(c.x - position.x), c.y - position.y, wrap(c.z - position.z)).toFixed(2) }
  }
}

const app = await serveStable({ dir, port: 0 })
const port = app.server.address().port
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let subject = null
let failed = false
try {
  for (const size of sizes) for (const backend of backends) for (const state of states) {
    const phone = size === 'phone', on = state === 'after'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // A beta page posts its event beacon to /e, which this static server refuses (405). That
    // is this tool's server, not the game: counted apart, and every other error is kept.
    let beacons = 0
    page.on('console', (m) => {
      if (m.type() !== 'error') return
      const url = m.location()?.url ?? ''
      if (/\/e\?k=/.test(url) && /405/.test(m.text())) { beacons++; return }
      errors.push(`console: ${m.text()}${url ? ` (${url})` : ''}`)
    })
    // Alone in the world: the address sets the world's settings.
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    await page.goto(`http://beta.localhost:${port}/?autoplay=1&vehicle=buggy&world=${world}~water.crystalTranslucency=${on ? 1 : 0}&gfx=${phone ? 2 : 4}&daydream=0${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10 && window.mira.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
    await checkProfile(page, phone, 'crystal-shots')
    await endArrival(page)
    await page.evaluate(helpers)
    const setting = await page.evaluate(() => {
      const s = window.mira
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      // One time of day everywhere: by default the hour turns with the place on the tile.
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
      s.params.set('weather.storminess', 0)
      // The murk focus keeps the vehicle sharp and softens what is far from it. The buggy is
      // parked out of frame here, so the focus is opened up to keep the crystals sharp.
      s.params.set('post.underwaterFocusNear', 40); s.params.set('post.underwaterFocusFar', 150)
      s.game.quality?.setAuto?.(false)
      window.hideUi()
      const value = (id) => { const p = s.params.get(id); return p?.value ?? p }
      return { preview: value('water.crystalTranslucency'), host: location.hostname, backend: s.game.renderer.backend?.constructor?.name, level: s.game.quality?.governor?.level }
    })
    await ticks(page, 300)
    subject ??= await page.evaluate(() => window.findCrystal())
    if (!subject) throw new Error(`no crystal cluster on ${world}`)
    const t = subject, shots = []
    const shoot = async (view) => {
      const path = `${out}/${size}-${backend}-${state}-${view}.png`
      await page.screenshot({ path })
      shots.push(path)
    }
    // The opening of a first visit holds the camera for a while: ask until the camera is where it was put.
    const stand = async (dist, eye, look, fov) => {
      for (let tries = 0; tries < 60; tries++) {
        const placed = await page.evaluate(([t, dist, eye, look, fov]) => window.lookAtCrystal(t, dist, eye, look, fov), [t, dist, eye, look, fov])
        await ticks(page, 20)
        const held = await page.evaluate(([t, dist, eye, look, fov]) => window.lookAtCrystal(t, dist, eye, look, fov), [t, dist, eye, look, fov])
        // The camera keeps its own clearance over the bed, so it may stand a little higher than asked.
        if (held.off < 2.5) return placed
        if (tries % 10 === 9) console.log(`  waiting for the camera: ${JSON.stringify(held)} ${JSON.stringify(await page.evaluate(() => { const s = window.mira, c = s.game.camera.position; return { cam: [Math.round(c.x), Math.round(c.y), Math.round(c.z)], playing: s.shell.playing, transitioning: s.shell.transitioning, tick: s.game.tick } }))}`)
      }
      throw new Error('the camera never took the capture pose')
    }
    const wide = () => stand(Math.max(8, t.size * (phone ? 2.0 : 1.5)), t.size * 0.4, t.size * 0.45, phone ? 60 : 52)
    // Let the camera settle and the patches near it draw.
    const camera = await wide()
    await ticks(page, 260)
    await wide()
    await ticks(page, 10)
    await shoot('wide-0s')
    const meshes = await page.evaluate(() => window.crystalMeshes())
    // Counted from here: everything this view needs has been on screen.
    await page.evaluate(() => window.countBuilds())
    await page.waitForTimeout(GAP_MS)
    await shoot('wide-4s')
    await page.waitForTimeout(GAP_MS)
    await shoot('wide-8s')
    // The spires where they cross one another, and the seam where they leave the rock.
    await stand(t.size * 0.75, t.size * 0.55, t.size * 0.5, phone ? 56 : 46)
    await ticks(page, 90)
    await shoot('spires')
    await stand(t.size * 0.6, t.size * 0.22 + 0.5, t.size * 0.14, phone ? 54 : 44)
    await ticks(page, 90)
    await shoot('seam')
    const built = await page.evaluate(() => ({ ...window.gpuBuilt }))
    // After dark, when the seabed's own light carries the frame. Counted apart: night wakes lamps and stars.
    await page.evaluate(() => window.mira.params.set('sun.timeOfDay', 23.5))
    await wide()
    await ticks(page, 240)
    await shoot('night-0s')
    await page.waitForTimeout(GAP_MS)
    await shoot('night-4s')
    const row = { size, backend, state, setting, subject: { depth: +t.depth.toFixed(1), scale: +t.scale.toFixed(2), clusters: t.count }, camera, meshes, built, errors: errors.slice(0, 8), beaconsRefused: beacons, shots }
    report.push(row)
    if (errors.length || built.modules || built.pipelines) failed = true
    console.log(`RUN ${size} ${backend} ${state} preview=${setting.preview} host=${setting.host} backend=${setting.backend} level=${setting.level} depth=${row.subject.depth} meshes=${JSON.stringify(meshes)} built=${JSON.stringify(built)} errors=${errors.length} beaconsRefused=${beacons} frames=${shots.length}`)
    for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
    await page.close()
  }
  if (sheet) {
    // Every frame on one page: a row for each run, before above after.
    const page = await browser.newPage({ viewport: { width: 1600, height: 900 }, deviceScaleFactor: 1 })
    const rows = report.map((r) => `<section><h2>${r.size} · ${r.backend} · ${r.state} (preview ${r.setting.preview}) · built ${r.built.modules}/${r.built.pipelines} · errors ${r.errors.length}</h2><div>${
      r.shots.map((p) => `<figure><img src="http://127.0.0.1:${port}/__shot/${encodeURIComponent(p)}" style="height:${r.size === 'phone' ? 420 : 260}px"><figcaption>${p.split('/').pop().replace('.png', '')}</figcaption></figure>`).join('')}</div></section>`).join('')
    await page.route('**/__shot/**', (route) => route.fulfill({ path: decodeURIComponent(new URL(route.request().url()).pathname.slice('/__shot/'.length)) }))
    await page.setContent(`<style>body{margin:12px;background:#0b0d10;color:#dfe6ee;font:13px system-ui}h2{font-size:14px;margin:14px 0 6px}div{display:flex;gap:6px}figure{margin:0}figcaption{font-size:11px;opacity:.7}img{display:block}</style>${rows}`, { waitUntil: 'load' })
    await page.waitForFunction(() => [...document.images].every((i) => i.complete && i.naturalWidth > 0), null, { timeout: 60000 })
    await page.screenshot({ path: sheet, fullPage: true })
    console.log(`sheet ${sheet}`)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify({ world, subject, report }, null, 2))
  await browser.close()
  await app.close()
}
process.exit(failed ? 1 : 0)
