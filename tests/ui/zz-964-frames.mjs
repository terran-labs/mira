// One-off evidence run for #964, not committed: frames of the World card's "Reset N changes" at
// desktop and phone size on an Alpine world, and a two-player check that the host's reset leaves
// the planet (seed and biome) alone for a guest in the same room.
import '../../tools/lib/legacy-env.mjs'
import { chromium, webkit, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('zz-964-frames')
const shots = process.env.SHOTS_964 || '/tmp/hunt-ui-builder/964-frames'
await mkdir(shots, { recursive: true })
const SEED = 90210

for (const mode of ['desktop', 'phone']) {
  const touch = mode !== 'desktop'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const options = touch ? { ...devices['iPhone 14'] } : { viewport: { width: 1280, height: 800 } }
    const room = `r964-${mode}-${Date.now()}`
    const enter = async (page, query) => {
      await page.goto(`${base}?autoplay=1&room=${room}${query}`)
      await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 180000 })
      await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    }
    const planet = page => page.evaluate(() => ({ seed: mira.params.get('world.seed').value, look: mira.params.get('terrain.look').value, gravity: mira.params.get('world.gravity').value }))

    const host = await (await browser.newContext(options)).newPage()
    await enter(host, `&world=alpine.${SEED}`)
    const before = await planet(host)
    assert.equal(before.seed, SEED, 'the host is on the Alpine world asked for')
    assert.notEqual(before.look, 0, 'Alpine is not the registry default biome')

    const guest = await (await browser.newContext(options)).newPage()
    await enter(guest, '')
    await guest.waitForFunction(seed => mira.params.get('world.seed').value === seed, SEED, { timeout: 60000 })
    assert.deepEqual(await planet(guest), before, 'the guest is on the host’s planet')

    const rail = host.locator('aside.world-inspector')
    if (touch && await rail.isHidden()) await host.locator('.inspector-toggle').tap()
    else if (!touch && await host.evaluate(() => !!document.pointerLockElement)) await host.keyboard.press('Escape')
    await rail.waitFor({ state: 'visible', timeout: 30000 })

    // The section reset that sits with the Gravity row ("This world"), found from the row itself.
    const mark = () => host.evaluate(() => {
      const row = document.querySelector('aside.world-inspector .wi-row[data-id="world.gravity"]')
      let node = row?.parentElement, button = null
      while (node && !button) { button = node.querySelector(':scope > .wi-group-reset > button'); node = node.parentElement }
      document.querySelectorAll('[data-r964]').forEach(el => el.removeAttribute('data-r964'))
      button?.setAttribute('data-r964', '')
      return button ? button.innerText : null
    })
    const untouched = await mark()
    console.log(`964 ${mode}: fresh Alpine world, section reset reads "${untouched}"`)
    assert.equal(untouched, 'No changes', 'a fresh world counts no changes: the seed and biome are not changes')

    await host.evaluate(() => { mira.params.set('world.gravity', 12, 'local') })
    await guest.waitForFunction(() => mira.params.get('world.gravity').value === 12, null, { timeout: 30000 })
    await host.waitForTimeout(300)
    const label = await mark()
    console.log(`964 ${mode}: after moving Gravity, section reset reads "${label}"`)
    assert.equal(label, 'Reset 1 change')
    const button = host.locator('[data-r964]')
    await button.scrollIntoViewIfNeeded()
    await host.screenshot({ path: `${shots}/${mode}-1-reset-offered.png` })
    await (touch ? button.tap() : button.click())
    await host.waitForTimeout(300)
    const after1 = await button.innerText()
    if (/^Confirm/.test(after1)) await (touch ? button.tap() : button.click())
    await host.waitForFunction(() => mira.params.get('world.gravity').value === mira.params.get('world.gravity').def.default, null, { timeout: 10000 })
    await guest.waitForFunction(() => mira.params.get('world.gravity').value === mira.params.get('world.gravity').def.default, null, { timeout: 30000 })
    await host.waitForTimeout(1500)
    await mark()
    await host.locator('aside.world-inspector .wi-row[data-id="world.seed"]').scrollIntoViewIfNeeded()
    await host.screenshot({ path: `${shots}/${mode}-2-after-reset.png` })
    const hostAfter = await planet(host), guestAfter = await planet(guest)
    assert.equal(hostAfter.seed, before.seed, 'host keeps its seed'); assert.equal(hostAfter.look, before.look, 'host keeps its biome')
    assert.equal(guestAfter.seed, before.seed, 'guest keeps the seed'); assert.equal(guestAfter.look, before.look, 'guest keeps the biome')
    console.log(`964 ${mode}: two-player PASS: after the host's reset, host seed ${hostAfter.seed} look ${hostAfter.look} gravity ${hostAfter.gravity}; guest seed ${guestAfter.seed} look ${guestAfter.look} gravity ${guestAfter.gravity}`)
  } finally { await browser.close() }
}
