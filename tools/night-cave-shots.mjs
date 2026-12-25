/**
 * Night level and cave darkness captures (#715). A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/night-cave-shots.mjs <built checkout> <out dir> [--only=night,dark,strips,special] [--sizes=desktop,phone] [--webgl]
 *
 * night    The owner's pose (Archipelago 8526, buggy -44.9, 30.3, -873.0, camera -37.7, 35.2, -881.0,
 *          local hour 23.71) at each candidate night level, as a still and as a chase frame with the
 *          buggy already driving by headlight.
 * dark     The same levels on a dark-ground world (Obsidian), still and driving.
 * strips   The cave nearest the owner's pose, walked from outside to its deepest point in five
 *          matched stops, at noon and at midnight, for each falloff curve, plus the shipped look
 *          (sky access off) and, at noon, the #602 fill kept at full depth.
 * special  The same walk into a sea cave and a volcano chamber, at the default curve.
 *
 * The page is opened on beta.localhost (the beta channel). Each frame waits for the camera to
 * arrive and then 90 ticks; driving frames run the buggy for four seconds first, so it is under way.
 * Per run: the frames, the node graphs and pipelines built after entry (none is right), the page's
 * errors and the vehicle trace, in report-<time>.json beside the PNGs.
 *
 * Resumable: a take whose frame is already in the out dir is skipped, so a run stopped by a release
 * hold or a deadline is started again with the same arguments and loses nothing it finished.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { execFileSync } from 'node:child_process'
import { serveStable } from './serve-stable.mjs'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [dir = '.', out = '/tmp/mira715/frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const only = flag('only', 'night,dark,strips,special').split(',')
// The owner's choices, 15 December 2026 (#715), and the walls' minimum, for the final looks.
// minimum undefined takes the registry's own default for light.caveMinimum, so the frames show what ships.
const SHIPPED = { level: 0.25, curve: 12, fill: 1, minimum: undefined }
const sizes = flag('sizes', 'desktop,phone').split(',')
const backend = flags.includes('--webgl') ? 'webgl' : 'webgpu'
await mkdir(out, { recursive: true })
const have = (path) => existsSync(path)
/**
 * Before each take: if the shared queue shows a release hold, save the report and stop, so the
 * release gets the machine. Every finished take is already on disk; run again to resume.
 */
const HEAVY = process.env.MIRA_HEAVY_SH || '/Users/vtn/dev/Syn3h/tools/heavy.sh'
async function yieldToRelease() {
  let status = ''
  try { status = execFileSync('sh', [HEAVY, 'status'], { encoding: 'utf8', timeout: 20000 }) } catch { return }
  const line = status.split('\n').find((l) => l.includes('release hold')) ?? ''
  if (!line || /release hold: none/.test(line)) return
  console.log(`night-cave-shots: ${line.trim()}; stopping between takes, run again to resume`)
  await writeFile(reportPath, JSON.stringify(report, null, 1))
  await browser.close().catch(() => {})
  await app.close?.()
  process.exit(3)
}
const reportPath = `${out}/report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`
setTimeout(() => { console.log('night-cave-shots: deadline reached, giving up'); process.exit(2) }, 80 * 60 * 1000).unref()

const OWNER = { world: 'archipelago.8526', buggy: [-44.9, 30.3, -873.0], camera: [-37.7, 35.2, -881.0], hour: 23.71 }
/** Night levels for the owner's card: the shipped 1.0 for reference, then four darker candidates. */
const LEVELS = [1, 0.6, 0.4, 0.25, 0.15]
/** Cave falloff curves (metres to a third), at the default floor. */
const CURVES = [6, 12, 24]
const FLOOR = 0.03
const NOON = 13

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page: points along a cave's floor from outside to its deepest point, and which cave. */
const cavePath = ({ pick, near }) => {
  const s = window.mira, data = s.terrain.data, size = data.size
  const wrap = (d) => d - size * Math.round(d / size)
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const caverns = data.caverns ?? [], hoods = data.caves ?? []
  const dist = (x, z) => near ? Math.hypot(wrap(x - near[0]), wrap(z - near[1])) : 0
  let best = null
  for (const c of caverns) {
    const sea = Boolean(c.coastalGrotto || c.seaCave || c.submarine)
    const ok = pick === 'near' || (pick === 'sea' && sea) || (pick === c.kind)
      || (pick === 'tube' && (c.kind === 'lava-tube' || c.kind === 'burrow'))
      || (pick === 'longest' && !sea && c.kind !== 'spring-outlet')
    if (!ok) continue
    // 'longest' takes the deepest dry cave: the darkest wall the world has.
    const d = pick === 'longest' ? -c.length : dist(c.x, c.z)
    if (!best || d < best.d) best = { d, type: 'cavern', c }
  }
  if (pick === 'near') for (const c of hoods) {
    const d = dist(c.x, c.z)
    if (!best || d < best.d) best = { d, type: 'hood', c }
  }
  if (!best) return null
  const pts = []
  if (best.type === 'cavern') {
    const c = best.c
    const rise = (x) => x <= -8 ? 0 : x >= 8 ? x : (x + 8) ** 2 / 32
    const floor = (sv) => {
      const along = rise(sv) - rise(sv - c.length)
      if (c.through && c.exitY !== undefined) return c.y + (c.exitY - c.y) / Math.max(1, c.length) * along
      const slope = c.kind === 'spring-outlet' ? 0.025 : c.kind === 'volcano-chamber' ? -0.015 : c.kind === 'burrow' ? -0.012 : -0.02
      return c.y + slope * along
    }
    const line = (sv) => {
      if (c.through) { if (sv <= 0 || sv >= c.length) return 0; const b = Math.sin(sv / Math.max(1, c.length) * Math.PI); return c.bend * b * b }
      return c.bend * sm(c.length * 0.2, c.length * 0.9, sv)
    }
    const deep = c.through && c.exitPortal !== undefined ? (c.portal + c.exitPortal) / 2 : (c.chamberS ?? c.length)
    const at = (sv) => { const t = line(sv); return [c.x + sv * c.dirX - t * c.dirZ, floor(sv), c.z + sv * c.dirZ + t * c.dirX] }
    for (let i = 0; i < 6; i++) { const sv = -14 + (deep + 14) * (i / 5); pts.push(at(sv)) }
    pts.push(at(deep + 6))
    return { type: 'cavern', kind: c.kind ?? 'cavern', mouth: [c.x, c.y, c.z], distance: best.d, pts }
  }
  const c = best.c
  const at = (lz) => [c.x + lz * c.dirX, c.y, c.z + lz * c.dirZ]
  const from = c.depthFront + 12, to = -c.poolCenterBack
  for (let i = 0; i < 6; i++) pts.push(at(from + (to - from) * (i / 5)))
  pts.push(at(to - 4))
  return { type: 'hood', kind: c.hot ? 'spring hood (lava)' : 'spring hood', mouth: [c.x, c.y, c.z], distance: best.d, pts }
}

const app = await serveStable({ dir, port: 0 })
const base = `http://beta.localhost:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false

async function openWorld(world, size, { vehicle = 'buggy', gfx } = {}) {
  const phone = size === 'phone'
  const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
  await page.routeWebSocket(/\/ws/, (socket) => socket.close())
  await page.goto(`${base}?autoplay=1&vehicle=${vehicle}&world=${world}&gfx=${gfx ?? (phone ? 2 : 4)}&daydream=0${backend === 'webgl' ? '&webgl=1' : ''}`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
  await checkProfile(page, phone, 'night-cave-shots')
  await endArrival(page)
  const setting = await page.evaluate(() => {
    const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
    const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
    window.__built = []
    b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
    b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
    s.game.quality.setAuto(false)
    s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
    s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('weather.storminess', 0)
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
    return {
      backend: b.isWebGPUBackend ? 'webgpu' : 'webgl', caves: s.terrain.data.settings.caves,
      caverns: s.terrain.data.caverns?.length ?? 0, hoods: s.terrain.data.caves?.length ?? 0,
      accessBytes: s.terrain.skyAccessBytes, accessMs: +(s.terrain.skyAccessMs ?? 0).toFixed(1),
      accessBootMs: +(s.terrain.skyAccessBootMs ?? 0).toFixed(2), accessBuilt: s.terrain.skyAccessBuilt,
    }
  })
  return { page, errors, setting }
}

/** Set the hour, night level and cave curve; `curve` null is the shipped look (sky access off). */
async function look(page, { hour, level, curve, fill = 1, minimum = SHIPPED.minimum, open, lamp }) {
  await page.evaluate(({ hour, level, curve, fill, minimum, open, lamp, FLOOR }) => {
    const p = window.mira.params
    p.set('sun.timeOfDay', hour)
    p.set('sky.starlightBrightness', level)
    p.set('light.caveFalloff', curve ?? 10)
    p.set('light.caveFloor', curve === null ? 1 : FLOOR)
    p.set('light.caveFillFollowsAccess', fill)
    p.set('light.caveMinimum', minimum ?? p.get('light.caveMinimum').def.default)
    // The dark-world night (#715): undefined takes the registry's defaults, 0 turns each lift off.
    const def = (id) => p.get(id)?.def.default
    if (p.get('light.nightGroundMinimum')) p.set('light.nightGroundMinimum', open ?? def('light.nightGroundMinimum'))
    if (p.get('light.headlightDarkGround')) p.set('light.headlightDarkGround', lamp ?? def('light.headlightDarkGround'))
  }, { hour, level, curve, fill, minimum, open, lamp, FLOOR })
  await ticks(page, 30)
}

async function pose(page, errors, camera, target, buggy, heading) {
  await page.evaluate(({ camera, target, buggy, heading }) => {
    const s = window.mira, V = s.game.camera.position.constructor, i = s.game.input.external
    i.z = 0; i.x = 0; i.brakes = true
    if (buggy) s.player.teleport(new V(buggy[0], buggy[1] + 0.6, buggy[2]), heading)
    s.camera.setCinematicPose(new V(...camera), new V(...target), 60)
  }, { camera, target, buggy, heading })
  await page.waitForFunction((camera) => {
    const c = window.mira.game.camera.position
    return Math.hypot(c.x - camera[0], c.y - camera[1], c.z - camera[2]) < 0.2
  }, camera, { timeout: 60000 }).catch(() => errors.push(`camera did not reach ${camera}`))
  // Parked: a full second and more on its suspension before the frame.
  await ticks(page, 90)
}

/** Release the camera to the chase view and drive four seconds by headlight, then take the frame. */
async function drive(page, path) {
  await page.evaluate(() => { const s = window.mira; s.camera.clearCinematicPose?.(); const i = s.game.input.external; i.brakes = false; i.x = 0; i.z = 0.6 })
  await ticks(page, 240)
  const trace = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return { speed: +Math.hypot(v.x, v.z).toFixed(1), headlights: window.mira.game.scene.userData.headlightLevel } })
  await page.screenshot({ path })
  await page.evaluate(() => { const i = window.mira.game.input.external; i.z = 0; i.brakes = true })
  return trace
}

const headingToward = (from, to) => Math.atan2(-(to[0] - from[0]), -(to[2] - from[2]))

try {
  for (const size of sizes) {
    // The driver's view by headlight on all four worlds, with the lifts off (before) and as shipped (after).
    const DRIVER = [{ tag: 'before', level: SHIPPED.level, minimum: 0, open: 0, lamp: 0 }, { tag: 'after', level: SHIPPED.level }]
    // The owner's report, 15 December 2026, 7:01 PM ("The terrain is too dark in this beta."): Kalraith,
    // Volcanic 982014, High, WebGPU, Hovercraft, chase camera (88.5, 29.6, -37.0), player (83.8, 24.5,
    // -31.9), local hour 19.86, light.groundPools 0. Parked at his pose, and driving under way, with every
    // lift off (before) and as shipped (after), at High on both sizes.
    if (only.includes('report')) {
      const { page, errors, setting } = await openWorld('volcanic.982014', size, { vehicle: 'hovercraft', gfx: 3 })
      const row = { job: 'report', world: 'volcanic.982014', size, backend, setting, shots: [], errors, traces: [] }
      try {
        const car = [83.8, 24.5, -31.9], cam = [88.5, 29.6, -37.0]
        await page.evaluate(() => { window.mira.params.set('light.groundPools', 0) })
        const runs = [{ tag: 'before', hour: 19.86, ...SHIPPED, minimum: 0, open: 0, lamp: 0 }, { tag: 'after', hour: 19.86, ...SHIPPED }]
        await look(page, runs[1])
        await pose(page, errors, cam, [car[0], car[1] + 1, car[2]], car, headingToward(cam, car))
        await ticks(page, 180)
        for (const r of runs) {
          const still = `${out}/report-${size}-${r.tag}.png`, moving = `${out}/report-${size}-${r.tag}-driving.png`
          if (have(still) && have(moving)) continue
          await yieldToRelease()
          await look(page, r)
          await page.evaluate(() => { window.mira.params.set('light.groundPools', 0) })
          await pose(page, errors, cam, [car[0], car[1] + 1, car[2]], car, headingToward(cam, car))
          row.traces.push({ tag: r.tag, ...(await page.evaluate(() => { const s = window.mira; return { sunY: +s.game.scene.userData?.sunY || null, exposure: +s.game.renderer.toneMappingExposure.toFixed(3), groundPools: s.params.get('light.groundPools').value, headlights: s.params.get('light.headlights')?.value, headlightLevel: s.game.scene.userData.headlightLevel } })) })
          if (!have(still)) { await page.screenshot({ path: still }); row.shots.push(still) }
          if (!have(moving)) { row.traces.push({ tag: r.tag, ...(await drive(page, moving)) }); row.shots.push(moving) }
        }
        row.builtInPlay = await page.evaluate(() => window.__built)
      } catch (e) { errors.push(`capture: ${e.message}`) }
      report.push(row)
      await page.close()
      await writeFile(reportPath, JSON.stringify(report, null, 1))
    }
    const nightJobs = [['night', OWNER.world, LEVELS], ['dark', 'obsidian.3', LEVELS],
      ['driver', OWNER.world, DRIVER], ['driver', 'moon.1', DRIVER], ['driver', 'obsidian.3', DRIVER], ['driver', 'volcanic.3', DRIVER]]
    for (const [job, world, levels] of nightJobs) {
      if (!only.includes(job)) continue
      const { page, errors, setting } = await openWorld(world, size)
      const row = { job, world, size, backend, setting, shots: [], errors, traces: [] }
      try {
        let buggy = OWNER.buggy, camera = OWNER.camera
        if (job === 'dark' || job === 'driver') {
          const pad = await page.evaluate(() => { const s = window.mira, p = s.terrain.data.layout.spawns[0]; return [p.x, s.terrain.heightAt(p.x, p.z), p.z] })
          buggy = pad; camera = [pad[0] + 7.2, pad[1] + 4.9, pad[2] - 8]
          if (job === 'driver') {
            // The driver's view needs the headlight pool on ground the camera can see: drive the flattest of
            // eight headings over the next 40 m, with the chase camera placed behind along it.
            const flat = await page.evaluate((pad) => {
              const t = window.mira.terrain
              let best = null
              for (let k = 0; k < 8; k++) {
                const a = (k / 8) * Math.PI * 2, dx = Math.sin(a), dz = Math.cos(a)
                let rough = 0
                for (let m = 5; m <= 40; m += 5) rough += Math.abs(t.heightAt(pad[0] + dx * m, pad[2] + dz * m) - pad[1])
                if (!best || rough < best.rough) best = { rough, dx, dz }
              }
              return best
            }, pad)
            camera = [pad[0] - flat.dx * 10, pad[1] + 4.5, pad[2] - flat.dz * 10]
          }
        } else {
          row.ground = await page.evaluate((b) => +window.mira.terrain.heightAt(b[0], b[2]).toFixed(2), buggy)
        }
        // Settle first: a world just entered has the buggy on its pad and its lamps still off, so the
        // first take was posed before it was placed (15 December 2026 run). Pose once, wait, then shoot.
        await look(page, { hour: OWNER.hour, level: 1, curve: null })
        await pose(page, errors, camera, [buggy[0], buggy[1] + 1, buggy[2]], buggy, headingToward(buggy, camera))
        await ticks(page, 180)
        for (const entry of levels) {
          const variant = typeof entry === 'object' ? entry : null
          const level = variant ? variant.level : entry
          const tag = variant ? `${world.split('.')[0]}-${variant.tag}` : (level === 1 ? 'shipped' : `level-${level}`)
          const still = `${out}/${job}-${size}-${tag}.png`
          const moving = `${out}/${job}-${size}-${tag}-headlights.png`
          if (have(still) && have(moving)) continue
          await yieldToRelease()
          await look(page, variant ? { hour: OWNER.hour, ...SHIPPED, ...variant } : { hour: OWNER.hour, level, curve: level === 1 ? null : 10 })
          const heading = job === 'driver' ? headingToward(camera, buggy) : headingToward(buggy, camera)
          await pose(page, errors, camera, [buggy[0], buggy[1] + 1, buggy[2]], buggy, heading)
          if (!have(still)) { await page.screenshot({ path: still }); row.shots.push(still) }
          if (!have(moving)) { row.traces.push({ level, ...(await drive(page, moving)) }); row.shots.push(moving) }
        }
        row.builtInPlay = await page.evaluate(() => window.__built)
      } catch (e) { errors.push(`capture: ${e.message}`) }
      report.push(row)
      await page.close()
      await writeFile(reportPath, JSON.stringify(report, null, 1))
    }
    const walks = []
    if (only.includes('strips')) walks.push({ job: 'strips', world: OWNER.world, pick: 'near', near: [OWNER.buggy[0], OWNER.buggy[2]], curves: [null, ...CURVES], fillQuestion: true })
    if (only.includes('special')) {
      walks.push({ job: 'sea', world: 'archipelago.1', pick: 'sea', curves: [null, 10] })
      walks.push({ job: 'volcano', world: 'volcanic.3', pick: 'volcano-chamber', curves: [null, 10] })
    }
    // The walls' minimum, measured: the open-air stop in front of the mouth and the deepest stop, at midnight
    // at the shipped look, the buggy kept away so no headlight reaches the rock, with light.caveMinimum off
    // (before) and at its default (after). The open-air stop is what "darker still in caves" is judged against.
    if (only.includes('minimum')) {
      // Before: every lift off (the cave walls' minimum, the open ground's night minimum and the lamps' lift
      // on dark ground); after: what ships.
      const runs = [{ tag: 'before', hour: OWNER.hour, ...SHIPPED, minimum: 0, open: 0, lamp: 0 }, { tag: 'after', hour: OWNER.hour, ...SHIPPED }]
      walks.push({ job: 'minimum-archipelago', world: OWNER.world, pick: 'near', near: [OWNER.buggy[0], OWNER.buggy[2]], runs, stops: [0, 4], car: false })
      walks.push({ job: 'minimum-obsidian', world: 'obsidian.3', pick: 'longest', runs, stops: [0, 4], car: false })
      walks.push({ job: 'minimum-volcanic', world: 'volcanic.3', pick: 'longest', runs, stops: [0, 4], car: false })
      walks.push({ job: 'minimum-moon', world: 'moon.1', pick: 'tube', runs, stops: [0, 4], car: false })
    }
    // The final look, at the owner's choices: his tunnel at noon and midnight, a sea cave, a volcano
    // chamber and a Moon tube, all five stops.
    if (only.includes('final')) {
      const runs = [{ tag: 'noon', hour: NOON, ...SHIPPED }, { tag: 'midnight', hour: OWNER.hour, ...SHIPPED }]
      walks.push({ job: 'final-tunnel', world: OWNER.world, pick: 'near', near: [OWNER.buggy[0], OWNER.buggy[2]], runs })
      walks.push({ job: 'final-sea', world: 'archipelago.1', pick: 'sea', runs })
      walks.push({ job: 'final-volcano', world: 'volcanic.3', pick: 'volcano-chamber', runs })
      walks.push({ job: 'final-moon', world: 'moon.1', pick: 'tube', runs })
    }
    for (const w of walks) {
      const { page, errors, setting } = await openWorld(w.world, size)
      const row = { job: w.job, world: w.world, size, backend, setting, shots: [], errors }
      try {
        const path = await page.evaluate(cavePath, { pick: w.pick, near: w.near })
        row.cave = path && { type: path.type, kind: path.kind, mouth: path.mouth, distance: path.distance }
        if (!path) errors.push(`no ${w.pick} cave on ${w.world}`)
        else {
          let runs = w.runs
          if (!runs) {
            runs = []
            for (const hour of [NOON, OWNER.hour]) for (const curve of w.curves) runs.push({ hour, level: 1, curve, fill: 1 })
            if (w.fillQuestion) runs.push({ hour: NOON, level: 1, curve: 12, fill: 0 })
          }
          const stops = w.stops ?? [0, 1, 2, 3, 4]
          for (const r of runs) {
            const tag = r.tag ?? `${r.hour === NOON ? 'noon' : 'midnight'}-${r.curve === null ? 'shipped' : `falloff-${r.curve}`}${r.fill ? '' : '-fill-kept'}`
            if (stops.every((n) => have(`${out}/${w.job}-${size}-${tag}-stop${n + 1}.png`))) continue
            await yieldToRelease()
            await look(page, r)
            for (const i of stops) {
              if (have(`${out}/${w.job}-${size}-${tag}-stop${i + 1}.png`)) continue
              // Camera a little behind and above the stop, looking down the passage; the buggy parked ahead of it, nose in.
              const a = path.pts[i], b = path.pts[i + 1]
              const dx = b[0] - a[0], dz = b[2] - a[2], len = Math.hypot(dx, dz) || 1
              const cam = [a[0] - dx / len * 2, a[1] + 2.4, a[2] - dz / len * 2]
              const car = [a[0] + dx / len * 5, a[1], a[2] + dz / len * 5]
              const tgt = [b[0], b[1] + 1.4, b[2]]
              await pose(page, errors, cam, tgt, w.car === false ? null : car, headingToward(a, b))
              const p = `${out}/${w.job}-${size}-${tag}-stop${i + 1}.png`
              await page.screenshot({ path: p }); row.shots.push(p)
            }
          }
        }
        row.builtInPlay = await page.evaluate(() => window.__built)
      } catch (e) { errors.push(`capture: ${e.message}`) }
      report.push(row)
      await page.close()
      await writeFile(reportPath, JSON.stringify(report, null, 1))
    }
  }
} finally {
  await browser.close()
  await app.close?.()
}
for (const r of report) {
  if (r.errors.length || r.builtInPlay?.length) failed = true
  console.log(`${r.job} ${r.world} ${r.size} ${r.backend}: ${JSON.stringify(r.setting)} cave ${JSON.stringify(r.cave ?? null)} frames ${r.shots.length} built in play ${r.builtInPlay?.length ?? 'not counted'} errors ${r.errors.length}`)
  for (const b of (r.builtInPlay ?? []).slice(0, 10)) console.log(`  built: ${b}`)
  for (const e of r.errors.slice(0, 6)) console.log(`  ${e.slice(0, 300)}`)
}
console.log(failed ? 'NIGHT CAVE SHOTS: builds in play or errors, see above' : 'NIGHT CAVE SHOTS: clean')
process.exit(failed ? 1 : 0)
