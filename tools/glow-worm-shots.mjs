/**
 * Cave glow worm captures (#1003). A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/glow-worm-shots.mjs <built checkout> <out dir> [--world=archipelago.8526] [--looks=1,2,3] [--sizes=desktop,phone] [--pick=water|deep]
 *
 * One cave, one set of poses, every look: so the frames differ only in the look.
 *
 *   wide    from the floor back toward the mouth, looking up into the chamber: the roof as a sky,
 *           with the water under it where the cave has any. Lamps off.
 *   close   under the densest knot of lights, a little over a metre from it: the silk. Lamps off.
 *   mouth   from outside the portal looking in, lamps off: what a driver sees arriving.
 *   lamps   the wide pose with the buggy's headlamps on: the rock, and the roof in the beam gone dim.
 *
 * The buggy is parked behind the camera and has been at rest for over a second before each frame.
 * The interface is hidden. Per run: the frames, what was built after entry (none is right), the
 * page's errors and each colony's counts, in report-<time>.json beside the PNGs.
 *
 * Resumable: a frame already in the out dir is skipped.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { serveStable } from './serve-stable.mjs'

const [dir = '.', out = '/tmp/mira-1003/frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const world = flag('world', 'archipelago.8526')
const looks = flag('looks', '1,2,3').split(',').map(Number)
const sizes = flag('sizes', 'desktop,phone').split(',')
const pick = flag('pick', 'water')
const HOUR = 23.7
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('glow-worm-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page: the cave to film, and points along its floor. Prefers one with water under its roof. */
const chooseCave = ({ pick }) => {
  const s = window.mira, data = s.terrain.data
  const sm = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
  const rise = (x) => x <= -8 ? 0 : x >= 8 ? x : (x + 8) ** 2 / 32
  let best = null
  for (const c of data.caverns ?? []) {
    if (c.through || c.shelter || c.kind === 'burrow' || c.kind === 'lava-tube' || c.kind === 'volcano-chamber') continue
    if (!(c.chamberLong > 0.5)) continue
    const deep = c.chamberS ?? c.length
    const floor = (sv) => c.y + (c.kind === 'spring-outlet' ? 0.025 : -0.02) * (rise(sv) - rise(sv - c.length))
    const line = (sv) => c.bend * sm(c.length * 0.2, c.length * 0.9, sv)
    const at = (sv) => { const t = line(sv); return [c.x + sv * c.dirX - t * c.dirZ, floor(sv), c.z + sv * c.dirZ + t * c.dirX] }
    const mid = at(deep)
    const level = s.terrain.liquidLevelAt(mid[0], mid[2])
    const wet = Number.isFinite(level) && level > mid[1] + 0.05
    // Submerged to the roof is a sea cave, not a cave with a pool.
    if (wet && level > mid[1] + c.chamberHeight - 2.5) continue
    const score = (pick === 'water' && wet ? 1000 : 0) + c.chamberLong + c.chamberHeight + (deep - c.portal) * 0.5
    if (!best || score > best.score) best = { score, wet, level: wet ? level : null, deep, portal: c.portal, height: c.chamberHeight, long: c.chamberLong, mid, back: at(Math.max(c.portal + 9, deep - c.chamberLong - 4)), door: at(c.portal + 3), mouth: at(c.portal - 5), park: at(c.portal - 18), dir: [c.dirX, c.dirZ] }
  }
  return best
}

const app = await serveStable({ dir, port: 0 })
const base = `http://beta.localhost:${app.server.address().port}/`
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false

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
  await ticks(page, 90)
}

try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1280, height: 720 }, deviceScaleFactor: phone ? 2 : 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    const gfx = flag('gfx', phone ? '2' : '4')
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${world}&gfx=${gfx}&daydream=0`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    const row = { world, size, gfx, shots: [], errors, colonies: {} }
    try {
      await page.evaluate((HOUR) => {
        const s = window.mira, b = s.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
        const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
        window.__built = []
        b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
        b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('weather.storminess', 0)
        s.params.set('sun.timeOfDay', HOUR)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      }, HOUR)
      row.hosts = await page.evaluate(() => window.mira.terrain.glowWorms.hostCount)
      const cave = await page.evaluate(chooseCave, { pick })
      row.cave = cave
      if (!cave) throw new Error(`no chambered cave on ${world}`)
      const heading = Math.atan2(-cave.dir[0], -cave.dir[1])
      const mirror = flag('mirror', '')
      if (mirror !== '') await page.evaluate((v) => window.mira.params.set('gfx.glowWormMirror', v), Number(mirror))
      // The buggy waits outside, behind the mouth camera, long enough for its arrival to finish:
      // inside, its arrival light would be the brightest thing in a dark cave.
      const eye = [cave.back[0], cave.back[1] + 1.7, cave.back[2]]
      await pose(page, errors, eye, [cave.mid[0], cave.mid[1] + cave.height * 0.7, cave.mid[2]], cave.park, heading)
      await ticks(page, 600)
      let aim = [cave.mid[0], cave.mid[1] + cave.height * 0.62, cave.mid[2]]
      for (const look of looks) {
        const names = ['wide', 'close', 'lamps', 'mouth'].map((k) => `${out}/look${look}-${size}-${k}.png`)
        if (names.every((p) => existsSync(p))) continue
        if (look === 0 && existsSync(names[0]) && existsSync(names[3])) continue
        await page.evaluate((look) => { const p = window.mira.params; p.set('caves.glowWorms', look); p.set('light.headlights', false) }, look)
        if (look === 0) {
          // No glow worms: the same cave and poses, to tell what is theirs from what is the cave's.
          await pose(page, errors, eye, aim, null, heading)
          await ticks(page, 240)
          if (!existsSync(names[0])) { await page.screenshot({ path: names[0] }); row.shots.push(names[0]) }
          await pose(page, errors, [cave.mouth[0], cave.mouth[1] + 1.9, cave.mouth[2]], [cave.mid[0], cave.mid[1] + cave.height * 0.55, cave.mid[2]], null, heading)
          await ticks(page, 120)
          if (!existsSync(names[3])) { await page.screenshot({ path: names[3] }); row.shots.push(names[3]) }
          continue
        }
        await pose(page, errors, eye, aim, null, heading)
        await page.waitForFunction(() => window.mira.terrain.glowWorms.built.length > 0, null, { timeout: 90000 })
          .catch(() => errors.push(`look ${look}: no colony was built`))
        const survey = await page.evaluate(() => window.mira.terrain.glowWorms.survey().map(({ lights, middle, knot, water }) => ({ lights, middle, knot, water })))
        row.colonies[look] = await page.evaluate(() => window.mira.terrain.glowWorms.built.map(({ lights, drawn, silk, mirrors, washes }) => ({ lights, drawn, silk, mirrors, washes })))
        const colony = survey.sort((a, b) => Math.hypot(a.middle[0] - cave.mid[0], a.middle[2] - cave.mid[2]) - Math.hypot(b.middle[0] - cave.mid[0], b.middle[2] - cave.mid[2]))[0]
        if (!colony) continue
        // Wide: low, looking up the chamber, the roof's lights in the upper two thirds.
        const m = colony.middle
        aim = [m[0], cave.mid[1] + (m[1] - cave.mid[1]) * 0.62, m[2]]
        row.survey = { middle: m, knot: colony.knot, water: colony.water, eye }
        await pose(page, errors, eye, aim, null, heading)
        await ticks(page, 240)
        if (!existsSync(names[0])) { await page.screenshot({ path: names[0] }); row.shots.push(names[0]) }
        // Close: a metre and a bit under the densest knot, a step back from it, looking up at it.
        const k = colony.knot
        const near = [k[0] - cave.dir[0] * 0.55, k[1] - 1.25, k[2] - cave.dir[1] * 0.55]
        await pose(page, errors, near, [k[0], k[1] - 0.12, k[2]], null, heading)
        await ticks(page, 120)
        if (!existsSync(names[1])) { await page.screenshot({ path: names[1] }); row.shots.push(names[1]) }
        // Mouth: from outside the portal, standing height, looking in. What a driver sees arriving.
        await pose(page, errors, [cave.mouth[0], cave.mouth[1] + 1.9, cave.mouth[2]], [cave.mid[0], cave.mid[1] + cave.height * 0.55, cave.mid[2]], null, heading)
        await ticks(page, 120)
        if (!existsSync(names[3])) { await page.screenshot({ path: names[3] }); row.shots.push(names[3]) }
        // Lamps: the wide pose again with the headlamps on, after the roof has had time to answer.
        await page.evaluate(() => window.mira.params.set('light.headlights', true))
        await pose(page, errors, eye, aim, cave.door, heading)
        await ticks(page, 720)
        if (!existsSync(names[2])) { await page.screenshot({ path: names[2] }); row.shots.push(names[2]) }
        await pose(page, errors, eye, aim, cave.park, heading)
        await ticks(page, 600)
      }
      row.builtInPlay = await page.evaluate(() => window.__built)
    } catch (e) { errors.push(`capture: ${e.message}`) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(report, null, 1))
  await browser.close()
  await app.close?.()
}
for (const r of report) {
  if (r.errors.length || r.builtInPlay?.length) failed = true
  console.log(`${r.world} ${r.size} gfx ${r.gfx}: hosts ${r.hosts} cave ${JSON.stringify(r.cave && { wet: r.cave.wet, level: r.cave.level, height: r.cave.height })} colonies ${JSON.stringify(r.colonies)} survey ${JSON.stringify(r.survey ?? null)} frames ${r.shots.length} built in play ${r.builtInPlay?.length ?? 'not counted'} errors ${r.errors.length}`)
  for (const b of (r.builtInPlay ?? []).slice(0, 10)) console.log(`  built: ${b}`)
  for (const e of r.errors.slice(0, 6)) console.log(`  ${e.slice(0, 300)}`)
}
console.log(failed ? 'GLOW WORM SHOTS: builds in play or errors, see above' : 'GLOW WORM SHOTS: clean')
process.exit(failed ? 1 : 0)
