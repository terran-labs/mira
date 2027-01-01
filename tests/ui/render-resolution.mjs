// The Performance card's Render resolution: Auto by default, a percentage of native when set,
// applied once on release without changing the canvas's displayed size, and back to Auto.
// Screenshots at Auto and 75%, desktop (Chrome) and an iPhone 14 (WebKit).
//   MIRA_URL=http://127.0.0.1:5173/ node tests/ui/render-resolution.mjs
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium, webkit, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5173/'
const out = 'tests/ui/artifacts/render-resolution'
await mkdir(out, { recursive: true })

for (const mode of (process.env.UX_VIEW ? [process.env.UX_VIEW] : ['desktop', 'phone'])) {
  const touch = mode !== 'desktop'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const page = await browser.newPage(touch ? devices['iPhone 14'] : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 2 })
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${base}?autoplay=1&room=resolution-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.evaluate(() => window.mira.game.quality.setResolution(null))
    if (touch) await page.locator('.inspector-toggle').tap()
    else if (await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
    const rail = page.locator('aside.world-inspector'); await rail.waitFor({ state: 'visible' })
    const perf = rail.locator('.wi-card[data-section=performance]')
    if (!(await perf.evaluate(c => c.classList.contains('is-open')))) await (touch ? perf.locator('.wi-head').tap() : perf.locator('.wi-head').click())
    const row = perf.locator('.wi-resolution'); await row.waitFor({ state: 'visible' })
    await row.evaluate(r => r.scrollIntoView({ block: 'center' })); await page.waitForTimeout(600)
    const state = () => page.evaluate(() => { const s = window.mira.game.quality.getQualityState(), c = document.querySelector('canvas'); return { resolution: s.resolution, pixelRatio: s.pixelRatio, dpr: s.devicePixelRatio, css: [c.clientWidth, c.clientHeight], buffer: [c.width, c.height] } })

    const checkAutoReadout = async () => {
      const readout = row.locator('.wi-res-size')
      assert.ok(await readout.isVisible(), `${mode}: current scale visible with the slider hidden`)
      const { text, percent } = await readout.evaluate(el => {
        const { pixelRatio, devicePixelRatio } = window.mira.game.quality.getQualityState()
        return { text: el.innerText, percent: Math.round(100 * pixelRatio / devicePixelRatio) }
      })
      assert.ok(text.startsWith(`${percent}% · `), `${mode}: Auto shows the current rendering percentage`)
    }
    const before = await state()
    assert.equal(before.resolution, null, `${mode}: Auto by default`)
    const autoSwitch = row.getByRole('switch', { name: 'Auto resolution' })
    assert.equal(await autoSwitch.getAttribute('aria-checked'), 'true')
    assert.equal(await row.locator('.wi-res-manual').isHidden(), true, `${mode}: manual slider hidden while Auto resolution is on`)
    await checkAutoReadout()
    await page.screenshot({ path: `${out}/${mode}-auto.png` })

    // Turn Auto resolution off to reveal manual resolution mode.
    await (touch ? row.locator('.wi-res-auto-switch').tap() : row.locator('.wi-res-auto-switch').click())
    await page.waitForTimeout(250)
    assert.equal(await autoSwitch.getAttribute('aria-checked'), 'false')
    assert.equal(await row.locator('.wi-res-manual').isVisible(), true, `${mode}: manual slider visible while Auto resolution is off`)

    // Dragging previews the value and resizes nothing; release applies it once. (Same-value
    // calls to setPixelRatio are free in three.js, so only real changes are counted.)
    const range = row.locator('input[type=range]')
    let resizes = 0
    await page.exposeFunction('noteResize', () => { resizes++ }).catch(() => {})
    await page.evaluate(() => { const r = window.mira.game.renderer, set = r.setPixelRatio.bind(r); r.setPixelRatio = v => { if (v !== r.getPixelRatio()) window.noteResize(); return set(v) } })
    await range.evaluate(input => { for (const v of [95, 90, 85, 80, 75]) { input.value = String(v); input.dispatchEvent(new Event('input', { bubbles: true })) } })
    assert.equal(await row.locator('.wi-res-value').innerText(), '75%', `${mode}: dragging shows the value`)
    await range.evaluate(input => input.dispatchEvent(new Event('change', { bubbles: true })))
    await page.waitForTimeout(300)
    const at75 = await state()
    assert.equal(at75.resolution, 0.75)
    assert.ok(at75.pixelRatio <= at75.dpr * 0.75 + 0.005, `${mode}: ratio within the choice ${JSON.stringify(at75)}`)
    assert.deepEqual(at75.css, before.css, `${mode}: the canvas's displayed size is unchanged`)
    assert.ok(resizes <= 1, `${mode}: one resize on release, saw ${resizes}`)
    assert.equal(await page.evaluate(k => localStorage.getItem(k), 'mira.graphics.resolution'), '0.75', `${mode}: remembered`)
    assert.match(await row.locator('.wi-res-size').innerText(), new RegExp(`^${at75.buffer[0].toLocaleString('en-US')} × ${at75.buffer[1].toLocaleString('en-US')} px$`), `${mode}: shows the render size`)
    assert.match(await perf.locator('.performance-quality-detail').textContent(), /Pixel ratio \d/)
    await row.evaluate(r => r.scrollIntoView({ block: 'center' })); await page.waitForTimeout(300)
    await page.screenshot({ path: `${out}/${mode}-75.png` })

    // Back to Auto resolution ON: manual slider hides again.
    await (touch ? row.locator('.wi-res-auto-switch').tap() : row.locator('.wi-res-auto-switch').click())
    await page.waitForTimeout(300)
    assert.equal((await state()).resolution, null, `${mode}: Auto again`)
    assert.equal(await row.locator('.wi-res-manual').isHidden(), true, `${mode}: manual slider hidden again`)
    await checkAutoReadout()
    assert.equal(await page.evaluate(k => localStorage.getItem(k), 'mira.graphics.resolution'), null)
    assert.deepEqual(errors, [], `${mode}: no page errors`)
    console.log(`${mode}: ok ${JSON.stringify({ before, at75 })}`)
  } finally { await browser.close() }
}
