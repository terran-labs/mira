import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('phone-panel-backdrop')
const shots = process.env.MIRA_FRAME_DIR || 'tests/ui/artifacts/phone-panel-backdrop'
await mkdir(shots, { recursive: true })
// Chrome hands a touch beside a button to that button's list, Safari to what is under it (#1463).
const engines = { safari: () => webkit.launch(), chrome: () => chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] }) }
const wrong = [] // told at the end, so that one run shows every place
for (const [engine, launch] of Object.entries(engines)) {
const browser = await launch()
try {
  for (const [width, height] of [[390, 844], [412, 915], [1440, 900]]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone })
    page.setDefaultTimeout(15000)
    await page.goto(base + `?autoplay=1&room=backdrop-${engine}-` + Date.now())
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.dropping && !document.querySelector('.mira-shell')?.classList.contains('is-descending') && !document.querySelector('.mira-shell')?.hasAttribute('data-hud-reveal'), null, { timeout: 180000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 180000 })
    await page.evaluate(() => window.mira.params.set('daydream.seconds', 0, 'local'))
    const rail = page.locator('aside.world-inspector')
    const open = async () => {
      if (!await rail.isVisible()) {
        const toggle = page.locator('.inspector-toggle')
        // On phones, .inspector-toggle hides while panels are already open (aria-pressed="true").
        await page.waitForFunction(() => {
          const r = document.querySelector('aside.world-inspector')
          const t = document.querySelector('.inspector-toggle')
          const vis = el => !!el && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && el.getBoundingClientRect().width > 0
          return vis(r) || vis(t)
        })
        if (!await rail.isVisible() && await toggle.isVisible()) await toggle.click()
      }
      await rail.waitFor()
    }
    await open()
    if (phone) {
      const close = rail.locator('.panels-close')
      await close.waitFor()
      const header = rail.locator('.wi-card[data-section=world] > .wi-head')
      await header.tap()
      await rail.locator('.wi-card[data-section=world].is-open').waitFor()
      await header.tap()
      await close.waitFor()
      await rail.locator('.exit-world').tap()
      await page.locator('.exit-confirm .exit-stay').tap()
      await page.locator('.exit-confirm:has(.exit-stay)').waitFor({ state: 'hidden' })
      assert.ok(await rail.isVisible())
      await page.screenshot({ path: shots + '/' + engine + '-' + width + '-open.png' })
      for (const where of ['left', 'below']) {
        await open()
        await close.scrollIntoViewIfNeeded()
        const box = await close.boundingBox()
        const x = where === 'left' ? box.x / 2 : box.x + box.width / 2
        const y = where === 'left' ? box.y : (box.y + box.height + height) / 2
        assert.ok(x > 0 && y < height)
        await page.evaluate(() => {
          window.backdropEvents = []
          const controller = new AbortController()
          window.endBackdropProbe = () => controller.abort()
          for (const type of ['pointerdown', 'pointerup', 'touchstart', 'touchend', 'click']) {
            document.addEventListener(type, () => window.backdropEvents.push(type), { capture: true, signal: controller.signal })
          }
        })
        await page.touchscreen.tap(Math.floor(x), Math.floor(y))
        await rail.waitFor({ state: 'hidden', timeout: 5000 })
        assert.deepEqual(await page.evaluate(() => { window.endBackdropProbe(); return window.backdropEvents }), [])
        await page.screenshot({ path: shots + '/' + engine + '-' + width + '-' + where + '.png' })
      }
      // A touch from a script is a point unless told otherwise; a fingertip is 20 to 40 px wide.
      const cdp = engine === 'chrome' ? await page.context().newCDPSession(page) : undefined
      const finger = (type, x, y, radius) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, radiusX: radius, radiusY: radius, id: 1 }] })
      const tap = async (x, y, radius) => {
        if (!cdp) return page.touchscreen.tap(x, y)
        await finger('touchStart', x, y, radius); await finger('touchEnd', x, y, radius)
      }
      const list = rail.locator('.wi-cards'), game = rail.locator('.wi-card[data-section=game]')
      const opened = () => rail.locator('.wi-card.is-open').evaluateAll(cards => cards.map(card => card.dataset.section).join())
      const rest = async () => { await open(); await page.waitForTimeout(400) }
      // "Anywhere left of the panels" (the owner, 26 November 2026), up to the cards' drawn edge,
      // whichever button Chrome hands the touch to. On the cards every button does its own work.
      for (const radius of cdp ? [10, 20] : [0]) for (const row of ['Game card', 'Close controls']) for (const off of [-18, -14, -10, -6, -2, 2, 10]) {
        await rest()
        const edge = (await game.boundingBox()).x, box = await (row === 'Game card' ? game.locator('> .wi-head') : close).boundingBox()
        const x = Math.round(edge + off), before = await opened()
        const card = off > 0 && row === 'Game card'
        await tap(x, Math.round(box.y + box.height / 2), radius)
        const did = card
          ? await rail.locator('.wi-card[data-section=game].is-open').waitFor({ timeout: 5000 }).then(() => 'opens the card', () => 'leaves the card closed')
          : await rail.waitFor({ state: 'hidden', timeout: 5000 }).then(() => 'closes', () => 'stays open')
        await rest()
        const after = await opened()
        console.log(`TAP ${engine} ${width} finger ${radius} ${row} x ${x} (cards from ${edge}): ${did}, open before "${before}", after "${after}"`)
        if (did !== (card ? 'opens the card' : 'closes') || !card && after !== before) wrong.push(`${engine} ${width}, finger ${radius}, ${row}, x ${x}: ${did}, open before "${before}", after "${after}"`)
        // An open card stands alone on a phone: its title brings the list back.
        if (after) { await rail.locator('.wi-card.is-open > .wi-head').first().tap(); await close.waitFor() }
      }
      if (cdp) {
        // A finger that scrolls the list, from just beside the cards too, closes and opens nothing.
        // On its side a phone is too low for the list.
        await page.setViewportSize({ width: 740, height: 300 })
        await rest()
        const room = await list.evaluate(el => el.scrollHeight - el.clientHeight)
        assert.ok(room > 20, `the list has more than fits (${room} px)`)
        const box = await list.boundingBox(), edge = (await game.boundingBox()).x
        const y = Math.round(box.y + box.height * 0.8), up = Math.min(120, Math.round(box.height * 0.7))
        for (const x of [Math.round(box.x + box.width / 2), Math.round(edge) - 6]) {
          await list.evaluate(el => { el.scrollTop = 0 })
          await finger('touchStart', x, y, 10)
          for (let i = 1; i <= 10; i++) { await finger('touchMove', x, y - i * up / 10, 10); await page.waitForTimeout(16) }
          await finger('touchEnd', x, y - up, 10)
          await page.waitForTimeout(400)
          const by = await list.evaluate(el => Math.round(el.scrollTop)), shown = await rail.isVisible(), after = await opened()
          console.log(`SCROLL ${engine} ${width} from x ${x} (list from ${box.x}, cards from ${edge}): ${by} of ${room} px, panels ${shown ? 'open' : 'closed'}, open card "${after}"`)
          if (by <= 10 || !shown || after) wrong.push(`${engine} ${width}, a finger from x ${x}: scrolls the list ${by} px, panels ${shown ? 'open' : 'closed'}, open card "${after}"`)
        }
      }
    } else {
      await page.mouse.click(5, height / 2)
      assert.ok(await rail.isVisible())
      await page.screenshot({ path: shots + '/' + engine + '-desktop.png' })
    }
    await page.close()
  }
} finally { await browser.close() }
}
assert.deepEqual(wrong, [], 'a tap left of the cards closes the panels and does nothing else, and a finger still scrolls the list')
