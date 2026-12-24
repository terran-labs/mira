/**
 * World arch (#993) review frames: each look of the monolith standing on a world, with a buggy
 * parked beside it for scale. A capture for review, not a blocking check.
 *
 *   node tools/dev/world-arch/monolith-shots.mjs <out dir> [planet:seed,...] [desktop,phone] [0,1,2]
 *
 * Starts its own Vite dev server (the arch is not wired into the game yet, so the page imports
 * `src/world/arch/archMesh.ts` itself and adds the arch to the running scene), takes the frames
 * and stops the server by the process id it started. The whole job gives up after 40 minutes.
 *
 * Per world and screen size: one page; per look: day and dusk, a wide frame and a close one.
 * The HUD and every other DOM layer are hidden. The buggy is parked on the ground and left four
 * seconds to settle before the first frame of each look. Writes shots.json beside the PNGs with
 * triangle counts, draw calls and the shader modules and pipelines each switch built (after the
 * first build every switch should build none).
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [outArg = '/tmp/world-arch-monolith', worldsArg = 'alpine:1,desert:1,archipelago:1', sizesArg = 'desktop,phone', looksArg = '0,1,2', hoursArg] = process.argv.slice(2)
// NEXUS_OUT, when set, is where the frames go; pass `-` for the first argument then.
const out = process.env.NEXUS_OUT || outArg
const SIZES = { desktop: { width: 1440, height: 900, scale: 1 }, phone: { width: 412, height: 915, scale: 2 } }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
// 18.6 is full night on Alpine (first pass, 24 December), so dusk is tried earlier and night kept.
const HOURS = (hoursArg ?? 'day:14,dusk:17.3,night:18.6').split(',').map(h => { const [label, hour] = h.split(':'); return [label, Number(hour)] })
const LOOK_NAMES = ['trilithon', 'obelisks', 'slab']
const looks = looksArg.split(',').map(Number)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('monolith-shots: deadline reached, giving up'); stopServer(); process.exit(2) }, 40 * 60 * 1000).unref()

// A runner that already serves the game hands its address in NEXUS_URL: no server is started then.
const given = process.env.NEXUS_URL
const port = 5600 + Math.floor(Math.random() * 300)
const base = given ? (given.endsWith('/') ? given : `${given}/`) : `http://127.0.0.1:${port}/`
// Vite's own entry, not npx, so the recorded process id is the server itself.
const server = given ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: 'ignore' })
const serverPid = server?.pid
function stopServer() { try { if (serverPid) process.kill(serverPid) } catch { /* already gone */ } }
for (let i = 0; ; i++) {
  try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
  if (i > 120) { console.log('monolith-shots: the dev server did not start'); stopServer(); process.exit(2) }
  await new Promise(r => setTimeout(r, 500))
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** Runs in the page: choose a site, once per page. Dry worlds get level ground, a wet one a shallow off a shore. */
const chooseSite = async ({ wet }) => {
  const s = window.mira
  const h = (x, z) => s.terrain.heightAt(x, z)
  const liquid = (x, z) => s.terrain.liquidHeightAt?.(x, z) ?? -Infinity
  const start = s.player.position ?? s.game.camera.position
  let best = null
  for (let r = 60; r <= 900 && !best; r += 30) {
    for (let a = 0; a < 24 && !best; a++) {
      const x = start.x + Math.cos(a * 0.2618) * r, z = start.z + Math.sin(a * 0.2618) * r
      const y = h(x, z), sea = liquid(x, z)
      if (!Number.isFinite(y)) continue
      if (wet) {
        if (!(sea - y > 1.5 && sea - y < 4)) continue
        // A shore 25 to 80 m away in some direction: the arch faces it.
        for (let d = 0; d < 16 && !best; d++) {
          const nx = Math.sin(d * 0.3927), nz = Math.cos(d * 0.3927)
          for (let t = 25; t <= 80; t += 5) {
            if (h(x + nx * t, z + nz * t) > liquid(x + nx * t, z + nz * t) + 0.6) { best = { x, z, y: sea + 1, nx, nz, wet: true }; break }
          }
        }
      } else {
        if (sea > y - 1.5) continue
        let lo = y, hi = y
        for (let k = 0; k < 12; k++) {
          const q = h(x + Math.cos(k * 0.5236) * 22, z + Math.sin(k * 0.5236) * 22)
          lo = Math.min(lo, q); hi = Math.max(hi, q)
        }
        if (hi - lo < 2.2) best = { x, z, y: hi + 0.3, nx: 0, nz: 1, wet: false }
      }
    }
  }
  if (!best) throw new Error('no site found')
  window.archSite = best
  window.archMod = await import('/src/world/arch/archMesh.ts')
  window.archGlyphs = await import('/src/world/arch/archGlyphs.ts')
  const tick = () => { window.archBuilt?.update(1 / 60); requestAnimationFrame(tick) }
  requestAnimationFrame(tick)
  return best
}

/** Runs in the page: face the site for this hour, build the look there and park the buggy. */
const stand = ({ look, worldLook, name, towardSun }) => {
  const s = window.mira, site = window.archSite, V = s.game.camera.position.constructor
  if (!site.wet) {
    // By day the front takes the sun; at dusk the camera looks through the door at it.
    let sun = { x: 0, z: 1 }
    s.game.scene.traverse(o => { if (o.isDirectionalLight && o.intensity > 0) sun = { x: o.position.x - o.target.position.x, z: o.position.z - o.target.position.z } })
    const len = Math.hypot(sun.x, sun.z) || 1, sign = towardSun ? -1 : 1
    site.nx = (sun.x / len) * sign; site.nz = (sun.z / len) * sign
  }
  const yaw = Math.atan2(site.nx, site.nz)
  // Local (right, n) to world: +z is n, +x is the right of a driver coming in.
  const world = (lx, lz) => ({ x: site.x + lx * Math.cos(yaw) + lz * Math.sin(yaw), z: site.z - lx * Math.sin(yaw) + lz * Math.cos(yaw) })
  const ground = (lx, lz) => { const p = world(lx, lz); return s.terrain.heightAt(p.x, p.z) - site.y }
  const before = window.archBuilt
  const material = before?.material
  before?.dispose()
  const t0 = performance.now()
  const built = window.archMod.buildArch(look, {
    look: worldLook, designation: window.archGlyphs.archDesignation(name, 98), wet: site.wet, ground,
  }, material)
  const buildMs = +(performance.now() - t0).toFixed(1)
  built.seat(site.x, site.y + 5.5, site.z, yaw)
  built.setDestinationIndex(3)
  s.game.scene.add(built.group)
  window.archBuilt = built
  window.archWorld = world
  // The buggy on the ground beside the forecourt (on the shore beside the causeway's end when wet).
  let car = world(-23, 12)
  if (site.wet) for (let t = 20; t < 120; t += 2) { const p = world(-9, t); if (s.terrain.heightAt(p.x, p.z) > site.y - 0.4) { car = p; break } }
  const gy = Math.max(s.terrain.heightAt(car.x, car.z), s.terrain.liquidHeightAt?.(car.x, car.z) ?? -Infinity)
  s.player.teleport(new V(car.x, gy + 1.1, car.z), Math.atan2(car.x - site.x, car.z - site.z))
  return { site, yaw, buildMs, triangles: built.triangles, top: built.top, colliders: built.colliders.length }
}

/** Runs in the page: aim the camera. `wide` shows the surroundings, `close` the weathering and the plate. */
const aim = ({ shot, look }) => {
  const s = window.mira, site = window.archSite, V = s.game.camera.position.constructor
  const spec = shot === 'wide'
    ? { cam: site.wet ? [-26, 5, 78] : [-17, 3.2, 50], at: [0, 6, 0], fov: 50 }
    : { cam: look === 1 ? [-15, 2.4, 13] : [-9, 2.2, 15], at: look === 1 ? [-10, 4, 3] : [-3, 13.5, 2], fov: 46 }
  const c = window.archWorld(spec.cam[0], spec.cam[2]), t = window.archWorld(spec.at[0], spec.at[2])
  const floor = Math.max(s.terrain.heightAt(c.x, c.z), s.terrain.liquidHeightAt?.(c.x, c.z) ?? -Infinity) + 1.5
  s.camera.setCinematicPose(new V(c.x, Math.max(floor, site.y + spec.cam[1]), c.z), new V(t.x, site.y + spec.at[1], t.z), spec.fov)
}

// Chrome: a running one over CHROME_CDP (a DevTools address), else the binary at CHROME_PATH,
// else the installed Chrome channel.
const chromeArgs = ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', ...(process.platform === 'darwin' ? ['--use-angle=metal'] : [])]
const browser = process.env.CHROME_CDP
  ? await chromium.connectOverCDP(process.env.CHROME_CDP)
  : await chromium.launch({ headless: true, args: chromeArgs, ...(process.env.CHROME_PATH ? { executablePath: process.env.CHROME_PATH } : { channel: 'chrome' }) })
const report = []
const WORLD_LOOK = { volcanic: 0, desert: 1, alpine: 2, archipelago: 3, ice: 4, obsidian: 5, badlands: 6, moon: 7, swamp: 8, ares: 9 }
const WORLD_NAME = { alpine: 'Velmora', ares: 'Mars', archipelago: 'Ostrathe IV', ice: 'Caldune', swamp: 'Nymara', volcanic: 'Kalraith', moon: 'Selune', desert: 'Zanthe', obsidian: 'Morvane', badlands: 'Torrith' }
try {
  for (const spec of worldsArg.split(',')) {
    const [planet, seed] = spec.split(':')
    for (const sizeName of sizesArg.split(',')) {
      const size = SIZES[sizeName]
      // A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
      const page = await browser.newPage({
        viewport: { width: size.width, height: size.height }, deviceScaleFactor: size.scale,
        ...(sizeName === 'phone' ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}),
      })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 240000 })
      const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      const wanted = sizeName === 'phone' ? 'mobile' : profile
      if (profile !== wanted) throw new Error(`${planet} ${sizeName}: the page runs the ${profile} profile, not mobile; its frames would be mislabelled`)
      console.log(`${planet}:${seed} ${sizeName} profile ${profile}`)
      await page.evaluate(() => {
        const s = window.mira
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
        const device = s.game.renderer.backend?.device
        window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device }
        if (device) for (const [name, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
          const original = device[name].bind(device)
          device[name] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
        }
      })
      const site = await page.evaluate(chooseSite, { wet: planet === 'archipelago' })
      console.log(`${planet}:${seed} ${sizeName} site ${JSON.stringify(site)}`)
      for (const [label, hour] of HOURS) {
        await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
        await ticks(page, 60)
        for (const look of looks) {
          const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
          const standing = { look, worldLook: WORLD_LOOK[planet], name: WORLD_NAME[planet] ?? planet, towardSun: label !== 'day' }
          await page.evaluate(stand, standing)
          await ticks(page, 30)
          // Twice: on the first pass of a page the game's own arrival can still move the buggy back.
          const placed = await page.evaluate(stand, standing)
          await page.evaluate(aim, { shot: 'wide', look })
          // Four seconds for the buggy to come to rest before any frame of this look.
          await ticks(page, 240)
          const rest = await page.evaluate(() => { const v = window.mira.player.velocity ?? window.mira.player.body?.linvel?.(); return v ? Math.hypot(v.x, v.y, v.z) : null })
          for (const shot of ['wide', 'close']) {
            await page.evaluate(aim, { shot, look })
            await ticks(page, 90)
            const file = `${out}/${planet}-${sizeName}-${label}-${LOOK_NAMES[look]}-${shot}.png`
            await page.screenshot({ path: file })
            report.push({ file, planet, seed, size: sizeName, label, look, shot })
            console.log(file)
          }
          // Draw calls with the arch shown and hidden, then what the cheap switches build.
          const stats = await page.evaluate(async () => {
            const s = window.mira, a = window.archBuilt, info = s.game.renderer.info
            const frame = () => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))
            await frame(); const shown = info.render.drawCalls
            a.group.visible = false; await frame(); const hidden = info.render.drawCalls
            a.group.visible = true
            const built0 = { ...window.gpuBuilt }
            a.setDestinationIndex(7, 0.5); a.pulsePlate(1); await frame()
            a.selectLod(300); await frame(); a.selectLod(900); await frame(); a.selectLod(10); await frame()
            a.setDestinationIndex(3)
            return { drawCallsWithArch: shown, drawCallsWithout: hidden, switchModules: window.gpuBuilt.modules - built0.modules, switchPipelines: window.gpuBuilt.pipelines - built0.pipelines }
          })
          const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
          const row = { planet, seed, size: sizeName, label, look: LOOK_NAMES[look], ...placed, buggySpeedAtFirstFrame: rest, ...stats, buildModules: after.modules - before.modules, buildPipelines: after.pipelines - before.pipelines, counted: after.counted, errors: errors.splice(0) }
          report.push(row)
          console.log(`RESULT ${planet} ${sizeName} ${label} ${LOOK_NAMES[look]} triangles=${placed.triangles.join('/')} buildMs=${placed.buildMs} colliders=${placed.colliders} draws=${stats.drawCallsWithArch - stats.drawCallsWithout} switchPipelines=${stats.switchPipelines} switchModules=${stats.switchModules} buildPipelines=${row.buildPipelines} buggySpeed=${rest} errors=${row.errors.length}`)
          for (const e of row.errors) console.log(`  ${e.slice(0, 300)}`)
        }
      }
      await page.close()
    }
  }
} finally {
  await writeFile(`${out}/shots.json`, JSON.stringify(report, null, 1))
  await browser.close()
  stopServer()
}
