/**
 * Two players in one room watch one UFO visit (#1006): a look, and a position check.
 *
 *   node tools/ufo-two-player-capture.mjs <url> <out folder> [far | unasked]
 *
 * Opens two pages in a fresh room, parks player B beside player A (or a kilometre off with
 * `far`, to see the distant light), has A call a craft with Phone home, and for the length of
 * the visit records both views as video and samples, on each page, the room time and where the
 * craft is drawn. Prints UFO SYNC PASS when both pages drew the craft at the same place at the
 * same room times, and FAIL otherwise. With `unasked` nobody calls: the gap settings go to one
 * minute and two visits must arrive by the room's schedule, the same two on both pages. Frames are kept for review; nothing here measures cost.
 */
import { chromium } from 'playwright-core'
import { mkdirSync, writeFileSync } from 'node:fs'
import { join, resolve } from 'node:path'

const base = process.argv[2] ?? 'http://localhost:5183/'
const out = resolve(process.argv[3] ?? '/tmp/ufo-two-player')
const far = process.argv[4] === 'far', unasked = process.argv[4] === 'unasked'
const SHAPES = ['triangle', 'pyramid', 'boomerang']  // UFO_VISIT_SHAPES, shared/ufoVisits.ts
const arrivals = { alice: [], bob: [] }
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
  // Which visits the room sent this page: who, schedule index (0 for a call), craft.
  page.on('websocket', ws => ws.on('framereceived', ({ payload }) => {
    if (typeof payload !== 'string' || !payload.includes('"ufo"')) return
    let m; try { m = JSON.parse(payload) } catch { return }
    if (m.type === 'ufo' && m.v?.[4] === 0) arrivals[name].push({ who: m.v[0], k: m.v[1], craft: SHAPES[m.v[2]] })
  }))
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
    light: Boolean(light?.visible), player: [p.x, p.y, p.z], wrap: s.terrain.wrapSize || 0,
    // Where the light falls on this screen, -1 to 1 each way, so a frame can be read against it.
    lightAt: light?.visible ? (v => [+v.x.toFixed(2), +v.y.toFixed(2), v.z < 1])(light.getWorldPosition(p.clone()).project(s.game.camera)) : null,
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
    // Dry ground well above the sea or lava, beyond the craft's own reach, with nothing between
    // it and the sky over Alice: a hill in the way hides the light, rightly, and shows nothing.
    const sea = s.params.get('world.lavaAltitude')?.value ?? 0
    const top = s.terrain.heightAt(x, z) + 40
    const clear = (bx, bz, h) => {
      for (let i = 1; i < 60; i++) {
        const f = i / 60
        if (s.terrain.heightAt(bx + (x - bx) * f, bz + (z - bz) * f) > h + 4 + (top - h - 4) * f - 6) return false
      }
      return true
    }
    for (const range of [650, 750, 550, 850]) for (let k = 0; k < 32; k++) {
      const a = k * Math.PI / 16, bx = x + range * Math.cos(a), bz = z + range * Math.sin(a), h = s.terrain.heightAt(bx, bz)
      // Level ground too: parked on a slope the chase camera looks down at the hill, not at the sky.
      const level = [[8, 0], [-8, 0], [0, 8], [0, -8]].every(([ox, oz]) => Math.abs(s.terrain.heightAt(bx + ox, bz + oz) - h) < 1.5)
      if (!(h > sea + 6) || !level || !clear(bx, bz, h)) continue
      s.player.teleport({ x: bx, y: h + 2, z: bz }, Math.atan2(x - bx, z - bz))
      return [bx, bz, h, range]
    }
    return null
  }, [...at, far])
  console.log('PLACED', JSON.stringify(placed))
  if (!placed) throw new Error('no dry ground in sight of the caller for the far player')
  if (far) {
    // Nose toward Alice, whichever way this vehicle counts its heading: turn round if she is not on screen.
    await b.waitForTimeout(2500)
    const ahead = await b.evaluate(([x, z, bx, bz, h]) => {
      const s = window.mira, c = s.game.camera, p = s.player.object.position
      const v = p.clone().set(x, s.terrain.heightAt(x, z) + 40, z).project(c)
      if (Math.abs(v.x) < 0.8 && Math.abs(v.y) < 0.9 && v.z < 1) return true
      s.player.teleport({ x: bx, y: h + 2, z: bz }, Math.atan2(x - bx, z - bz) + Math.PI)
      return false
    }, [...at, ...placed])
    console.log('FACING', ahead ? 'toward the caller' : 'turned round')
  }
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
  const called = unasked
    ? await a.evaluate(() => { const p = window.mira.params; p.set('ufo.visitGapMin', 1, 'local'); p.set('ufo.visitGapMax', 1, 'local'); return 'by schedule' })
    : await a.evaluate(() => window.mira.ufo.call())
  console.log('CALLED', called)
  const trace = []
  const started = Date.now()
  let seenBoth = 0, worst = 0, lights = 0, compared = 0, apart = 0, oneOff = 0
  // Each page draws the copy of the craft nearest its own camera, so in a world that wraps the two
  // may hold copies one world apart: the same craft. Compare them a world apart or not.
  const along = (d, wrap) => wrap > 0 ? d - Math.round(d / wrap) * wrap : d
  while (Date.now() - started < (unasked ? 240000 : 60000)) {
    const [sa, sb] = await Promise.all(pages.map(sample))
    trace.push({ ms: Date.now() - started, a: sa, b: sb })
    if (sa.craft && sb.craft) {
      seenBoth++
      // The two samples are taken a few milliseconds of room time apart; a craft at 40 m/s moves a metre or two in that.
      const gap = Math.hypot(along(sa.craft[0] - sb.craft[0], sa.wrap), sa.craft[1] - sb.craft[1], along(sa.craft[2] - sb.craft[2], sa.wrap))
      const slack = 3 + Math.abs(sa.room - sb.room) * 60
      compared++
      // An onlooker's craft waits unseen over the visited player for the frame before it takes up
      // the flight, so one sample apart is counted and reported; two running is a craft in two places.
      if (gap > slack) { if (++apart > 1) worst = Math.max(worst, gap); else oneOff++ } else apart = 0
    }
    if (sb.light) lights++
    if (trace.length % 8 === 0) for (const [i, page] of pages.entries()) await page.screenshot({ path: join(out, `${i ? 'bob' : 'alice'}-${String(trace.length).padStart(3, '0')}.png`) })
    if (seenBoth > 20 && !sa.busy && !sb.busy && (!unasked || arrivals.alice.length > 1)) break
    await a.waitForTimeout(250)
  }
  writeFileSync(join(out, 'trace.json'), JSON.stringify(trace))
  const busyOnBob = trace.some(t => t.b.busy)
  const built = await Promise.all(pages.map(page => page.evaluate(() => window.__ufoBuilt)))
  console.log('BUILT IN PLAY', JSON.stringify({ alice: built[0].length, bob: built[1].length, alice_what: [...new Set(built[0])], bob_what: [...new Set(built[1])] }))
  const onScreen = trace.filter(t => t.b.lightAt && t.b.lightAt[2] && Math.abs(t.b.lightAt[0]) < 1 && Math.abs(t.b.lightAt[1]) < 1)
  console.log('LIGHT ON SCREEN', JSON.stringify({ samples: onScreen.length, first: onScreen[0]?.b.lightAt ?? null, middle: onScreen[onScreen.length >> 1]?.b.lightAt ?? null }))
  console.log('RESULT', JSON.stringify({ called, samples: trace.length, seenBoth, compared, worstGapMetres: +worst.toFixed(2), singleSamplesApart: oneOff, bobBusy: busyOnBob, bobLightSamples: lights, errors }))
  console.log('ARRIVALS', JSON.stringify(arrivals))
  const scheduled = arrivals.alice.length > 1 && arrivals.alice.every(v => v.k > 0) && JSON.stringify(arrivals.alice) === JSON.stringify(arrivals.bob)
  failed = !called || (unasked && !scheduled) || seenBoth < 20 || worst > 0 || !busyOnBob || errors.length > 0 || (far && lights < 5)
} catch (e) {
  console.log('ERROR', e?.stack ?? String(e)); failed = true
} finally {
  for (const page of pages) await page.context().close().catch(() => {})
  for (const browser of browsers) await browser.close().catch(() => {})
}
console.log(failed ? 'UFO SYNC FAIL' : 'UFO SYNC PASS')
process.exit(failed ? 1 : 0)
