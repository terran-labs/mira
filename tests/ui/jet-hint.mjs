/**
 * The jet says how to lift off. Its contextual help leads with the lift keys, and a player who pushes W
 * (or the thumb stick) on the parked jet for two seconds is told which control lifts it, in the
 * contextual help: E on a keyboard, the THR + button on touch, which pulses. Using that control lifts the jet.
 * It also checks that a buggy sunk in lava is pointed at the Zorb, and the ZORB touch button.
 *
 * Bugs caught: a player on a parked jet never told how to lift off, or told the wrong control;
 * the hinted control not lifting it; a buggy sunk in lava not pointed at the Zorb; no ZORB button.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs jet-hint
 */
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { serverUrl } from './lib/server.mjs'
const base = serverUrl('jet-hint')
import { mkdir } from 'node:fs/promises'
const out = 'tests/ui/artifacts/jet-hint'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const errors = []
const altitude = page => page.evaluate(() => { const s = window.mira, p = s.player.body.translation(); return p.y - s.terrain.heightAt(p.x, p.z) })
try {
  for (const view of [{ name: 'desktop', viewport: { width: 1280, height: 720 } }, { name: 'phone', viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }]) {
    const context = await browser.newContext(view), page = await context.newPage()
    page.on('pageerror', e => errors.push(`${view.name}: ${e.message}`)); page.on('console', m => { if (m.type() === 'error') errors.push(`${view.name}: ${m.text()}`) })
    await page.goto(`${base}?room=jet-hint-${view.name}-${Date.now()}&vehicle=jet&autoplay=1`, { waitUntil: 'load' })
    await page.waitForFunction(() => window.mira?.game?.tick > 40, null, { timeout: 120000 })
    await page.waitForTimeout(800)
    // The controls card is off by default (control tips, 26 November 2026); the contextual help
    // lists the jet's lift control from the start: E on a keyboard, THR + on touch (first use).
    await page.waitForFunction(() => document.querySelector('.hud-help:not([hidden]) .hh-row'), null, { timeout: 15000 })
    const lift = await page.locator('.hud-help .hh-row').first().evaluate(el => el.innerText.replace(/\s+/g, ' ').trim())
    assert.match(lift, view.hasTouch ? /^THR \+ THR − UP \/ DOWN$/i : /^E Q UP \/ DOWN$/i, `${view.name}: the help leads with the lift keys`)
    await page.screenshot({ path: `${out}/${view.name}-card.png` })
    await page.waitForTimeout(6500) // the jet sits on its gear
    assert.ok(await altitude(page) < 2.5, `${view.name}: the jet is parked`)
    // The visitor's first move: push forward. Nothing happens, so the hint comes.
    let cdp
    if (view.hasTouch) {
      cdp = await context.newCDPSession(page)
      // The stick floats: a thumb down anywhere on the left half, pushed forward (touch-stick.mjs).
      const at = { x: view.viewport.width * 0.22, y: view.viewport.height * 0.62 }
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ ...at, id: 1 }] })
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [{ x: at.x, y: at.y - 70, id: 1 }] })
    } else await page.keyboard.down('w')
    // The prompt in the contextual help (ContextHelp.ts): the control's cap, then what holding it does.
    await page.waitForFunction(() => document.querySelector('.hud-help:not([hidden]) [data-id=liftoff]'), null, { timeout: 8000 })
    const hint = await page.locator('.hud-help [data-id=liftoff]').evaluate(el => [...el.querySelectorAll('kbd')].map(k => k.textContent).concat(el.querySelector('.hh-text').textContent).join(' '))
    assert.equal(hint, view.hasTouch ? 'THR + Hold to lift off' : 'E Hold to lift off')
    if (view.hasTouch) assert.equal(await page.locator('.touch-actions [data-action=throttleUp]').evaluate(b => b.classList.contains('is-hinted')), true, 'the THR + button pulses')
    await page.screenshot({ path: `${out}/${view.name}-hint.png` })
    if (view.hasTouch) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); else await page.keyboard.up('w')
    // Doing what it says lifts the jet.
    if (view.hasTouch) {
      const up = await page.locator('.touch-actions [data-action=throttleUp]').boundingBox()
      await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [{ x: up.x + up.width / 2, y: up.y + up.height / 2, id: 2 }] })
    } else await page.keyboard.down('e')
    await page.waitForFunction(() => { const s = window.mira, p = s.player.body.translation(); return p.y - s.terrain.heightAt(p.x, p.z) > 6 }, null, { timeout: 15000 })
    if (view.hasTouch) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] }); else await page.keyboard.up('e')
    await page.screenshot({ path: `${out}/${view.name}-airborne.png` })
    await context.close()
  }
  // A buggy sunk in the volcano's lava lake is pointed at the Zorb, which floats it out: the
  // Zorb control pulses (the ZORB thumb button on a phone, the left column's Zorb row on a
  // desktop; a416485d, which replaced the wings line). The ZORB button toggles zorb mode.
  for (const view of [{ name: 'desktop', viewport: { width: 1280, height: 720 } }, { name: 'phone', viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }]) {
    const context = await browser.newContext(view), page = await context.newPage()
    page.on('pageerror', e => errors.push(`wings ${view.name}: ${e.message}`))
    await page.goto(`${base}?room=wings-hint-${view.name}-${Date.now()}&vehicle=buggy&autoplay=1`, { waitUntil: 'load' })
    await page.waitForFunction(
      () =>
        window.mira?.game?.tick > 40 &&
        window.mira.shell?.playing &&
        !window.mira.shell.transitioning &&
        !window.mira.player?.body?.isKinematic(),
      null,
      { timeout: 120000 },
    )
    await page.waitForTimeout(500)
    // Disable the timed caldera magma geyser so an active eruption cannot catapult the Buggy
    // 50 m into the air before it sinks into the lava lake to exercise the real Zorb escape hint.
    await page.evaluate(() => {
      const s = window.mira, top = s.terrain.summit()
      s.params.set('world.geyserStrength', 0, 'local')
      s.player.teleport(s.game.camera.position.clone().set(top.x, top.lake.surface + 0.5, top.z), 0)
    })
    await page.waitForFunction(() => window.mira.player.canLiftOut, null, { timeout: 20000 })
    await page.waitForFunction(() => document.querySelector('.is-cued'), null, { timeout: 8000 })
    // And the contextual help says so in words, under the drum's column, with the cap to press.
    await page.waitForFunction(() => document.querySelector('.hud-help:not([hidden]) [data-id=zorb]'), null, { timeout: 8000 })
    assert.equal(await page.locator('.hud-help [data-id=zorb] kbd').textContent(), view.hasTouch ? 'ZORB' : 'Z')
    if (view.hasTouch) {
      assert.equal(await page.locator('.touch-actions [data-action=zorb]').evaluate(b => b.classList.contains('is-cued')), true, 'the ZORB button pulses')
      const zorb = page.locator('.touch-actions [data-action=zorb]')
      assert.equal(await zorb.getAttribute('aria-pressed'), 'false')
      await zorb.tap(); await page.waitForFunction(() => window.mira.game.input.state.zorb === true)
      await page.waitForFunction(() => document.querySelector('.touch-actions [data-action=zorb]').getAttribute('aria-pressed') === 'true')
      await page.screenshot({ path: `${out}/${view.name}-zorb.png` })
      await zorb.tap(); await page.waitForFunction(() => window.mira.game.input.state.zorb === false)
    }
    await page.screenshot({ path: `${out}/${view.name}-wings.png` })
    await context.close()
  }
  console.log(JSON.stringify({ ok: true, errors }))
} finally { await browser.close() }
if (errors.length) { console.log(errors); process.exitCode = 1 }
