// Scoped Copy JSON and Apply JSON from clipboard beside every reset-to-defaults footer,
// across the lobby Settings panel and all in-game cards, on desktop Chrome and iPhone WebKit.
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs section-json
import '../../tools/lib/legacy-env.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit, devices } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('section-json')
const shots = 'tests/ui/artifacts/section-json'
await mkdir(shots, { recursive: true })

const checkFootersGeometry = async (page, rootSelector, isTouch) => {
  return page.evaluate(({ rootSelector, isTouch }) => {
    const root = document.querySelector(rootSelector)
    if (!root) return { ok: false, reason: `Missing ${rootSelector}` }
    const issues = []
    let count = 0
    for (const selector of ['.wi-group-reset', '.wi-foot:has(> .reset-all)']) {
      for (const foot of root.querySelectorAll(selector)) {
        const card = foot.closest('.wi-card')
        if (!card?.classList.contains('is-open')) continue
        const fold = foot.closest('details')
        if (fold && !fold.open) continue
        if (foot.closest('.is-absent, [hidden], .lobby-liquid-wrap:not(.is-present)')) continue
        const copy = foot.querySelector('.wi-json-actions > button[data-wi-json="copy"]')
        const apply = foot.querySelector('.wi-json-actions > button[data-wi-json="apply"]')
        const reset = foot.querySelector(':scope > button.reset-all')
        if (!copy || !apply || !reset) {
          issues.push(`Missing JSON/reset buttons in ${card.dataset.section}/${fold?.dataset.group ?? 'card'}`)
          continue
        }
        const cb = copy.getBoundingClientRect(), ab = apply.getBoundingClientRect(), rb = reset.getBoundingClientRect()
        if (!cb.width || !ab.width || !rb.width) continue
        count++
        if (!(cb.right < ab.left + 1)) issues.push(`Copy not left of Apply in ${card.dataset.section}`)
        if (Math.abs(cb.top - rb.top) > 3) issues.push(`Reset wrapped off footer row in ${card.dataset.section}/${fold?.dataset.group ?? 'card'} (copyTop=${cb.top.toFixed(1)}, resetTop=${rb.top.toFixed(1)})`)
        if (!(ab.right <= rb.left + 1)) issues.push(`Apply collides with Reset in ${card.dataset.section}/${fold?.dataset.group ?? 'card'}`)
        if (isTouch) {
          const hit = b => ({ left: b.left + b.width / 2 - Math.max(b.width, 44) / 2, right: b.left + b.width / 2 + Math.max(b.width, 44) / 2 })
          const ch = hit(cb), ah = hit(ab)
          if (ch.right > ah.left - 0.5) issues.push(`Touch hit boxes overlap between Copy and Apply (${ch.right.toFixed(1)} vs ${ah.left.toFixed(1)})`)
        }
        if (selector === '.wi-group-reset' && foot.querySelectorAll(':scope > button').length !== 1) {
          issues.push(`Expected reset to remain the sole direct button of .wi-group-reset`)
        }
      }
    }
    return { ok: issues.length === 0 && count > 0, count, issues }
  }, { rootSelector, isTouch })
}

for (const mode of process.env.UX_VIEW ? [process.env.UX_VIEW] : ['desktop', 'phone']) {
  const touch = mode !== 'desktop'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const context = touch
      ? await browser.newContext({ ...devices['iPhone 14'] })
      : await browser.newContext({ viewport: { width: 1280, height: 800 }, permissions: ['clipboard-read', 'clipboard-write'] })
    const page = await context.newPage()
    page.setDefaultNavigationTimeout(120000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    const press = locator => touch ? locator.tap() : locator.click()

    // ---- 1. Lobby Settings ----
    await page.goto(`${base}?intro=0&gfx=3`)
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    const menuBtn = page.locator('.lobby-menu-button')
    if (await menuBtn.isVisible() && await menuBtn.getAttribute('aria-expanded') === 'false') {
      await press(menuBtn)
    }
    await press(page.getByRole('button', { name: 'Settings', exact: true }))
    const lobbyPanel = page.locator('#lobby-settings')
    await lobbyPanel.waitFor({ state: 'visible' })

    // Open Lobby scene -> check card footer and Orbits group footer
    const lobbyScene = lobbyPanel.locator('.wi-card[data-section="lobby-scene"]')
    await press(lobbyScene.locator(':scope > .wi-head'))
    const orbits = lobbyScene.locator('details[data-group="Orbits"]')
    await orbits.locator('summary').scrollIntoViewIfNeeded()
    await press(orbits.locator('summary'))
    await orbits.locator('.wi-group-reset').waitFor({ state: 'visible' })

    const lobbyGeom = await checkFootersGeometry(page, '#lobby-settings', touch)
    assert.ok(lobbyGeom.ok, `${mode} lobby geometry: ${JSON.stringify(lobbyGeom)}`)

    // Two-step group reset confirmation restores only Orbits without touching Sun
    const orbitsReset = orbits.locator(':scope > .wi-group-reset > button.reset-all')
    assert.equal(await orbits.locator(':scope > .wi-group-reset > button').count(), 1, `${mode}: reset remains sole direct child button of .wi-group-reset`)
    const resetCheckOrigOpacity = await page.evaluate(() => mira.params.get('lobby.orbitLineOpacity').value)
    const resetCheckOrigSun = await page.evaluate(() => mira.params.get('lobby.sunRays').value)
    await page.evaluate(() => { mira.params.set('lobby.orbitLineOpacity', 0.42, 'local'); mira.params.set('lobby.sunRays', 0.9, 'local') })
    await page.waitForFunction(() => document.querySelector('#lobby-settings details[data-group="Orbits"] .reset-all')?.textContent?.trim() === 'Reset 1 change')
    await orbitsReset.scrollIntoViewIfNeeded()
    await press(orbitsReset)
    assert.equal(await orbitsReset.innerText(), 'Confirm: reset 1', `${mode}: first reset press arms confirmation`)
    assert.equal(await page.evaluate(() => mira.params.get('lobby.orbitLineOpacity').value), 0.42, `${mode}: value unchanged before second press`)
    await press(orbitsReset)
    await page.waitForFunction(v => mira.params.get('lobby.orbitLineOpacity').value === v, resetCheckOrigOpacity)
    assert.equal(await orbitsReset.isDisabled(), true)
    assert.equal(await orbitsReset.innerText(), 'No changes')
    assert.equal(await page.evaluate(() => mira.params.get('lobby.sunRays').value), 0.9, `${mode}: group reset leaves Sun untouched`)
    await page.evaluate(v => mira.params.set('lobby.sunRays', v, 'local'), resetCheckOrigSun)

    // Verify Glass card footer in Lobby
    const glass = lobbyPanel.locator('.wi-card[data-section="glass"]')
    await glass.locator(':scope > .wi-head').scrollIntoViewIfNeeded()
    await press(glass.locator(':scope > .wi-head'))
    await glass.locator('.wi-foot .wi-json-actions').waitFor({ state: 'visible' })
    const glassGeom = await checkFootersGeometry(page, '#lobby-settings', touch)
    assert.ok(glassGeom.ok, `${mode} lobby glass geometry: ${JSON.stringify(glassGeom)}`)
    await press(lobbyScene.locator(':scope > .wi-head'))
    if (!(await orbits.evaluate(d => d.open))) await press(orbits.locator('summary'))
    await orbits.locator('.wi-group-reset').waitFor({ state: 'visible' })

    if (!touch) {
      // Hover tooltip check on desktop
      const copyTipBtn = orbits.locator('[data-wi-json="copy"]')
      // A scroll dismisses tooltips. Let the newly opened group settle before pointer entry.
      await copyTipBtn.scrollIntoViewIfNeeded()
      await page.mouse.move(10, 10)
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
      await copyTipBtn.hover()
      await page.waitForFunction(() => document.querySelector('.ui-tip.is-shown'))
      const tipInfo = await page.evaluate(() => {
        const text = document.querySelector('.ui-tip .ui-tip-text')
        return { text: document.querySelector('.ui-tip')?.textContent?.trim(), overflow: text ? text.scrollWidth > text.clientWidth + 1 : false }
      })
      assert.equal(tipInfo.text, 'Copy settings as JSON')
      assert.equal(tipInfo.overflow, false, 'copy tooltip fits without ellipsis')
      await page.screenshot({ path: `${shots}/${mode}-lobby-orbits-tooltip.png`, animations: 'disabled' })

      const applyTipBtn = orbits.locator('[data-wi-json="apply"]')
      await applyTipBtn.hover()
      await page.waitForFunction(() => document.querySelector('.ui-tip.is-shown')?.textContent?.trim() === 'Apply JSON from clipboard')

      // Desktop real clipboard round-trip on Orbits without touching Planets
      await copyTipBtn.click()
      await page.waitForFunction(() => /Orbits copied as JSON/i.test(document.querySelector('#lobby-settings .wi-status')?.textContent ?? ''))
      const rawClip = await page.evaluate(() => navigator.clipboard.readText())
      const parsedClip = JSON.parse(rawClip)
      assert.equal(parsedClip.mira, 'section')
      assert.equal(parsedClip.section, 'lobby-scene/Orbits')
      assert.ok('lobby.orbitLineOpacity' in parsedClip.values)
      assert.ok(!('lobby.sunRays' in parsedClip.values), 'scoped copy excludes other groups')

      const origOpacity = parsedClip.values['lobby.orbitLineOpacity']
      const origSun = await page.evaluate(() => mira.params.get('lobby.sunRays').value)
      await page.evaluate(() => { mira.params.set('lobby.orbitLineOpacity', 0.42, 'local'); mira.params.set('lobby.sunRays', 0.9, 'local') })
      await page.waitForFunction(() => document.querySelector('#lobby-settings details[data-group="Orbits"] .reset-all')?.textContent?.trim() === 'Reset 1 change')
      assert.equal(await orbitsReset.innerText(), 'Reset 1 change')
      await applyTipBtn.click()
      await page.waitForFunction(v => mira.params.get('lobby.orbitLineOpacity').value === v, origOpacity)
      assert.equal(await orbitsReset.isDisabled(), true, 'reset button clears after scoped apply restores default')
      assert.equal(await orbitsReset.innerText(), 'No changes')
      assert.equal(await page.evaluate(() => mira.params.get('lobby.sunRays').value), 0.9, 'scoped apply leaves unrelated group untouched')
      await page.evaluate(v => mira.params.set('lobby.sunRays', v, 'local'), origSun)

      // Bare JSON apply into Sound card
      const sound = lobbyPanel.locator('.wi-card[data-section="sound"]')
      await sound.locator(':scope > .wi-head').click()
      await sound.locator('.wi-foot .wi-json-actions').waitFor({ state: 'visible' })
      await page.evaluate(() => navigator.clipboard.writeText('{"audio.music":0.42}'))
      const beforeSound = await page.evaluate(() => mira.params.get('audio.music').value)
      await sound.locator('.wi-foot [data-wi-json="apply"]').click()
      await page.waitForFunction(() => mira.params.get('audio.music').value === 0.42)
      await page.evaluate(v => mira.params.set('audio.music', v, 'local'), beforeSound)

      // Refuses mismatched section cleanly
      await page.evaluate(() => navigator.clipboard.writeText('{"lobby.orbitLineOpacity":0.33}'))
      await sound.locator('.wi-foot [data-wi-json="apply"]').click()
      await page.waitForFunction(() => /Nothing in the clipboard matches Sound/i.test(document.querySelector('#lobby-settings .wi-status')?.textContent ?? ''))

      // Clipboard read denied -> opens scoped sheet in lobby, Escape closes sheet only, sheet applies bare/scoped JSON
      await page.evaluate(() => {
        window.__origReadText = navigator.clipboard.readText.bind(navigator.clipboard)
        navigator.clipboard.readText = () => Promise.reject(new DOMException('Denied', 'NotAllowedError'))
      })
      await sound.locator('.wi-foot [data-wi-json="apply"]').click()
      const sheet = lobbyPanel.locator('.wi-sheet')
      await sheet.waitFor({ state: 'visible' })
      await page.keyboard.press('Escape')
      await sheet.waitFor({ state: 'hidden' })
      assert.equal(await lobbyPanel.isVisible(), true, 'Escape closes fallback sheet without closing Lobby Settings')

      await sound.locator('.wi-foot [data-wi-json="apply"]').click()
      await sheet.waitFor({ state: 'visible' })
      await sheet.locator('textarea').fill('{"audio.music":0.37}')
      await sheet.locator('[data-wi="apply"]').click()
      await sheet.waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => mira.params.get('audio.music').value), 0.37)
      await page.evaluate(v => {
        navigator.clipboard.readText = window.__origReadText
        delete window.__origReadText
        mira.params.set('audio.music', v, 'local')
      }, beforeSound)

      // Reopen Lobby scene and screenshot footer
      await lobbyScene.locator(':scope > .wi-head').click()
      await lobbyScene.locator('.wi-foot .wi-json-actions').scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${shots}/${mode}-lobby-scene-footer.png`, animations: 'disabled' })
    } else {
      await lobbyScene.locator('.wi-foot .wi-json-actions').scrollIntoViewIfNeeded()
      await page.screenshot({ path: `${shots}/${mode}-lobby-scene-footer.png`, animations: 'disabled' })
      // Touch sheet fallback flow check on Sound
      const sound = lobbyPanel.locator('.wi-card[data-section="sound"]')
      await press(sound.locator(':scope > .wi-head'))
      await sound.locator('.wi-foot [data-wi-json="apply"]').scrollIntoViewIfNeeded()
      await press(sound.locator('.wi-foot [data-wi-json="apply"]'))
      const sheet = lobbyPanel.locator('.wi-sheet')
      await sheet.waitFor({ state: 'visible' })
      const prevMusic = await page.evaluate(() => mira.params.get('audio.music').value)
      await sheet.locator('textarea').fill('{"audio.music":0.33}')
      await press(sheet.locator('[data-wi="apply"]'))
      await sheet.waitFor({ state: 'hidden' })
      assert.equal(await page.evaluate(() => mira.params.get('audio.music').value), 0.33)
      await page.evaluate(v => mira.params.set('audio.music', v, 'local'), prevMusic)
    }

    // ---- 2. In-game cards ----
    await page.goto(`${base}?autoplay=1&room=section-json-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30 && mira.shell.playing && !mira.shell.transitioning, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    if (touch && await page.locator('aside.world-inspector').isHidden()) await press(page.locator('.inspector-toggle'))
    else if (!touch && await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
    const rail = page.locator('.mira-shell > .world-inspector:not(.lobby-settings)')
    await rail.waitFor({ state: 'visible', timeout: 30000 })

    // Game has one shared footer. Its reset is hidden until a setting changes.
    const openCard = async card => {
      if (!(await card.evaluate(c => c.classList.contains('is-open')))) await press(card.locator(':scope > .wi-head'))
      await card.locator(':scope > .wi-body').waitFor({ state: 'visible' })
    }
    const gameCard = rail.locator('.wi-card[data-section="game"]')
    await openCard(gameCard)
    const foot = gameCard.locator(':scope > .wi-body > .wi-foot')
    const copy = foot.locator('[data-wi-json="copy"]')
    // A parameter change itself refreshes the footer. Check it before making any edits.
    await copy.waitFor({ state: 'visible' })
    await copy.scrollIntoViewIfNeeded()
    const ids = ['bots.playWithMe', 'audio.musicMuted']
    const original = await page.evaluate(ids => ids.map(id => mira.params.get(id).value), ids)
    if (!touch) {
      await copy.click()
      await page.waitForFunction(() => /Game copied as JSON/i.test(document.querySelector('.mira-shell > .world-inspector:not(.lobby-settings) .wi-status')?.textContent ?? ''))
      const game = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
      assert.equal(game.section, 'game')
      assert.deepEqual(ids.map(id => game.values[id]), original, 'Game copies both Player and Audio')
      assert.ok(!('world.gravity' in game.values))
    }
    await page.evaluate(() => mira.params.set('daydream.seconds', 0, 'local'))
    await page.evaluate(ids => ids.forEach(id => mira.params.set(id, !mira.params.get(id).value, 'local')), ids)
    await foot.locator('button.reset-all:enabled').waitFor({ state: 'visible' })
    const gameGeom = await checkFootersGeometry(page, '.mira-shell > .world-inspector:not(.lobby-settings) .wi-card[data-section="game"]', touch)
    assert.ok(gameGeom.ok, `${mode} in-game game geometry: ${JSON.stringify(gameGeom)}`)
    if (touch) await page.evaluate(([ids, values]) => ids.forEach((id, i) => mira.params.set(id, values[i], 'local')), [ids, original])
    else {
      await foot.locator('[data-wi-json="apply"]').click()
      await page.waitForFunction(([ids, values]) => ids.every((id, i) => mira.params.get(id).value === values[i]), [ids, original])
      console.log('Game clipboard restored Player and Audio')
    }
    if (touch) await press(gameCard.locator(':scope > .wi-head'))

    // Open World -> Players -> Jet, and check World footer
    const worldCard = rail.locator('.wi-card[data-section="world"]')
    await openCard(worldCard)
    const vehicles = worldCard.locator('details[data-group="Players"]')
    await vehicles.locator('> summary').scrollIntoViewIfNeeded()
    if (!(await vehicles.evaluate(d => d.open))) await press(vehicles.locator('> summary'))
    const jet = vehicles.locator('details[data-group="Jet"]')
    await jet.locator('> summary').scrollIntoViewIfNeeded()
    if (!(await jet.evaluate(d => d.open))) await press(jet.locator('> summary'))
    await jet.locator('.wi-group-reset').waitFor({ state: 'visible' })

    const worldGeom = await checkFootersGeometry(page, '.mira-shell > .world-inspector:not(.lobby-settings)', touch)
    assert.ok(worldGeom.ok, `${mode} in-game world geometry: ${JSON.stringify(worldGeom)}`)
    await worldCard.locator(':scope > .wi-body > .wi-foot').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${shots}/${mode}-ingame-world-footer.png`, animations: 'disabled' })

    // Open Settings -> Camera (in single-panel phone mode, close World first so Settings header is shown)
    if (touch) await press(worldCard.locator(':scope > .wi-head'))
    const settingsCard = rail.locator('.wi-card[data-section="performance"]')
    await openCard(settingsCard)
    const camera = settingsCard.locator('details[data-group="Camera"]')
    await camera.locator('> summary').scrollIntoViewIfNeeded()
    if (!(await camera.evaluate(d => d.open))) await press(camera.locator('> summary'))
    await camera.locator('.wi-group-reset').waitFor({ state: 'visible' })
    const settingsGeom = await checkFootersGeometry(page, '.mira-shell > .world-inspector:not(.lobby-settings)', touch)
    assert.ok(settingsGeom.ok, `${mode} in-game settings geometry: ${JSON.stringify(settingsGeom)}`)
    await camera.locator('.wi-group-reset').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${shots}/${mode}-ingame-settings-camera.png`, animations: 'disabled' })

    if (!touch) {
      // Host-lock behavior: World section rejects Apply, Client section still applies
      await openCard(worldCard)
      const jetFirstId = await jet.evaluate(d => d.querySelector('.wi-row[data-id]')?.dataset.id)
      const beforeJet = await page.evaluate(id => mira.params.get(id).value, jetFirstId)
      await jet.locator('.wi-group-reset [data-wi-json="copy"]').click()
      await page.waitForFunction(() => /Jet copied as JSON/i.test(document.querySelector('.mira-shell > .world-inspector:not(.lobby-settings) .wi-status')?.textContent ?? ''))

      await page.evaluate(() => {
        window.__savedNet = !window.miraNet
        if (window.__savedNet) window.miraNet = {}
        Object.defineProperty(window.miraNet, 'canEditWorld', { get: () => false, configurable: true })
      })
      const clipJet = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
      const jetDef = await page.evaluate(id => {
        const d = mira.params.get(id).def
        return { min: d.min, max: d.max, def: d.default }
      }, jetFirstId)
      const changedJet = beforeJet !== jetDef.min ? jetDef.min : jetDef.max
      clipJet.values[jetFirstId] = changedJet
      await page.evaluate(txt => navigator.clipboard.writeText(txt), JSON.stringify(clipJet))
      await jet.locator('.wi-group-reset [data-wi-json="apply"]').click()
      await page.waitForFunction(() => /host has locked this world/i.test(document.querySelector('.mira-shell > .world-inspector:not(.lobby-settings) .wi-status')?.textContent ?? ''))
      assert.equal(await page.evaluate(id => mira.params.get(id).value, jetFirstId), beforeJet, 'host lock blocks world section apply')

      // Client section Camera still applies while host locked
      await openCard(settingsCard)
      await camera.locator('> summary').scrollIntoViewIfNeeded()
      if (!(await camera.evaluate(d => d.open))) await press(camera.locator('> summary'))
      const camId = await camera.evaluate(d => d.querySelector('.wi-row[data-id]')?.dataset.id)
      const beforeCam = await page.evaluate(id => mira.params.get(id).value, camId)
      await camera.locator('.wi-group-reset [data-wi-json="copy"]').click()
      await page.waitForFunction(() => /Camera copied as JSON/i.test(document.querySelector('.mira-shell > .world-inspector:not(.lobby-settings) .wi-status')?.textContent ?? ''))
      const clipCam = JSON.parse(await page.evaluate(() => navigator.clipboard.readText()))
      const camTarget = await page.evaluate(id => {
        const d = mira.params.get(id).def
        return typeof d.default === 'boolean' ? !mira.params.get(id).value : (mira.params.get(id).value === d.min ? d.max : d.min)
      }, camId)
      clipCam.values[camId] = camTarget
      await page.evaluate(txt => navigator.clipboard.writeText(txt), JSON.stringify(clipCam))
      await camera.locator('.wi-group-reset [data-wi-json="apply"]').click()
      await page.waitForFunction(([id, target]) => mira.params.get(id).value === target, [camId, camTarget])
      await page.evaluate(([id, orig]) => {
        mira.params.set(id, orig, 'local')
        if (window.__savedNet) delete window.miraNet
        else delete window.miraNet.canEditWorld
        delete window.__savedNet
      }, [camId, beforeCam])
    }

    assert.deepEqual(errors, [], `${mode}: no page errors`)
    console.log(`section-json ${mode}: passed`)
  } finally {
    await browser.close()
  }
}
