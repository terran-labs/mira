// The lobby's three sheets by keyboard (LobbySheet, Shell.openLobbySheet). Bugs caught: focus
// lost or left behind the sheet; a switch to another sheet that closes instead of morphing; keys
// that never reach a control inside the sheet; focus not returned to the button that opened the
// sheet; the name or the buttons left out of place after closing; a shader built when a sheet
// opens or closes (the worlds' fade must be a uniform, a hitch otherwise).
//   MIRA_URL=http://127.0.0.1:5187/ tools/heavy.sh node tests/ui/lobby-sheets.mjs
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium, webkit } from 'playwright-core'
import assert from 'node:assert/strict'
import { waitForState } from './stateWait.mjs'
const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
 // Desktop, an iPad mini upright and on its side (the owner's device, 21 November 2026), and a phone.
 for (const [width, height] of [[1440, 900], [744, 1133], [1133, 744], [390, 844]]) {
  const page = await browser.newPage({ viewport: { width, height } })
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  // Every WebGL program link, counted.
  await page.addInitScript(() => { const link = WebGL2RenderingContext.prototype.linkProgram; window.__links = 0; WebGL2RenderingContext.prototype.linkProgram = function (p) { window.__links++; return link.call(this, p) } })
  await page.goto(`${process.env.MIRA_URL ?? 'http://127.0.0.1:5187/'}?room=lobby-sheets-${Date.now()}`)
  await waitForState(page, 'the settled lobby', () => document.documentElement.dataset.boot === 'done' && !window.mira?.shell?.galaxy?.opening && !document.documentElement.dataset.opening, undefined, 120)
  const links = await page.evaluate(() => window.__links)
  const active = () => page.evaluate(() => { const a = document.activeElement; return { dialog: a?.closest('dialog.lobby-sheet')?.className ?? null, button: a?.classList.contains('lobby-control') ? a.textContent.trim() : null } })
  const openMenu = async () => {
    if (width > 640) return
    await page.locator('.lobby-menu-button').focus()
    await page.keyboard.press('Enter')
  }
  // Welcome by keyboard: focus moves into its sheet and the name rises over it.
  await openMenu()
  await page.locator('.lobby-gear-dock .lobby-about').focus(); await page.keyboard.press('Enter')
  await waitForState(page, 'the Welcome sheet open with the name risen', () => !!document.querySelector('dialog.lobby-sheet-about[open]') && window.mira.shell.galaxy.liftShown === 1, undefined, 30)
  await waitForState(page, 'the worlds faded out', () => window.mira.shell.galaxy.worldsShown === 0, undefined, 30)
  assert.match((await active()).dialog ?? '', /lobby-sheet-about/, 'focus inside the Welcome sheet')
  const reach = async (word) => { for (let i = 0; i < 80; i++) { await page.keyboard.press('Tab'); if ((await active()).button === word) return true } return false }
  // While a sheet is open the lobby's buttons hide at every size (#758): Tab never reaches them,
  // the way on is the X (Escape), and Settings opens from its corner, with focus back there.
  assert.equal(await reach('Settings'), false, 'Tab never reaches the hidden buttons while Welcome is open')
  assert.equal(await page.evaluate(() => getComputedStyle(document.querySelector('.lobby-gear-dock')).visibility), 'hidden', 'the buttons are hidden while Welcome is open')
  await page.keyboard.press('Escape')
  await waitForState(page, 'Welcome closed', () => !document.querySelector('dialog.lobby-sheet[open]'), undefined, 30)
  assert.equal((await active()).button, width <= 640 ? 'Menu' : 'Welcome', 'focus back on the Welcome entry point')
  await openMenu()
  await page.locator('.lobby-gear-dock .lobby-gear').focus()
  await page.keyboard.press('Enter')
  await waitForState(page, 'the settings card open, the name back down', () => !!document.querySelector('#lobby-settings') && !document.querySelector('dialog.lobby-sheet[open]') && window.mira.shell.galaxy.liftShown === 0, undefined, 30)
  assert.ok(await page.evaluate(() => document.activeElement?.closest('#lobby-settings') !== null), 'focus inside the settings card')
  // A key reaches a control inside the card: Enter toggles mute.
  const sound = page.locator('#lobby-settings .wi-card[data-section=sound]')
  await sound.locator('.wi-head').click()
  const mute = sound.getByRole('switch', { name: 'Mute audio' })
  await mute.waitFor({ state: 'visible', timeout: 10000 })
  const before = await page.evaluate(() => window.mira.params.get('audio.muted').value)
  await mute.focus(); await page.keyboard.press('Enter')
  assert.equal(await page.evaluate(() => window.mira.params.get('audio.muted').value), !before, 'Enter reaches the mute switch inside the card')
  await page.keyboard.press('Enter')
  // Escape closes; focus returns to Settings, in its corner.
  await page.keyboard.press('Escape')
  await waitForState(page, 'the card closed', () => !document.querySelector('#lobby-settings'), undefined, 30)
  assert.deepEqual(await active(), { dialog: null, button: width <= 640 ? 'Menu' : 'Settings' }, 'focus back on the Settings entry point')
  await waitForState(page, 'the worlds back', () => window.mira.shell.galaxy.worldsShown === 1, undefined, 30)
  assert.equal(await page.evaluate(() => window.__links), links, 'no shader built while sheets opened and closed')
  assert.ok(await page.evaluate(() => !!document.querySelector('.galaxy-ui > .lobby-gear-dock') && !document.querySelector('.lobby-gear-dock.is-beside-sheet')), 'the buttons back in their corner')
  assert.deepEqual(errors, [])
  console.log(`${width}x${height}: ok`)
  await page.close()
 }
// Close buttons never wear a visible focus ring (#803): whether opened before any input,
// by pointer, or by keyboard, focus lands on the sheet/dialog container rather than the X,
// and even explicitly focusing the X under keyboard modality never draws an outline.
for (const [engine, touch] of [[chromium, false], [webkit, true]]) {
  const b = engine === chromium ? browser : await webkit.launch()
  try {
    const page = await b.newPage({ viewport: touch ? { width: 390, height: 844 } : { width: 1440, height: 900 }, hasTouch: touch })
    await page.goto(`${process.env.MIRA_URL ?? 'http://127.0.0.1:5187/'}?room=lobby-sheets-ring-${Date.now()}`)
    await waitForState(page, 'the settled lobby', () => document.documentElement.dataset.boot === 'done' && !window.mira?.shell?.galaxy?.opening && !document.documentElement.dataset.opening, undefined, 120)
    const sheets = [
      ['Welcome', '.lobby-gear-dock .lobby-about', 'dialog.lobby-sheet-about .lobby-sheet-close', 'dialog.lobby-sheet-about'],
      ['Keep Mira', '.lobby-gear-dock .lobby-keep', 'dialog.lobby-sheet-keep .lobby-sheet-close', 'dialog.lobby-sheet-keep'],
      ['Updates', '.lobby-version', 'dialog.lobby-sheet-updates .lobby-sheet-close', 'dialog.lobby-sheet-updates'],
      ['Settings', '.lobby-gear', '.lobby-settings-close', '#lobby-settings'],
    ]
    const closeState = (close, container) => page.evaluate(([sel, cont]) => {
      const x = document.querySelector(sel), s = x && getComputedStyle(x)
      const active = document.activeElement
      const hasRing = !!x && s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && s.outlineColor !== 'rgba(0, 0, 0, 0)'
      return { inside: !!active?.closest(cont), onClose: active === x, ring: hasRing }
    }, [close, container])
    const closed = () => waitForState(page, 'nothing open', () => !document.querySelector('dialog.lobby-sheet[open]') && !document.querySelector('#lobby-settings:not([hidden])'), undefined, 10)
    const tag = engine === chromium ? 'chrome, mouse' : 'webkit, touch'
    // Before any input: opened by the game itself, focus inside container, not on X, no ring.
    await page.evaluate(() => window.mira.shell.showLobbyAbout()); await page.waitForTimeout(400)
    assert.deepEqual(await closeState(sheets[0][2], sheets[0][3]), { inside: true, onClose: false, ring: false }, `${tag}: opened before any input, Welcome's X has no ring`)
    await page.evaluate(() => window.mira.shell['aboutSheet'].close()); await closed()
    for (const [name, opener, close, container] of sheets) {
      const button = page.locator(opener).first()
      const menu = page.locator('.lobby-menu-button')
      if (touch) await menu.tap()
      await (touch ? button.tap() : button.click()); await page.locator(close).waitFor({ state: 'visible', timeout: 5000 }); await page.waitForTimeout(200)
      assert.deepEqual(await closeState(close, container), { inside: true, onClose: false, ring: false }, `${tag}: ${name} opened by pointer, X is unfocused and unringed`)
      await page.keyboard.press('Escape'); await closed()
      if (touch) { await menu.focus(); await page.keyboard.press('Enter') }
      await button.evaluate(el => el.focus()); await page.keyboard.press('Enter'); await page.locator(close).waitFor({ state: 'visible', timeout: 5000 }); await page.waitForTimeout(200)
      assert.deepEqual(await closeState(close, container), { inside: true, onClose: false, ring: false }, `${tag}: ${name} opened by keyboard, X is unfocused and unringed`)
      // Even if explicitly focused under keyboard modality, the X still shows no ring.
      const focusedRing = await page.evaluate(sel => {
        document.documentElement.dataset.focusBy = 'keyboard'
        const x = document.querySelector(sel)
        x.focus()
        const s = getComputedStyle(x)
        return s.outlineStyle !== 'none' && parseFloat(s.outlineWidth) > 0 && s.outlineColor !== 'rgba(0, 0, 0, 0)'
      }, close)
      assert.equal(focusedRing, false, `${tag}: ${name} explicitly focused X still has no ring`)
      await page.keyboard.press('Escape'); await closed()
    }
    console.log(`${tag}: modal X close buttons never show a focus ring`)
  } finally { if (b !== browser) await b.close() }
}
console.log('LOBBY SHEETS OK')
} finally { await browser.close() }
