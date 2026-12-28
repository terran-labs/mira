import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('phone-panel-backdrop')
const shots = process.env.MIRA_FRAME_DIR || 'tests/ui/artifacts/phone-panel-backdrop'
await mkdir(shots, { recursive: true })
// Chrome hands a touch beside a button to that button's list, Safari to what is under it (#1463).
const engines = { safari: () => webkit.launch(), chrome: () => chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] }) }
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
      // A fingertip is about 20 px wide, and a touch from a script is a point unless told otherwise.
      const cdp = engine === 'chrome' ? await page.context().newCDPSession(page) : undefined
      const finger = (type, x, y) => cdp.send('Input.dispatchTouchEvent', { type, touchPoints: type === 'touchEnd' ? [] : [{ x, y, radiusX: 10, radiusY: 10, id: 1 }] })
      const tap = async (x, y) => {
        if (!cdp) return page.touchscreen.tap(x, y)
        await finger('touchStart', x, y); await finger('touchEnd', x, y)
      }
      // The strip left of the panels, "anywhere" (the owner, 26 November 2026): beside a card,
      // beside the gap between two, and beside Close controls.
      const list = rail.locator('.wi-cards')
      const missed = []
      for (const row of ['card', 'gap', 'close']) for (const part of [0.2, 0.5, 0.85]) {
        await open()
        await close.waitFor()
        await page.waitForTimeout(400) // the rail comes to rest
        const card = await rail.locator('.wi-card[data-section=game]').boundingBox(), button = await close.boundingBox()
        const x = Math.round((await list.boundingBox()).x * part)
        const y = Math.round(row === 'card' ? card.y + card.height / 2 : row === 'gap' ? card.y + card.height + 4 : button.y + button.height / 2)
        await tap(x, y)
        if (!await rail.waitFor({ state: 'hidden', timeout: 5000 }).then(() => true, () => false)) missed.push(`${row} at ${x}, ${y}`)
      }
      assert.deepEqual(missed, [], `${engine} ${width}: a tap left of the panels closes them`)
      if (cdp) {
        // A finger that scrolls the list, from its empty edge too, closes and opens nothing.
        await open()
        await header.tap()
        await rail.locator('.wi-card[data-section=world].is-open').waitFor()
        await page.waitForTimeout(400)
        const room = await list.evaluate(el => el.scrollHeight - el.clientHeight)
        assert.ok(room > 40, `an open World card scrolls the list (${room} px)`)
        const box = await list.boundingBox(), x = Math.round(box.x + box.width / 2), y = Math.round(box.y + box.height * 0.7)
        await finger('touchStart', x, y)
        for (let i = 1; i <= 10; i++) { await finger('touchMove', x, y - i * 15); await page.waitForTimeout(16) }
        await finger('touchEnd', x, y - 150)
        await page.waitForTimeout(400)
        assert.ok(await list.evaluate(el => el.scrollTop) > 20, 'the list scrolled')
        assert.ok(await rail.isVisible(), 'scrolling the list leaves the panels open')
        assert.ok(await rail.locator('.wi-card[data-section=world].is-open').count(), 'and the card it began on')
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
