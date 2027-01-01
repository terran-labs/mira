// Saved worlds, against a real room server. Bugs caught: saving a world loses its seed or a
// setting, or stores the player's own audio settings with it; a saved world missing from the
// galaxy (its moon) after a reload; and the other checks below, through a room another player
// joins.
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs saved-worlds
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { mkdir } from 'node:fs/promises'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'
import { coreBrowserName, launchCoreBrowser } from '../../tools/lib/core-browser.mjs'
import { serverUrl } from './lib/server.mjs'
import { holdGalaxyAt } from './lib/galaxyClock.mjs'
import { settledLobby, waitForState } from './stateWait.mjs'
import { BIOME_CHOICE_NAMES, BIOME_NAMES, RECIPE_IDS } from '../../shared/recipes.ts'
const origin = serverUrl('saved-worlds').replace(/\/$/, '')
const room = 'saved-worlds-authority'
const entry = new URL(origin)
entry.searchParams.set('room', room)
const wait = ms => new Promise(resolve => setTimeout(resolve, ms))
const savedEntries = page => page.evaluate(() => JSON.parse(localStorage.getItem('mira.savedWorlds.v1')).entries)
const enterSaved = page => page.locator('.planet-card.is-pinned.is-shown .pc-enter').click()
const visibleToast = page => page.locator('.shell-toast:not([hidden])').allTextContents()
async function worldSaveControl(page) {
  await page.locator('.mira-shell.is-playing:not(.is-descending)').waitFor({ state: 'attached', timeout: 120000 })
  if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
  const head = page.locator('.world-inspector .wi-card[data-section="world"] > .wi-head')
  const openPanels = page.locator('.inspector-toggle[aria-pressed="false"]:visible')
  try {
    await head.filter({ visible: true }).or(openPanels).first().waitFor({ state: 'visible', timeout: 120000 })
  } catch (error) {
    const state = await page.evaluate(() => ({
      shell: document.querySelector('.mira-shell')?.className,
      rail: document.querySelector('.world-inspector')?.className,
      sections: [...document.querySelectorAll('.world-inspector .wi-card')].map(card => card.dataset.section),
      dialogs: [...document.querySelectorAll('[role=dialog]:not([hidden])')].map(dialog => dialog.getAttribute('aria-label')),
    }))
    throw new Error('World card unavailable: ' + JSON.stringify(state), { cause: error })
  }
  if (await openPanels.isVisible()) await openPanels.click()
  if (await head.getAttribute('aria-expanded') !== 'true') await head.click()
  return page.getByRole('button', { name: 'Save current world', exact: true })
}

async function bookmarkFixture(page, seed) {
  // Create the bookmark in play, before visiting the room used for the authority checks.
  const setup = new URL(origin)
  setup.searchParams.set('room', 'saved-worlds-setup-' + seed)
  setup.searchParams.set('autoplay', '1')
  await page.goto(setup.href)
  await page.waitForFunction(() => window.miraNet?.connected, null, { timeout: 120000 })
  const save = await worldSaveControl(page)
  await page.evaluate(seed => {
    const { params } = window.mira
    params.set('terrain.look', 2)
    params.set('world.seed', seed)
    params.set('terrain.treeCover', 0)
  }, seed)
  await save.click()
}

try {
  // The room server answers behind the dev server (its /presence), or there is nothing to test.
  let ready = false
  for (let i = 0; i < 100 && !ready; i++) {
    try { const response = await fetch(`${origin}/presence`); ready = response.ok && (await response.json()).version === 1 } catch {}
    if (!ready) await wait(200)
  }
  assert.ok(ready, `no room server behind ${origin}: run it through tools/browser-checks.mjs saved-worlds`)
  await mkdir('tests/ui/artifacts/saved-worlds', { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist'] })
  try {
    const page = await browser.newPage({ viewport: { width: 1280, height: 900 } })
    const errors = []; page.on('pageerror', error => errors.push(error.message))
    const readyPage = page => page.waitForFunction(() => window.mira?.shell?.galaxy?.live && document.documentElement.dataset.boot === 'done', null, { timeout: 120000 })
    await bookmarkFixture(page, 777)
    const [stored] = await savedEntries(page)
    assert.equal(stored.seed, 777); assert.equal(stored.world.values['terrain.treeCover'], 0)
    assert.ok(!Object.keys(stored.world.values).some(key => key.startsWith('audio.')))
    await page.goto(entry.href); await readyPage(page)
    await holdGalaxyAt(page)
    await page.waitForFunction(() => [...document.querySelectorAll('.saved-world-moon')].some(button => !button.hidden))
    // The settled lobby (the opening skipped), as a player sees it, for the screenshot.
    await settledLobby(page)
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    await page.screenshot({ path: 'tests/ui/artifacts/saved-worlds/desktop.png' })
    assert.equal(await page.locator('.saved-world-moon').count(), 1)
    await page.evaluate(() => { window.mira.shell.stopAttract(); window.mira.params.set('world.seed', 888) })
    const custom = await page.evaluate(() => JSON.stringify(window.mira.shell.galaxy.options.worlds.find(world => world.id === 'custom')))
    // An invitation cannot be replaced by different saved settings, even with the same recipe.
    await page.evaluate(() => { window.mira.shell.invited = true })
    await page.locator('.saved-world-moon').dispatchEvent('click')
    await enterSaved(page)
    assert.equal(await page.evaluate(() => window.mira.shell.dropping), false)
    assert.equal(await page.evaluate(() => window.mira.params.get('world.seed').value), 888)
    await page.evaluate(() => { window.mira.shell.invited = false })
    const moonBox = await page.locator('.saved-world-moon').boundingBox()
    assert.ok(moonBox)
    // A named room keeps both clients together. Unnamed saved-world entries start private rooms.
    const roomBefore = await page.evaluate(() => window.mira.shell.roomInput.value)
    assert.equal(roomBefore, room)
    await page.mouse.click(moonBox.x + moonBox.width / 2, moonBox.y + moonBox.height / 2)
    assert.equal(await page.evaluate(() => window.mira.shell.dropping), false)
    await enterSaved(page)
    await page.waitForFunction(() => window.mira.shell.dropping)
    // The room can welcome the host while terrain and graphics still prepare behind the descent.
    await waitForState(page, 'the host playing the restored world after covered entry', () =>
      window.mira.shell.playing && !window.mira.shell.dropping && !window.mira.shell.savedEntering && window.miraNet?.connected,
    undefined, 120)
    const preparation = await page.evaluate(() => performance.getEntriesByName('mira:descent preparation').at(-1)?.duration)
    if (preparation !== undefined) console.log('Saved world descent preparation:', Math.round(preparation), 'ms')
    assert.equal(await page.evaluate(() => window.mira.params.get('world.seed').value), 777)
    assert.equal(await page.evaluate(() => window.mira.params.get('terrain.treeCover').value), 0)
    assert.equal(await page.evaluate(() => window.mira.shell.roomInput.value), roomBefore, 'a saved world opens in the room the player was in')
    assert.equal(await page.evaluate(() => window.miraNet.ctx.room), room, 'the host joined the named room')
    assert.equal(await page.evaluate(() => JSON.stringify(window.mira.shell.galaxy.options.worlds.find(world => world.id === 'custom'))), custom)
    assert.equal(await page.evaluate(() => window.mira.shell.galaxy.savedTarget), false)
    // Verify the real visible World footer, not merely a hidden callback fixture.
    const save = await worldSaveControl(page)
    await save.click()
    const visibleStatus = async () => {
      const text = await page.locator('.wi-status').evaluate(element => {
        for (let node = element; node; node = node.parentElement) {
          const style = getComputedStyle(node)
          if (node.hidden || style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0) return ''
        }
        const box = element.getBoundingClientRect()
        return box.width > 0 && box.height > 0 && box.top < innerHeight && box.bottom > 0 ? element.textContent.trim() : ''
      })
      assert.ok(text, 'save feedback is visibly rendered')
      return text
    }
    const duplicateStatus = await visibleStatus()
    assert.deepEqual(await savedEntries(page), [stored], 'saving the same world does not add or replace a bookmark')
    assert.equal(await page.evaluate(() => window.mira.game.input.suspended), false)
    await page.evaluate(() => window.mira.params.set('terrain.treeCover', 0.1))
    await save.focus(); await page.keyboard.down('Enter')
    assert.equal(await page.evaluate(() => { window.mira.game.input.poll(); return window.mira.game.input.state.fire }), false)
    await page.keyboard.up('Enter')
    assert.notEqual(await visibleStatus(), duplicateStatus, 'saving a new snapshot gives different feedback from a duplicate')
    assert.ok((await savedEntries(page)).some(entry => entry.world.values['terrain.treeCover'] === 0.1), 'Enter saves the changed snapshot')
    await page.evaluate(() => window.mira.params.set('terrain.treeCover', 0.2))
    const special = await page.evaluate(() => window.mira.game.input.state.special)
    await page.keyboard.down('Space')
    assert.equal(await page.evaluate(() => window.mira.game.input.state.special), special)
    await page.keyboard.up('Space')
    const savedStatus = await visibleStatus()
    const beforeFailure = await savedEntries(page)
    assert.ok(beforeFailure.some(entry => entry.world.values['terrain.treeCover'] === 0.2), 'Space saves the changed snapshot')
    await page.evaluate(() => {
      window.mira.params.set('terrain.treeCover', 0.3)
      window.__setItem = Storage.prototype.setItem
      Storage.prototype.setItem = function(key, value) { if (key === 'mira.savedWorlds.v1') throw new Error('Storage test failure'); return window.__setItem.call(this, key, value) }
    })
    await save.click()
    assert.notEqual(await visibleStatus(), savedStatus, 'failed storage gives different feedback from success')
    assert.deepEqual(await savedEntries(page), beforeFailure, 'failed storage preserves the saved snapshots')
    await page.evaluate(() => { Storage.prototype.setItem = window.__setItem; document.activeElement.blur() })
    await page.keyboard.down('Enter')
    assert.equal(await page.evaluate(() => { window.mira.game.input.poll(); return window.mira.game.input.state.fire }), true)
    await save.focus(); await page.keyboard.up('Enter')
    assert.equal(await page.evaluate(() => { window.mira.game.input.poll(); return window.mira.game.input.state.fire }), false)
    await page.evaluate(id => {
      const { shell, params } = window.mira
      for (const entry of shell.savedWorlds.read().entries) if (entry.id !== id) shell.savedWorlds.remove(entry.id)
      shell.refreshSavedWorlds(); params.set('terrain.treeCover', 0); shell.inspector.open = false
    }, stored.id)
    console.log('Save feedback: visible success/duplicate/storage error; Enter/Space activation and key release isolated')
    // A second browser enters the existing authoritative room with different saved settings.
    const guestBrowser = await launchCoreBrowser()
    try {
      const guest = await guestBrowser.newPage({ viewport: { width: 390, height: 844 } })
      guest.on('pageerror', error => errors.push(error.message))
      await bookmarkFixture(guest, 999)
      await guest.goto(entry.href); await readyPage(guest)
      await holdGalaxyAt(guest)
      await guest.waitForFunction(() => [...document.querySelectorAll('.saved-world-moon')].some(button => !button.hidden))
      await guest.screenshot({ path: `tests/ui/artifacts/saved-worlds/phone-${coreBrowserName()}.png` })
      await guest.emulateMedia({ reducedMotion: 'reduce' })
      const [beforeJoin] = await visibleToast(guest)
      await guest.locator('.saved-world-moon').dispatchEvent('click')
      await enterSaved(guest)
      await waitForState(guest, 'the guest connected and playing with saved-world feedback', previous => {
        const text = document.querySelector('.shell-toast:not([hidden])')?.textContent.trim()
        return window.miraNet?.connected && window.mira.shell.playing && !window.mira.shell.savedEntering && text && text !== previous
      }, beforeJoin?.trim(), 120)
      assert.deepEqual(await guest.evaluate(() => ({
        room: window.miraNet.ctx.room, host: window.miraNet.isHost, seed: window.mira.params.get('world.seed').value,
      })), { room, host: false, seed: 777 }, 'the guest joined the existing room and received its seed')
      await page.evaluate(() => window.miraNet.setLocked(true))
      await guest.waitForFunction(() => !window.miraNet.canEditWorld)
      const guestSave = await worldSaveControl(guest)
      assert.equal(await guestSave.isEnabled(), true)
      await guestSave.click()
      await guest.evaluate(() => window.mira.shell.openMenu())
      assert.equal(await guest.evaluate(() => JSON.parse(localStorage.getItem('mira.savedWorlds.v1')).entries.length), 2)
      const firstId = await guest.evaluate(() => JSON.parse(localStorage.getItem('mira.savedWorlds.v1')).entries[0].id)
      await guest.locator(`.saved-world-moon[data-saved-world="${firstId}"]`).dispatchEvent('click')
      await enterSaved(guest)
      assert.equal(await guest.evaluate(() => window.mira.shell.dropping), false)
      assert.equal(await guest.evaluate(() => window.mira.params.get('world.seed').value), 777)
      // (Deleting and entering a bookmark from the Worlds panel was checked here; that panel is
      // not offered while OFFER_CUSTOM_PLANET is off, so no player can reach it.)
      await guest.evaluate(() => window.mira.shell.openMenu())
      assert.equal(await guest.locator('.galaxy-canvas').count(), 1)
      console.log(`${coreBrowserName()} passed authoritative override, reduced entry, locked guest save and restore`)
    } finally { await guestBrowser.close() }
    await page.evaluate(() => window.miraNet.setLocked(false))
    // Throw during application and ensure the borrowed target and input lifecycle recover.
    await page.evaluate(() => {
      const { shell, params } = window.mira
      // Away from the saved world first: a tap on the world a player is already in only returns
      // to it (Shell.tapWorld), and this needs a drop.
      shell.openMenu(); shell.stopAttract(); params.set('world.seed', 888); window.__apply = params.applySnapshot
      window.__restoreAttempted = false
      params.applySnapshot = () => { window.__restoreAttempted = true; throw new Error('Saved restore test failure') }
    })
    // Back in the lobby: a tap during its return flight is ignored, so wait for it to settle.
    await holdGalaxyAt(page)
    await settledLobby(page)
    const moon = await page.locator('.saved-world-moon').boundingBox()
    const [beforeRestore] = await visibleToast(page)
    await page.mouse.click(moon.x + moon.width / 2, moon.y + moon.height / 2)
    await enterSaved(page)
    // The failed restore ends the drop at once (too quickly to catch it under way): the player is
    // told, and nothing is left held.
    await waitForState(page, 'the failed drop to recover and say so', previous => {
      const text = document.querySelector('.shell-toast:not([hidden])')?.textContent.trim()
      return window.__restoreAttempted && !window.mira.shell.dropping && !window.mira.shell.savedEntering && text && text !== previous
    }, beforeRestore?.trim(), 30)
    assert.equal(await page.evaluate(() => window.mira.shell.galaxy.savedTarget), false)
    assert.deepEqual(await page.evaluate(() => ({
      playing: window.mira.shell.playing,
      inert: window.mira.shell.overlay.inert,
      suspended: window.mira.game.input.suspended,
    })), { playing: false, inert: false, suspended: true })
    assert.equal(await page.evaluate(() => JSON.stringify(window.mira.shell.galaxy.options.worlds.find(world => world.id === 'custom'))), custom)
    await page.evaluate(() => { window.mira.params.applySnapshot = window.__apply })
    assert.deepEqual(errors, [])
    console.log('Chromium: save/reload, direct moon drop, snapshot restore, room route and failure recovery OK')
    const legacy = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'no-preference' })
    try {
      const bookmark = {
        id: '8c378f18-14eb-4567-997d-35f1590884c4', savedAt: 1, recipeId: 'badlands', seed: 42,
        world: { mira: 'world', version: 1, values: { 'world.seed': 42, 'world.nameSeed': 77, 'terrain.look': 6 } },
      }
      await legacy.addInitScript(entry => localStorage.setItem('mira.savedWorlds.v1', JSON.stringify({ version: 1, entries: [entry] })), bookmark)
      const destination = new URL(origin)
      const legacyRoom = `saved-badlands-${Date.now()}`
      destination.searchParams.set('room', legacyRoom)
      await legacy.goto(destination.href)
      await readyPage(legacy)
      await holdGalaxyAt(legacy)
      await settledLobby(legacy)
      assert.equal(await legacy.locator('.galaxy-label[data-world="badlands"]').count(), 0)
      const moon = legacy.locator(`.saved-world-moon[data-saved-world="${bookmark.id}"]`)
      // The world it belongs to now (#1093), whatever that world is called.
      const badlands = RECIPE_IDS.indexOf('badlands')
      assert.ok((await moon.getAttribute('aria-label')).includes(` · ${BIOME_NAMES[badlands]} · `))
      await moon.tap()
      await enterSaved(legacy)
      await waitForState(legacy, 'the original saved Badlands world after entry', () =>
        window.miraNet?.connected && window.mira.shell.playing && !window.mira.shell.savedEntering, undefined, 120)
      const restored = await legacy.evaluate(() => {
        const { params, planets } = window.mira
        return { look: params.get('terrain.look').value, seed: params.get('world.seed').value,
          nameSeed: params.get('world.nameSeed').value, code: planets.encodeWorld(), room: window.miraNet.ctx.room }
      })
      assert.deepEqual({ look: restored.look, seed: restored.seed, nameSeed: restored.nameSeed, room: restored.room },
        { look: 6, seed: 42, nameSeed: 77, room: legacyRoom })
      assert.match(restored.code, /^badlands\.42~/)
      assert.match(restored.code, /(?:~|,)world\.nameSeed=77(?:,|$)/)
      assert.deepEqual(await savedEntries(legacy), [bookmark])
      // Bug caught (#1093): a host who tried another biome on an old world could not go back to its own.
      await worldSaveControl(legacy)
      const biome = await legacy.evaluate(old => {
        const { params } = window.mira
        const button = look => document.querySelector(`.world-inspector .wi-row[data-id="terrain.look"] button[data-value="${look}"]`)
        const state = () => ({ look: params.get('terrain.look').value, offered: !button(old).hidden })
        const seen = { opened: state() }
        button(0).click(); seen.repainted = state()
        params.set('world.seed', 43); seen.anotherWorld = state(); params.set('world.seed', 42)
        button(old).click(); seen.back = state()
        return seen
      }, badlands)
      assert.deepEqual(biome, {
        opened: { look: 6, offered: true }, repainted: { look: 0, offered: true },
        anotherWorld: { look: 0, offered: false }, back: { look: 6, offered: true },
      })
    } finally { await legacy.close() }

    const direct = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, reducedMotion: 'reduce' })
    try {
      const link = new URL(origin)
      link.searchParams.set('planet', 'badlands')
      await direct.goto(link.href)
      await readyPage(direct)
      const enter = direct.getByRole('button', { name: `Enter ${BIOME_CHOICE_NAMES[RECIPE_IDS.indexOf('badlands')]}`, exact: true })
      await enter.waitFor({ state: 'visible' })
      for (const viewport of [{ width: 390, height: 844 }, { width: 625, height: 289 }, { width: 1280, height: 900 }]) {
        await direct.setViewportSize(viewport)
        for (const population of [null, { online: 0, today: 7 }, { online: 3, today: 12 }]) {
          const layout = await direct.evaluate(snapshot => {
            window.mira.shell.lobbyTotals.setPopulation(snapshot)
            const button = document.querySelector('.galaxy-linked-entry')
            const nav = button?.closest('.galaxy-links')
            const footer = document.querySelector('.galaxy-totals-footer')
            const box = element => element?.getClientRects().length ? element.getBoundingClientRect().toJSON() : null
            return {
              viewport: { width: innerWidth, height: innerHeight },
              action: box(button), nav: box(nav), footer: box(footer),
              navMarginBottom: nav && getComputedStyle(nav).marginBottom,
              footerPosition: footer && getComputedStyle(footer).position,
              totals: footer?.innerText,
            }
          }, population)
          const { action, footer } = layout
          const condition = `${viewport.width} × ${viewport.height}, population ${JSON.stringify(population)}, layout ${JSON.stringify(layout)}`
          assert.ok(action, `legacy entry has a layout box at ${condition}`)
          assert.ok(action.height >= 44, `legacy entry has a 44 px target at ${condition}`)
          if (population === null) {
            assert.equal(footer, null, `unavailable totals hide the footer cleanly at ${condition}`)
            assert.equal(layout.totals, '', `unavailable totals render no text at ${condition}`)
            assert.ok(action.bottom <= viewport.height - 12, `legacy entry clears the bottom edge at ${condition}`)
          } else {
            assert.ok(footer, `totals have a layout box at ${condition}`)
            assert.ok(action.bottom + 8 <= footer.top + 0.01, `legacy entry clears the totals at ${condition}`)
            assert.ok(footer.bottom <= viewport.height - 12, `totals clear the bottom edge at ${condition}`)
          }
        }
      }
      await direct.setViewportSize({ width: 390, height: 844 })
      const menu = direct.getByRole('button', { name: 'Menu', exact: true })
      await menu.tap()
      await enter.waitFor({ state: 'hidden' })
      await menu.tap()
      await enter.tap()
      await waitForState(direct, 'direct entry into Badlands', () =>
        window.mira.shell.playing && !window.mira.shell.transitioning && window.mira.planets.currentPlanet().id === 'badlands',
      undefined, 120)
    } finally { await direct.close() }

  } finally { await browser.close() }
} finally { /* the runner stops its servers */ }
