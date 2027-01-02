// The Handling dropdown in World's Players section, on desktop and an iPhone 14.
//   MIRA_URL=http://127.0.0.1:5173/ node tests/ui/handling-presets.mjs
// Choosing a preset sets its settings; moving a slider shows Custom. Screenshots go to
// tests/ui/artifacts/handling-presets. A native dropdown cannot be captured open in a headless
// browser, so for the screenshot the list is shown in place (size = number of options).
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium, webkit, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5173/'
const out = 'tests/ui/artifacts/handling-presets'
await mkdir(out, { recursive: true })

for (const mode of process.env.UX_VIEW ? [process.env.UX_VIEW] : ['desktop', 'phone']) {
  const touch = mode === 'phone'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const page = await browser.newPage(touch ? devices['iPhone 14'] : { viewport: { width: 1440, height: 900 } })
    const errors = []; page.on('pageerror', (e) => errors.push(e.message))
    await page.goto(`${base}?autoplay=1&room=handling-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForFunction(() => window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 120000 })
    // Daydream (the idle autopilot, 15 s by default) closes the panels; a slow phone emulation sits
    // idle that long between steps, and World closed under the test (twice in five runs).
    await page.evaluate(() => window.mira.params.set('daydream.seconds', 0, 'local'))
    const rail = page.locator('aside.world-inspector')
    if (await rail.isHidden()) {
      if (touch) {
        await page.locator('.inspector-toggle').tap()
      } else {
        if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
        if (await page.locator('.inspector-toggle').isVisible()) await page.locator('.inspector-toggle').click()
      }
    }
    await rail.waitFor({ state: 'visible' })
    // Let the panels finish arriving first: a tap during a phone's opening motion lands on a
    // header that is still moving (the same wait as tests/ui/sidebar.mjs).
    const settled = () => page.waitForFunction(() => !document.querySelector('aside.world-inspector')?.getAnimations({ subtree: true }).some(a => a.playState === 'running'), null, { timeout: 15000 })
    await settled()
    const press = async (loc) => {
      await loc.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
      if (touch) await loc.tap()
      else await loc.click()
    }
    const card = page.locator('.wi-card[data-section=world]')
    if (!(await card.evaluate((c) => c.classList.contains('is-open')))) await press(card.locator('.wi-head'))
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section=world]')?.classList.contains('is-open'), null, { timeout: 10000 })
    await settled()
    const players = card.locator('details.wi-group[data-group=Players]')
    if (!(await players.evaluate((d) => d.open))) await press(players.locator(':scope > summary'))
    await page.waitForFunction(() => Boolean(document.querySelector('.wi-card[data-section=world] details.wi-group[data-group=Players]')?.open), null, { timeout: 10000 })
    const fold = card.locator('details.wi-group[data-group=Buggy]')
    if (!(await fold.evaluate((d) => d.open))) await press(fold.locator(':scope > summary'))
    await page.waitForFunction(() => Boolean(document.querySelector('.wi-card[data-section=world] details.wi-group[data-group=Buggy]')?.open), null, { timeout: 10000 })
    const select = fold.locator('.wi-preset select')
    await select.waitFor({ state: 'visible' })
    assert.equal(await select.locator('option:checked').textContent(), 'Assisted', `${mode}: the default is Assisted`)

    // Choosing a preset sets its settings and its description. Derive expectations from the
    // registry presets so tuning updates keep the invariant green.
    const planted = await page.evaluate(async () => {
      const { presetsFor } = await import('/shared/presets.ts')
      const found = presetsFor('Buggy').find((p) => p.name === 'Planted')
      if (!found) throw new Error('Missing Planted preset for Buggy')
      return { values: found.values, description: found.description }
    })
    await select.selectOption({ label: 'Planted' })
    const actualPlanted = await page.evaluate(
      (ids) => Object.fromEntries(ids.map((id) => [id, window.mira.params.get(id)?.value])),
      Object.keys(planted.values),
    )
    assert.deepEqual(actualPlanted, planted.values, `${mode}: Planted applies all of its defined values`)
    assert.equal(await fold.locator('.wi-preset-about').textContent(), planted.description)
    // A slider moved off every preset shows Custom.
    await page.evaluate(async (ids) => {
      const { matchPreset, presetsFor } = await import('/shared/presets.ts')
      const { params } = window.mira
      const presets = presetsFor('Buggy')
      for (const id of ids) {
        const param = params.get(id)
        if (!param || typeof param.value !== 'number') continue
        const before = param.value
        const step = param.def.step ?? 0.05
        const next = param.def.max === undefined || before + step <= param.def.max ? before + step : before - step
        if (next === before) continue
        params.set(id, next)
        if (!matchPreset(presets, (key) => params.get(key)?.value)) return
        params.set(id, before)
      }
      throw new Error('Could not perturb a preset value off all presets')
    }, Object.keys(planted.values))
    assert.equal(await select.locator('option:checked').textContent(), 'Custom', `${mode}: a changed slider shows Custom`)
    // The dropdown catches up with the settings a moment later (about half a second): wait for it.
    await select.selectOption({ label: 'Assisted' })
    await page.waitForFunction(() => document.querySelector('.wi-card[data-section=world] details.wi-group[data-group=Buggy] .wi-preset select option:checked')?.textContent === 'Assisted', null, { timeout: 5000 })

    // The list shown open, for the screenshot.
    await select.evaluate((s) => { s.size = s.options.length; s.style.height = 'auto'; s.style.background = 'rgb(6 21 33 / .96)'; s.closest('.wi-preset').scrollIntoView({ block: 'start' }) })
    await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${mode}-buggy-presets.png` })
    await select.evaluate((s) => { s.size = 0; s.removeAttribute('style') })
    assert.deepEqual(errors, [], `${mode}: no page errors`)
    console.log(`${mode}: ok`)
  } finally { await browser.close() }
}
