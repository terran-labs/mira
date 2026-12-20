// The name through a round trip, with perf/smooth-entry's dive and reverse exit: a world
// clicked during the opening; entering a world and leaving it (the reverse flight, then the
// name kindled once, controls shown); and the same with reduced motion. Bugs caught: a click
// during the opening that does not fly or leaves the controls held back; after leaving a world,
// controls left held back or hidden, the name left hidden, kindled twice, or drawn under the
// reverse flight rather than after it.
//   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/browser-checks.mjs wordmark-roundtrip
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { waitForState } from './stateWait.mjs'
import { serverUrl } from './lib/server.mjs'
const base = serverUrl('wordmark-roundtrip')
const out = 'tests/ui/artifacts/wordmark'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--use-angle=metal', '--ignore-gpu-blocklist', '--enable-gpu'] })
const state = page => page.evaluate(() => { const g = mira.shell.galaxy, root = document.documentElement; return { opening: !!g.opening, leaving: g.leaving !== null, returning: g.returning !== null, mark: g.markShown, flight: !!g.flight, reverse: !!g.flight?.reverse, chosen: g.chosen, held: root.dataset.opening ?? null, playing: document.querySelector('.mira-shell').classList.contains('is-playing'), menu: mira.shell.menuVisible, links: getComputedStyle(document.querySelector('.lobby-gear-dock')).visibility} })
const report = {}
try {
  for (const reduced of [false, true]) {
    const name = reduced ? 'reduced' : 'motion'
    const context = await browser.newContext({ viewport: { width: 1280, height: 800 }, reducedMotion: reduced ? 'reduce' : 'no-preference' }), page = await context.newPage()
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${base}?room=trip-${name}-${Date.now()}`)
    // The opening starts as loading ends: on the first frame after boot it must be playing
    // (with motion), never already over. Read on that frame, not after a clock.
    const atBoot = await (await waitForState(page, 'the first frame after loading', () => document.documentElement.dataset.boot === 'done' && window.mira?.shell?.galaxy && { opening: !!mira.shell.galaxy.opening }, undefined, 120)).jsonValue()
    assert.equal(atBoot.opening, !reduced, reduced ? 'reduced motion: no opening' : 'the opening plays as loading ends')
    // Pre-entry the lobby runs no world simulation (3a858055b), so game.tick stays 0: wait for the galaxy's own renderer instead (#745).
    await waitForState(page, 'the galaxy to run', () => window.mira?.shell?.galaxy?.live, undefined, 120)
    await page.evaluate(() => { window.__pin = setInterval(() => mira.params.set('gfx.level', 2), 400) })
    // Helper: clicking a planet in the lobby opens either the pinned planet card or BiomeBanner
    // before launching the flight (#444, #747, #791). Confirm entry when either appears.
    const confirmEntry = async () => {
      const action = await waitForState(page, 'planet card, BiomeBanner, or direct flight', () => {
        const g = mira.shell.galaxy
        if (g.chosen >= 0 && g.flight) return 'flight'
        if (document.querySelector('.biome-banner:not([hidden]) .biome-banner-new')) return 'banner'
        if (document.querySelector('.planet-card.is-pinned.is-shown .pc-enter')) return 'card'
        return false
      }, undefined, 20).then(h => h.jsonValue())
      if (action === 'banner') await page.locator('.biome-banner:not([hidden]) .biome-banner-new').click()
      else if (action === 'card') await page.locator('.planet-card.is-pinned.is-shown .pc-enter').click()
      return action
    }
    // 1. A world clicked while the opening plays: it ends the opening, reveals the entry card/banner
    // with controls restored, and confirming launches the flight.
    if (!reduced) {
      // The opening runs by the wall clock and a busy machine can reach this point after it has
      // ended, so play it again and hold it mid-flight (openingAt, the galaxy's hook for checks)
      // with the worlds out on their orbits. The click is then always made during the opening.
      await page.evaluate(() => { const g = mira.shell.galaxy; if (!g.opening) g.replayOpening(mira.params.get('lobby.intro').value); g.openingAt = 3.2; g.wake = 2 })
      await page.waitForFunction(() => mira.shell.galaxy.screen.some(p => p.visible), null, { timeout: 15000 })
      const during = await state(page)
      assert.equal(during.opening, true, 'the opening is still playing when the world is clicked')
      const world = await page.evaluate(() => mira.shell.galaxy.screen.find(p => p.visible))
      await page.mouse.click(world.x, world.y)
      await page.evaluate(() => { mira.shell.galaxy.openingAt = null })
      await waitForState(page, 'the click to end the opening and release controls', () => !mira.shell.galaxy.opening && document.documentElement.dataset.opening === undefined, undefined, 20)
      await confirmEntry()
      await waitForState(page, 'the flight to start after confirming entry', () => { const g = mira.shell.galaxy; return !g.opening && g.chosen >= 0 && !!g.flight }, undefined, 30)
      const after = await state(page)
      assert.equal(after.opening, false, 'the click ends the opening'); assert.equal(after.held, null, 'and gives the controls back')
      assert.ok(after.chosen >= 0 && after.flight, 'and flies to the world')
      report.clickDuringOpening = { during, after }
    } else {
      const world = await page.evaluate(() => mira.shell.galaxy.screen.find(p => p.visible))
      await page.mouse.click(world.x, world.y)
      await confirmEntry()
    }
    // 2. Into the world, then out again by Leave world.
    await page.waitForFunction(() => document.querySelector('.mira-shell').classList.contains('is-playing') && !mira.shell.dropping, null, { timeout: 90000 })
    await page.waitForTimeout(1500)
    await page.evaluate(() => { const s = mira.shell; s.exitAsking = true; s.answerExit(true) })
    const samples = [], started = Date.now()
    while (Date.now() - started < 30000) {
      const now = { t: Date.now() - started, ...(await state(page)) }; samples.push(now)
      if (now.menu && !now.flight && !now.returning && now.t > 500) break
      await page.waitForTimeout(100)
    }
    const end = await state(page)
    assert.equal(end.held, null, `${name}: the controls are not left held back`); assert.equal(end.links, 'visible', `${name}: the lobby's corner controls are shown`)
    assert.equal(end.leaving, false, `${name}: the name is not left hidden`)
    // The name is kindled once: the replay starts only after the reverse flight has landed.
    const replays = samples.filter((s, i) => s.returning && !(samples[i - 1]?.returning)).length
    assert.ok(replays <= 1, `${name}: the name replays at most once (${replays})`)
    // The name as drawn (markShown), not the galaxy's internal flags: since the eased return home
    // (Galaxy.returnHome) the replay flag is set as the flight lands while the name stays dark.
    if (!reduced) { assert.equal(replays, 1, 'with motion it replays once'); const under = samples.filter(s => s.flight && s.mark > 0.05); assert.equal(under.length, 0, `the name kindles after the flight, not under it (${JSON.stringify(under.slice(0, 2))})`) }
    await page.screenshot({ path: `${out}/trip-${name}-back.png` })
    report[name] = { samples: samples.length, replays, errors }
    assert.deepEqual(errors, [])
    await context.close()
  }
  console.log(JSON.stringify({ ok: true, report: { clickDuringOpening: report.clickDuringOpening?.after, motion: report.motion, reduced: report.reduced } }))
} finally { await browser.close() }
