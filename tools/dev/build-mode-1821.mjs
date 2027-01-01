// Exercise the actual Build controls and keep the resulting frames on the capture machine.
import assert from 'node:assert/strict'
import { join } from 'node:path'
import { devices } from 'playwright-core'
import { launchCoreBrowser } from '../lib/core-browser.mjs'

const browser = await launchCoreBrowser()
const failures = []
async function capture(phone) {
  const page = await browser.newPage(phone ? devices['iPhone 14'] : { viewport: { width: 1440, height: 900 } })
  const label = phone ? 'phone' : 'desktop'
  const shot = async name => {
    await page.waitForTimeout(350)
    await page.screenshot({ path: join(process.env.NEXUS_OUT, label + '-' + name + '.png') })
  }
  page.on('pageerror', e => failures.push(e.message))
  try {
    await page.goto(process.env.NEXUS_URL + '?autoplay=1&planet=desert&seed=558900&daydream=0&room=build-1821-' + label + Date.now())
    await page.waitForFunction(() => window.mira?.shell.playing && !mira.shell.transitioning && mira.build?.available, null, { timeout: 150000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForTimeout(900)
    await page.evaluate(() => {
      mira.params.set('sun.dayLength', 0)
      mira.params.set('sun.timeOfDay', 12)
    })
    const press = loc => phone ? loc.tap() : loc.click()
    const card = page.locator('.wi-card[data-section="build"]')
    const settings = page.locator('.wi-card[data-section="performance"]')
    const mode = card.locator('[aria-label="Build Mode"]')
    const cam = card.locator('[aria-label="Build Cam"]')
    if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
    if (!await page.locator('aside.world-inspector').isVisible()) await press(page.locator('.inspector-toggle'))
    if (!phone && !await settings.evaluate(c => c.classList.contains('is-open'))) await press(settings.locator(':scope > .wi-head'))
    await press(card.locator(':scope > .wi-head'))
    await page.waitForFunction(() => mira.build.opened)
    await shot('off')
    assert.ok(await cam.isDisabled())
    assert.ok(!await settings.evaluate(c => c.classList.contains('is-open')))
    await press(mode)
    await page.waitForFunction(() => mira.build.flying && !mira.camera.blend)
    if (!phone) await page.mouse.move(600, 500)
    await shot('on')
    async function measure(name) {
      const result = await card.evaluate(c => {
        const items = [...c.querySelectorAll('.mb-camera, .mb-camera button, .mb-scroll, .mb-finishes, .mb-pick')].filter(e => e.clientWidth)
        return {
          hudGap: document.querySelector('.mb-help').getBoundingClientRect().top - c.getBoundingClientRect().bottom,
          pieceRoom: c.querySelector('.mb-scroll').getBoundingClientRect().bottom - c.querySelector('.mb-pick').getBoundingClientRect().bottom,
          width: c.clientWidth, palette: c.querySelector('.mb-scroll').clientHeight,
          long: !!c.querySelector('.mb-long').offsetWidth, keys: !!c.querySelector('kbd').offsetWidth,
          overflow: items.filter(e => e.scrollWidth > e.clientWidth + 1).map(e => [e.className, e.textContent, e.scrollWidth, e.clientWidth]),
        }
      })
      console.log(name, JSON.stringify(result))
      if (phone && (result.hudGap < 1 || result.pieceRoom < 0)) failures.push('phone panel overlaps help or cuts off first row')
      if (result.overflow.length || !result.palette || (name === 'narrow' && (result.long || result.keys))) failures.push(name + ' layout')
    }
    await measure(label)
    if (phone) return
    await page.locator('.rail-resize').focus()
    await page.keyboard.press('Home')
    await shot('narrow')
    await measure('narrow')
    await page.keyboard.press('End')
    await page.waitForTimeout(500)
    // Find open, nearly level ground away from spawn roads. Only move the camera.
    const site = await page.evaluate(() => {
      const { terrain, player } = mira
      const obstacles = terrain.staticObstacles?.() ?? []
      const p = player.object.position
      let best
      for (let i = 0; i < 96; i++) {
        const r = 230 + 70 * (i % 5), x = p.x + r * Math.cos(i * 2.4), z = p.z + r * Math.sin(i * 2.4)
        if (obstacles.some(o => Math.hypot(x - o.x, z - o.z) < o.radius + 44)) continue
        const y = terrain.heightAt(x, z)
        if (y <= (terrain.liquidHeightAt?.(x, z) ?? -Infinity)) continue
        let cost = 0
        terrain.forEachSolidObstacleNear?.(x, z, 22, () => { cost += 2 })
        for (let a = -20; a <= 20; a += 5) for (let b = -20; b <= 20; b += 5) {
          cost += Math.abs(terrain.heightAt(x + a, z + b) - y) / 81
        }
        if (!best || cost < best.cost) best = { x, y, z, cost }
      }
      if (!best) throw new Error('No open site')
      mira.camera.buildCameraAt(best.x, best.y, best.z, 40)
      return best
    })
    console.log('Clear site', site)
    await page.waitForFunction(() => !mira.camera.blend)
    await card.locator('[aria-label="Top-Down"]').click()
    await page.waitForFunction(() => mira.game.camera.getWorldDirection(mira.game.camera.position.clone()).y < -0.99)
    const ramps = card.locator('details[data-group="Ramps"]')
    if (!await ramps.evaluate(r => r.open)) await ramps.locator('summary').click()
    await ramps.getByText('Ramp or bridge', { exact: true }).click()
    // Start the span away from the panel and HUD.
    await page.mouse.click(485, 545)
    await page.waitForFunction(() => !!mira.build.spanStart)
    for (const [x, y] of [[780, 480], [735, 575], [510, 360], [760, 620]]) {
      await page.mouse.move(x, y)
      await page.waitForTimeout(280)
      if (await page.evaluate(() => !!mira.build.candidate)) break
    }
    await shot('second-end')
    assert.ok(await page.locator('.mb-cancel').isVisible())
    if (!await page.evaluate(() => !!mira.build.candidate)) failures.push('no valid end')
    for (const x of [575, 560, 545, 535, 525, 515, 505]) {
      await page.mouse.move(x, 545)
      await page.waitForTimeout(250)
      if (await page.evaluate(() => mira.build.shownShape.startsWith('red|'))) break
    }
    await shot('invalid')
    assert.ok(await page.evaluate(() => !mira.build.candidate && mira.build.shownShape.startsWith('red|') && !!mira.game.scene.getObjectByName('player-base-preview')))
    await page.keyboard.press('Escape')
    await page.waitForTimeout(350)
    assert.ok(await page.evaluate(() => !mira.build.spanStart && mira.build.isActive && mira.build.tool === 'place' && !mira.build.pieces.length))
    await cam.click()
    await page.waitForFunction(() => !mira.build.flying && !mira.camera.blend)
    await shot('cam-off')
    console.log('Build Mode kept the panel open after Escape and released Build Cam')
  } catch (err) {
    failures.push(label + ' ' + err.message)
    await shot('failure').catch(() => {})
  } finally { await page.close() }
}
try {
  await capture(false)
  await capture(true)
} finally { await browser.close() }
assert.deepEqual(failures, [])
console.log('Build Mode desktop and phone checks passed')
