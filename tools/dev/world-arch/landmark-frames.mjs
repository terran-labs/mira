/**
 * World arch (#993): a world's own landmark, as built and with another world's design in its place.
 * For the choice of what stands where Alpine's ring stands once the arch is a ring too.
 *
 *   node tools/dev/world-arch/landmark-frames.mjs <out-dir> [--only alpine:-1,alpine:8,moon:-1]
 *
 * Each entry is a world and a `world.monumentVariant` (-1 the world's own design). The buggy stands at
 * rest 45 m from the landmark, facing it, on whichever side of it the ground is most level, seen by
 * the game's own chase camera at 2 in the afternoon. Only the game's canvas is drawn.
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
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'landmark-frames')
const onlyAt = process.argv.indexOf('--only')
const wanted = (onlyAt > 0 ? process.argv[onlyAt + 1] : 'alpine:-1,alpine:8,moon:-1').split(',').map(t => { const [world, variant] = t.split(':'); return { world, variant: Number(variant) } })
await mkdir(out, { recursive: true })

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

/** The same ground for three seconds: every setting that builds the world again has done so. */
const settled = page => page.waitForFunction(() => {
  const w = window, data = w.mira.terrain.data, now = performance.now()
  if (w.landmarkData !== data || w.mira.terrain.ready === false) { w.landmarkData = data; w.landmarkSince = now }
  return now - w.landmarkSince > 3000
}, null, { timeout: 60000, polling: 200 })

async function shoot({ world, variant }) {
  const name = `${world}-${variant < 0 ? 'own' : `design${variant}`}`
  const ctx = await browser.newContext({ viewport: { width: 1440, height: 900 } })
  const page = await ctx.newPage()
  try {
    await page.goto(`${base}/?planet=${world}&room=landmark${world}${variant + 1}${Date.now().toString(36)}&vehicle=buggy&autoplay=1&daydream=0`, { timeout: 60000 })
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && !!window.mira.player, null, { timeout: 240000 })
    await page.evaluate(async ({ world, variant }) => {
      const { canonicalSeed } = await import('/shared/publicWorldIdentity.ts')
      const p = window.mira.params
      p.set('world.seed', canonicalSeed(world)); p.set('world.spaceBases', 2); p.set('world.monumentVariant', variant); p.set('sun.timeOfDay', 14)
    }, { world, variant })
    await settled(page)
    await hideInterface(page)
    const placed = await page.evaluate(() => {
      const s = window.mira, t = s.terrain, m = t.data.monument, size = t.data.size
      if (!m) return null
      const at = m.y
      let best = null
      for (let k = 0; k < 24; k++) {
        const a = k / 24 * Math.PI * 2, x = m.x + Math.cos(a) * 45, z = m.z + Math.sin(a) * 45
        let rough = 0
        for (let d = 14; d <= 58; d += 4) rough = Math.max(rough, Math.abs(t.heightAt(m.x + Math.cos(a) * d, m.z + Math.sin(a) * d) - at))
        // Square on to the design: it stands across the way it faces.
        const square = Math.abs(Math.cos(a) * m.dirX + Math.sin(a) * m.dirZ), cost = rough - square * 4
        if (!best || cost < best.cost) best = { cost, x, z, rough }
      }
      // Heading h faces (-sin h, -cos h).
      s.camera.clearCinematicPose?.()
      s.player.teleport({ x: best.x, y: t.heightAt(best.x, best.z) + 1.2, z: best.z, clone() { return { ...this } } }, Math.atan2(best.x - m.x, best.z - m.z))
      return { variant: s.params.get('world.monumentVariant')?.value, seed: s.params.get('world.seed')?.value, kind: m.kind, rough: best.rough, x: best.x, z: best.z, size }
    })
    if (!placed) throw new Error('this world has no landmark')
    for (let still = 0, tries = 0; still < 6 && tries < 40; tries++) {
      const speed = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) })
      still = speed < 0.3 ? still + 1 : 0
      await sleep(250)
    }
    await sleep(4000)
    const off = await page.evaluate(({ x, z, size }) => { const p = window.mira.player.body.translation(), w = v => v - Math.round(v / size) * size; return Math.hypot(w(p.x - x), w(p.z - z)) }, placed)
    if (off > 8) throw new Error(`the car stands ${off.toFixed(0)} m from where it was put`)
    await page.screenshot({ path: path.join(out, `landmark-${name}.png`) })
    console.log(`FRAME landmark-${name}: seed ${placed.seed}, world design ${placed.kind}, drawn as ${placed.variant}, ground within ${placed.rough.toFixed(1)} m (${clock()})`)
  } catch (e) {
    failures++
    console.log(`FAILED landmark-${name}: ${String(e).split('\n')[0]} (${clock()})`)
    await page.screenshot({ path: path.join(out, `landmark-${name}-FAILED.png`) }).catch(() => {})
  } finally { await ctx.close().catch(() => {}) }
}

try {
  await Promise.all(wanted.map(shoot))
} finally { await browser.close().catch(() => {}) }
console.log(`${wanted.length - failures} frames done, ${failures} failed, ${clock()}`)
process.exit(failures ? 1 : 0)
