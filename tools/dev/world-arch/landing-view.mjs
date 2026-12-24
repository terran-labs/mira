/**
 * World arch (#993): can someone who has just landed tell that the arch is there?
 *
 *   node tools/dev/world-arch/landing-view.mjs <out-dir> [--only alpine,desert,moon]
 *
 * For each public world as it is played, on a desktop page and on a phone page: the buggy at rest on
 * the landing, seen by the game's own chase camera, first as it arrives and then turned to face the
 * arch. The interface is hidden: only the game's own canvas is drawn, without the minimap's mark.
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
import { mkdir } from 'node:fs/promises'
import path from 'node:path'

const base = (process.env.NEXUS_URL ?? process.env.ARCH_URL ?? '').replace(/\/$/, '')
if (!base) { console.error('set NEXUS_URL or ARCH_URL'); process.exit(2) }
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'landing-view')
const onlyAt = process.argv.indexOf('--only')
const worlds = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : ['alpine', 'desert', 'moon']
await mkdir(out, { recursive: true })

// A phone frame is a phone page: src/core/device.ts tells a phone by its user agent, not its size.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT },
}
/** The public worlds' own seeds (shared/publicWorldIdentity.ts), checked against the game in the page. */
const SEEDS = { volcanic: 982014, desert: 558900, alpine: 373048, archipelago: 8526, ice: 526290, moon: 594610, swamp: 562949 }
const sleep = ms => new Promise(r => setTimeout(r, ms))
const started = Date.now(), clock = () => `${((Date.now() - started) / 1000).toFixed(0)} s`
let failures = 0

const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
const browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })

/** Only the game's own canvas, in the page and in every open shadow root. */
const hideInterface = page => page.evaluate(() => {
  window.mira.game.renderer.domElement.dataset.archView = '1'
  const visit = root => {
    const style = document.createElement('style')
    style.textContent = '*:not(html):not(body):not([data-arch-view]) { visibility: hidden !important } canvas[data-arch-view] { visibility: visible !important }'
    ;(root === document ? document.head : root).appendChild(style)
    for (const el of root.querySelectorAll('*')) if (el.shadowRoot) visit(el.shadowRoot)
  }
  visit(document)
})

async function shoot(world, size) {
  const name = `${world}-${size}`
  const ctx = await browser.newContext(SIZES[size])
  const page = await ctx.newPage()
  try {
    await page.goto(`${base}/?planet=${world}&seed=${SEEDS[world]}&room=archland${world}${size}${Date.now().toString(36)}&vehicle=buggy&autoplay=1&daydream=0`, { timeout: 60000 })
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.worldArch && !!window.mira.player, null, { timeout: 240000 })
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (size === 'phone' && profile !== 'mobile') throw new Error(`the phone page resolved the ${profile} quality profile`)
    const resolved = await page.evaluate(async recipe => {
      const mira = window.mira, { canonicalSeed } = await import('/shared/publicWorldIdentity.ts')
      mira.params.set('world.spaceBases', 2)
      mira.params.set('world.arch', true)
      return { seed: mira.params.get('world.seed')?.value, wanted: canonicalSeed(recipe), bases: mira.params.get('world.spaceBases')?.value, arch: mira.params.get('world.arch')?.value, recipe: mira.planets?.currentPlanet?.()?.id ?? null }
    }, world)
    if (resolved.seed !== resolved.wanted || resolved.bases !== 2 || resolved.arch !== true) throw new Error(`the world did not settle: ${JSON.stringify(resolved)}`)
    await sleep(500)
    await page.waitForFunction(() => window.mira.terrain.ready !== false && !!window.mira.terrain.worldArchSite?.() && !!window.mira.terrain.data?.spaceBases?.length, null, { timeout: 60000 })
    // Turning the bases and the arch on builds the world again, more than once, and each time puts the
    // car back where it was. Wait for the last of it: the same ground for three seconds.
    await page.waitForFunction(() => {
      const w = window, data = w.mira.terrain.data, now = performance.now()
      if (w.archLandData !== data || w.mira.terrain.ready === false) { w.archLandData = data; w.archLandSince = now }
      return now - w.archLandSince > 3000
    }, null, { timeout: 60000, polling: 200 })
    await hideInterface(page)
    for (const facing of ['arriving', 'toward']) {
      await page.evaluate(facing => {
        const s = window.mira, t = s.terrain, at = t.data.spaceBases[0].featured, p = t.worldArchSite().pose.p, size = t.data.size
        const wrap = v => v - Math.round(v / size) * size
        // Heading h faces (-sin h, -cos h).
        const heading = facing === 'arriving' ? at.heading : Math.atan2(-wrap(p[0] - at.x), -wrap(p[2] - at.z))
        s.camera.clearCinematicPose?.()
        s.player.teleport({ x: at.x, y: t.heightAt(at.x, at.z) + 1.2, z: at.z, clone() { return { ...this } } }, heading)
      }, facing)
      for (let still = 0, tries = 0; still < 6 && tries < 40; tries++) {
        const speed = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) })
        still = speed < 0.3 ? still + 1 : 0
        await sleep(250)
      }
      const off = await page.evaluate(() => { const s = window.mira, t = s.terrain, at = t.data.spaceBases[0].featured, p = s.player.body.translation(), n = t.data.size, w = v => v - Math.round(v / n) * n; return Math.hypot(w(p.x - at.x), w(p.z - at.z)) })
      if (off > 8) throw new Error(`the car stands ${off.toFixed(0)} m from the landing (${facing})`)
      // The ground's detail and the eye's adaptation settle.
      await sleep(4000)
      const seen = await page.evaluate(async () => {
        const contract = await import('/src/world/arch/contract.ts')
        const s = window.mira, t = s.terrain, cam = s.game.camera, site = t.worldArchSite().pose, size = t.data.size, fall = 1 / (2 * 0.37613 * size)
        const wrap = v => v - Math.round(v / size) * size
        const dx = wrap(site.p[0] - cam.position.x), dz = wrap(site.p[2] - cam.position.z), D = Math.hypot(dx, dz), sill = site.p[1] - contract.ARCH_OPENING_HEIGHT / 2, top = sill + 28
        let steepest = -Infinity
        for (let d = 8; d < D - 23; d += 4) {
          const x = cam.position.x + dx / D * d, z = cam.position.z + dz / D * d
          const h = Math.max(t.heightAt(x, z), t.liquidHeightAt?.(x, z) ?? -Infinity)
          steepest = Math.max(steepest, (h - cam.position.y - d * d * fall) / d)
        }
        const lowest = cam.position.y + steepest * D + D * D * fall
        const v = cam.position.clone(); v.set(cam.position.x + dx, top - D * D * fall, cam.position.z + dz)
        cam.updateMatrixWorld(); v.project(cam)
        return { distance: D, eye: cam.position.y - t.heightAt(cam.position.x, cam.position.z), shows: Math.max(0, Math.min(28, top - lowest)), short: Math.max(0, lowest - top), at: v.z < 1 && Math.abs(v.x) <= 1 && Math.abs(v.y) <= 1 ? [Math.round((v.x + 1) / 2 * innerWidth), Math.round((1 - v.y) / 2 * innerHeight)] : null }
      })
      await page.screenshot({ path: path.join(out, `landing-${name}-${facing}.png`) })
      console.log(`LANDING ${name} ${facing}: arch ${seen.distance.toFixed(0)} m off, eye ${seen.eye.toFixed(1)} m up, ${seen.shows.toFixed(1)} of 28 m of the ring over the ground${seen.short > 0 ? `, its crown ${seen.short.toFixed(0)} m below what is in sight` : ''}, crown ${seen.at ? `at ${seen.at.join(', ')}` : 'outside the frame'} (${clock()})`)
    }
  } catch (e) {
    failures++
    console.log(`FAILED landing-${name}: ${String(e).split('\n')[0]} (${clock()})`)
    await page.screenshot({ path: path.join(out, `landing-${name}-FAILED.png`) }).catch(() => {})
  } finally { await ctx.close().catch(() => {}) }
}

try {
  for (const world of worlds) await Promise.all(Object.keys(SIZES).map(size => shoot(world, size)))
} finally { await browser.close().catch(() => {}) }
console.log(`${worlds.length * Object.keys(SIZES).length - failures} pages done, ${failures} failed, ${clock()}`)
process.exit(failures ? 1 : 0)
