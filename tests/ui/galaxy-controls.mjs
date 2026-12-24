import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { waitForState } from './stateWait.mjs'
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.goto(`${process.env.MIRA_URL ?? 'http://127.0.0.1:5193/'}?intro=0&room=galaxy-controls-${Date.now()}`)
  await page.waitForFunction(() => window.mira?.shell?.galaxy?.live && !window.mira.shell.galaxy.opening && window.mira?.player && !window.mira.shell.deferEntry && document.documentElement.dataset.boot === 'done', null, { timeout: 120000 })
  await page.evaluate(() => { window.__pin = setInterval(() => window.mira.params.set('gfx.level', 2), 400); window.mira.shell.galaxy.options.still = () => true })
  // Keys and sticks move an aim and the view springs after it over the next drawn frames:
  // read the view once its swing has come to rest, never in the same instant as the key.
  const view = async () => {
    await page.waitForFunction(() => { const g = window.mira.shell.galaxy; return g.swingResting && Math.abs(g.reach - g.distance) < 0.01 * g.distance }, null, { timeout: 10000 })
    return page.evaluate(() => { const g = window.mira.shell.galaxy; return [g.yaw, g.pitch, g.distance] })
  }
  const before = await view()
  await page.keyboard.press('ArrowRight'); await page.keyboard.press('ArrowUp'); await page.keyboard.press('+')
  const after = await view()
  assert.ok(after[0] > before[0] && after[1] > before[1] && after[2] < before[2], 'keyboard orbits and zooms')
  await page.evaluate(() => {
    window.__pad = { connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons: Array.from({ length: 17 }, () => ({ pressed: false })) }
    Object.defineProperty(navigator, 'getGamepads', { configurable: true, value: () => [window.__pad] })
    window.__pad.axes = [0.8, -0.8, 0, -0.8]
  })
  // Held until the galaxy has polled the pad and moved (it reads it once a drawn frame), then let go.
  await waitForState(page, 'the gamepad stick to turn and zoom the view', after => { const g = window.mira.shell.galaxy; return g.yaw > after[0] && g.pitch > after[1] && g.distance < after[2] }, after, 30)
  await page.evaluate(() => { window.__pad.axes = [0, 0, 0, 0] })
  const stick = await view()
  assert.ok(stick[0] > after[0] && stick[1] > after[1] && stick[2] < after[2], 'sticks orbit and zoom')
  await page.evaluate(() => { window.__pad.buttons[15].pressed = true })
  await waitForState(page, 'the D-pad to focus a world', () => document.activeElement.classList.contains('galaxy-label'), undefined, 30)
  assert.equal(await page.evaluate(() => document.activeElement.classList.contains('galaxy-label')), true, 'D-pad focuses a world')
  await page.evaluate(() => { window.__pad.buttons[15].pressed = false; window.mira.shell.showPanel('settings') })
  await page.waitForTimeout(600)
  const panel = await view()
  await page.keyboard.press('ArrowRight')
  await page.evaluate(() => { window.__pad.axes[0] = 1 })
  await page.waitForTimeout(200)
  assert.deepEqual(await view(), panel, 'an open panel blocks galaxy controls')
  await page.evaluate(() => { window.__pad.axes[0] = 0; window.mira.shell.showPanel('index') })
  await page.waitForTimeout(600)
  await page.evaluate(() => { window.__pad.buttons[0].pressed = true })
  const enter = page.locator('.planet-card.is-pinned.is-shown .pc-enter')
  await enter.waitFor({ state: 'visible', timeout: 5000 })
  await page.evaluate(() => { window.__pad.buttons[0].pressed = false })
  await enter.click()
  await page.waitForFunction(() => window.mira.shell.dropping, null, { timeout: 5000 })
  assert.deepEqual(errors, [])
  console.log('GALAXY CONTROLS OK')
} finally { await browser.close() }
