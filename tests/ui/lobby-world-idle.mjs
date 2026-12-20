// The galaxy lobby before entry: a live, responsive galaxy over an idle world, then the world's
// simulation starting on entry.
//
// Since 3a858055b (8 December 2026, "Defer world and vehicle shader compilation out of the galaxy
// lobby to first world entry") the covered lobby runs no world simulation and draws no world
// before the first entry: only a light lobby tick for its music and interface (Game.stepLobbyTick).
// This check held the opposite until #745. Bugs it catches:
//  - the hidden world simulating or rendering behind the galaxy before entry (Rapier and world
//    draws stalling the lobby's frames on a phone; a bot changing detail behind the galaxy used to
//    link its shaders on the interface thread);
//  - a galaxy that stops answering the pointer while the world is idle;
//  - a world that never starts simulating once entered.
import '../../tools/lib/legacy-env.mjs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const browser = await chromium.launch({ channel: 'chrome', args: ['--use-angle=metal'] })
try {
  const page = await browser.newPage({ viewport: { width: 320, height: 568 }, isMobile: true, hasTouch: true })
  const errors = []
  page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
  page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  const url = new URL(process.env.MIRA_URL)
  url.search = `?intro=0&tap=0&webgl=1&gfx=2&room=world-idle-${Date.now()}`
  await page.goto(url.href, { waitUntil: 'commit' })
  await page.waitForFunction(() => {
    const { game, shell } = window.mira ?? {}
    return document.documentElement.dataset.boot === 'done' && shell?.galaxy?.live &&
      game.view() === 'covered' && !game.quality.isLoading && !game.worldDrawDue()
  }, null, { timeout: 120000 })
  const sample = () => page.evaluate(() => {
    const { game, shell } = window.mira
    return { view: game.view(), calls: game.renderer.info.render.calls, tick: game.tick, playing: !!shell.playing, galaxyFrames: shell.galaxy.frames }
  })

  // Idle: ten seconds of an open lobby. The world neither simulates nor draws.
  const start = await sample()
  await page.waitForTimeout(10000)
  const idle = await sample()
  assert.equal(idle.view, 'covered')
  assert.equal(idle.playing, false, 'still in the lobby')
  assert.equal(idle.tick, start.tick, 'no world simulation before entry')
  assert.equal(idle.calls, start.calls, 'the ready opaque galaxy needs no routine world renders')

  // Responsive: the galaxy draws again as soon as a pointer moves over it (a move, not a tap: a
  // tap may pick a world).
  await page.mouse.move(150, 200); await page.mouse.move(170, 230, { steps: 5 })
  await page.waitForFunction(from => window.mira.shell.galaxy.frames > from, idle.galaxyFrames, { timeout: 5000 })
  assert.equal((await sample()).tick, start.tick, 'a pointer over the galaxy starts no world simulation')

  // Entry: select the current world from its label, confirm via BiomeBanner / planet card if shown,
  // and verify world simulation starts cleanly.
  const id = await page.evaluate(() => {
    const cur = window.mira.planets.currentPlanet().id
    const target = document.querySelector(`.galaxy-label[data-world="${cur}"]:not(:disabled)`) ?? document.querySelector(`.galaxy-world-key[data-world="${cur}"]`)
    target.focus()
    return target.dataset.world
  })
  assert.ok(id, 'the current world has a control to enter it')
  await page.keyboard.press('Enter')
  const action = await page.waitForFunction(() => {
    if (window.mira.shell.playing || window.mira.shell.transitioning) return 'entered'
    if (document.querySelector('.biome-banner:not([hidden]) .biome-banner-new')) return 'banner'
    if (document.querySelector('.planet-card.is-pinned.is-shown .pc-enter')) return 'card'
    return false
  }, null, { timeout: 15000 }).then(h => h.jsonValue())
  if (action === 'banner') await page.locator('.biome-banner:not([hidden]) .biome-banner-new').click()
  else if (action === 'card') await page.locator('.planet-card.is-pinned.is-shown .pc-enter').click()
  await page.waitForFunction(() => window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
  const entered = await sample()
  await page.waitForFunction(from => window.mira.game.tick > from + 30, entered.tick, { timeout: 60000 })
  assert.deepEqual(errors, [], `unexpected browser errors: ${errors.join('; ')}`)
  console.log(`lobby-world-idle: ok (idle tick ${idle.tick}, galaxy frames ${idle.galaxyFrames} to ${(await sample()).galaxyFrames}, ticks after entry ${(await sample()).tick})`)
} finally {
  await browser.close()
}
