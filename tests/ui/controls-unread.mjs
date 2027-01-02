import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium, devices, webkit } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('controls-unread')
const capture = process.env.MIRA_CONTROLS_CAPTURE_DIR
if (capture) await mkdir(capture, { recursive: true })

// A tablet the size of a desktop exposes Controls while still accepting mouse and keyboard. (A touchscreen
// laptop, whose main pointer is its mouse, has the desktop layout and no such button: touch-laptop.mjs.)
for (const mode of ['desktop', 'phone']) {
  const phone = mode === 'phone'
  const browser = await (phone ? webkit.launch() : chromium.launch({ channel: 'chrome' }))
  try {
    const context = await browser.newContext(phone ? devices['iPhone 14'] : {
      viewport: { width: 1440, height: 1000 }, hasTouch: true, isMobile: true,
    })
    const page = await context.newPage()
    await page.goto(`${base}?autoplay=1&room=controls-unread-${mode}`, { timeout: 45000 })
    await page.waitForFunction(() => {
      const shell = document.querySelector('.mira-shell')
      return window.miraChat && shell?.classList.contains('is-playing') && !shell.classList.contains('is-descending')
    }, null, { timeout: 90000 })
    await page.evaluate(() => {
      window.mira.params.set('chat.overlay', false)
      window.mira.params.set('chat.hideBots', true)
    })

    const controls = page.locator('.inspector-toggle')
    const panels = page.locator('aside.world-inspector')
    const chat = panels.locator('.wi-card[data-section="chat"]')
    const close = panels.locator('.panels-close')
    const press = locator => phone ? locator.tap() : locator.click()
    const label = async count => {
      assert.equal((await controls.locator('.nav-label').textContent()).trim(), 'Controls', `${mode}, ${count} unread`)
      assert.equal(await controls.getAttribute('aria-label'), 'Open the controls')
    }
    const unread = count => page.waitForFunction(
      expected => window.miraChat.panel.unreadCount === expected, count, { timeout: 10000 },
    )
    const receive = count => page.evaluate(n => {
      const { net } = window.miraChat
      for (let i = 0; i < n; i++) net.chat.receive({ type: 'chat', from: 4242, text: 'Test message' })
    }, count)

    await controls.waitFor({ state: 'visible', timeout: 20000 })
    await unread(0)
    await label(0)
    await receive(1)
    await unread(1)
    await label(1)
    await receive(104)
    await unread(105)
    await label(105)
    if (capture) await controls.screenshot({ path: join(capture, `${mode}.png`), animations: 'disabled', timeout: 15000 })

    if (phone) await controls.tap()
    else await controls.press('Enter')
    await panels.waitFor({ state: 'visible' })
    assert.equal(await controls.getAttribute('aria-pressed'), 'true')
    assert.match(await chat.locator('.wi-sum').innerText(), /99\+ unread/)
    await press(chat.locator('.wi-head-toggle'))
    await unread(0)
    await press(chat.locator('.wi-card-close'))
    await close.waitFor({ state: 'visible' })
    assert.equal(await panels.isVisible(), true)
    assert.equal(await panels.locator('.wi-card.is-open').count(), 0)
    await press(close)
    await panels.waitFor({ state: 'hidden' })
    await controls.waitFor({ state: 'visible' })
    assert.equal(await controls.getAttribute('aria-pressed'), 'false')
    await label(0)

    await press(controls)
    await panels.waitFor({ state: 'visible' })
    await press(close)
    await panels.waitFor({ state: 'hidden' })
    console.log(`${mode}: Controls label checked at 0, 1, 105 and cleared. Chat shows 99+ and clears. Panels open and close.`)
  } finally {
    await browser.close()
  }
}
