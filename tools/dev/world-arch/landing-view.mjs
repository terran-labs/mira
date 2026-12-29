/**
 * World arch (#993): can someone who has just landed tell that the arch is there?
 *
 *   node tools/dev/world-arch/landing-view.mjs <out-dir> [--only alpine,desert,moon] [--day] [--arrival]
 *
 * For each public world as it is played, on a desktop page and on a phone page: the buggy at rest on
 * the landing, seen by the game's own chase camera, first as it arrives and then turned until the arch
 * stands just beside it (dead ahead, the driver's own car would hide it). No bots: they climb on the
 * parked car. With `--day` the clock stands still at an hour with the sun well up. The interface is
 * excluded by copying the game canvas after a draw. With --arrival leave the driver where the
 * game put them and take just that first view, even when the ring is out of frame.
 *
 * It prints where in the frame the arch's crown falls, and how many metres of the stone stand in
 * sight over the ground between and the planet's curve. Buildings and trees are not counted there:
 * those are for the eye, in the frames.
 *
 * With $NEXUS_URL set it uses that server, with $NEXUS_OUT set it writes there; otherwise it needs
 * $ARCH_URL. It starts no server. Every wait has a limit, and a frame that cannot be made is a
 * FAILED line and a non-zero exit.
 */
import { chromium } from 'playwright-core'
import { installShots, readPicture } from './drive-on.mjs'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

const base = (process.env.NEXUS_URL ?? process.env.ARCH_URL ?? '').replace(/\/$/, '')
if (!base) { console.error('set NEXUS_URL or ARCH_URL'); process.exit(2) }
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'landing-view')
const onlyAt = process.argv.indexOf('--only')
const worlds = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : ['alpine', 'desert', 'moon']
const arrival = process.argv.includes('--arrival')
const byDay = process.argv.includes('--day')
await mkdir(out, { recursive: true })

// A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT },
}
/** Stable reference seeds shared with the survey (shared/publicWorldIdentity.ts). */
const SEEDS = { volcanic: 982014, desert: 558900, alpine: 373048, archipelago: 8526, ice: 526290, moon: 594610, swamp: 562949 }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const started = Date.now(), clock = () => `${((Date.now() - started) / 1000).toFixed(0)} s`
let failures = 0

const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
const browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

async function shoot(world, size) {
  const name = `${world}-${size}`
  const ctx = await browser.newContext(SIZES[size])
  const page = await ctx.newPage()
  try {
    const code = world + '.' + SEEDS[world] + '~' + (world === 'alpine' ? 'v=1,terrain.alpineRevision=2,' : '') + 'world.arch=1'
    const query = new URLSearchParams({ world: code, room: 'archland' + world + size + Date.now().toString(36), vehicle: 'buggy', autoplay: 1, daydream: 0 })
    await page.goto(`${base}/?${query}`, { timeout: 60000 })
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.worldArch && !!window.mira.player, null, { timeout: 240000 })
    const resolved = await page.evaluate(() => {
      const { game, params, planets } = window.mira, read = key => params.get(key)?.value
      params.set('bots.count', 0)
      // The governor reads resolvedQualityProfile() in the running game, including on a production build.
      return { mobile: game.quality.governor.mobile, seed: read('world.seed'), recipe: planets.currentPlanet().id,
        revision: read('terrain.alpineRevision'), bases: read('world.spaceBases'), arch: read('world.arch') }
    })
    console.log('WORLD', name, resolved)
    if (resolved.mobile !== (size === 'phone')) throw new Error(`wrong quality profile for ${size}`)
    if (resolved.seed !== SEEDS[world] || resolved.recipe !== world || resolved.bases !== 2 || resolved.arch !== true ||
        (world === 'alpine' && resolved.revision !== 2)) throw new Error(`wrong destination: ${JSON.stringify(resolved)}`)
    await page.waitForFunction(() => {
      const { terrain, worldArch, game } = window.mira
      return terrain.ready && worldArch.standing && worldArch.view?.ready && !game.quality.isLoading
    }, null, { timeout: world === 'archipelago' && size === 'desktop' ? 300000 : 120000, polling: 250 })
    await page.evaluate(installShots)
    if (byDay) {
      // The hour with the sun nearest forty degrees up. After dark the scene's light is the moon, so the sun itself is asked.
      const day = await page.evaluate(async () => {
        const s = window.mira, frame = () => new Promise(r => requestAnimationFrame(r))
        s.params.set('sun.dayLength', 0)
        const at = async hour => {
          s.params.set('sun.timeOfDay', hour)
          for (let i = 0; i < 8; i++) await frame()
          const [x, y, z] = window.__miraTerminator?.sun ?? []
          return Math.atan2(y, Math.hypot(x, z)) * 180 / Math.PI
        }
        let best = null
        for (let hour = 0; hour < 24; hour += 0.5) { const deg = await at(hour), off = Math.abs(deg - 40); if (!best || off < best.off) best = { hour, off } }
        return best && { hour: best.hour, deg: await at(best.hour) }
      })
      if (!(day?.deg > 10)) throw new Error(`no hour with the sun up: ${JSON.stringify(day)}`)
      console.log(`HOUR ${name} hour=${day.hour} sunHeight=${day.deg.toFixed(1)}`)
    }
    for (const facing of arrival ? ['arriving'] : ['arriving', 'toward']) {
      if (!arrival) await page.evaluate(({ facing, beside }) => {
        const s = window.mira, t = s.terrain, spot = t.materializationPoint(), at = spot.position, p = t.worldArchSite().pose.p, size = t.data.size
        const wrap = v => v - Math.round(v / size) * size
        // Heading h faces (-sin h, -cos h).
        const heading = facing === 'arriving' ? spot.heading : Math.atan2(-wrap(p[0] - at.x), -wrap(p[2] - at.z)) + beside
        s.camera.clearCinematicPose?.()
        s.player.teleport({ x: at.x, y: t.heightAt(at.x, at.z) + 1.2, z: at.z, clone() { return { ...this } } }, heading)
      }, { facing, beside: (size === 'phone' ? 9 : 14) * Math.PI / 180 })
      for (let still = 0, tries = 0; still < 6 && tries < 40; tries++) {
        const speed = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) })
        still = speed < 0.3 ? still + 1 : 0
        await sleep(250)
      }
      const off = await page.evaluate(() => { const s = window.mira, t = s.terrain, at = t.materializationPoint().position, p = s.player.body.translation(), n = t.data.size, w = v => v - Math.round(v / n) * n; return Math.hypot(w(p.x - at.x), w(p.z - at.z)) })
      if (off > 8) throw new Error(`the car stands ${off.toFixed(0)} m from the landing (${facing})`)
      // The ground's detail and the eye's adaptation settle.
      await sleep(4000)
      const seen = await page.evaluate(() => {
        const s = window.mira, t = s.terrain, cam = s.game.camera, site = t.worldArchSite().pose, size = t.data.size, fall = 1 / (2 * 0.37613 * size)
        const wrap = v => v - Math.round(v / size) * size
        const dx = wrap(site.p[0] - cam.position.x), dz = wrap(site.p[2] - cam.position.z), D = Math.hypot(dx, dz), sill = site.p[1] - 12.5, top = sill + 28
        let steepest = -Infinity
        for (let d = 8; d < D - 23; d += 4) {
          const x = cam.position.x + dx / D * d, z = cam.position.z + dz / D * d
          const h = Math.max(t.heightAt(x, z), t.liquidHeightAt?.(x, z) ?? -Infinity)
          steepest = Math.max(steepest, (h - cam.position.y - d * d * fall) / d)
        }
        const lowest = cam.position.y + steepest * D + D * D * fall
        const v = cam.position.clone(); v.set(cam.position.x + dx, top - D * D * fall, cam.position.z + dz)
        cam.updateMatrixWorld(); v.project(cam)
        const faces = s.player.object.getWorldDirection(cam.position.clone()), aside = Math.atan2(dx, -dz) - Math.atan2(-faces.x, faces.z)
        return { turn: Math.atan2(Math.sin(aside), Math.cos(aside)) * 180 / Math.PI, distance: D, eye: cam.position.y - t.heightAt(cam.position.x, cam.position.z), shows: Math.max(0, Math.min(28, top - lowest)), short: Math.max(0, lowest - top), at: v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 ? [Math.round((v.x + 1) / 2 * innerWidth), Math.round((1 - v.y) / 2 * innerHeight)] : null }
      })
      const file = `landing-${name}-${facing}`
      const index = await page.evaluate(key => {
        const shots = window.__archShots
        shots.wanted.push(key)
        return shots.pictures.length
      }, file)
      await page.waitForFunction(i => window.__archShots.pictures.length > i, index, { timeout: 30000 })
      const { png, light, error } = await page.evaluate(readPicture, index)
      if (!png || light[0] === light[2]) throw new Error(error ?? 'blank game canvas')
      await writeFile(path.join(out, file + '.png'), Buffer.from(png, 'base64'))
      console.log(`LANDING ${name} ${facing}: arch ${seen.distance.toFixed(0)} m off, eye ${seen.eye.toFixed(1)} m up, ${seen.shows.toFixed(1)} of 28 m of the ring over the ground${seen.short > 0 ? `, its crown ${seen.short.toFixed(0)} m below what is in sight` : ''}, crown ${seen.at ? `at ${seen.at.join(', ')}` : 'outside the frame'}, ${Math.abs(seen.turn).toFixed(0)} degrees to the ${seen.turn > 0 ? 'right' : 'left'} of the car's nose (${clock()})`)
    }
  } catch (e) {
    failures++
    console.log(`FAILED landing-${name}: ${String(e).split('\n')[0]} (${clock()})`)
  } finally { await ctx.close().catch(() => {}) }
}

try {
  for (const world of worlds) for (const size of Object.keys(SIZES)) await shoot(world, size)
} finally { await browser.close().catch(() => {}) }
console.log(`${worlds.length * Object.keys(SIZES).length - failures} pages done, ${failures} failed, ${clock()}`)
process.exit(failures ? 1 : 0)
