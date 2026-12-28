// Check live caption bounds, input, and reduced motion in Chrome.
// MIRA_URL=http://127.0.0.1:5173/ tools/heavy.sh node tests/ui/lobby-labels.mjs
import '../../tools/lib/legacy-env.mjs'
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir, writeFile } from 'node:fs/promises'
import { namesAtRest } from './lib/namesAtRest.mjs'

const url = process.env.MIRA_URL
assert.ok(url, 'MIRA_URL is required')
const out = 'tests/ui/artifacts/lobby-labels'
await mkdir(out, { recursive: true })
const views = [
  ['portrait', 390, 844, true, 'no-preference'],
  ['landscape', 844, 390, true, 'no-preference'],
  ['landscape-small', 667, 375, true, 'reduce'],
  ['desktop', 1280, 720, false, 'no-preference'],
  ['desktop-1280', 1280, 800, false, 'reduce'],
  ['desktop-1700', 1700, 1100, false, 'reduce'],
]
const requestedViews = process.argv.slice(2)
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const [name, width, height, phone, reducedMotion] of views) {
    if (requestedViews.length && !requestedViews.includes(name)) continue
    const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone, reducedMotion })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${url}?tap=0&intro=0&webgl=1&gfx=2&room=lobby-labels-${name}-${Date.now()}`)
    await page.waitForFunction(() => document.documentElement.dataset.boot === 'done' &&
      !window.mira?.shell?.galaxy?.opening && [...document.querySelectorAll('.galaxy-label')].some(chip => getComputedStyle(chip).pointerEvents === 'auto'), null, { timeout: 120000 })
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const measure = () => page.evaluate(() => [...document.querySelectorAll('.galaxy-label')]
      // Shown means at half opacity or more: names now fade in and out over .35 s (the owner,
      // 26 November 2026), and one partway through a cross-fade is not a collision.
      .filter(chip => !chip.hidden && Number(getComputedStyle(chip).opacity) >= 0.5)
      .map(chip => ({ id: chip.dataset.world, box: chip.getBoundingClientRect().toJSON() })))
    const check = (captions, minVisible = 2) => {
      assert.ok(captions.length >= minVisible, `${name}: at least ${minVisible} visible caption(s) (got ${captions.length})`)
      for (const [i, { id, box }] of captions.entries()) {
        assert.ok(box.left >= 0 && box.top >= 0 && box.right <= width && box.bottom <= height, `${name}: ${id} fits the viewport`)
        for (const other of captions.slice(0, i)) {
          const b = other.box
          assert.ok(box.right <= b.left || box.left >= b.right || box.bottom <= b.top || box.top >= b.bottom, `${name}: ${id} overlaps ${other.id}`)
        }
      }
    }
    const dismiss = page.locator('.update-banner .update-dismiss')
    if (await dismiss.isVisible()) await dismiss.click()
    await page.waitForTimeout(900)
    if (name === 'desktop-1280' || name === 'desktop-1700') {
      const trace = await page.evaluate(async () => {
        const { captionBlocked, captionBox, captionClearance } = await import('/src/ui/galaxy/labels.ts')
        const shell = window.mira.shell, galaxy = shell.galaxy
        const chips = [...document.querySelectorAll('.galaxy-label')]
        const archipelago = chips.find(chip => chip.dataset.world === 'archipelago')
        // A reproducible wide caption exercises the dock corner at the initial orbit position.
        shell.galaxyWorlds.find(world => world.id === 'archipelago').nameSeed = 54 // Zephsaquis Minor
        shell.refreshGalaxyLabels(true)
        galaxy.clockHold = true
        const draw = async time => {
          const frame = galaxy.frames
          galaxy.clock = time
          galaxy.refreshCaptions()
          while (galaxy.frames === frame) await new Promise(requestAnimationFrame)
        }
        await new Promise(requestAnimationFrame)
        await new Promise(requestAnimationFrame)
        const rows = []
        for (let t = 0; t <= 1200; t += 30) {
          await draw(t)
          const visible = galaxy.screen.filter(p => p.visible)
          // Moons intentionally yield to planets and require wider clearance + no solar glare
          // (src/ui/galaxy/labels.ts captionLayout), so assert the nearest planet stays shown in free space.
          const planets = visible.filter(p => !window.mira.planets.planetById(p.id)?.body?.parent)
          const nearest = (planets.length ? planets : visible).reduce((a, b) => a.depth < b.depth ? a : b)
          const shown = chips.filter(chip => !chip.hidden && !chip.classList.contains('is-suppressed'))
          const mark = galaxy.markShown ? galaxy.wordmarkScreenBox() : document.querySelector('.shell-logo')?.getBoundingClientRect()
          const blockers = [
            ...(galaxy.options.overviewBlockers?.() ?? [shell.lobbySettings.dock, shell.lobbySettings.version].map(el => el.getBoundingClientRect().toJSON())),
            ...(mark && mark.width > 0 && mark.height > 0 ? [{ left: mark.x, top: mark.y, right: mark.x + mark.width, bottom: mark.y + mark.height }] : []),
          ]
          for (const chip of shown) {
            // A name leaving its place fades out where it stands and is never cut, even when a
            // planet comes over it (Shell.ts oldSafe, 22 December 2026, for the owner's "I hate how
            // they flash in and out"). Setting the clock here throws every planet to a new place
            // in one frame, so such a name can lie over one until its fade ends. That is not a
            // name shown over a planet: as in `measure` above, shown means half opacity or more,
            // and a name the shell has marked as leaving is not shown at any opacity (#1129).
            if (chip.classList.contains('is-reflowing') || Number(getComputedStyle(chip).opacity) < 0.5) continue
            const place = visible.find(p => p.id === chip.dataset.world)
            const rect = chip.querySelector('.galaxy-caption-text').getBoundingClientRect()
            if (captionClearance(rect, place, visible, galaxy.sunScreen) < 0) throw Error(`Foreground crosses ${place.id} at ${t}s`)
          }
          const describe = place => {
            const chip = chips.find(c => c.dataset.world === place.id)
            const scale = Number(chip.style.getPropertyValue('--caption-scale'))
            const size = shell.chipSize.get(chip)
            const text = shell.chipSize.get(chip.firstElementChild)
            const scaled = { width: size.width * scale, height: size.height * scale }
            const top = place.y + place.radius + 5 * scale
            const nominal = captionBox(place, top, scaled, innerWidth, innerHeight)
            const adjusted = captionBox(place, top, scaled, innerWidth, innerHeight, blockers)
            const clear = adjusted && captionClearance({
              left: (adjusted.left + adjusted.right - text.width * scale) / 2,
              right: (adjusted.left + adjusted.right + text.width * scale) / 2,
              top: adjusted.top, bottom: adjusted.top + text.height * scale,
            }, place, visible, galaxy.sunScreen)
            const clearOfCaptions = adjusted && !captionBlocked(adjusted, shown.filter(c => c !== chip).map(c => c.getBoundingClientRect()), 2)
            return {
              id: place.id, name: chip.querySelector('strong').textContent,
              planet: place, nominal, oldDockBlocked: !!nominal && captionBlocked(nominal, blockers), adjusted,
              clearOfForeground: clear > 1, clearOfCaptions,
              shown: shown.includes(chip), actual: shown.includes(chip) ? chip.getBoundingClientRect().toJSON() : null,
              opacity: Number(getComputedStyle(chip).opacity),
            }
          }
          const closest = describe(nearest)
          if (closest.clearOfForeground && closest.clearOfCaptions && !closest.shown) throw Error(`Nearest caption ${nearest.id} missing in free space at ${t}s`)
          rows.push({ orbitSeconds: t, closest, archipelago: describe(visible.find(p => p.id === 'archipelago')) })
        }
        await draw(0)
        // From names at rest: one still fading from the last seek holds its old place and then leaps (#1129).
        const begun = performance.now()
        for (let last = '', since = begun; performance.now() - since < 1000;) {
          if (performance.now() - begun > 15000) throw Error('The names never came to rest')
          const state = chips.map(chip => `${chip.className} ${Number(getComputedStyle(chip).opacity) >= 0.5}`).join()
          if (state !== last) { last = state; since = performance.now() }
          await new Promise(requestAnimationFrame)
        }
        // Reconstruct one-pixel crossings of the actual dock corner from the measured caption.
        const p = galaxy.screen.find(place => place.id === 'archipelago')
        const dock = shell.lobbySettings.dock.getBoundingClientRect().toJSON()
        const scale = Number(archipelago.style.getPropertyValue('--caption-scale'))
        const size = shell.chipSize.get(archipelago)
        const scaled = { width: size.width * scale, height: size.height * scale }
        const crossing = dock.top - 8 - scaled.height
        const atCorner = { ...p, x: dock.left - scaled.width / 2 + 12 }
        const dockCorner = []
        let cornerOldDockBlocked = false
        for (let dy = -30; dy <= 5; dy++) {
          const moved = { ...atCorner, y: crossing + dy - p.radius - 5 * scale }
          const nominal = captionBox(moved, crossing + dy, scaled, innerWidth, innerHeight)
          if (nominal && captionBlocked(nominal, [dock])) cornerOldDockBlocked = true
          galaxy.options.onLayout(galaxy.screen.map(place => place === p ? moved : place))
          const drawn = archipelago.getBoundingClientRect()
          dockCorner.push({ dy, left: drawn.left, top: drawn.top, shown: !archipelago.classList.contains('is-suppressed') })
        }
        await draw(0)
        return { orbit: rows, dockCorner, cornerOldDockBlocked }
      })
      await writeFile(`${out}/${name}-trace.json`, JSON.stringify(trace, null, 2) + '\n')
      assert.ok(trace.orbit[0].archipelago.shown, `${name}: the settled archipelago caption is shown`)
      if (name === 'desktop-1280') assert.ok(trace.cornerOldDockBlocked, 'the dock-corner crossing reproduces the old dock rejection')
      assert.ok(trace.orbit.filter(row => row.closest.shown).length > 1, `${name}: nearest captions are shown through the orbit`)
      for (const [i, row] of trace.dockCorner.entries()) {
        const prior = trace.dockCorner[i - 1]
        assert.ok(row.shown, `${name}: caption stays visible while passing the dock corner`)
        if (prior?.shown) assert.ok(Math.abs(row.left - prior.left) < 4, `${name}: no horizontal jump at the dock corner (${prior.left.toFixed(1)} to ${row.left.toFixed(1)} at step ${i})`)
      }
    }
    // Reduced motion keeps the 0.35 s opacity cross-fades; wait for captions to settle after
    // arrival or after the synthetic orbit trace above before measuring resting bounds.
    await page.waitForFunction(() => [...document.querySelectorAll('.galaxy-label')]
      .filter(chip => !chip.hidden && !chip.classList.contains('is-reflowing') && Number(getComputedStyle(chip).opacity) >= 0.5).length >= 2, null, { timeout: 10000 })
    await page.waitForTimeout(450)
    // With reduced motion the worlds stand still and the names must come to rest.
    if (reducedMotion === 'reduce') await namesAtRest(page)
    // Where the worlds move, names come and go: two were up just now, and how many are at a given
    // moment is chance (#1129). Those that are up stay on the screen and apart.
    const least = reducedMotion === 'reduce' ? 2 : 0
    const resting = await measure()
    check(resting, least)
    await page.waitForTimeout(400)
    const later = await measure()
    check(later, least)
    if (reducedMotion === 'reduce') {
      assert.deepEqual(later.map(chip => chip.id), resting.map(chip => chip.id), `${name}: resting captions stay visible`)
      const pixel = 1 / await page.evaluate(() => devicePixelRatio)
      for (const [i, chip] of later.entries()) {
        for (const edge of ['left', 'right', 'top', 'bottom']) {
          assert.ok(Math.abs(chip.box[edge] - resting[i].box[edge]) <= pixel + 0.0001,
            `${name}: ${chip.id} moved more than one display pixel with reduced motion`)
        }
      }
    }
    await page.screenshot({ path: `${out}/check-${name}.png` })

    // Intercept the shared world activation so both real input routes can run in the same lobby.
    // Hold orbits and wait for any in-flight caption reflow (.is-reflowing sets pointer-events: none
    // for 350 ms while a caption switches sides) to settle before measuring hit coordinates.
    await page.evaluate(() => { window.mira.shell.galaxy.clockHold = true })
    await page.waitForFunction(() => !document.querySelector('.galaxy-label.is-reflowing'), null, { timeout: 5000 })
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const target = await page.evaluate(() => {
      const galaxy = window.mira.shell.galaxy
      galaxy.clockHold = true
      window.captionPicks = []
      galaxy.options.onTap = id => { window.captionPicks.push(id); return true }
      const inside = (p, x, y) => Math.hypot(p.x - x, p.y - y) < p.radius
      for (const p of galaxy.screen) {
        const chip = document.querySelector(`.galaxy-label[data-world="${p.id}"]`)
        if (!p.visible || chip.classList.contains('is-reflowing') || getComputedStyle(chip).pointerEvents !== 'auto') continue
        const box = chip.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2
        if (document.elementFromPoint(x, y)?.closest('.galaxy-label') !== chip ||
            !document.elementFromPoint(p.x, p.y)?.matches('.galaxy-canvas')) continue
        const inFront = [...galaxy.screen.filter(s => s.visible), galaxy.sunScreen].filter(s => s.depth < p.depth)
        if (inFront.some(s => inside(s, x, y) || inside(s, p.x, p.y))) continue
        return { id: p.id, caption: { x, y }, globe: { x: p.x, y: p.y } }
      }
    })
    assert.ok(target, `${name}: a caption and its globe are both reachable`)
    const tap = ({ x, y }) => phone ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
    // A busy page answers a tap when it can. Wait for the answer, then a moment more for one too many.
    const picks = async (count = 0) => {
      await page.waitForFunction(n => window.captionPicks.length >= n, count, { timeout: 5000 }).catch(() => {})
      await page.waitForTimeout(150)
      return page.evaluate(() => window.captionPicks)
    }
    await tap(target.caption)
    assert.deepEqual(await picks(1), [target.id], `${name}: tap activates its caption exactly once`)
    await tap(target.globe)
    assert.deepEqual(await picks(2), [target.id, target.id], `${name}: globe activates the same world`)
    await page.locator(`.galaxy-label[data-world="${target.id}"]`).press('Enter')
    assert.deepEqual(await picks(3), Array(3).fill(target.id), `${name}: keyboard activates the caption`)
    await page.evaluate(() => document.activeElement.blur())

    // Dragging from text still pans the scene and does not select the caption.
    const cdp = phone ? await context.newCDPSession(page) : null
    const start = await page.evaluate(id => {
      const galaxy = window.mira.shell.galaxy
      const chip = document.querySelector(`.galaxy-label[data-world="${id}"]`)
      const box = chip.getBoundingClientRect(), x = box.x + box.width / 2, y = box.y + box.height / 2
      return { x, y, yaw: galaxy.yaw, onCaption: document.elementFromPoint(x, y)?.closest('.galaxy-label') === chip }
    }, target.id)
    assert.ok(start.onCaption, `${name}: the drag starts on a caption`)
    const from = { x: start.x, y: start.y }
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchStart', touchPoints: [from] })
    else { await page.mouse.move(from.x, from.y); await page.mouse.down() }
    for (let step = 1; step <= 5; step++) {
      const at = { x: from.x + step * (from.x > width / 2 ? -12 : 12), y: from.y }
      if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchMove', touchPoints: [at] })
      else await page.mouse.move(at.x, at.y)
      await page.waitForTimeout(80)
      // While the view turns, names fade out and in at new places, so how many are up at one moment
      // is chance (#1129). Those that are up stay on the screen and apart.
      check(await measure(), 0)
    }
    if (cdp) await cdp.send('Input.dispatchTouchEvent', { type: 'touchEnd', touchPoints: [] })
    else await page.mouse.up()
    assert.deepEqual(await picks(), Array(3).fill(target.id), `${name}: dragging selects nothing`)
    // Once the drag is over the names come back.
    await page.waitForFunction(() => [...document.querySelectorAll('.galaxy-label')]
      .filter(chip => !chip.hidden && Number(getComputedStyle(chip).opacity) >= 0.5).length >= 2, null, { timeout: 10000 })
    await page.waitForFunction(yaw => Math.abs(window.mira.shell.galaxy.yaw - yaw) > 0.02, start.yaw, { timeout: 5000 })

    await page.evaluate(() => {
      for (const chip of document.querySelectorAll('.galaxy-label.is-suppressed')) {
        if (chip.tabIndex >= 0 || getComputedStyle(chip).pointerEvents !== 'none') throw Error('A suppressed caption can take focus or a pointer')
      }
    })
    const menuBtn = page.locator('.lobby-menu-button')
    if (await menuBtn.isVisible() && await menuBtn.getAttribute('aria-expanded') === 'false') {
      if (phone) await menuBtn.tap()
      else await menuBtn.click()
      await page.locator('.lobby-gear-dock .lobby-gear').waitFor({ state: 'visible' })
    }
    const settings = page.locator('.lobby-gear-dock .lobby-gear')
    if (phone) await settings.tap()
    else await settings.click()
    await page.locator('#lobby-settings').waitFor({ state: 'visible' })
    assert.deepEqual(await picks(), Array(3).fill(target.id), `${name}: the Settings dock takes its own tap`)

    assert.deepEqual(errors, [])
    console.log(`${name}: caption bounds, caption/globe/keyboard activation, and drag PASS`)
    await context.close()
  }
} finally { await browser.close() }
