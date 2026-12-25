// The lobby before the physics engine (src/core/physicsGate.ts, createLobby in src/ui/Shell.ts).
// Bugs caught: the lobby held back until the 3 MB physics engine has arrived; a planet tap or
// Play before it arrives that does nothing, errors or is lost; a failed download that leaves the
// page needing a reload, or a retry that needs one; the engine wait banner covering Settings,
// Welcome or the version links on upright phones; a slow download that never lets the player in.
// Cases on the dev server, where the engine is part of a script, rehearsed through the dev-only
// window.__miraRehearsePhysics hook (src/main.ts):
//  - blocked (desktop & phone): the lobby is drawn and usable; a planet tap waits with the
//    "Preparing world" line, then says calmly that the engine has not arrived and offers Try
//    again now clear of the corner docks; unblocked, Try again now enters in the same page.
//  - slow (25 s, phone): a tap waits, then enters by itself.
//  - fails once (desktop): the gate retries by itself and enters without a click.
// The real file blocked in a production build is tools/physics-wasm-check.mjs.
//   MIRA_URL=http://127.0.0.1:5187/ /Users/vtn/dev/Syn3h/tools/heavy.sh node tests/ui/lobby-before-physics.mjs
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { settledLobby, waitForState } from './stateWait.mjs'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5187/'
const shots = process.env.MIRA_16_SHOTS ?? (process.env.MIRA_CHECK_OUT ? `${process.env.MIRA_CHECK_OUT}/mira-16` : '/tmp/mira-16')
mkdirSync(shots, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const tapPlanet = async page => {
  const id = await page.evaluate(() => {
    const cur = window.mira.planets.currentPlanet().id
    const chip = document.querySelector(`.galaxy-label[data-world="${cur}"]`)
    const key = document.querySelector(`.galaxy-world-key[data-world="${cur}"]`)
    const target = chip && !chip.disabled ? chip : key
    target.focus()
    return target.dataset.world
  })
  assert.ok(id, 'current planet control focused')
  await page.keyboard.press('Enter')
  const enter = page.locator('.planet-card.is-pinned.is-shown .pc-enter')
  await enter.waitFor({ state: 'visible', timeout: 5000 })
  await enter.click()
}
const entered = (page, what) => waitForState(page, what, () => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game.tick > 10, undefined, 180)
const line = page => page.evaluate(() => { const l = document.querySelector('.entry-wait'); return l ? { text: l.querySelector('span').textContent, retry: !l.querySelector('button').hidden } : null })
const overlaps = (a, b) => a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1

async function checkDocksClear(page, label) {
  const boxes = await page.evaluate(() => {
    const wait = document.querySelector('.entry-wait')?.getBoundingClientRect()
    const docks = [...document.querySelectorAll('.lobby-gear-dock, .lobby-version-dock')]
      .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
      .map(el => ({ cls: el.className, rect: el.getBoundingClientRect() }))
    return { wait, docks }
  })
  assert.ok(boxes.wait && boxes.wait.width > 0 && boxes.wait.height > 0, `${label}: .entry-wait has visible bounds`)
  for (const dock of boxes.docks) {
    assert.equal(overlaps(boxes.wait, dock.rect), false, `${label}: .entry-wait (${JSON.stringify(boxes.wait)}) overlaps ${dock.cls} (${JSON.stringify(dock.rect)})`)
  }
}

async function open(rehearse, viewport) {
  const page = await browser.newPage({ viewport })
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.addInitScript(r => { window.__miraRehearsePhysics = r }, rehearse)
  await page.goto(`${base}?room=lobby-physics-${Date.now()}`)
  await settledLobby(page)
  return { page, errors }
}

try {
  // Blocked on desktop and upright phone: lobby works without the engine, notice clears corner docks, and Try again now enters in the same page.
  for (const [label, viewport, checkSheets] of [
    ['desktop', { width: 1280, height: 800 }, true],
    ['phone', { width: 390, height: 844 }, false],
  ]) {
    const { page, errors } = await open({ blocked: true }, viewport)
    assert.ok(await page.evaluate(() => !window.mira.player && window.mira.physics.state !== 'ready'), `${label}: the lobby is up while the engine has not arrived`)
    if (checkSheets) {
      for (const [name, opener, closer, shown] of [
        ['Welcome', '.lobby-gear-dock .lobby-about', 'dialog.lobby-sheet-about .lobby-sheet-close', 'dialog.lobby-sheet-about[open]'],
        ['Updates', '.lobby-version', 'dialog.lobby-sheet-updates .lobby-sheet-close', 'dialog.lobby-sheet-updates[open]'],
        ['Settings', '.lobby-gear', '.lobby-settings-close', '#lobby-settings:not([hidden])'],
      ]) {
        await page.locator(opener).first().click()
        await waitForState(page, `${name} open`, sel => !!document.querySelector(sel), shown, 20)
        await page.locator(closer).first().click()
        await waitForState(page, `${name} closed`, sel => !document.querySelector(sel), shown, 20)
      }
    }
    const origin = await page.evaluate(() => performance.timeOrigin)
    await tapPlanet(page)
    await waitForState(page, 'the wait line on the tap', () => !!document.querySelector('.entry-wait'), undefined, 5)
    await waitForState(page, 'the calm message and Try again', () => !document.querySelector('.entry-wait button')?.hidden, undefined, 60)
    await page.waitForTimeout(150)
    const shown = await line(page)
    assert.match(shown.text, /physics engine has not arrived\. Trying again in \d+ s\./, `${label}: a plain message (${shown.text})`)
    assert.equal(await page.evaluate(() => window.mira.shell.playing), false, `${label}: not entered without the engine`)
    await checkDocksClear(page, label)
    await page.screenshot({ path: `${shots}/lobby-blocked-${label}.png` })
    await page.evaluate(() => { window.__miraRehearsePhysics.blocked = false })
    await page.getByRole('button', { name: 'Try again now', exact: true }).click()
    await entered(page, `${label}: in the world after Try again`)
    assert.equal(await page.evaluate(() => performance.timeOrigin), origin, `${label}: the same page: no reload`)
    assert.equal(await page.evaluate(() => document.querySelector('.entry-wait')), null, `${label}: the wait line has gone`)
    assert.deepEqual(errors, [])
    console.log(`blocked (${label}): ok`)
    await page.close()
  }

  // Slow (25 s, past the opening): a tap waits with the line and enters by itself (phone size).
  {
    const { page, errors } = await open({ delayMs: 25000 }, { width: 390, height: 844 })
    const ready = await page.evaluate(() => window.mira.physics.state === 'ready')
    await tapPlanet(page)
    if (!ready) {
      await waitForState(page, 'the wait line on the tap', () => !!document.querySelector('.entry-wait'), undefined, 5)
      await page.waitForTimeout(150)
      const shown = await line(page)
      assert.equal(shown.text, 'Preparing world'); assert.equal(shown.retry, false, 'no retry offered while it is only slow')
      await checkDocksClear(page, 'slow-phone')
      await page.screenshot({ path: `${shots}/lobby-slow-phone.png` })
    }
    await entered(page, 'in the world once the engine arrived')
    assert.deepEqual(errors, [])
    console.log(`slow (phone): ok${ready ? ' (the engine was already in when the lobby settled)' : ''}`)
    await page.close()
  }

  // Fails once: retried by itself, no click.
  {
    const { page, errors } = await open({ delayMs: 1500, failures: 1 }, { width: 1280, height: 800 })
    await tapPlanet(page)
    await entered(page, 'in the world after the automatic retry')
    assert.equal(await page.evaluate(() => window.mira.physics.attempts), 2, 'one failure, one retry')
    assert.deepEqual(errors, [])
    console.log('fails once: ok')
    await page.close()
  }
} finally { await browser.close() }
