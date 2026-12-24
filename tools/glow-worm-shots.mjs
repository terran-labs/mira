/**
 * Cave glow worm captures (#1003). A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/glow-worm-shots.mjs - "$NEXUS_OUT"'  (its server is $NEXUS_URL)
 *   elsewhere: node tools/glow-worm-shots.mjs <built checkout> <out dir> [--world=archipelago.8526] [--looks=1,2,3] [--sizes=desktop,phone] [--mirror=0]
 *
 * One cave, one set of poses, every look: so the frames differ only in the look. The cave is the
 * one whose colony has the most lights, and every place the camera stands comes from the game's
 * own cave shape (CaveGlowWorms.sites), never from a copy of it here.
 *
 *   wide    from the floor back toward the mouth, looking up into the cave: the roof as a sky,
 *           with the water under it where the cave has any. Lamps off.
 *   close   under the densest knot of lights, a little over a metre from it: the silk. Lamps off.
 *   mouth   from outside the portal looking in, lamps off: what a driver sees arriving.
 *   lamps   the wide pose with the buggy parked in the door, headlamps on: the rock, and the roof
 *           in the beam gone dim.
 *
 * Look 0 is the same cave with no glow worms, to tell what is theirs from what is the cave's.
 * For the lamps-off frames the buggy waits outside, behind the mouth camera, so its arrival light
 * is not in a dark cave. The interface is hidden.
 *
 * A phone frame is a phone page: a phone's user agent, and the take fails unless the game runs its
 * mobile profile: asked of src/core/quality.ts on a development server, and read from the mobile
 * row of gfx.glowWormShare on a built page, which cannot be asked.
 *
 * Per run: the frames, what was built after entry (none is right), the page's errors and each
 * colony's counts, in report-<time>.json beside the PNGs. Resumable: a frame already there is skipped.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'

const [dir = '.', out = '/tmp/mira-1003/frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const world = flag('world', 'archipelago.8526')
const looks = flag('looks', '1,2,3').split(',').map(Number)
const sizes = flag('sizes', 'desktop,phone').split(',')
const mirror = flag('mirror', '')
const HOUR = 23.7
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
/** gfx.glowWormShare at Medium on a phone: the mobile row (src/core/quality.ts). The desktop row holds 0.6. */
const MOBILE_SHARE_AT_MEDIUM = 0.3
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('glow-worm-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

const served = process.env.NEXUS_URL
const app = served ? null : await (await import('./serve-stable.mjs')).serveStable({ dir, port: 0 })
const base = served ?? `http://beta.localhost:${app.server.address().port}/`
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
  }, camera, { timeout: 60000 }).catch(() => errors.push(`camera did not reach ${camera.map((v) => v.toFixed(1))}`))
  await ticks(page, 90)
}

/** A place to stand: on the floor, or on the water where the floor is under it. */
const stand = (site, p, up) => [p[0], Math.max(p[1], site.water ?? -Infinity) + up, p[2]]

try {
  for (const size of sizes) {
    const phone = size === 'phone'
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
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
        s.params.set('light.headlights', false)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      }, HOUR)
      // The profile the game runs, read from the level's own row for this feature.
      row.share = await page.evaluate(() => window.mira.params.get('gfx.glowWormShare').value)
      if (served) {
        row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      } else if (gfx === '2') {
        row.profile = Math.abs(row.share - MOBILE_SHARE_AT_MEDIUM) < 1e-6 ? 'mobile' : 'desktop'
      } else row.profile = 'not known'
      if (phone && row.profile !== 'mobile') throw new Error(`the game runs its ${row.profile} profile on a phone page`)
      if (mirror !== '') await page.evaluate((v) => window.mira.params.set('gfx.glowWormMirror', v), Number(mirror))

      const sites = await page.evaluate(() => window.mira.terrain.glowWorms.sites())
      row.hosts = sites.length
      if (!sites.length) throw new Error(`no cave on ${world} holds glow worms`)
      const firstLook = looks.find((l) => l > 0) ?? 1
      await page.evaluate((look) => window.mira.params.set('caves.glowWorms', look), firstLook)
      // Visit each host so its colony is planned and built, and film the one with the most lights.
      let best = null
      for (const site of sites) {
        const heading = Math.atan2(-site.dir[0], -site.dir[1])
        await pose(page, errors, stand(site, site.back, 1.7), stand(site, site.mid, site.height * 0.6), site.park, heading)
        const lights = await page.waitForFunction((i) => window.mira.terrain.glowWorms.survey().find((c) => c.site === i)?.lights, site.index, { timeout: 60000 })
          .then((h) => h.jsonValue()).catch(() => 0)
        if (!best || lights > best.lights) best = { site, lights }
      }
      const site = best.site
      row.site = { ...site, lights: best.lights }
      if (!best.lights) throw new Error('no colony was built in any host cave')
      const heading = Math.atan2(-site.dir[0], -site.dir[1])
      const eye = stand(site, site.back, 1.7)
      const outside = stand(site, site.mouth, 1.9)
      // Back to the chosen cave, the buggy outside, and time for its arrival to finish.
      await pose(page, errors, eye, stand(site, site.mid, site.height * 0.6), site.park, heading)
      await ticks(page, 600)
      let aim = stand(site, site.mid, site.height * 0.62)

      for (const look of looks) {
        const names = ['wide', 'close', 'lamps', 'mouth'].map((k) => `${out}/look${look}-${size}-${k}.png`)
        const wanted = look === 0 ? [names[0], names[3]] : names
        if (wanted.every((p) => existsSync(p))) continue
        await page.evaluate((look) => { const p = window.mira.params; p.set('caves.glowWorms', look); p.set('light.headlights', false) }, look)
        await pose(page, errors, eye, aim, null, heading)
        let colony = null
        if (look > 0) {
          await page.waitForFunction((i) => window.mira.terrain.glowWorms.survey().some((c) => c.site === i), site.index, { timeout: 90000 })
            .catch(() => errors.push(`look ${look}: no colony was built`))
          colony = await page.evaluate((i) => { const c = window.mira.terrain.glowWorms.survey().find((c) => c.site === i); return c && { lights: c.lights, middle: c.middle, knot: c.knot, water: c.water } }, site.index)
          row.colonies[look] = await page.evaluate(() => window.mira.terrain.glowWorms.built.map(({ lights, drawn, silk, mirrors, washes }) => ({ lights, drawn, silk, mirrors, washes })))
          if (!colony) continue
          // Aim between the floor and the middle of the lights, so the roof fills the upper frame.
          const m = colony.middle
          aim = [m[0], eye[1] + (m[1] - eye[1]) * 0.7, m[2]]
        }
        await pose(page, errors, eye, aim, null, heading)
        await ticks(page, 240)
        if (!existsSync(names[0])) { await page.screenshot({ path: names[0] }); row.shots.push(names[0]) }
        if (colony) {
          // Close: a metre and a bit under the densest knot, a step back from it, looking up at it.
          const k = colony.knot
          const near = [k[0] - site.dir[0] * 0.55, k[1] - 1.25, k[2] - site.dir[1] * 0.55]
          await pose(page, errors, near, [k[0], k[1] - 0.12, k[2]], null, heading)
          await ticks(page, 120)
          if (!existsSync(names[1])) { await page.screenshot({ path: names[1] }); row.shots.push(names[1]) }
        }
        await pose(page, errors, outside, stand(site, site.mid, site.height * 0.55), null, heading)
        await ticks(page, 120)
        if (!existsSync(names[3])) { await page.screenshot({ path: names[3] }); row.shots.push(names[3]) }
        if (look > 0 && !existsSync(names[2])) {
          // Lamps: the buggy in the door with its headlamps on, and time for the roof to answer.
          await page.evaluate(() => window.mira.params.set('light.headlights', true))
          await pose(page, errors, eye, aim, stand(site, site.door, 0), heading)
          await ticks(page, 720)
          await page.screenshot({ path: names[2] }); row.shots.push(names[2])
          await page.evaluate(() => window.mira.params.set('light.headlights', false))
          await pose(page, errors, eye, aim, site.park, heading)
          await ticks(page, 600)
        }
      }
      row.builtInPlay = await page.evaluate(() => window.__built)
    } catch (e) { errors.push(`capture: ${e.message}`) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report-${new Date().toISOString().replace(/[:.]/g, '-')}.json`, JSON.stringify(report, null, 1))
  await browser.close()
  await app?.close?.()
}
for (const r of report) {
  if (r.errors.length || r.builtInPlay?.length) failed = true
  console.log(`${r.world} ${r.size} gfx ${r.gfx} profile ${r.profile}: hosts ${r.hosts} site ${JSON.stringify(r.site && { index: r.site.index, lights: r.site.lights, water: r.site.water, height: r.site.height })} colonies ${JSON.stringify(r.colonies)} frames ${r.shots.length} built in play ${r.builtInPlay?.length ?? 'not counted'} errors ${r.errors.length}`)
  for (const b of (r.builtInPlay ?? []).slice(0, 10)) console.log(`  built: ${b}`)
  for (const e of r.errors.slice(0, 6)) console.log(`  ${e.slice(0, 300)}`)
}
console.log(failed ? 'GLOW WORM SHOTS: builds in play or errors, see above' : 'GLOW WORM SHOTS: clean')
process.exit(failed ? 1 : 0)
