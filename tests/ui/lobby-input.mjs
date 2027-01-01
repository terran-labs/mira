// A full-screen saved-world layer once swallowed both drags and taps, even with no saves (#1419).
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'
import { holdGalaxyAt } from './lib/galaxyClock.mjs'

const url = serverUrl('lobby-input')
const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  // #1850: the address bar leaves only 331 CSS pixels. Check before any action
  // that would scroll the invitation into view on the player's behalf.
  const invitation = await browser.newPage({ viewport: { width: 852, height: 331 }, hasTouch: true, isMobile: true })
  await invitation.goto(new URL('/yeti', url).href)
  const meet = invitation.locator('.biome-banner.is-shown .biome-banner-meet')
  await meet.waitFor({ timeout: 120000 })
  await invitation.evaluate(() => document.fonts.ready.then(() => true))
  const visible = await meet.evaluate(button => {
    const rail = button.closest('.biome-pane-content')
    const box = button.getBoundingClientRect(), clip = rail.getBoundingClientRect()
    return rail.scrollTop === 0 && box.top >= clip.top && box.bottom <= Math.min(innerHeight, clip.bottom)
  })
  assert.ok(visible, 'Start Beside Them is fully visible without swiping the landscape card')
  await invitation.close()

  for (const touch of [true, false]) {
    const viewport = touch ? { width: 390, height: 844 } : { width: 1280, height: 800 }
    const page = await browser.newPage({ viewport, hasTouch: touch, isMobile: touch })
    await page.goto(url + '?intro=0')
    await page.waitForFunction(() => {
      const g = window.mira?.shell?.galaxy
      return document.documentElement.dataset.boot === 'done' && g?.live && !g.opening && g.controllable && g.worldsShown === 1
    }, null, { timeout: 120000 })
    await holdGalaxyAt(page)
    const start = await page.evaluate(() => {
      const g = window.mira.shell.galaxy
      const layers = [...document.querySelectorAll('.galaxy-ui > *')].map(el => ({
        name: el.className, width: el.offsetWidth, height: el.offsetHeight, events: getComputedStyle(el).pointerEvents,
      }))
      for (let y = innerHeight / 2; y < innerHeight * .75; y += 20) {
        for (let x = innerWidth / 3; x < innerWidth / 2; x += 20) {
          if (document.elementFromPoint(x, y) === g.canvas) return { x, y, yaw: g.yaw, layers }
        }
      }
      return { layers }
    })
    console.log(viewport, start.layers)
    for (const layer of start.layers) {
      if (layer.width >= viewport.width && layer.height >= viewport.height)
        assert.equal(layer.events, 'none', layer.name + ' must pass input to the galaxy')
    }
    assert.ok(start.x, 'open sky must hit the canvas')
    const { x, y } = start
    if (touch) {
      // Native input exercises browser hit testing, pointer capture and touch-action together.
      const cdp = await page.context().newCDPSession(page)
      await page.evaluate(() => {
        const canvas = window.mira.shell.galaxy.canvas
        window.canvasEvents = []
        for (const type of ['touchstart', 'touchmove', 'touchend', 'pointerdown', 'pointermove', 'pointerup']) {
          canvas.addEventListener(type, e => {
            if (e.isTrusted && (!('pointerType' in e) || e.pointerType === 'touch')) window.canvasEvents.push(type)
          }, { once: true, passive: true })
        }
      })
      const finger = (type, dx) => cdp.send('Input.dispatchTouchEvent', {
        type, touchPoints: type === 'touchEnd' ? [] : [{ x: x + dx, y }],
      })
      await finger('touchStart', 0)
      for (const dx of [20, 40, 60, 80]) await finger('touchMove', dx)
      await finger('touchEnd')
      await page.waitForFunction(() => window.canvasEvents.includes('touchend'))
      const events = await page.evaluate(() => window.canvasEvents)
      console.log(events)
      assert.deepEqual(events.sort(), ['pointerdown', 'pointermove', 'pointerup', 'touchend', 'touchmove', 'touchstart'])
    } else {
      await page.mouse.move(x, y)
      await page.mouse.down()
      await page.mouse.move(x + 80, y, { steps: 4 })
      await page.mouse.up()
    }
    await page.waitForFunction(yaw => {
      const g = window.mira.shell.galaxy
      return g.yaw < yaw && g.swingResting
    }, start.yaw)
    const planet = await page.evaluate(() => {
      const g = window.mira.shell.galaxy
      const box = g.canvas.getBoundingClientRect()
      for (const p of g.screen.filter(p => p.visible).sort((a, b) => b.radius - a.radius)) {
        const x = Math.round(box.left + p.x), y = Math.round(box.top + p.y)
        if (document.elementFromPoint(x, y) === g.canvas && g.pointerTarget({ clientX: x, clientY: y }, 0) === p.id)
          return { x, y, id: p.id, yaw: g.yaw }
      }
    })
    assert.ok(planet, 'a planet disc must be directly reachable')
    if (touch) await page.touchscreen.tap(planet.x, planet.y)
    else await page.mouse.click(planet.x, planet.y)
    await page.waitForFunction(id => window.mira.shell.selectedBiome?.recipe === id, planet.id)
    await page.locator('.biome-banner').waitFor({ state: 'visible' })
    console.log(touch ? 'Touch' : 'Mouse', 'pan', start.yaw, 'to', planet.yaw, 'selected', planet.id)
    await page.close()
  }
} finally { await browser.close() }
