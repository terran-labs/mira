/**
 * Two players in one room watch one UFO visit (#1006): a look, and a position check.
 *
 *   node tools/ufo-two-player-capture.mjs <url> <out folder> [far]
 *
 * Opens two pages in a fresh room, parks player B beside player A (or a kilometre off with
 * `far`, to see the distant light), has A call a craft with Phone home, and for the length of
 * the visit records both views as video and samples, on each page, the room time and where the
 * craft is drawn. Prints UFO SYNC PASS when both pages drew the craft at the same place at the
 * same room times, and FAIL otherwise. Frames are kept for review; nothing here measures cost.
 */
import { chromium } from 'playwright-core'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const base = process.argv[2] ?? 'http://localhost:5183/'
const out = resolve(process.argv[3] ?? '/tmp/ufo-two-player')
const far = process.argv[4] === 'far'
mkdirSync(out, { recursive: true })
const room = `ufo${Date.now().toString(36)}`
const size = { width: 960, height: 540 }
const args = ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist', '--autoplay-policy=no-user-gesture-required']
const browsers = [], pages = [], errors = []

async function open(name) {
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args })
  browsers.push(browser)
  const context = await browser.newContext({ viewport: size, recordVideo: { dir: join(out, name), size } })
  const page = await context.newPage()
  page.on('pageerror', e => errors.push(`${name}: ${e.message}`))
  const url = new URL(base)
  url.searchParams.set('autoplay', '1'); url.searchParams.set('room', room); url.searchParams.set('name', name)
  await page.goto(url.href)
  await page.waitForFunction(() => window.mira?.game?.tick > 10 && window.mira.player, null, { timeout: 180000 })
  await page.evaluate(() => { window.mira.shell?.play(); document.activeElement?.blur?.() })
  pages.push(page)
  return page
}

const sample = page => page.evaluate(() => {
  const s = window.mira, net = window.miraChat?.net
  const craft = s.game.scene.getObjectByName('ufo-studies-visit')
  const light = s.game.scene.getObjectByName('ufo-far-light')
  const p = s.player.object.position
  return {
    room: net?.clock?.now?.() ?? Date.now() / 1000, busy: s.ufo.busy, available: s.ufo.available,
    craft: craft?.parent ? [craft.position.x, craft.position.y, craft.position.z] : null,
    light: Boolean(light?.visible), player: [p.x, p.y, p.z],
  }
})

let failed = false
try {
  const a = await open('alice'), b = await open('bob')
  await a.waitForFunction(() => window.miraChat?.net?.remotes?.size >= 1, null, { timeout: 60000 })
  await b.waitForFunction(() => window.miraChat?.net?.remotes?.size >= 1, null, { timeout: 60000 })
  for (const page of pages) await page.evaluate(() => { window.mira.bots.remote = false; window.mira.params.set?.('bots.count', 0, 'local') })
  // Bob parks beside Alice, or far across the world, facing the same way.
  const at = await a.evaluate(() => { const p = window.mira.player.object.position; return [p.x, p.z] })
  const placed = await b.evaluate(([x, z, far]) => {
    const s = window.mira
    if (!far) { s.player.teleport({ x: x + 12, y: s.terrain.heightAt(x + 12, z + 6) + 2, z: z + 6 }, 0); return [x + 12, z + 6] }
    // Dry ground well above the sea or lava, about 900 m off, nose toward Alice so the light is ahead.
    const sea = s.params.get('world.lavaAltitude')?.value ?? 0
    for (const range of [900, 800, 1000, 700]) for (let k = 0; k < 16; k++) {
      const a = k * Math.PI / 8, bx = x + range * Math.cos(a), bz = z + range * Math.sin(a), h = s.terrain.heightAt(bx, bz)
      if (!(h > sea + 6)) continue
      s.player.teleport({ x: bx, y: h + 2, z: bz }, Math.atan2(bx - x, bz - z))
      return [bx, bz, h]
    }
    return null
  }, [...at, far])
  console.log('PLACED', JSON.stringify(placed))
  if (!placed) throw new Error('no dry ground for the far player')
  await a.waitForTimeout(6000)
  const before = await Promise.all(pages.map(sample))
  console.log('BEFORE', JSON.stringify(before))
  // Count what is built from the call onward, the way tools/gl-error-probe.mjs does: a craft or its
  // far light built when it appears is a build in view.
  for (const page of pages) await page.evaluate(() => {
    const b = window.mira.game.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
    const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
    window.__ufoBuilt = []
    b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...x) { window.__ufoBuilt.push('graph ' + id(this.object, this.material)); return build.apply(this, x) }; return node }
    b.createRenderPipeline = function (ro, ...args) { window.__ufoBuilt.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
  })
  const called = await a.evaluate(() => window.mira.ufo.call())
  console.log('CALLED', called)
  const trace = []
  const started = Date.now()
  let seenBoth = 0, worst = 0, lights = 0, compared = 0
  while (Date.now() - started < 60000) {
    const [sa, sb] = await Promise.all(pages.map(sample))
    trace.push({ ms: Date.now() - started, a: sa, b: sb })
    if (sa.craft && sb.craft) {
      seenBoth++
      // The two samples are taken a few milliseconds of room time apart; a craft at 40 m/s moves a metre or two in that.
      const gap = Math.hypot(sa.craft[0] - sb.craft[0], sa.craft[1] - sb.craft[1], sa.craft[2] - sb.craft[2])
      const slack = 3 + Math.abs(sa.room - sb.room) * 60
      compared++
      if (gap > slack) worst = Math.max(worst, gap)
    }
    if (sb.light) lights++
    if (trace.length % 8 === 0) for (const [i, page] of pages.entries()) await page.screenshot({ path: join(out, `${i ? 'bob' : 'alice'}-${String(trace.length).padStart(3, '0')}.png`) })
    if (seenBoth > 20 && !sa.busy && !sb.busy) break
    await a.waitForTimeout(250)
  }
  writeFileSync(join(out, 'trace.json'), JSON.stringify(trace))
  const busyOnBob = trace.some(t => t.b.busy)
  const built = await Promise.all(pages.map(page => page.evaluate(() => window.__ufoBuilt)))
  console.log('BUILT IN PLAY', JSON.stringify({ alice: built[0].length, bob: built[1].length, alice_what: [...new Set(built[0])], bob_what: [...new Set(built[1])] }))
  console.log('RESULT', JSON.stringify({ called, samples: trace.length, seenBoth, compared, worstGapMetres: +worst.toFixed(2), bobBusy: busyOnBob, bobLightSamples: lights, errors }))
  failed = !called || seenBoth < 20 || worst > 0 || !busyOnBob || errors.length > 0 || (far && lights < 5)
} catch (e) {
  console.log('ERROR', e?.stack ?? String(e)); failed = true
} finally {
  for (const page of pages) await page.context().close().catch(() => {})
  for (const browser of browsers) await browser.close().catch(() => {})
}
console.log(failed ? 'UFO SYNC FAIL' : 'UFO SYNC PASS')
process.exit(failed ? 1 : 0)
