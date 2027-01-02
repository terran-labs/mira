// The bottom-centre strip has one owner (src/ui/bottom-stack.css). Bug caught: the dev server's
// "New build available" button drawn over the pause bar's Exit world and Screenshot (the owner,
// 24 November 2026), and any other two things that place themselves at bottom centre on their
// own. What must stay true, at a phone upright and on its side, a laptop and a large desktop:
// - paused, with the build notice: every shown item of the strip is clear of every other;
// - paused: every pause button lies wholly inside the viewport;
// - in play, with the build notice and the slow-frames offer: likewise, and none
//   covers a thumb control or, on a desktop, the sidebar at its widest;
// - Help and incoming Chat can both be read before and after a vehicle change. On a desktop that
//   is the driving view: with the cursor free the sidebar holds Chat and no toasts show.
// Every state measured is made the way the game makes it (its new-build event, a recommendation in
// its performance history, Shell.requestPause) and measured only once it holds and has stopped
// moving for several frames (steady), never after a fixed wait: a loaded machine is slower, not wrong.
//   MIRA_URL=http://127.0.0.1:5213/ node tests/ui/bottom-stack.mjs [out-dir]
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5213/'
const out = process.argv[2]
if (out) mkdirSync(out, { recursive: true })
const SIZES = [[390, 844, true], [844, 390, true], [1280, 720, false], [1440, 900, false], [1700, 1100, false]]

// Screenshot belongs to the primary row. Each tool above it should share both
// edges with it, even on short phones where the captures used to wrap sideways.
async function checkPauseColumn(page, tag) {
  const { row, column, overflow } = await page.locator('.pause-actions').evaluate(actions => {
    const box = selector => actions.querySelector(selector).getBoundingClientRect().toJSON()
    return {
      row: ['exit', 'about', 'switch', 'shot', 'report', 'daydream'].map(name => box('.pause-utility > .pause-' + name)),
      column: ['photo', 'bugshot', 'ultrashot', 'shot'].map(name => box('.pause-' + name)),
      overflow: [...actions.querySelectorAll('button')].filter(b => b.scrollWidth > b.clientWidth).map(b => b.className),
    }
  })
  const shot = column.at(-1)
  assert.deepEqual(overflow, [], `${tag}: pause labels fit their buttons`)
  for (const item of row) {
    assert.equal(item.top, shot.top, `${tag}: Screenshot shares the primary row`)
    assert.equal(item.height, shot.height, `${tag}: matching button heights`)
  }
  for (const [index, tool] of column.slice(0, -1).entries()) {
    assert.equal(tool.left, shot.left, `${tag}: capture left edge`)
    assert.equal(tool.right, shot.right, `${tag}: capture right edge`)
    assert.ok(tool.bottom < column[index + 1].top, `${tag}: separate capture buttons in order`)
  }
}

/** The strip's shown items and the controls they must not cover, as boxes. */
const layout = () => {
  const box = el => { const r = el.getBoundingClientRect(); return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height } }
  const shown = el => { const s = getComputedStyle(el); const r = el.getBoundingClientRect(); return r.width > 0 && r.height > 0 && s.visibility !== 'hidden' && s.display !== 'none' && Number(s.opacity) > 0 }
  const items = [...document.querySelectorAll('.bottom-stack > *')].filter(shown).map(el => ({ name: el.id || el.className.split(' ')[0], ...box(el) }))
  const controls = [...document.querySelectorAll('.touch-controls button, .shell-minimap')].filter(shown).map(el => ({ name: el.className.split(' ')[0], ...box(el) }))
  const help = document.querySelector('.spawn-help')
  const chat = [...document.querySelectorAll('.chat-strip .chat-line')].filter(shown).map(box)
  return { items, controls, help: help && shown(help) ? box(help) : null, chat }
}
/**
 * Wait until `ready` holds and the strip, the controls and their opacity and visibility have
 * stayed the same for STEADY_FRAMES animation frames, so nothing is measured mid-fade or mid-move.
 * Every wait is on a condition: a loaded machine only makes it take longer.
 */
const STEADY_FRAMES = 6
const steady = (page, ready, what, { keepChatAlive = false } = {}) => page.waitForFunction(([ready, frames, keepChatAlive]) => {
  const w = window
  if (keepChatAlive) {
    const now = performance.now()
    for (const l of w.miraChat?.net?.chat?.lines ?? []) l.at = now
  }
  const look = el => { const r = el.getBoundingClientRect(), s = getComputedStyle(el); return [r.left, r.top, r.width, r.height, s.opacity, s.visibility, s.display].map(v => typeof v === 'number' ? Math.round(v) : v).join() }
  const now = [...document.querySelectorAll('.bottom-stack > *, .touch-controls button, .shell-minimap, .spawn-help, .chat-strip .chat-line')].map(look).join('|')
  if (!new Function(`return (${ready})()`)()) { w.__steady = 0; w.__look = null; return false }
  w.__steady = now === w.__look ? (w.__steady ?? 0) + 1 : 0; w.__look = now
  return w.__steady >= frames
}, [ready.toString(), STEADY_FRAMES, keepChatAlive], { polling: 'raf', timeout: 60000 }).catch(error => { throw new Error(`${what}: never steady (${error.message.split('\n')[0]})`) })
const clash = (a, b) => a.right > b.left + 0.5 && a.left < b.right - 0.5 && a.bottom > b.top + 0.5 && a.top < b.bottom - 0.5

const browser = await chromium.launch({ channel: 'chrome', headless: true })
try {
  for (const [width, height, touch] of SIZES) {
    const tag = `${width}x${height}`
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1, hasTouch: touch, isMobile: touch })
    // The overlay is opt-in on touch-first devices.
    await context.addInitScript(() => localStorage.setItem('mira.chat.overlay', '1'))
    // Desktops run with the sidebar at its widest (a saved width larger than any allowed), which
    // must still leave the strip clear (the Foreman, 25 November 2026).
    if (!touch) await context.addInitScript(() => { try { localStorage.setItem('mira.sidebar.width', '10000') } catch { /* storage optional */ } })
    const page = await context.newPage()
    const errors = []; page.on('pageerror', error => errors.push(String(error.message).slice(0, 300)))
    await page.goto(`${base}?autoplay=1&vehicle=buggy&gfx=3&room=bottom-stack-${tag}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.game.tick > 30, null, { timeout: 120000 })
    await page.locator('.boot-veil').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForFunction(() => document.querySelector('.mira-shell')?.classList.contains('is-playing') && !document.querySelector('.mira-shell').classList.contains('is-descending'), null, { timeout: 120000 })
    await page.locator('.entry-warm-progress').waitFor({ state: 'hidden', timeout: 120000 })
    await page.waitForFunction(() => window.miraChat, null, { timeout: 30000 })
    await page.evaluate(() => window.mira.params.set('daydream.seconds', 0, 'local'))
    // A desktop shows chat toasts only while driving (the cursor captured, or Interface: Driving).
    if (!touch) await page.evaluate(() => { window.mira.params.set('hud.mode', 1, 'local'); window.mira.shell.inspector.open = false })
    for (const kind of ['buggy', touch ? 'jet' : 'hovercraft']) {
      const line = `Welcome to Mira. Take your time exploring the islands and see what’s beyond the ridge. (${kind})`
      await page.evaluate(({ kind, line }) => {
        if (window.mira.player.kind !== kind && window.mira.swapVehicle(kind)?.kind !== kind) {
          throw new Error(`Could not switch to ${kind}`)
        }
        window.mira.params.set('help.tips', true)
        window.mira.shell.showHelp(false)
        window.miraChat.net.chat.receive({ type: 'chat', from: 42, text: line, t: 0 })
      }, { kind, line })
      await steady(page, () => {
        const help = document.querySelector('.spawn-help')
        const line = document.querySelector('.chat-strip .chat-line:last-child')
        return !help.hidden && help.checkVisibility({ visibilityProperty: true }) && line && line.checkVisibility({ visibilityProperty: true }) && Number(getComputedStyle(line).opacity) === 1
      }, `${tag} ${kind} with Help and Chat`, { keepChatAlive: true })
      const hud = await page.evaluate(layout)
      if (out) await page.screenshot({ path: `${out}/${tag}-${kind}-help-chat.png` })
      assert.ok(hud.help && hud.chat.length, `${tag} ${kind}: Help and Chat are both visible`)
      for (const bubble of hud.chat) {
        assert.ok(!clash(hud.help, bubble), `${tag} ${kind}: Chat covers Help ${JSON.stringify([bubble, hud.help])}`)
        for (const control of hud.controls) assert.ok(!clash(bubble, control), `${tag} ${kind}: Chat covers ${control.name}`)
      }
    }
    await page.evaluate(() => window.mira.swapVehicle('buggy'))
    if (!touch) await page.evaluate(() => { window.mira.params.set('hud.mode', 0, 'local'); window.mira.shell.inspector.open = true })
    // A new build arrives (the dev server's own event and button, tools/manual-reload.mjs).
    await page.evaluate(() => window.dispatchEvent(new CustomEvent('mira:new-build')))
    await page.waitForFunction(() => document.querySelector('.bottom-stack > #mira-build-notice'), null, { timeout: 5000 })

    // In play, with every driving notice shown at once. The running-slow offer is shown the way
    // the game shows it: a recommendation in the performance history, published to the panel
    // (PerformancePanel.showRecommendation hides the offer on any publish without one). The
    // history sets its recommendation afresh at the end of every sampling window, so it is held
    // there for the rest of this visit, after each real sample.
    await page.evaluate(() => {
      const quality = window.mira.game.quality, history = quality.history, level = quality.governor.level
      const offer = { level, targetLevel: Math.max(0, level - 1), observedFps: 24, bots: 4, fewerBots: false }
      window.__stackOfferDirection = direction => { offer.targetLevel = level + direction; quality.publishPerformance() }
      const sample = history.sample.bind(history)
      history.sample = (...args) => { const changed = sample(...args); history.recommendation = offer; return changed }
      history.recommendation = offer
      quality.publishPerformance()
      // And a chat line arriving: on a desktop it once sat over the offer at the lower left.
      window.miraChat.net.chat.receive({ type: 'chat', from: 42, text: 'race you to the volcano, then back round the long way', t: 0 })
    })
    await steady(page, () => {
      const opaque = el => !!el && !el.hidden && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) === 1
      const shell = document.querySelector('.mira-shell')
      const offer = document.querySelector('.bottom-stack > .performance-recommendation')
      const singleNotice = matchMedia('(orientation: landscape) and (max-height: 500px) and (pointer: coarse)').matches
      return shell.classList.contains('is-playing') && !shell.classList.contains('is-paused') && (singleNotice ? !offer.hidden && getComputedStyle(offer).display === 'none' : opaque(offer)) && opaque(document.getElementById('mira-build-notice'))
        && [...document.querySelectorAll('.touch-controls button:not([hidden])')].every(b => getComputedStyle(b).visibility !== 'hidden' && Number(getComputedStyle(b.closest('.touch-controls')).opacity) === 1)
    }, `${tag} in play`, { keepChatAlive: true })
    const play = await page.evaluate(layout)
    for (const a of play.items) for (const c of play.chat) assert.ok(!clash(a, c), `${tag} in play: a chat line covers ${a.name} ${JSON.stringify([a, c])}`)
    if (out) await page.screenshot({ path: `${out}/${tag}-play-build-slow.png` })
    for (const [i, a] of play.items.entries()) for (const b of play.items.slice(i + 1)) assert.ok(!clash(a, b), `${tag} in play: ${a.name} and ${b.name} overlap ${JSON.stringify([a, b])}`)
    for (const a of play.items) for (const c of play.controls) assert.ok(!clash(a, c), `${tag} in play: ${a.name} covers ${c.name} ${JSON.stringify([a, c])}`)
    if (!touch) {
      const rail = await page.evaluate(() => { const el = document.querySelector('.world-inspector'); if (!el || !el.getClientRects().length) return null; const r = el.getBoundingClientRect(); return { name: 'sidebar', left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width } })
      if (rail) for (const a of play.items) assert.ok(!clash(a, rail), `${tag} in play: the sidebar at its widest (${Math.round(rail.width)}px) covers ${a.name} ${JSON.stringify([a, rail])}`)
    }
    // Each item sits where the stack puts it: one gap apart, none flung off by a rule of its own.
    const column = [...play.items].sort((x, y) => x.top - y.top)
    for (const [i, a] of column.slice(1).entries()) assert.ok(a.top - column[i].bottom < 40, `${tag} in play: ${column[i].name} and ${a.name} are ${Math.round(a.top - column[i].bottom)}px apart, not one gap`)
    // The build notice takes a tap where it is drawn.
    assert.ok(await page.evaluate(() => { const n = document.getElementById('mira-build-notice'); const r = n.getBoundingClientRect(); return document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2) === n && getComputedStyle(n).pointerEvents !== 'none' }), `${tag} in play: the build notice takes a tap`)
    const offerShown = play.items.some(item => item.name === 'performance-recommendation')
    assert.equal(offerShown, !(touch && height < width && height <= 500), `${tag}: build notice takes priority on landscape phones`)

    if (width === 390 || width === 1280) {
      const actions = page.locator('.bottom-stack > .performance-recommendation .performance-offer-actions')
      const keep = actions.locator('[data-performance=ignore]')
      const change = actions.locator('[data-performance=lower]')
      const glyphs = await actions.evaluate(el => {
        const group = el.getBoundingClientRect()
        const buttons = [...el.querySelectorAll('button:not([hidden])')]
        const first = buttons[0].getBoundingClientRect(), last = buttons.at(-1).getBoundingClientRect()
        return { centerError: Math.abs((group.left + group.right - first.left - last.right) / 2),
          gap: last.left - first.right, expectedGap: parseFloat(getComputedStyle(el).columnGap),
          ink: buttons.map(button => {
            const svg = button.querySelector('svg'), text = button.querySelector('span')
            const b = button.getBoundingClientRect(), g = svg.getBoundingClientRect(), t = text.getBoundingClientRect()
            return { beforeText: g.right <= t.left, centerError: Math.abs((b.top + b.bottom - g.top - g.bottom) / 2),
              stroke: getComputedStyle(svg).strokeWidth, hidden: svg.getAttribute('aria-hidden') }
          }) }
      })
      assert.ok(glyphs.centerError <= 1 && Math.abs(glyphs.gap - glyphs.expectedGap) <= 1, `${tag}: offer actions are centered and evenly spaced`)
      assert.equal(glyphs.ink.length, 2, `${tag}: only Keep and Switch show in a level-only offer`)
      for (const glyph of glyphs.ink) {
        assert.ok(glyph.beforeText && glyph.centerError <= 1 && glyph.hidden === 'true', `${tag}: each decorative glyph is centered before its label`)
      }
      assert.equal(glyphs.ink[0].stroke, glyphs.ink[1].stroke)
      assert.match(await keep.innerText(), /^Keep /)
      assert.equal(await change.getAttribute('data-direction'), 'down')
      assert.equal(await change.locator('svg').evaluate(svg => getComputedStyle(svg).transform), 'none')
      // Send the opposite offer through the same live Performance panel.
      await page.evaluate(() => window.__stackOfferDirection(1))
      assert.equal(await change.getAttribute('data-direction'), 'up')
      assert.equal(await change.locator('svg').evaluate(svg => new DOMMatrixReadOnly(getComputedStyle(svg).transform).d), -1)
      assert.match(await change.innerText(), /^Switch to /)
      if (out) await page.screenshot({ path: `${out}/${tag}-play-up-offer.png` })
      await page.evaluate(() => window.__stackOfferDirection(-1))
    }

    // Paused, with the build notice.
    // Paused as the player pauses (Shell.requestPause): wait for the thumb controls' fade out and
    // the pause bar's fade in to finish, so a control half faded is not measured as shown.
    await page.evaluate(() => mira.shell.requestPause())
    await steady(page, () => {
      const opaque = el => !!el && !el.hidden && getComputedStyle(el).visibility !== 'hidden' && getComputedStyle(el).display !== 'none' && Number(getComputedStyle(el).opacity) === 1
      const touch = document.querySelector('.touch-controls')
      return document.querySelector('.mira-shell').classList.contains('is-paused') && opaque(document.querySelector('.bottom-stack > .pause-actions')) && opaque(document.getElementById('mira-build-notice'))
        && (!touch || getComputedStyle(touch).visibility === 'hidden')
    }, `${tag} paused`)
    const paused = await page.evaluate(layout)
    if (out) await page.screenshot({ path: `${out}/${tag}-paused-build.png` })
    const names = paused.items.map(i => i.name)
    assert.ok(names.includes('pause-actions') && names.includes('mira-build-notice'), `${tag} paused: the pause bar and the build notice both show (${names})`)
    for (const [i, a] of paused.items.entries()) for (const b of paused.items.slice(i + 1)) assert.ok(!clash(a, b), `${tag} paused: ${a.name} and ${b.name} overlap ${JSON.stringify([a, b])}`)
    for (const a of paused.items) for (const c of paused.controls) assert.ok(!clash(a, c), `${tag} paused: ${a.name} covers ${c.name} ${JSON.stringify([a, c])}`)
    // The pause bar's own buttons can be pressed where they are drawn.
    const covered = await page.evaluate(() => [...document.querySelectorAll('.pause-actions button')].map(b => { const r = b.getBoundingClientRect(); const top = document.elementFromPoint(r.left + r.width / 2, r.top + r.height / 2); return b.contains(top) ? null : `${b.className.split(' ')[0]} under ${top?.tagName}.${String(top?.className).split(' ').slice(0, 2).join('.')}` }).filter(Boolean))
    assert.deepEqual(covered, [], `${tag} paused: every pause button is on top where it is drawn`)
    // Bug caught: a fourth pause button (Report a bug) pushed past the screen's edge on a phone,
    // which the overlap checks above cannot see. Every pause button lies wholly inside the view.
    const outside = await page.evaluate(() => [...document.querySelectorAll('.pause-actions button')].filter(b => { const r = b.getBoundingClientRect(); return r.left < 0 || r.top < 0 || r.right > innerWidth || r.bottom > innerHeight }).map(b => b.className.split(' ')[0]))
    assert.deepEqual(outside, [], `${tag} paused: every pause button lies inside the viewport`)
    await checkPauseColumn(page, tag)
    if (width === 390 || width === 1280) {
      await page.evaluate(() => {
        mira.shell.requestResume()
        mira.shell.showCard('performance')
      })
      const level = page.locator('.world-inspector:not(.lobby-settings) .wi-card[data-section=performance] .wi-level')
      await level.waitFor({ state: 'visible' })
      const alignment = await level.evaluate(el => {
        const centerY = node => { const rect = node.getBoundingClientRect(); return (rect.top + rect.bottom) / 2 }
        const select = centerY(el.querySelector('.wi-level-select'))
        return [...el.querySelectorAll('.wi-step')].map(button => ({
          step: Math.abs(centerY(button) - select),
          glyph: Math.abs(centerY(button.querySelector('svg')) - centerY(button)),
        }))
      })
      assert.equal(alignment.length, 2)
      for (const { step, glyph } of alignment) assert.ok(step <= 1 && glyph <= 1, `${tag}: each stepper and glyph centers on the quality selector`)
    }
    assert.deepEqual(errors, [], `${tag}: no page errors`)
    await context.close()
    console.log(`${tag}: bottom stack ok`)
  }
} finally { await browser.close() }
