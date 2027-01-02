// Every setting can go back to its default (the owner, 25 November 2026: "ensure that any
// property in any card has an easy way to reset it to defaults"). Invariants, each a bug a
// player would hit, in desktop Chrome and iPhone WebKit:
//  1. coverage: a setting row without a reset, or a registered setting with no row at all;
//  2. a reset that restores something other than the true default (the registry's, or the
//     quality level's value for a Settings fine-tune row);
//  3. a row at its default still showing an active reset;
//  4. a guest under the host's lock resetting a shared setting they may not edit;
//  5. "Reset M changes" touching anything outside its section, or nothing inside it;
//  6. a row moving when its reset appears or goes.
// Written against the registry and the rows the row builder makes, not card names, so it
// survives cards being merged and renamed. A setting whose only control is built by hand
// marks that control with data-setting-id="<id>" and gives it the shared reset
// (src/ui/resetControl.ts); the coverage check counts it then, and fails until it does.
//
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs reset-defaults
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium, webkit, devices } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { serverUrl } from './lib/server.mjs'

const base = serverUrl('reset-defaults')
const shots = 'tests/ui/artifacts/reset-defaults'
await mkdir(shots, { recursive: true })
/**
 * Registered, not hidden, and still not a row anywhere, on purpose: the quality level and
 * Auto are the Settings card's own controls (Auto is their reset), and the older level
 * follows the quality level.
 */
const NOT_ROWS = new Set(['gfx.quality', 'gfx.auto', 'gfx.level'])

for (const mode of process.env.UX_VIEW ? [process.env.UX_VIEW] : ['desktop', 'phone']) {
  const touch = mode !== 'desktop'
  const browser = await (touch ? webkit.launch() : chromium.launch({ channel: 'chrome', headless: true }))
  try {
    const page = await browser.newPage(touch ? { ...devices['iPhone 14'] } : { viewport: { width: 1280, height: 800 } })
    page.setDefaultNavigationTimeout(120000)
    const errors = []
    page.on('pageerror', error => errors.push(error.message)); page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    // The lobby first: settings that shape only the lobby live in its Settings, in the Lobby scene
    // card (ui/lobby-scene-settings), and never in a world's panels (the sidebar consolidation).
    // They count as homed there, and must carry the shared reset there too.
    await page.goto(`${base}?intro=0`)
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    const menuBtn = page.locator('.lobby-menu-button')
    if (await menuBtn.isVisible() && await menuBtn.getAttribute('aria-expanded') === 'false') {
      await (touch ? menuBtn.tap() : menuBtn.click())
    }
    await page.getByRole('button', { name: 'Settings', exact: true }).click()
    const scene = page.locator('#lobby-settings [data-section=lobby-scene]')
    await scene.getByRole('button', { name: 'Lobby scene' }).click()
    await scene.locator('.wi-row[data-id]').first().waitFor({ state: 'attached', timeout: 20000 })
    const lobbyRows = await scene.locator('.wi-row[data-id]').evaluateAll(rows => rows.map(row => ({ id: row.dataset.id, reset: !!row.querySelector(':scope > button.reset-control') })))
    assert.ok(lobbyRows.length > 0, `${mode}: the lobby's Settings shows its scene settings`)
    await page.goto(`${base}?autoplay=1&room=reset-defaults-${mode}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    // The panels show while the cursor is free; on a phone they open from their toggle.
    const rail = page.locator('aside.world-inspector')
    if (touch && await rail.isHidden()) await page.locator('.inspector-toggle').tap()
    else if (!touch && await page.evaluate(() => !!document.pointerLockElement)) await page.keyboard.press('Escape')
    await rail.waitFor({ state: 'visible', timeout: 30000 })

    // ---- 1. Every setting row has a reset, and every setting has a row. ----
    const coverage = await page.evaluate(async ([notRows, lobbyRows]) => {
      const { canShowProjectSetting, isVehicleAvailable } = await import('/src/vehicles/available.ts')
      // Rows from the row builder (in play and in the lobby's Settings), and controls built by
      // hand that declare the setting they set with data-setting-id. Both must carry the reset.
      const rows = [...document.querySelectorAll('.wi-row[data-id]')], built = [...document.querySelectorAll('[data-setting-id]')]
      const bare = [...rows.filter(row => !row.querySelector(':scope > button.reset-control')).map(row => row.dataset.id),
        ...built.filter(el => !el.querySelector('button.reset-control')).map(el => el.dataset.settingId),
        ...lobbyRows.filter(row => !row.reset).map(row => row.id)]
      const shown = new Set([...rows.map(row => row.dataset.id), ...built.map(el => el.dataset.settingId), ...lobbyRows.map(row => row.id)])
      // Creator-only Rey tuning and hidden vehicles follow the same rules as the Inspector.
      const missing = mira.params.all().map(p => p.def)
        .filter(def => !def.hidden && !notRows.includes(def.id) && canShowProjectSetting(def.id))
        .filter(def => (def.group !== 'Tank' || isVehicleAvailable('tank')) && !shown.has(def.id)).map(def => def.id)
      return { rows: rows.length, bare, missing, exposed: [...shown].filter(id => !canShowProjectSetting(id)) }
    }, [[...NOT_ROWS], lobbyRows])
    assert.ok(coverage.rows > 100, `the panels hold the settings (${coverage.rows} rows)`)
    assert.deepEqual(coverage.bare, [], 'every setting row has a reset')
    assert.deepEqual(coverage.missing, [], 'every available setting has a row')
    assert.deepEqual(coverage.exposed, [], 'public sessions hide creator controls')

    // LandingHour adjusts UTC for the landing longitude. Check that reset before the
    // first edit, then restore the recipe hour so the walk starts at the defaults.
    const clock = rail.locator('.wi-row[data-id="sun.timeOfDay"] > .reset-control')
    const hour = await page.evaluate(async () => {
      const { openingHour } = await import('/src/world/landingHour.ts')
      return { actual: mira.params.get('sun.timeOfDay').value, target: openingHour() }
    })
    const adjusted = hour.actual !== hour.target
    const live = () => rail.locator('.wi-row[data-id] > .reset-control.is-live').evaluateAll(buttons => buttons.map(b => b.closest('.wi-row').dataset.id))
    assert.deepEqual(await live(), adjusted ? ['sun.timeOfDay'] : [], 'only an adjusted landing hour starts changed')
    // Only the declared exceptions (src/ui/inspector/defaults.ts NOT_RESET) opt out, each with its reason.
    const optOut = await page.evaluate(() => [...new Set([...document.querySelectorAll('.reset-control[data-no-reset]')].map(b => b.closest('[data-id]').dataset.id))])
    assert.deepEqual(optOut.sort(), ['sky.preset', 'terrain.look', 'world.nameSeed', 'world.seed'], 'only the declared exceptions have no reset')
    const focusable = await rail.locator('.wi-row[data-id] > .reset-control:not(.is-live)').evaluateAll(buttons =>
      buttons.filter(b => !b.inert || b.tabIndex !== -1).map(b => b.closest('.wi-row').dataset.id))
    assert.deepEqual(focusable, [], 'inactive resets are inert before the first edit')
    if (adjusted) {
      await clock.evaluate(button => button.click())
      assert.equal(await page.evaluate(() => mira.params.get('sun.timeOfDay').value), hour.target)
    }
    assert.deepEqual(await live(), [], 'no row at its default shows an active reset')

    // ---- 2. Every row's reset restores its true default. Each setting is moved and reset in
    // one task, so no frame ever draws the moved value. ----
    // Open Settings while walking fine-tune rows so PerformancePanel.renderQualityDom() runs
    // inspector.refreshResets() immediately, and bypass the async shader-warm veil during the
    // single-task walk so no frame draws a moved post setting or stalls headless SwiftShader.
    const openedPerf = await page.evaluate(() => {
      const card = document.querySelector('aside.world-inspector .wi-card[data-section="performance"]')
      if (!card || card.classList.contains('is-open')) return false
      card.querySelector(':scope > .wi-head')?.click()
      return true
    })
    const failures = await page.evaluate(async () => {
      const bad = []
      // Marks this page, so a reload that one setting causes is caught and named below.
      window.resetWalk = true
      const tick = () => Promise.resolve().then(() => Promise.resolve())
      // Re-query each row by data-id on every step: toggling terrain.adaptiveDetail or
      // terrain.clipmap rebuilds the inspector cards (PerformancePanel.regroup), detaching
      // nodes captured in an earlier static NodeList.
      const findRow = id => document.querySelector(`aside.world-inspector .wi-row[data-id="${CSS.escape(id)}"]`)
      const ids = [...new Set([...document.querySelectorAll('aside.world-inspector .wi-row[data-id]')].map(r => r.dataset.id))]
      const quality = mira.game?.quality
      const prevPreparePost = quality?.preparePostChange
      if (quality && prevPreparePost) quality.preparePostChange = (_label, apply) => apply()
      // Avoid saturating the room server's per-second JSON flood budget while walking ~600 rows
      // in one task (a dropped reset message otherwise bounces its moved value back on reconnect).
      const net = window.miraNet
      const prevSend = typeof net?.send === 'function' ? net.send : null
      if (net && prevSend) net.send = msg => { if (msg?.type !== 'param') prevSend.call(net, msg) }
      try {
        for (const id of ids) {
          let row = findRow(id), button = row?.querySelector(':scope > .reset-control')
          const p = mira.params.get(id)
          if (!row || !p || !button || button.disabled || button.dataset.noReset) continue
          const def = p.def, before = p.value
          sessionStorage.setItem('resetWalk', id)
          const lo = Math.min(def.min ?? before, def.max ?? before)
          const hi = Math.max(def.min ?? before, def.max ?? before)
          const candidates = typeof def.default === 'boolean' ? [!before] : [lo, hi].filter(v => v !== undefined && v !== before)
          let moved = false
          for (const other of candidates) {
            if (!mira.params.set(id, other, 'local')) continue
            // Skip sentinel bounds that immediately normalize back to the active default
            // (for example ORBIT_DEFAULT -1 on sun.dayLength resolving to planetDayLength).
            if (p.value !== before) { moved = true; break }
          }
          if (!moved) continue
          await tick()
          row = findRow(id); button = row?.querySelector(':scope > .reset-control')
          if (!row || !button || !button.classList.contains('is-live')) { bad.push(`${id}: no active reset after a change`); mira.params.set(id, before, 'local'); continue }
          if (!/^Reset .+ to .+/.test(button.getAttribute('aria-label') ?? '')) bad.push(`${id}: accessible name "${button.getAttribute('aria-label')}"`)
          if (!/^Reset to .+/.test(button.dataset.tip ?? '')) bad.push(`${id}: tooltip "${button.dataset.tip}"`)
          button.click(); await tick()
          row = findRow(id); button = row?.querySelector(':scope > .reset-control')
          if (!button || button.classList.contains('is-live')) bad.push(`${id}: still changed after reset (${p.value})`)
          const fine = row?.classList.contains('is-fine')
          if (!fine && p.value !== before) bad.push(`${id}: reset to ${p.value}, expected default ${before}`)
          if (!fine && p.value !== before) mira.params.set(id, before, 'local')
        }
      } finally {
        if (net && prevSend) net.send = prevSend
        if (quality && prevPreparePost) quality.preparePostChange = prevPreparePost
      }
      // The single task can outlast the idle timer. Keep the Inspector open for the remaining clicks.
      mira.params.set('daydream.seconds', 0, 'local')
      return bad
    })
    assert.deepEqual(failures, [], 'every reset restores its true default')
    if (openedPerf) {
      const card = rail.locator('.wi-card[data-section="performance"]')
      if (await card.evaluate(c => c.classList.contains('is-open'))) await card.locator(':scope > .wi-head').click()
      await page.waitForFunction(() => !document.querySelector('aside.world-inspector .wi-card[data-section="performance"]')?.classList.contains('is-open'), null, { timeout: 10000 })
    }
    await page.waitForTimeout(3000)
    const walked = await page.evaluate(() => ({ same: window.resetWalk === true, last: sessionStorage.getItem('resetWalk') })).catch(error => ({ same: false, last: String(error) }))
    assert.ok(walked.same, `moving and resetting a setting reloaded the page (last: ${walked.last})`)

    // ---- 6. A row does not move when its reset appears. ----
    const row = page.locator('aside.world-inspector .wi-row[data-id="paint.gloss"]')
    // Paint and looks sits inside World > Players (the sidebar consolidation): open the card if it
    // is closed, then every section round the row.
    await row.evaluate(r => { const card = r.closest('.wi-card'); if (!card.classList.contains('is-open')) card.querySelector('.wi-head').click(); for (let d = r.closest('details'); d; d = d.parentElement.closest('details')) d.open = true })
    await page.waitForFunction(() => document.querySelector('aside.world-inspector .wi-card[data-section="world"]')?.classList.contains('is-open'), null, { timeout: 10000 })
    await page.waitForTimeout(600)
    await row.evaluate(r => r.scrollIntoView({ block: 'center' }))
    // Let content-visibility: auto settle its first laid-out height after scrolling into view.
    await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
    const boxes = () => row.evaluate(r => [r, ...r.children].map(el => { const b = el.getBoundingClientRect(); return [el.tagName, Math.round(b.x * 2) / 2, Math.round(b.y * 2) / 2, Math.round(b.width * 2) / 2, Math.round(b.height * 2) / 2] }))
    const atDefault = await boxes()
    await page.evaluate(() => mira.params.set('paint.gloss', 0.56, 'local')); await page.waitForTimeout(250)
    assert.deepEqual(await boxes(), atDefault, 'the row keeps every box when its reset appears')
    const reset = row.locator('.reset-control')
    assert.equal(await reset.getAttribute('aria-label'), 'Reset Sky reflection to 0.42')
    const target = await reset.boundingBox()
    if (touch) assert.ok(target.width >= 44 - .5 && target.height >= 44 - .5, `the reset is a 44 px target (${target.width} × ${target.height})`)
    if (!touch) {
      // The plate names the default and covers no other control: not the next one down.
      // Settle scroll and move pointer clear before hovering so scroll-to-view does not cancel
      // tooltip.ts's 350 ms hover delay via the capture scroll listener.
      await reset.scrollIntoViewIfNeeded()
      await page.mouse.move(10, 10)
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      await reset.hover(); await page.waitForFunction(() => document.querySelector('.ui-tip.is-shown'))
      await page.waitForTimeout(250)
      const covered = await page.evaluate(() => {
        const plate = document.querySelector('.ui-tip.is-shown'), p = plate.getBoundingClientRect(), own = document.querySelector('.wi-row[data-id="paint.gloss"]')
        // Covered means shown there: the overlap's middle is this control on screen, not
        // something scrolled out of view or behind another layer (the plate takes no pointer).
        const hit = el => {
          const b = el.getBoundingClientRect()
          const l = Math.max(b.left, p.left), r = Math.min(b.right, p.right), t = Math.max(b.top, p.top), u = Math.min(b.bottom, p.bottom)
          if (b.width === 0 || b.height === 0 || l >= r || t >= u) return false
          const at = document.elementFromPoint((l + r) / 2, (t + u) / 2)
          return !!at && (at === el || el.contains(at))
        }
        return { text: plate.textContent, covered: [...document.querySelectorAll('button, input, select, summary')].filter(el => !own.contains(el) && !el.closest('[hidden], [inert]') && hit(el)).map(el => el.getAttribute('aria-label') || el.textContent.trim()) }
      })
      assert.equal(covered.text, 'Reset to 0.42')
      assert.deepEqual(covered.covered, [], 'the reset’s plate covers no other control')
    } else await row.locator('.wi-label').tap()
    await page.screenshot({ path: `${shots}/${mode}-sky-reflection.png` })
    await (touch ? reset.tap() : reset.click())
    assert.equal(await page.evaluate(() => mira.params.get('paint.gloss').value), 0.42)

    // ---- 5. "Reset M changes" restores its own section and nothing else. Vehicle paint shares
    //      World > Players > "Paint and looks" with Vehicle looks (the sidebar consolidation). ----
    const fold = page.locator('details.wi-group[data-group="Paint and looks"]')
    await page.evaluate(() => { mira.params.set('paint.flakes', 1.2, 'local'); mira.params.set('paint.seams', 0.8, 'local'); mira.params.set('hud.mapNorthUp', true, 'local') })
    await page.waitForTimeout(100)
    assert.match(await fold.locator(':scope > summary > small').innerText(), /· 2 changed$/)
    const group = fold.locator(':scope > .wi-group-reset > button')
    assert.equal(await group.innerText(), 'Reset 2 changes')
    await (touch ? group.tap() : group.click())
    assert.equal(await group.innerText(), 'Confirm: reset 2', 'a reset of several asks once, in place')
    assert.equal(await page.evaluate(() => mira.params.get('paint.flakes').value), 1.2, 'nothing changes before the confirmation')
    await (touch ? group.tap() : group.click())
    // Expected values are the registry's defaults, so retuning the paint does not break this check.
    assert.deepEqual(await page.evaluate(() => ['paint.flakes', 'paint.seams', 'hud.mapNorthUp'].map(id => mira.params.get(id).value)),
      await page.evaluate(() => ['paint.flakes', 'paint.seams'].map(id => mira.params.get(id).def.default).concat(true)), 'its section only')
    assert.equal(await group.isDisabled(), true); assert.equal(await group.innerText(), 'No changes')
    await page.evaluate(() => mira.params.set('hud.mapNorthUp', false, 'local'))

    // ---- 4. Under the host's lock a guest cannot reset a shared setting. ----
    await page.evaluate(() => {
      mira.params.set('world.gravity', 12, 'local')
      // A guest in a locked room: canEditWorld() reads the room client (worldPermissions.ts).
      window.resetCheckNet = !window.miraNet
      if (window.resetCheckNet) window.miraNet = {}
      Object.defineProperty(window.miraNet, 'canEditWorld', { get: () => false, configurable: true })
    })
    const gravity = page.locator('.wi-row[data-id="world.gravity"] > .reset-control')
    await page.waitForFunction(() => document.querySelector('.wi-row[data-id="world.gravity"] > .reset-control').disabled)
    await gravity.evaluate(b => b.click())
    assert.equal(await page.evaluate(() => mira.params.get('world.gravity').value), 12, 'a locked reset changes nothing')
    await page.evaluate(() => { if (window.resetCheckNet) delete window.miraNet; else delete window.miraNet.canEditWorld; mira.params.set('world.gravity', mira.params.get('world.gravity').def.default, 'local') })

    assert.deepEqual(errors, [], 'no page errors')
    console.log(`reset-defaults ${mode}: ${coverage.rows} rows, all with a working reset`)
  } finally { await browser.close() }
}
