/**
 * Cave glow worm captures (#1003). A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/glow-worm-shots.mjs - "$NEXUS_OUT"'  (its server is $NEXUS_URL)
 *   elsewhere: node tools/glow-worm-shots.mjs <built checkout> <out dir> [--world=archipelago.8526] [--looks=1,2,3] [--sizes=desktop,phone] [--mirror=0]
 *                                              [--also=1/gain=12,3/silk=0.9/silkFar=16]
 *
 * --also films a look again with some of its numbers changed, as look1b, look3c and so on (wide, close and
 * mouth), so one run in a long queue can answer several questions. Development server only.
 *
 * One cave, one set of poses, every look: so the frames differ only in the look. The cave is the
 * one whose colony has the most lights, and every place the camera stands comes from the game's
 * own cave shape (CaveGlowWorms.sites), never from a copy of it here.
 *
 *   wide    from the floor back toward the mouth, looking up into the cave: the roof as a sky,
 *           with the water under it where the cave has any. Lamps off.
 *   close   beside the densest knot of lights, a little over a metre from it and just below, in open
 *           air by the cave's own rock field: the silk seen from its side. Lamps off.
 *   mouth   from outside the portal looking in, lamps off: what a driver sees arriving.
 *   unlit   from wherever along the passage a lamp's beam would fall on the most lights, looking
 *   lamps   at them: with the lamps off, then with the buggy under the camera and its headlamps on
 *           and time for the roof to answer. The same place twice, so the dimming can be measured.
 *
 * Look 0 is the same cave with no glow worms, to tell what is theirs from what is the cave's.
 * For the lamps-off frames the buggy waits outside, behind the mouth camera, so its arrival light
 * is not in a dark cave. The interface is hidden.
 *
 * The film camera glides from pose to pose, and a colony takes a passing camera for a passing engine,
 * as it should in play. So once the camera is at rest the colony is put back to undisturbed, which
 * it would come to by itself in about a minute of quiet. Not for the lamps frames: those are filmed
 * as the roof answered. The disturbance and the exposure at every frame are in the report.
 *
 * A phone frame is a phone page: a phone's user agent, and the take fails unless the game runs its
 * mobile profile: asked of src/core/quality.ts on a development server, and read from the mobile
 * row of gfx.glowWormShare on a built page, which cannot be asked.
 *
 * Per run: the frames, what was built after entry and at which step (none is right), the page's errors and each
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
const MOBILE_SHARE_AT_MEDIUM = 0.45
/** The looks filmed: the plain ones, then each of --also as its look number, a letter, and what it changes. */
const films = looks.map((look) => ({ look, tag: String(look), change: null }))
flag('also', '').split(',').filter(Boolean).forEach((entry, i) => {
  const [look, ...sets] = entry.split('/')
  films.push({ look: Number(look), tag: `${look}${'bcdefghijk'[i]}`, change: Object.fromEntries(sets.map((s) => { const [k, v] = s.split('='); return [k, Number(v)] })) })
})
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

/** Name the step the page is in, so a build in play is recorded against it. */
const stage = (page, name) => page.evaluate((name) => { window.__stage = name }, name)

/** The colony as it is after a minute of quiet (see the top). */
const quiet = (page) => page.evaluate(() => { window.mira.terrain.glowWorms.level = 0 })
/** What the colony was answering to when a frame was taken. */
const state = (page) => page.evaluate(() => { const s = window.mira; return { disturbance: +s.terrain.glowWorms.level.toFixed(3), exposure: +s.game.renderer.toneMappingExposure.toFixed(3) } })

/** `scouting`: only the place over the ground matters, since the game holds a film camera above a hill's top. */
async function pose(page, errors, camera, target, buggy, heading, scouting = false) {
  await page.evaluate(({ camera, target, buggy, heading }) => {
    const s = window.mira, V = s.game.camera.position.constructor, i = s.game.input.external
    i.z = 0; i.x = 0; i.brakes = true
    if (buggy) s.player.teleport(new V(buggy[0], buggy[1] + 0.6, buggy[2]), heading)
    s.camera.setCinematicPose(new V(...camera), new V(...target), 60)
  }, { camera, target, buggy, heading })
  await page.waitForFunction(({ camera, scouting }) => {
    // The world wraps: a place past its edge is reached at the same place one world over.
    const c = window.mira.game.camera.position, size = window.mira.terrain.glowWorms.sites()[0].world
    const off = (d) => size > 0 ? d - Math.round(d / size) * size : d
    return Math.hypot(off(c.x - camera[0]), scouting ? 0 : c.y - camera[1], off(c.z - camera[2])) < 0.2
  }, { camera, scouting }, { timeout: 60000 }).catch(async () => {
    const at = await page.evaluate(() => { const m = window.mira, p = m.game.camera.position, b = m.player?.vehicle?.body?.translation?.(); return { camera: [p.x, p.y, p.z], vehicle: b && [b.x, b.y, b.z], wrap: m.terrain.wrapSize } }).catch(() => null)
    errors.push(`camera did not reach ${camera.map((v) => v.toFixed(1))}: ${JSON.stringify(at)}`)
  })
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
        window.__stage = 'settings'
        b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push(`${window.__stage}: graph ${id(this.object, this.material)}`); return build.apply(this, a) }; return node }
        b.createRenderPipeline = function (ro, ...args) { window.__built.push(`${window.__stage}: pipeline ${id(ro.object, ro.material)}`); return pipeline.call(this, ro, ...args) }
        s.game.quality.setAuto(false)
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('weather.storminess', 0)
        s.params.set('sun.timeOfDay', HOUR)
        // Lamps go out by their brightness. Never by light.headlights: the level owns that, and
        // turning it on where the level has it off rebuilds every lit material (issue 1068).
        window.__lamps = s.params.get('light.headlightBrightness').value
        s.params.set('light.headlightBrightness', 0)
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
      // No glow worms yet: what is built in these ticks is the game's own.
      await page.evaluate(() => window.mira.params.set('caves.glowWorms', 0))
      await stage(page, 'before glow worms')
      await ticks(page, 300)
      for (const site of sites) await pose(page, errors, stand(site, site.back, 1.7), stand(site, site.mid, site.height * 0.6), site.park, Math.atan2(-site.dir[0], -site.dir[1]), true)
      await stage(page, 'glow worms')
      await page.evaluate((look) => window.mira.params.set('caves.glowWorms', look), firstLook)
      // Visit each host so its colony is planned and built, and film the one with the most lights.
      let best = null
      for (const site of sites) {
        const heading = Math.atan2(-site.dir[0], -site.dir[1])
        await pose(page, errors, stand(site, site.back, 1.7), stand(site, site.mid, site.height * 0.6), site.park, heading, true)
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
      // The first colony filmed sets the aim, and every look is filmed at it.
      let aim = null

      row.state = {}
      const shoot = async (path) => {
        if (existsSync(path)) return
        await page.screenshot({ path }); row.shots.push(path)
        row.state[path.slice(out.length + 1)] = await state(page)
      }
      for (const { look, tag, change } of films) {
        const names = ['wide', 'close', 'lamps', 'mouth', 'unlit'].map((k) => `${out}/look${tag}-${size}-${k}.png`)
        const wanted = look === 0 ? [names[0], names[3]] : change ? [names[0], names[1], names[3]] : names
        if (wanted.every((p) => existsSync(p))) continue
        await stage(page, `look ${tag}`)
        if (change) await page.evaluate(async ({ look, change }) => {
          const { GLOW_WORM_LOOKS } = await import('/src/world/terrain/caves/glowWorms/material.ts')
          window.__plain = { ...GLOW_WORM_LOOKS[look] }
          for (const k of Object.keys(change)) if (!(k in window.__plain)) throw new Error(`a look has no ${k}`)
          Object.assign(GLOW_WORM_LOOKS[look], change)
          // Planned again, as a change of look is: some of the numbers are the plan's.
          window.mira.terrain.glowWorms.builtLook = -1
        }, { look, change })
        await page.evaluate((look) => { const p = window.mira.params; p.set('caves.glowWorms', look); p.set('light.headlightBrightness', 0) }, look)
        await pose(page, errors, eye, aim ?? stand(site, site.mid, site.height * 0.62), null, heading)
        let colony = null
        if (look > 0) {
          await page.waitForFunction((i) => window.mira.terrain.glowWorms.survey().some((c) => c.site === i), site.index, { timeout: 90000 })
            .catch(() => errors.push(`look ${tag}: no colony was built`))
          colony = await page.evaluate((i) => { const c = window.mira.terrain.glowWorms.survey().find((c) => c.site === i); return c && { lights: c.lights, middle: c.middle, knot: c.knot, water: c.water } }, site.index)
          row.colonies[tag] = await page.evaluate(() => window.mira.terrain.glowWorms.built.map(({ lights, drawn, silk, mirrors, washes }) => ({ lights, drawn, silk, mirrors, washes })))
          if (!colony) continue
          // Aim between the floor and the middle of the lights, so the roof fills the upper frame.
          const m = colony.middle
          aim ??= [m[0], eye[1] + (m[1] - eye[1]) * 0.7, m[2]]
        }
        aim ??= stand(site, site.mid, site.height * 0.62)
        await pose(page, errors, eye, aim, null, heading)
        await ticks(page, 180)
        await quiet(page)
        await ticks(page, 60)
        await shoot(names[0])
        if (colony) {
          // Close: beside the densest knot and a little under it, wherever round it the air is most
          // open by the cave's own rock field, looking across at the silk.
          const k = colony.knot
          const near = await page.evaluate(async ({ k, i }) => {
            const shape = await import('/src/world/terrain/caves/cavernShape.ts'), volume = await import('/src/world/terrain/caves/cavernVolume.ts')
            const worms = window.mira.terrain.glowWorms, data = worms.sampler.data
            const c = worms.survey().find((c) => c.site === i).cavern, at = { s: 0, t: 0 }
            const rock = (x, y, z) => { shape.toLocal(c, x, z, at); return shape.rockField(c, at.s, at.t, y, volume.cavernRoofAt(data, c, x, z), { value: 0, skin: 0 }).value }
            let best = null
            for (const drop of [0.45, 0.7, 0.95, 1.25]) for (let a = 0; a < 24; a++) {
              const dx = Math.cos(a / 24 * 2 * Math.PI), dz = Math.sin(a / 24 * 2 * Math.PI)
              let worst = -Infinity
              for (const f of [0.35, 0.6, 0.8, 1, 1.15]) worst = Math.max(worst, rock(k[0] + dx * 1.15 * f, k[1] - drop * f, k[2] + dz * 1.15 * f))
              if (worst < -0.12 && (!best || drop < best.drop || (drop === best.drop && worst < best.worst))) best = { drop, worst, at: [k[0] + dx * 1.15, k[1] - drop, k[2] + dz * 1.15] }
            }
            return best?.at ?? null
          }, { k, i: site.index })
          if (!near) errors.push(`look ${tag}: no open air beside the densest knot`)
          await pose(page, errors, near ?? [k[0] - site.dir[0] * 0.55, k[1] - 1.25, k[2] - site.dir[1] * 0.55], [k[0], k[1] - 0.16, k[2]], null, heading)
          await quiet(page)
          await ticks(page, 120)
          await shoot(names[1])
        }
        await pose(page, errors, outside, stand(site, site.mid, site.height * 0.55), null, heading)
        await quiet(page)
        await ticks(page, 120)
        await shoot(names[3])
        if (look > 0 && !change && !existsSync(names[2])) {
          // Lamps: off and on from one place, chosen by the beam's own reach (material.ts).
          await stage(page, `look ${tag} lamps`)
          const shine = await page.evaluate(async ({ i, back, mid, up }) => {
            const { BEAM_NEAR, BEAM_FAR } = await import('/src/world/terrain/caves/glowWorms/material.ts')
            const worms = window.mira.terrain.glowWorms, cavern = worms.survey().find((c) => c.site === i).cavern
            const c = worms.colonies.get(cavern), p = c.plan.positions, d = c.plan.data, o = c.group.position
            const ramp = (a, b, x) => { const t = Math.min(1, Math.max(0, (x - a) / (b - a))); return t * t * (3 - 2 * t) }
            let best = null
            for (const f of [0, 0.25, 0.5, 0.75, 1]) for (let a = 0; a < 24; a++) {
              const at = [0, 1, 2].map((k) => back[k] + (mid[k] - back[k]) * f); at[1] = up
              const hx = Math.cos(a / 24 * 2 * Math.PI), hz = Math.sin(a / 24 * 2 * Math.PI)
              let sum = 0, rise = 0
              for (let n = 0; n < c.count; n++) {
                const x = o.x + p[n * 3] - at[0], y = p[n * 3 + 1] - at[1], z = o.z + p[n * 3 + 2] - at[2]
                const span = Math.hypot(x, y, z), flat = Math.hypot(x, z) || 1
                const lit = (1 - ramp(0.25, 0.6, y / span)) * ramp(0.35, 0.85, (x * hx + z * hz) / flat) * (1 - ramp(BEAM_NEAR, BEAM_FAR, span)) * d[n * 4 + 1]
                sum += lit; rise += lit * y / flat
              }
              if (!best || sum > best.sum) best = { sum, at, target: [at[0] + hx * 12, at[1] + 12 * rise / Math.max(sum, 1e-6), at[2] + hz * 12], heading: Math.atan2(-hx, -hz) }
            }
            return best
          }, { i: site.index, back: site.back, mid: site.mid, up: eye[1] })
          if (!(shine.sum > 0)) errors.push(`look ${tag}: no light stands where a lamp's beam falls`)
          await pose(page, errors, shine.at, shine.target, null, shine.heading)
          await ticks(page, 720)
          await quiet(page)
          await ticks(page, 60)
          await shoot(names[4])
          await page.evaluate(() => window.mira.params.set('light.headlightBrightness', window.__lamps))
          const under = [shine.at[0], shine.at[1] - 1.5, shine.at[2]]
          await pose(page, errors, shine.at, shine.target, under, shine.heading)
          await ticks(page, 720)
          // Set down again just before the picture: over water it has been sinking all this while.
          await pose(page, errors, shine.at, shine.target, under, shine.heading)
          await shoot(names[2])
          await page.evaluate(() => window.mira.params.set('light.headlightBrightness', 0))
          await pose(page, errors, eye, aim, site.park, heading)
          await ticks(page, 600)
        }
        if (change) await page.evaluate(async (look) => {
          const { GLOW_WORM_LOOKS } = await import('/src/world/terrain/caves/glowWorms/material.ts')
          Object.assign(GLOW_WORM_LOOKS[look], window.__plain)
          window.mira.terrain.glowWorms.builtLook = -1
        }, look)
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
  for (const b of (r.builtInPlay ?? [])) console.log(`  built, ${b}`)
  for (const e of r.errors.slice(0, 6)) console.log(`  ${e.slice(0, 300)}`)
}
console.log(failed ? 'GLOW WORM SHOTS: builds in play or errors, see above' : 'GLOW WORM SHOTS: clean')
process.exit(failed ? 1 : 0)
