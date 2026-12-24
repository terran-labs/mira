import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { webkit } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('phone-panel-backdrop')
const shots = process.env.MIRA_FRAME_DIR || 'tests/ui/artifacts/phone-panel-backdrop'
await mkdir(shots, { recursive: true })
const browser = await webkit.launch()
try {
  for (const [width, height] of [[390, 844], [412, 915], [1440, 900]]) {
    const phone = width < 700
    const page = await browser.newPage({ viewport: { width, height }, hasTouch: phone, isMobile: phone })
    page.setDefaultTimeout(15000)
    await page.goto(base + '?autoplay=1&room=backdrop-' + Date.now())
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
      await page.screenshot({ path: shots + '/' + width + '-open.png' })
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
        await page.screenshot({ path: shots + '/' + width + '-' + where + '.png' })
      }
    } else {
      await page.mouse.click(5, height / 2)
      assert.ok(await rail.isVisible())
      await page.screenshot({ path: shots + '/desktop.png' })
    }
    await page.close()
  }
} finally { await browser.close() }
