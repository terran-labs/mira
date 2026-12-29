// The thumb buttons' states on a phone (the owner, 26 November 2026), in Flat, Holodeck (the default
// style) and Liquid, upright and sideways. Bugs it catches:
// - a switched-on Zorb or Wings that looks like off (Flat painted both the same tint);
// - an on look that fades after a while or when another button is pressed;
// - in Flat, a button with no held look, or one that loses it before the finger lifts (the owner,
//   26 November 2026: "All flat buttons need an active state"); rest, held, on and held while on
//   must all differ;
// - the sunk buggy's Zorb cue not reaching the button.
//   MIRA_URL=http://127.0.0.1:5213/ node tests/ui/touch-states.mjs [frames dir]
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import sharp from 'sharp'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5213/'
const out = process.argv[2]
if (out) mkdirSync(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })
const errors = []
/** What a button looks like: its painted body and ring, or shader presentation state in Liquid. */
const lookOf = (page, selector) => page.evaluate((sel) => {
  const b = document.querySelector(sel), s = getComputedStyle(b)
  if (b.dataset.glassSurface === 'shader') {
    const controls = window.mira?.game?.postChain?.glass?.controls
    let lift = controls?.presses?.get(b)?.face?.w
    if (lift === undefined && controls?.drawn) {
      const slot = [...controls.drawn].indexOf(b)
      if (slot >= 0) lift = controls.presentation.array[slot]?.w
    }
    return `${s.opacity} | shader | pressed=${b.getAttribute('aria-pressed') ?? 'none'} | lift=${Number(lift ?? 0).toFixed(3)}`
  }
  // A colour as the bytes it paints (the same colour can be written as rgb, oklab or color()).
  const c = (window.__px ??= document.createElement('canvas').getContext('2d', { willReadFrequently: true }))
  const bytes = (colour) => { c.clearRect(0, 0, 1, 1); c.fillStyle = '#000'; c.fillStyle = colour; c.fillRect(0, 0, 1, 1); return [...c.getImageData(0, 0, 1, 1).data].join(',') }
  return [s.opacity, bytes(s.backgroundColor), s.backgroundImage, s.boxShadow.replace(/(rgba?|oklab|color)\([^)]*\)/g, bytes), s.getPropertyValue('--glass-rim').trim(), s.getPropertyValue('--glass-sheen').trim()].join(' | ')
}, selector)
const look = (page, action) => lookOf(page, `.touch-actions [data-action=${action}]`)
async function meanLuma(page, selector) {
  const box = await page.locator(selector).boundingBox()
  const png = await page.screenshot({ clip: { x: box.x, y: box.y, width: Math.max(1, box.width), height: Math.max(1, box.height) }, scale: 'css' })
  const { data, info } = await sharp(png).removeAlpha().raw().toBuffer({ resolveWithObject: true })
  let total = 0
  for (let i = 0; i < data.length; i += info.channels) total += 0.2126 * data[i] + 0.7152 * data[i + 1] + 0.0722 * data[i + 2]
  return total / (info.width * info.height)
}
/** A real touch held on a button (CDP, so :active applies as on a phone): its look once active and again later while still held. */
async function held(page, cdp, selector, base) {
  const r = await page.locator(selector).boundingBox(), x = r.x + r.width / 2, y = r.y + r.height / 2
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x, y }] })
  // Wait for the press's own short colour change to take effect even under headless load,
  // then hold longer and sample again to verify the active look persists for the whole press.
  const deadline = Date.now() + 1500
  let early = await lookOf(page, selector)
  while (early === base && Date.now() < deadline) {
    await page.waitForTimeout(100)
    early = await lookOf(page, selector)
  }
  await page.waitForTimeout(350); const late = await lookOf(page, selector)
  await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
  await page.waitForTimeout(250)
  return { early, late }
}
// A tap, then the button's own colour and size transitions run out before anything is read.
const tap = async (page, action) => {
  await page.locator(`.touch-actions [data-action=${action}]`).tap(); await page.waitForTimeout(100)
  await page.waitForFunction((a) => document.querySelector(`.touch-actions [data-action=${a}]`).getAnimations().every((x) => x.playState !== 'running'), action, { timeout: 5000 })
}

try {
  for (const [label, viewport] of [['portrait', { width: 390, height: 844 }], ['landscape', { width: 844, height: 390 }]]) {
    for (const [style, value] of [['flat', 2], ['holodeck', 3], ['liquid', 0]]) {
      const context = await browser.newContext({ viewport, isMobile: true, hasTouch: true, deviceScaleFactor: 2 })
      const page = await context.newPage()
      page.on('pageerror', (e) => errors.push(e.message))
      await page.goto(`${base}?autoplay=1&vehicle=buggy&room=touch-states-${label}-${style}-${Date.now()}`)
      await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 180000 })
      await page.evaluate((v) => window.mira.params.set('hud.glass', v), value)
      await page.waitForFunction((s) => document.documentElement.dataset.glassMaterial === s, style, { timeout: 10000 })
      await page.locator('.touch-actions [data-action=zorb]').waitFor({ state: 'visible' })
      await page.waitForTimeout(600)
      const at = `${label} ${style}`
      const cdp = await context.newCDPSession(page)
      if (style === 'flat') {
        // Held, for as long as the finger is down: Brake (momentary), Wings off, Wings held while
        // on (it differs from on), then the Panels control and, with the panels open, Close.
        const check = async (selector, against, what) => {
          const base = against ?? await lookOf(page, selector), h = await held(page, cdp, selector, base)
          // Different from rest early in the press and still late in it (the tint itself may still be
          // easing in after the style switch, so the two samples need not be identical).
          assert.ok(h.early !== base && h.late !== base, `${at}: ${what} held looks different, for the whole press ${JSON.stringify({ base, ...h })}`)
        }
        await check('.touch-actions [data-action=brakes]', null, 'Brake')
        await check('.touch-actions [data-action=special]', null, 'Wings')
        await page.waitForFunction(() => document.querySelector('.touch-actions [data-action=special]').getAttribute('aria-pressed') === 'true', null, { timeout: 5000 })
        await check('.touch-actions [data-action=special]', await look(page, 'special'), 'Wings, while on,')
        await page.waitForFunction(() => document.querySelector('.touch-actions [data-action=special]').getAttribute('aria-pressed') === 'false', null, { timeout: 5000 })
        await check('.hud-navigation .inspector-toggle', null, 'Controls')
        await page.locator('aside.world-inspector .panels-close').waitFor({ state: 'visible', timeout: 10000 })
        await page.waitForTimeout(500)
        await check('aside.world-inspector .panels-close', null, 'Close controls')
        await page.locator('aside.world-inspector').waitFor({ state: 'hidden', timeout: 10000 })
        await page.waitForTimeout(500)
      }
      for (const action of ['zorb', 'special']) {
        const sel = `.touch-actions [data-action=${action}]`
        const off = await look(page, action)
        const offLuma = style === 'liquid' ? await meanLuma(page, sel) : 0
        await tap(page, action)
        await page.waitForFunction((a) => document.querySelector(`.touch-actions [data-action=${a}]`).getAttribute('aria-pressed') === 'true', action, { timeout: 5000 })
        await page.waitForFunction((a) => document.querySelector(`.touch-actions [data-action=${a}]`).getAnimations().every((x) => x.playState !== 'running'), action, { timeout: 5000 })
        if (style === 'liquid') {
          await page.waitForFunction((s) => {
            const b = document.querySelector(s)
            if (b?.dataset.glassSurface !== 'shader') return true
            const controls = window.mira?.game?.postChain?.glass?.controls
            const pressLift = controls?.presses?.get(b)?.face?.w ?? 0
            const slot = controls?.drawn ? [...controls.drawn].indexOf(b) : -1
            const renderedLift = slot >= 0 ? (controls.presentation.array[slot]?.w ?? 0) : 0
            return pressLift >= 0.75 && renderedLift >= 0.75
          }, sel, { timeout: 10000 })
          // Wait two game ticks + paint frames so headless WebGPU presents the lit shader frame.
          const tick0 = await page.evaluate(() => window.mira.game.tick)
          await page.waitForFunction((t) => window.mira.game.tick >= t + 2, tick0, { timeout: 10000 })
          await page.evaluate(() => new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r))))
          const onLuma = await meanLuma(page, sel)
          // whiteInkFace clamps face luminance over bright daytime backgrounds (landscape ~95 luma),
          // so require the switched-on shader lift (>= 0.75) and a positive painted pixel lift (> 1.0 luma).
          assert.ok(onLuma > offLuma + 1, `${at}: ${action} on paints brighter pixels (${offLuma.toFixed(1)} -> ${onLuma.toFixed(1)})`)
        }
        const on = await look(page, action)
        assert.notEqual(on, off, `${at}: ${action} on looks different from off`)
        if (out && action === 'zorb') await page.screenshot({ path: `${out}/${label}-${style}-zorb-on.png` })
        await page.waitForTimeout(2000)
        assert.equal(await look(page, action), on, `${at}: ${action} still looks on after 2 s`)
        await tap(page, 'brakes')
        assert.equal(await look(page, action), on, `${at}: ${action} still looks on after another button is pressed`)
        await tap(page, action)
        await page.waitForFunction((a) => document.querySelector(`.touch-actions [data-action=${a}]`).getAttribute('aria-pressed') === 'false', action, { timeout: 5000 })
        await page.waitForTimeout(200)
      }
      // The sunk buggy's Zorb cue reaches the button (its look is judged from frames).
      // (The game asks every frame whether to cue, and this buggy is not sunk: hold its answer off.)
      await page.evaluate(() => { const sh = window.mira.shell; sh.cueZorb(true); sh.__cue = sh.cueZorb; sh.cueZorb = () => {} })
      await page.waitForTimeout(200)
      assert.ok(await page.locator('.touch-actions [data-action=zorb].is-cued').count(), `${at}: the Zorb cue is on the button`)
      await page.evaluate(() => { const sh = window.mira.shell; sh.cueZorb = sh.__cue; sh.cueZorb(false) })
      console.log(`${at}: ok`)
      await context.close()
    }
  }
  assert.deepEqual(errors, [], 'no page errors')
  console.log('touch-states: ok')
} finally { await browser.close() }
