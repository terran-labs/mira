/**
 * Cave foundation captures (#288): the prototype cavern from outside, from over its roof, down
 * its tunnel, in its chamber and looking back out, a scripted drive in and out again, and each
 * spring cave of a world from downhill, with `terrain.caves` on and off. A capture for review,
 * not a check.
 *
 *   tools/heavy.sh node tools/cave-shots.mjs <built checkout> <out dir> [--worlds=volcanic.3,badlands.3] [--only=desktop-webgpu,phone-webgl] [--off] [--no-drive]
 *
 * The page is opened on beta.localhost, which the game reads as the beta channel
 * (shared/channel.ts), so every preview is at its beta default as a player on beta has it.
 * Per world, backend (WebGPU, WebGL 2) and size (1440x900, 390x844): the frames, the node
 * graphs and pipelines built after entry (none is right), the cavern's triangle counts and
 * build time, the drive's result and the page's errors, in report.json beside the PNGs.
 * `--off` adds the same outside views with `terrain.caves` 0 on desktop WebGPU, to compare.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [dir = '.', out = '/tmp/pico/caves-288', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const worlds = flag('worlds', 'volcanic.3,badlands.3').split(',')
const only = flag('only', 'desktop-webgpu,desktop-webgl,phone-webgpu,phone-webgl').split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('cave-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page: the views of this world's cavern and spring caves, from its terrain data. */
const planViews = () => {
  const t = window.mira.terrain, data = t.data
  const views = []
  const ground = (x, z) => t.heightAt(x, z)
  const c = data.caverns?.[0]
  if (c) {
    const at = (s, lt) => [c.x + s * c.dirX - lt * c.dirZ, c.z + s * c.dirZ + lt * c.dirX]
    const bend = (s) => { const k = Math.min(1, Math.max(0, (s - c.length * 0.2) / (c.length * 0.7))); return c.bend * k * k * (3 - 2 * k) }
    const pose = (name, from, to) => views.push({ name, camera: from, target: to })
    const floor = (s) => c.y - 0.02 * Math.min(c.length, Math.max(0, s))
    {
      // The approach: from down the slope and a little to one side, looking at the portal.
      const [x, z] = at(-46, 14), [tx, tz] = at(c.portal, 0)
      pose('cavern-approach', [x, Math.max(ground(x, z) + 3, c.y + 5), z], [tx, c.y + 3, tz])
      const [x2, z2] = at(-20, -5)
      pose('cavern-portal', [x2, Math.max(ground(x2, z2) + 2.2, c.y + 2.4), z2], [tx, c.y + 2.6, tz])
      // The join of the portal's rock and the slope beside it, close.
      const [x3, z3] = at(-9, 17), [tx3, tz3] = at(c.portal + 1, 7)
      pose('cavern-collar-side', [x3, Math.max(ground(x3, z3) + 2.5, c.y + 6), z3], [tx3, c.y + 5, tz3])
    }
    {
      // Over the roof: the hill's surface where the pit lies under it, and its edge.
      const [x, z] = at(c.length * 0.5, 62), [tx, tz] = at(c.length * 0.55, 0)
      pose('cavern-roof', [x, ground(x, z) + 26, z], [tx, ground(tx, tz) + 12, tz])
      const [x2, z2] = at(-70, -40), [tx2, tz2] = at(c.length * 0.4, 0)
      pose('cavern-hillside', [x2, Math.max(ground(x2, z2) + 8, c.y + 30), z2], [tx2, c.y + 14, tz2])
    }
    {
      // Inside: down the tunnel, in the chamber toward the pillar, and back out to daylight.
      const [x, z] = at(c.portal + 4, bend(c.portal + 4)), [tx, tz] = at(c.length, c.bend)
      pose('cavern-tunnel', [x, floor(c.portal + 4) + 2.4, z], [tx, floor(c.length) + 3.5, tz])
      const [x2, z2] = at(c.length - 12, c.bend + 7), [tx2, tz2] = at(c.length + c.chamberLong * 0.25, c.bend - Math.sign(c.bend) * c.chamberWide * 0.3)
      pose('cavern-chamber', [x2, floor(c.length) + 2.6, z2], [tx2, floor(c.length) + 5, tz2])
      const [x3, z3] = at(c.length + 6, c.bend + 2), [tx3, tz3] = at(0, 0)
      pose('cavern-looking-out', [x3, floor(c.length) + 2.8, z3], [tx3, c.y + 2.5, tz3])
      const [x4, z4] = at(c.portal + 14, bend(c.portal + 14)), [tx4, tz4] = at(-20, 0)
      pose('cavern-mouth-from-inside', [x4, floor(c.portal + 14) + 2.2, z4], [tx4, c.y + 1, tz4])
    }
  }
  ;(data.caves ?? []).slice(0, 3).forEach((cave, i) => {
    // A spring cave from downstream and to one side: the hood against the slope it stands in.
    for (const [name, along, aside, up] of [['front', 26, 9, 6], ['side', 9, 24, 8]]) {
      const x = cave.x + cave.dirX * along - cave.dirZ * aside, z = cave.z + cave.dirZ * along + cave.dirX * aside
      views.push({ name: `spring${i}-${name}`, camera: [x, Math.max(ground(x, z) + 2.5, cave.y + up), z], target: [cave.x, cave.y + cave.archHeight * 0.6, cave.z] })
    }
  })
  return views
}

/** In-page: put the buggy in front of the portal, facing in. Returns what a drive needs. */
const startDrive = () => {
  const s = window.mira, c = s.terrain.data.caverns?.[0]
  if (!c) return null
  const V = s.game.camera.position.constructor
  const x = c.x - 22 * c.dirX, z = c.z - 22 * c.dirZ
  s.camera.clearCinematicPose?.()
  // A vehicle's nose is its -Z: this heading points it into the hill.
  s.player.teleport(new V(x, s.terrain.heightAt(x, z) + 1.2, z), Math.atan2(-c.dirX, -c.dirZ))
  return { length: c.length, chamberLong: c.chamberLong }
}
/** In-page: steer the buggy along the tunnel's centreline at a gentle throttle, in or out. */
const steerDrive = (inward) => {
  const s = window.mira, c = s.terrain.data.caverns[0], b = s.player.body
  const p = b.translation(), q = b.rotation()
  const along = (p.x - c.x) * c.dirX + (p.z - c.z) * c.dirZ, across = -(p.x - c.x) * c.dirZ + (p.z - c.z) * c.dirX
  const k = Math.min(1, Math.max(0, (along - c.length * 0.2) / (c.length * 0.7)))
  const line = c.bend * k * k * (3 - 2 * k)
  // Aim at a point on the centreline 9 m ahead in the direction of travel.
  const ahead = along + (inward ? 9 : -9)
  const ka = Math.min(1, Math.max(0, (ahead - c.length * 0.2) / (c.length * 0.7)))
  const aimT = c.bend * ka * ka * (3 - 2 * ka)
  const ax = c.x + ahead * c.dirX - aimT * c.dirZ, az = c.z + ahead * c.dirZ + aimT * c.dirX
  // The nose's direction in the world (the body's -Z turned by its rotation).
  const fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
  const want = Math.atan2(ax - p.x, az - p.z), have = Math.atan2(fx, fz)
  let turn = want - have
  while (turn > Math.PI) turn -= 2 * Math.PI
  while (turn < -Math.PI) turn += 2 * Math.PI
  const v = b.linvel(), speed = Math.hypot(v.x, v.z)
  const input = s.game.input.external
  // x is steering (+1 right) and z the throttle (src/core/Input.ts). A larger heading is a turn to the left.
  input.x = Math.max(-1, Math.min(1, -turn * 1.6))
  input.z = speed < 9 ? 0.7 : 0
  input.brakes = false
  return { along, across: across - line, turn, y: p.y, ground: s.terrain.heightAt(p.x, p.z), speed, finite: [p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite) }
}

const app = await serveStable({ dir, port: 0 })
const base = `http://beta.localhost:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  const runs = []
  for (const world of worlds) {
    for (const key of only) runs.push({ world, size: key.split('-')[0], backend: key.split('-')[1], caves: 1 })
    if (flags.includes('--off')) runs.push({ world, size: 'desktop', backend: 'webgpu', caves: 0 })
  }
  for (const run of runs) {
    const phone = run.size === 'phone'
    const label = `${run.world.replace('.', '')}-${run.size}-${run.backend}${run.caves ? '' : '-off'}`
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    // The static server answers no POST (the game's own reports home): not the page's fault.
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    // A real entry: the setting is part of the world the link names, so the cavern is built and
    // its materials warmed with everything else before the veil lifts, as a player's would be.
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${run.world}${run.caves ? '' : '~terrain.caves=0'}&gfx=${phone ? 2 : 4}&daydream=0${run.backend === 'webgl' ? '&webgl=1' : ''}`)
    const row = { ...run, label, shots: [], errors }
    try {
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      await checkProfile(page, phone, 'cave-shots')
      await endArrival(page)
      row.setting = await page.evaluate(() => {
        const s = window.mira, c = s.terrain.data.caverns?.[0]
        return {
          caves: s.terrain.data.settings.caves, channelCliffs: s.params.get('terrain.cliffSubdiv')?.value,
          backend: s.game.renderer.backend.isWebGPUBackend ? 'webgpu' : 'webgl',
          cavern: c ? { mouth: [c.x, c.y, c.z].map((v) => +v.toFixed(1)), into: [c.dirX, c.dirZ].map((v) => +v.toFixed(2)), portal: c.portal } : null,
          pad: (() => { const p = s.terrain.data.layout.spawns[0]; return p ? [p.x, p.z].map((v) => +v.toFixed(1)) : null })(),
          stats: s.terrain.caverns?.stats ?? null, springCaves: s.terrain.data.caves?.length ?? 0,
          generateMs: +s.terrain.lastGenerateMs.toFixed(0),
        }
      })
      // From here on anything the renderer builds is built in play.
      await page.evaluate(() => {
        const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
        const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
        window.__built = []
        b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
        b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13); s.params.set('weather.storminess', 0)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      })
      await ticks(page, 240)
      const views = await page.evaluate(planViews)
      for (const view of views) {
        await page.evaluate((view) => {
          const s = window.mira, V = s.game.camera.position.constructor
          s.game.input.external.brakes = true
          s.camera.setCinematicPose(new V(...view.camera), new V(...view.target), 60)
        }, view)
        // The camera eases to its pose: wait until it has arrived, then for the frame to settle.
        await page.waitForFunction((view) => {
          const c = window.mira.game.camera.position
          return Math.hypot(c.x - view.camera[0], c.y - view.camera[1], c.z - view.camera[2]) < 0.2
        }, view, { timeout: 60000 }).catch(() => { errors.push(`camera did not reach ${view.name}`) })
        await ticks(page, 90)
        const path = `${out}/${label}-${view.name}.png`
        await page.screenshot({ path })
        row.shots.push(path)
      }

      // The drive: in through the portal to the chamber, turn round, and out again.
      if (run.caves && !flags.includes('--no-drive')) {
        const plan = await page.evaluate(startDrive)
        if (plan) {
          const drive = { reachedChamber: false, cameOut: false, worstUnderFloor: 0, finite: true, samples: 0, trace: [] }
          await ticks(page, 60)
          let inward = true
          for (let i = 0; i < 520 && !drive.cameOut; i++) {
            const state = await page.evaluate(steerDrive, inward)
            drive.samples++
            if (i % 20 === 0) drive.trace.push([+state.along.toFixed(1), +state.across.toFixed(1), +(state.y - state.ground).toFixed(2), +state.speed.toFixed(1)])
            drive.finite &&= state.finite
            drive.worstUnderFloor = Math.max(drive.worstUnderFloor, state.ground - state.y)
            if (inward && state.along > plan.length - 4) {
              drive.reachedChamber = true
              inward = false
              // Turn the buggy round on the spot: a teleport with the opposite heading, by the player's own flip of direction.
              await page.evaluate(() => {
                const s = window.mira, c = s.terrain.data.caverns[0], V = s.game.camera.position.constructor, p = s.player.body.translation()
                s.player.teleport(new V(p.x, s.terrain.heightAt(p.x, p.z) + 1.2, p.z), Math.atan2(c.dirX, c.dirZ))
              })
              await ticks(page, 50)
              const path = `${out}/${label}-drive-chamber.png`
              await page.screenshot({ path }); row.shots.push(path)
            } else if (!inward && state.along < -16) drive.cameOut = true
            if (i === 150 && inward) { const path = `${out}/${label}-drive-tunnel.png`; await page.screenshot({ path }); row.shots.push(path) }
            await ticks(page, 6)
          }
          await page.evaluate(() => { const i = window.mira.game.input.external; i.z = 0; i.x = 0; i.brakes = true })
          const path = `${out}/${label}-drive-out.png`
          await page.screenshot({ path }); row.shots.push(path)
          row.drive = drive
          if (!drive.reachedChamber || !drive.cameOut || !drive.finite) errors.push(`drive: ${JSON.stringify(drive)}`)
        }
      }
      row.builtInPlay = await page.evaluate(() => window.__built)
    } catch (e) {
      errors.push(`capture: ${e.message}`)
    }
    report.push(row)
    if (errors.length || row.builtInPlay?.length || !row.shots.length) failed = true
    console.log(`${label}: ${JSON.stringify(row.setting)} frames ${row.shots.length} drive ${JSON.stringify(row.drive ?? null)} built in play ${row.builtInPlay?.length ?? 'not counted'} errors ${errors.length}`)
    for (const b of (row.builtInPlay ?? []).slice(0, 12)) console.log(`  built: ${b}`)
    for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 400)}`)
    await page.close()
    await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
  await app.close?.()
}
console.log(failed ? 'CAVE SHOTS: builds in play or errors, see above' : 'CAVE SHOTS: clean')
process.exit(failed ? 1 : 0)
