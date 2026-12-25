// Issue #972. A laptop with a touchscreen starts on the desktop layout and keeps it when the screen is
// touched: only the thumb buttons come and go. A phone keeps the touch layout.
//   tools/heavy.sh node tools/browser-checks.mjs touch-laptop
// MIRA_TOUCH_LAPTOP_DIR=<folder> also keeps a picture of each state.
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'
import { waitForState } from './stateWait.mjs'

const base = serverUrl('touch-laptop'), out = process.env.MIRA_TOUCH_LAPTOP_DIR
if (out) await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true })

async function play(name, options, init) {
  const page = await (await browser.newContext(options)).newPage()
  if (init) await page.addInitScript(init)
  await page.goto(`${base}?autoplay=1&room=touch-laptop-${name}-${Date.now()}`)
  await waitForState(page, `${name}: play`, () => window.mira?.shell.playing && !mira.shell.transitioning && window.miraNet?.connected, undefined, 180)
  await page.evaluate(() => { mira.params.set('bots.count', 0); mira.bots.daydream?.setBlocker?.(() => true) })
  await waitForState(page, `${name}: the arrival to finish`, () => !document.querySelector('.mira-shell').hasAttribute('data-hud-reveal'), undefined, 30)
  return page
}
/** What is on screen, and where the parts that must never move stand. */
const read = page => page.evaluate(() => {
  const one = selector => document.querySelector(selector)
  const shown = selector => Boolean(one(selector)?.checkVisibility({ opacityProperty: true, visibilityProperty: true }))
  const box = selector => { const r = one(selector).getBoundingClientRect(); return [r.left, r.top, r.width, r.height].map(Math.round) }
  return {
    touchLayout: one('.mira-shell').classList.contains('has-touch'), panels: mira.shell.panelsOpen,
    thumbs: shown('.touch-actions [data-action=fire]'), controls: shown('.hud-navigation .inspector-toggle'),
    keys: shown('.gear-selector .gs-index'), tools: shown('.hud-accessories .acc-row[data-id=zorb]'), chat: shown('.hud-chat'),
    map: shown('.shell-minimap'), speed: shown('.focus-hud .fh-left'), close: shown('.world-inspector .panels-close'),
    places: { map: box('.shell-minimap'), gear: box('.gear-selector'), zorb: box('.hud-accessories .acc-row[data-id=zorb]') },
  }
})
const desktop = { touchLayout: false, controls: false, keys: true, tools: true, chat: true, map: true, close: false }
const has = (state, wanted, when) => { for (const [part, value] of Object.entries(wanted)) assert.deepEqual(state[part], value, `${when}: ${part} in ${JSON.stringify(state)}`) }
const picture = async (page, name) => { if (out) await page.screenshot({ path: join(out, `${name}.png`) }) }

try {
  // Touch points, with a trackpad as the main pointer. What emulation alone reports depends on the machine.
  const laptop = await play('laptop', { viewport: { width: 1280, height: 800 }, hasTouch: true }, () => {
    const real = window.matchMedia.bind(window), answers = { '(pointer: coarse)': false, '(any-pointer: fine)': true }
    window.matchMedia = query => query in answers ? new Proxy(real(query), { get: (list, key) => {
      if (key === 'matches') return answers[query]
      const value = list[key]; return typeof value === 'function' ? value.bind(list) : value
    } }) : real(query)
  })
  const settle = (panels, thumbs, what) => waitForState(laptop, `laptop: ${what}`, ([panels, thumbs]) => mira.shell.panelsOpen === panels &&
    document.querySelector('.mira-shell').classList.contains('has-inspector') === panels &&
    document.querySelector('.touch-actions [data-action=fire]').checkVisibility({ opacityProperty: true, visibilityProperty: true }) === thumbs, [panels, thumbs], 15)
    .then(() => laptop.waitForTimeout(600)) // The opacity fades (up to .55 s) end.

  const start = await read(laptop)
  has(start, { ...desktop, panels: true, thumbs: false }, 'laptop at the start')
  await picture(laptop, 'laptop-start')

  await laptop.locator('.world-inspector .wi-card[data-section=world] > .wi-head').tap()
  await waitForState(laptop, 'laptop: the touch to count and open the World card', () => mira.shell.touch.inUse &&
    document.querySelector('.wi-card[data-section=world]').classList.contains('is-open'), undefined, 15)
  await laptop.waitForTimeout(600)
  has(await read(laptop), { ...desktop, panels: true, thumbs: false, places: start.places }, 'laptop with a finger on the panels')
  await picture(laptop, 'laptop-finger-on-panels')

  await laptop.touchscreen.tap(500, 300)
  await settle(false, true, 'a tap on the view to close the panels and bring the thumb buttons')
  has(await read(laptop), { ...desktop, speed: true, places: start.places }, 'laptop driven by finger')
  await picture(laptop, 'laptop-finger')

  await laptop.mouse.move(600, 380); await laptop.mouse.move(620, 390)
  await settle(true, false, 'the mouse to send the thumb buttons away')
  has(await read(laptop), { ...desktop, places: start.places }, 'laptop back on its mouse')
  await picture(laptop, 'laptop-mouse')
  await laptop.context().close()
  console.log('laptop: desktop layout at the start, under a finger and back on the mouse. Only the thumb buttons came and went.')

  const phone = await play('phone', { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true })
  has(await read(phone), { touchLayout: true, panels: false, thumbs: true, controls: true, tools: false, chat: false, map: true, speed: true }, 'phone')
  await picture(phone, 'phone')
  console.log('phone: the touch layout, with its thumb buttons and Controls.')
} finally { await browser.close() }
