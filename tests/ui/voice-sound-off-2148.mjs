// Verification and desktop/phone WebGPU capture for #2148:
// Voice tab warns when voice is on and Mira's sound is off, offers "Turn sound on",
// clears immediately on tap without touching the mic or jumping controls above, and stays hidden when voice is off.
import '../../tools/lib/legacy-env.mjs'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const rawUrl = process.env.NEXUS_URL || process.env.MIRA_URL
if (!rawUrl) {
  console.error('voice-sound-off-2148: NEXUS_URL or MIRA_URL is required')
  process.exit(2)
}
const base = rawUrl.endsWith('/') ? rawUrl : `${rawUrl}/`
const out = process.env.NEXUS_OUT || 'tests/ui/artifacts/voice-2148'
await mkdir(out, { recursive: true })

const settled = page => page.waitForFunction(
  () => !document.querySelector('aside.world-inspector')?.getAnimations({ subtree: true }).some(
    a => a.playState === 'running' && a.effect?.target?.classList?.contains('wi-card'),
  ),
  null,
  { timeout: 15000 },
)

const views = [
  { name: 'desktop', touch: false, options: { viewport: { width: 1440, height: 900 }, permissions: ['microphone'] } },
  { name: 'phone', touch: true, options: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, permissions: ['microphone'] } },
]

const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--use-fake-ui-for-media-stream', '--use-fake-device-for-media-stream'],
})

try {
  for (const view of views) {
    const mode = view.name
    const context = await browser.newContext(view.options)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    const press = locator => view.touch ? locator.tap() : locator.click()

    await page.goto(`${base}?autoplay=1&room=voice2148-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30 && window.miraChat, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForFunction(
      () => document.querySelector('.mira-shell')?.classList.contains('is-playing')
        && !document.querySelector('.mira-shell').classList.contains('is-descending'),
      null,
      { timeout: 120000 },
    )
    await page.waitForTimeout(500)

    const rail = page.locator('aside.world-inspector')
    if (view.touch) {
      if (await rail.isHidden()) await page.locator('.inspector-toggle').tap()
      await rail.waitFor({ state: 'visible' })
    } else {
      if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
      await rail.waitFor({ state: 'visible' })
    }
    await settled(page)

    // Ensure Voice tab is mounted and intercept voice-join so keyless dev room server does not send voice-end.
    await page.evaluate(async () => {
      const net = window.miraChat.net
      if (!document.querySelector('.wi-card[data-section="chat"].has-voice')) {
        await net.enterVoiceRoom(1, 'voice2148')
      }
      const origSend = net.send.bind(net)
      net.send = msg => {
        if (msg?.type === 'voice-join' || msg?.type === 'voice-leave' || msg?.type === 'voice-mic') return
        return origSend(msg)
      }
    })
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section="chat"].has-voice') !== null, null, { timeout: 10000 })

    const chatCard = rail.locator('.wi-card[data-section="chat"]')
    const chatToggle = chatCard.locator(':scope > .wi-head .wi-head-toggle')
    const voiceTab = chatCard.locator('#chat-tab-voice')
    if (!(await chatCard.evaluate(el => el.classList.contains('is-open')))) {
      await press(chatToggle)
      await settled(page)
    }
    await press(voiceTab)
    await settled(page)
    await page.waitForTimeout(150)

    const notice = chatCard.locator('.voice-sound-notice')
    const unmuteBtn = chatCard.locator('.voice-sound-unmute')
    const joinBtn = chatCard.locator('.voice-actions button').first()
    const micBtn = chatCard.locator('.voice-actions button').nth(1)

    // 1. Sound off while voice is off -> notice stays hidden.
    await page.evaluate(() => window.mira.params.set('audio.muted', true))
    await page.waitForTimeout(100)
    assert.equal(await notice.isVisible(), false, `${mode}: notice stays hidden while voice is off`)

    // 2. Turn voice on while sound is muted -> notice appears with Turn sound on button; sound stays muted.
    await press(joinBtn)
    await page.waitForFunction(
      () => document.querySelector('.voice-actions button')?.classList.contains('is-on') === true,
      null,
      { timeout: 10000 },
    )
    // Mark the intercepted local join settled so screenshots show the steady live state (not "Connecting to voice…").
    await page.evaluate(() => {
      const session = window.miraChat.net.voice?.session
      if (session) {
        clearTimeout(session.answerDue)
        session.answerDue = undefined
        session.update({ waiting: false })
      }
    })
    await page.waitForTimeout(250)
    assert.equal(await page.evaluate(() => window.mira.params.get('audio.muted')?.value), true, `${mode}: sound stays muted without a tap`)
    assert.equal(await notice.isVisible(), true, `${mode}: sound-off notice is visible while voice is on and sound is off`)
    assert.equal((await chatCard.locator('.voice-sound-notice-text').textContent())?.trim(), 'Mira’s sound is off, so you cannot hear anyone.')
    assert.equal((await unmuteBtn.textContent())?.trim(), 'Turn sound on')
    assert.equal((await micBtn.textContent())?.trim(), 'Mute mic', `${mode}: mic starts unmuted`)

    const layoutBefore = await page.evaluate(() => {
      const actions = document.querySelector('.voice-actions').getBoundingClientRect()
      const channels = document.querySelector('.voice-channels').getBoundingClientRect()
      const btn = document.querySelector('.voice-sound-unmute').getBoundingClientRect()
      return { actionsTop: Math.round(actions.top), channelsTop: Math.round(channels.top), btnH: Math.round(btn.height) }
    })
    if (view.touch) {
      assert.ok(layoutBefore.btnH >= 44, `${mode}: Turn sound on touch target >= 44px (got ${layoutBefore.btnH})`)
    }
    await page.screenshot({ path: `${out}/${mode}-voice-sound-off.png`, animations: 'disabled' })

    // 3. Tap "Turn sound on" -> unmutes Mira, clears notice immediately, leaves mic untouched and controls above steady.
    await press(unmuteBtn)
    await page.waitForTimeout(250)
    assert.equal(await page.evaluate(() => window.mira.params.get('audio.muted')?.value), false, `${mode}: Turn sound on unmutes Mira`)
    assert.equal(await notice.isVisible(), false, `${mode}: notice clears as soon as sound is on`)
    assert.equal((await micBtn.textContent())?.trim(), 'Mute mic', `${mode}: mic is untouched after unmuting sound`)

    const layoutAfter = await page.evaluate(() => {
      const actions = document.querySelector('.voice-actions').getBoundingClientRect()
      const channels = document.querySelector('.voice-channels').getBoundingClientRect()
      return { actionsTop: Math.round(actions.top), channelsTop: Math.round(channels.top) }
    })
    assert.equal(layoutAfter.actionsTop, layoutBefore.actionsTop, `${mode}: voice actions did not jump`)
    assert.equal(layoutAfter.channelsTop, layoutBefore.channelsTop, `${mode}: voice channels did not jump`)
    await page.screenshot({ path: `${out}/${mode}-voice-sound-on.png`, animations: 'disabled' })

    // 4. Master volume 0 also triggers the notice and Turn sound on restores it.
    await page.evaluate(() => window.mira.params.set('audio.master', 0))
    await page.waitForTimeout(100)
    assert.equal(await notice.isVisible(), true, `${mode}: notice appears when master volume is 0`)
    await press(unmuteBtn)
    await page.waitForTimeout(100)
    assert.equal(await notice.isVisible(), false, `${mode}: notice clears after restoring master volume`)
    assert.ok((await page.evaluate(() => window.mira.params.get('audio.master')?.value)) > 0, `${mode}: master volume restored`)

    // 5. Turn voice off while muted -> notice hides cleanly.
    await page.evaluate(() => window.mira.params.set('audio.muted', true))
    await page.waitForTimeout(100)
    assert.equal(await notice.isVisible(), true, `${mode}: notice reappears when muted while live`)
    await press(joinBtn)
    await page.waitForTimeout(150)
    assert.equal(await notice.isVisible(), false, `${mode}: notice hides when voice turns off`)

    assert.deepEqual(errors, [], `${mode}: no page errors`)
    console.log(`${mode}: voice-sound-off-2148 ok (${JSON.stringify({ before: layoutBefore, after: layoutAfter })})`)
    await context.close()
  }
} finally {
  await browser.close()
}
