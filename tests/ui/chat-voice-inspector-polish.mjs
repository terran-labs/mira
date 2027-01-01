// Verification of Chat + Voice header tabs (#156), disabled Send button (#171),
// icon-only Copy/Paste buttons (#174), and active pulsing search border (#177)
// on desktop Chrome and iPhone WebKit.
//   ./tools/heavy.sh node tools/browser-checks.mjs chat-voice-inspector-polish
import '../../tools/lib/legacy-env.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium, webkit, devices } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('chat-voice-inspector-polish')
const out = 'tests/ui/artifacts/polish'
await mkdir(out, { recursive: true })

const settled = page => page.waitForFunction(
  () => !document.querySelector('aside.world-inspector')?.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.target?.classList?.contains('wi-card')),
  null,
  { timeout: 15000 }
)

for (const mode of ['desktop', 'phone']) {
  const touch = mode === 'phone'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const context = await browser.newContext(touch ? { ...devices['iPhone 14'] } : { viewport: { width: 1440, height: 1000 } })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const press = locator => touch ? locator.tap() : locator.click()

    await page.goto(`${base}?autoplay=1&room=polish-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30 && window.miraChat, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForFunction(() => document.querySelector('.mira-shell')?.classList.contains('is-playing') && !document.querySelector('.mira-shell').classList.contains('is-descending'), null, { timeout: 120000 })
    await page.waitForTimeout(500)

    const rail = page.locator('aside.world-inspector')
    if (touch) {
      if (await rail.isHidden()) await page.locator('.inspector-toggle').tap()
      await rail.waitFor({ state: 'visible' })
    } else {
      if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
      await rail.waitFor({ state: 'visible' })
    }
    await settled(page)

    // Ensure Voice tab is mounted into Chat even when local dev room server has no TURN secrets.
    await page.evaluate(async () => {
      if (!document.querySelector('.wi-card[data-section="chat"].has-voice')) {
        await window.miraChat.net.enterVoiceRoom(1)
      }
    })
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section="chat"].has-voice') !== null, null, { timeout: 10000 })

    const chatCard = rail.locator('.wi-card[data-section="chat"]')
    const chatHead = chatCard.locator(':scope > .wi-head')
    const chatToggle = chatHead.locator('.wi-head-toggle')
    const msgTab = chatHead.locator('#chat-tab-messages')
    const voiceTab = chatHead.locator('#chat-tab-voice')

    // Collapsed summary shows active tab on right edge.
    if (await chatCard.evaluate(el => el.classList.contains('is-open'))) {
      await press(chatToggle)
      await settled(page)
    }
    assert.equal(await chatHead.locator('.chat-tabs').isVisible(), false, `${mode}: tabs hidden when collapsed`)
    assert.equal((await chatHead.locator('.wi-sum').textContent())?.trim(), 'Messages', `${mode}: collapsed summary names Messages`)

    // Open Chat -> tabs appear in header
    await press(chatToggle)
    await settled(page)
    assert.equal(await chatCard.evaluate(el => el.classList.contains('is-open')), true, `${mode}: Chat card opened`)
    assert.equal(await msgTab.isVisible(), true, `${mode}: Messages tab visible`)
    assert.equal(await voiceTab.isVisible(), true, `${mode}: Voice tab visible`)

    // Send button disabled until non-whitespace text entered.
    const field = chatCard.locator('.chat-field')
    const sendBtn = chatCard.locator('.chat-send')
    assert.equal(await sendBtn.isDisabled(), true, `${mode}: Send starts disabled when empty`)
    await field.fill('   \n  ')
    assert.equal(await sendBtn.isDisabled(), true, `${mode}: Send stays disabled for whitespace-only`)

    // Seed messages so log scrolls and test scroll-revealed header hairline
    await page.evaluate(() => {
      const ch = window.miraChat.net.chat
      for (let i = 1; i <= 28; i++) ch.receive({ type: 'chat', from: 42, text: `Crater check line ${i}`, t: i })
      window.miraChat.sentCapture = []
      ch.send = text => { window.miraChat.sentCapture.push(text); return true }
    })
    await page.waitForTimeout(100)
    await field.fill('')
    await settled(page)
    await page.evaluate(() => {
      const log = document.querySelector('.chat-log')
      log.dispatchEvent(new WheelEvent('wheel', { deltaY: -400 }))
      log.scrollTop = 0
      log.dispatchEvent(new Event('scroll'))
    })
    await page.waitForTimeout(150)
    assert.equal(await chatHead.evaluate(el => el.style.getPropertyValue('--scroll-rule-opacity')), '', `${mode}: header rule hidden at top of Messages`)
    await page.screenshot({ path: `${out}/${mode}-chat-messages-disabled.png`, animations: 'disabled' })

    // Scroll Messages down -> header hairline fades in; type message -> Send enables
    await page.evaluate(() => {
      const log = document.querySelector('.chat-log')
      log.scrollTop = 40
      log.dispatchEvent(new Event('scroll'))
    })
    await field.fill('Hello from Crater!')
    assert.equal(await sendBtn.isDisabled(), false, `${mode}: Send enables when text entered`)
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section="chat"] > .wi-head').style.getPropertyValue('--scroll-rule-opacity') === '1', null, { timeout: 5000 })
    await page.screenshot({ path: `${out}/${mode}-chat-messages-enabled.png`, animations: 'disabled' })

    // Click Send -> resets input & disables Send again
    await press(sendBtn)
    assert.equal(await field.inputValue(), '', `${mode}: input cleared after sending`)
    assert.equal(await sendBtn.isDisabled(), true, `${mode}: Send resets to disabled after sending`)
    assert.deepEqual(await page.evaluate(() => window.miraChat.sentCapture), ['Hello from Crater!'])

    // Switch to Voice tab -> hairline resets at top, then fades in when Voice pane scrolls
    await press(voiceTab)
    await settled(page)
    await page.waitForTimeout(150)
    assert.equal(await chatCard.locator('#chat-panel-voice').isVisible(), true, `${mode}: Voice pane visible`)
    assert.equal(await chatCard.locator('#chat-panel-messages').isVisible(), false, `${mode}: Messages pane hidden`)
    assert.equal(await chatHead.evaluate(el => el.style.getPropertyValue('--scroll-rule-opacity')), '', `${mode}: header rule hidden at top of Voice`)

    // Open Voice diagnostics and ensure Voice pane scrolls to verify independent scroll hairline
    const readoutSummary = chatCard.locator('.voice-readout summary')
    await press(readoutSummary)
    await page.evaluate(() => {
      const pane = document.querySelector('#chat-panel-voice')
      // Ensure overflow even on tall desktop viewports so we exercise Voice pane scroll hairline.
      const spacer = document.createElement('div')
      spacer.className = 'test-voice-spacer'
      spacer.style.height = '420px'
      pane.querySelector('.voice-body').append(spacer)
      pane.scrollTop = 40
      pane.dispatchEvent(new Event('scroll'))
    })
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section="chat"] > .wi-head').style.getPropertyValue('--scroll-rule-opacity') === '1', null, { timeout: 5000 })
    await page.screenshot({ path: `${out}/${mode}-chat-voice-open.png`, animations: 'disabled' })
    await page.evaluate(() => {
      document.querySelector('.test-voice-spacer')?.remove()
      document.querySelector('#chat-panel-voice').scrollTop = 0
    })

    // Collapse while on Voice tab -> right-edge summary shows "Voice · Off"
    await press(chatToggle)
    await settled(page)
    assert.equal(await chatHead.locator('.chat-tabs').isVisible(), false, `${mode}: tabs hidden when collapsed`)
    assert.match((await chatHead.locator('.wi-sum').textContent())?.trim() ?? '', /^Voice · Off/, `${mode}: collapsed summary shows Voice selection`)
    await page.screenshot({ path: `${out}/${mode}-chat-collapsed-voice.png`, animations: 'disabled' })

    // Switch back to Messages tab cleanly before checking other cards
    await press(chatToggle)
    await settled(page)
    await press(msgTab)
    await settled(page)
    await press(chatToggle)
    await settled(page)

    // Consistent circular icon-only Copy & Paste buttons everywhere.
    const checkCircularIconOnly = async (selector, label) => {
      const info = await page.evaluate(sel => {
        const btn = document.querySelector(sel)
        if (!btn) return null
        const r = btn.getBoundingClientRect()
        const cs = getComputedStyle(btn)
        return {
          text: btn.textContent.trim(),
          aria: btn.getAttribute('aria-label'),
          tip: btn.dataset.tip,
          hasGlyph: !!btn.querySelector('svg'),
          width: Math.round(r.width),
          height: Math.round(r.height),
          radius: cs.borderTopLeftRadius,
        }
      }, selector)
      assert.ok(info, `${mode}: missing ${label} (${selector})`)
      assert.equal(info.text, '', `${mode}: ${label} has no text label`)
      assert.ok(info.aria && info.aria.length > 0, `${mode}: ${label} has aria-label`)
      assert.ok(info.tip && info.tip.length > 0, `${mode}: ${label} has data-tip`)
      assert.equal(info.hasGlyph, true, `${mode}: ${label} has SVG glyph`)
      const expectedSize = touch ? 44 : 30
      assert.ok(
        info.width === expectedSize && info.height === expectedSize,
        `${mode}: ${label} is ${expectedSize}x${expectedSize} circular (${info.width}x${info.height})`,
      )
    }

    const worldCard = rail.locator('.wi-card[data-section="world"]')
    await press(worldCard.locator(':scope > .wi-head'))
    await settled(page)
    await checkCircularIconOnly('.wi-world-actions [data-wi="copy-world"]', 'World Copy')
    await checkCircularIconOnly('.wi-world-actions [data-wi="paste-world"]', 'World Paste')
    await worldCard.locator('.wi-world-actions').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${out}/${mode}-world-actions.png`, animations: 'disabled' })
    if (touch) { await press(worldCard.locator(':scope > .wi-head')); await settled(page) }

    const settingsCard = rail.locator('.wi-card[data-section="performance"]')
    await press(settingsCard.locator(':scope > .wi-head'))
    await settled(page)
    await checkCircularIconOnly('.wi-settings-actions [data-wi="copy-section"]', 'Settings Copy')
    await checkCircularIconOnly('.wi-settings-actions [data-wi="paste-section"]', 'Settings Paste')
    assert.equal(await settingsCard.evaluate(card => /This device: how the game is drawn/i.test(card.textContent ?? '')), false, `${mode}: leftover mid-Settings blurb is gone`)
    assert.equal(await settingsCard.evaluate(card => card.querySelector(':scope > .wi-body > :last-child')?.classList.contains('wi-settings-actions') ?? false), true, `${mode}: Settings JSON actions sit at the bottom of Settings`)
    await settingsCard.locator('.wi-settings-actions').scrollIntoViewIfNeeded()
    await page.screenshot({ path: `${out}/${mode}-settings-this-device.png`, animations: 'disabled' })
    if (touch) { await press(settingsCard.locator(':scope > .wi-head')); await settled(page) }

    // Visually strong, slow, smoothly pulsing active search border.
    const search = rail.locator('.rail-command > .wi-search')
    await search.fill('headlight')
    await search.blur()
    await page.waitForFunction(() => document.querySelector('aside.world-inspector.is-searching .wi-search.is-active') !== null, null, { timeout: 5000 })
    const activeStyle = await search.evaluate(el => {
      const s = getComputedStyle(el)
      return { anim: s.animationName, duration: s.animationDuration, outlineStyle: s.outlineStyle, outlineWidth: parseFloat(s.outlineWidth), outlineColor: s.outlineColor }
    })
    assert.equal(activeStyle.anim, 'wi-search-active-pulse', `${mode}: pulsing animation active (${JSON.stringify(activeStyle)})`)
    assert.equal(activeStyle.outlineStyle, 'solid', `${mode}: solid outline while searching`)
    assert.ok(activeStyle.outlineWidth >= 2, `${mode}: strong >= 2px outline (${activeStyle.outlineWidth})`)
    await page.screenshot({ path: `${out}/${mode}-search-active.png`, animations: 'allow' })

    // Reduced motion static high-visibility fallback
    await page.emulateMedia({ reducedMotion: 'reduce' })
    const reducedStyle = await search.evaluate(el => {
      const s = getComputedStyle(el)
      return { anim: s.animationName, outlineStyle: s.outlineStyle, outlineWidth: parseFloat(s.outlineWidth), outlineColor: s.outlineColor }
    })
    assert.equal(reducedStyle.anim, 'none', `${mode}: reduced motion disables pulse animation`)
    assert.equal(reducedStyle.outlineStyle, 'solid', `${mode}: reduced motion keeps static outline`)
    assert.ok(reducedStyle.outlineWidth >= 2, `${mode}: reduced motion outline >= 2px`)
    await page.screenshot({ path: `${out}/${mode}-search-reduced-motion.png`, animations: 'disabled' })
    await page.emulateMedia({ reducedMotion: 'no-preference' })

    // Clearing search removes .is-active and stops pulsing
    await press(rail.locator('.rail-search-clear'))
    await page.waitForFunction(() => !document.querySelector('.wi-search')?.classList.contains('is-active'), null, { timeout: 5000 })
    assert.equal(await search.evaluate(el => getComputedStyle(el).animationName), 'none', `${mode}: pulse stops when search cleared`)

    assert.deepEqual(errors, [], `${mode}: no page errors`)
    console.log(`${mode}: chat-voice-inspector-polish ok`)
    await context.close()
  } finally {
    await browser.close()
  }
}
