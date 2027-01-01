/**
 * The galaxy lobby draws reachable worlds and captions, swings when dragged, rests behind a
 * sheet and takes players straight into their selected world. Exercise desktop, phone and
 * graphics recovery, direct entry, the held-still lobby, and skipping a returning player's descent.
 *
 *   tools/heavy.sh node tests/ui/galaxy.mjs
 *
 * Needs a dev server; MIRA_URL picks it (default http://127.0.0.1:5187/).
 */
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import assert from 'node:assert/strict'
import { mkdir } from 'node:fs/promises'
import { waitForState } from './stateWait.mjs'
import { holdGalaxyAt } from './lib/galaxyClock.mjs'
import { verifyLobbyRecovery } from './lib/galaxyRecovery.mjs'
const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5187/'
const out = 'tests/ui/artifacts/galaxy'
await mkdir(out, { recursive: true })
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const errors = []
const ready = page => page.waitForFunction(() => Boolean(window.mira?.shell) && document.querySelector('.lobby-panels')?.dataset.busy === 'false' && document.documentElement.dataset.boot === 'done', null, { timeout: 120000 })
// Entry includes the room, terrain and covered graphics work, even when the flight is skipped.
const enteredWorld = (page, id) => waitForState(page, `entry into ${id}`, destination =>
  window.mira.shell.playing && !window.mira.shell.transitioning && window.mira.planets.currentPlanet().id === destination,
id, 120)

// Sample a target the player can hit. Freeze orbital motion once it is found so
// the sampled point and the physical input refer to the same world.
async function reachableWorld(page, kind, preferred, excluded) {
  const target = await page.waitForFunction(({ kind, preferred, excluded }) => {
    const { shell, planets } = window.mira
    const galaxy = shell.galaxy, canvas = document.querySelector('.galaxy-canvas')
    if (!canvas || galaxy.opening) return
    if (kind === 'disc' && (!galaxy.controllable || galaxy.returningHome || galaxy.framingName || galaxy.worldsShown !== 1)) return
    const host = canvas.getBoundingClientRect()
    const worlds = galaxy.screen.filter(place => place.visible && place.id !== planets.currentPlanet().id && place.id !== excluded)
    worlds.sort((a, b) => Number(b.id === preferred) - Number(a.id === preferred) || b.radius - a.radius)
    for (const place of worlds) {
      if (kind === 'disc') {
        if (place.radius <= 6) continue
        // A caption can cover the centre. Sample inside the visible disc and use the same
        // foreground and touch-twin rules that resolve the subsequent physical release.
        for (const [dx, dy] of [[0, 0], [-.5, 0], [.5, 0], [0, -.5], [0, .5]]) {
          const x = Math.round(host.left + place.x + dx * place.radius)
          const y = Math.round(host.top + place.y + dy * place.radius)
          if (document.elementFromPoint(x, y) !== canvas) continue
          const pointer = { clientX: x, clientY: y, pointerType: navigator.maxTouchPoints ? 'touch' : 'mouse' }
          const twin = galaxy.twinTarget(pointer, 22)
          if (twin && (twin.action !== 'public' || twin.id !== place.id)) continue
          if (galaxy.pointerTarget(pointer, 0) === place.id) return { id: place.id, x, y }
        }
        continue
      }
      const chip = document.querySelector(`.galaxy-label[data-world="${place.id}"]`)
      if (!chip || chip.hidden || chip.classList.contains('is-suppressed')) continue
      const name = chip.querySelector('strong').getBoundingClientRect()
      const x = name.left + name.width / 2, y = name.top + name.height / 2
      if (document.elementFromPoint(x, y)?.closest('.galaxy-label') !== chip) continue
      const nearer = [...galaxy.screen.filter(other => other.visible), galaxy.sunScreen]
        .some(other => other.depth < place.depth && Math.hypot(x - host.left - other.x, y - host.top - other.y) < other.radius)
      if (nearer) continue
      galaxy.clockHold = true
      return { id: place.id, x, y }
    }
  }, { kind, preferred, excluded }, { timeout: 30000 })
  return target.jsonValue()
}


const views = [
  { name: 'desktop', viewport: { width: 1280, height: 800 } },
  // The phone reads its names at one heading. Left alone the view drifts (Galaxy.ts, 0.018 radians a
  // second), so the check used to look wherever the lobby had turned to when loading ended.
  { name: 'phone', viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true, heading: { yaw: 4.1343, pitch: 0.349 } },
]
/** How long a settled view has to show every name: a name waits while its neighbours move and fade. */
const NAME_WAIT_MS = 5000

/** Hold the lobby's view at one heading, through its own drift, until releaseHeading. */
async function holdHeading(page, { yaw, pitch }) {
  const frame = await page.evaluate(({ yaw, pitch }) => {
    const { galaxy } = window.mira.shell
    const hold = () => {
      for (const [axis, to] of [[galaxy.swingYaw, yaw], [galaxy.swingPitch, pitch]]) Object.assign(axis, { aim: to, view: to, aimSpeed: 0, viewSpeed: 0 })
    }
    hold()
    window.__heading = setInterval(hold, 8)
    galaxy.refreshCaptions()
    return galaxy.frames
  }, { yaw, pitch })
  // Two frames on, the names are being placed for this heading and not for the one before it.
  await page.waitForFunction(frame => window.mira.shell.galaxy.frames > frame + 1, frame)
}
const releaseHeading = page => page.evaluate(() => clearInterval(window.__heading))

const planetEntry = page => page.locator('.planet-card.is-pinned.is-shown .pc-enter')

async function tabThroughWorlds(page, required, visit) {
  const worldControls = '.galaxy-label[data-world], .galaxy-world-key[data-world]'
  const visited = new Set()
  for (let i = 0; i < 60 && visited.size < required.length; i++) {
    await page.keyboard.press('Tab')
    const id = await page.evaluate(selector => {
      const focus = document.activeElement
      return focus.matches(selector) ? focus.dataset.world : null
    }, worldControls)
    if (!id || !required.includes(id) || visited.has(id)) continue
    const name = await page.locator(`.galaxy-label[data-world="${id}"] strong`).textContent()
    const focused = page.locator(':focus').and(page.locator(worldControls))
    assert.equal(await focused.and(page.getByRole('button', { name: name.trim() })).count(), 1,
      `${id}: the button reached by real Tab announces its world name`)
    await visit(id)
    visited.add(id)
  }
  assert.deepEqual([...visited].sort(), [...required].sort(), 'real Tab reaches every requested world')
}

async function verifyWorldInput(view) {
  const context = await browser.newContext({ ...view, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const open = async path => {
      const url = new URL(base)
      url.searchParams.set('room', `galaxy-access-${view.name}-${path}-${Date.now()}`)
      url.searchParams.set('gfx', '3')
      await page.goto(url.href)
      await ready(page)
      await holdGalaxyAt(page)
      await page.evaluate(() => document.fonts.ready.then(() => true))
      await waitForState(page, 'the settled Galaxy with maps and world controls', () => {
        const { galaxy } = window.mira.shell
        const expected = window.mira.planets.lobbyOrbitPlanets().length
        return galaxy.live && !galaxy.opening && galaxy.painted >= expected &&
          document.querySelector('.galaxy-label:not([hidden]):not(.is-suppressed)')
      }, undefined, 120)
      const omitted = await page.locator('.galaxy-label.is-suppressed[data-world]').evaluateAll(chips => chips.map(chip => ({
        id: chip.dataset.world, disabled: chip.disabled, tabIndex: chip.tabIndex, pointerEvents: getComputedStyle(chip).pointerEvents,
      })))
      for (const { id, ...target } of omitted) {
        assert.deepEqual(target, { disabled: true, tabIndex: -1, pointerEvents: 'none' },
          `${view.name}: the omitted ${id} caption cannot be activated`)
        const fallback = page.locator(`button.galaxy-world-key[data-world="${id}"]`)
        assert.equal(await fallback.count(), 1, `${view.name}: ${id} has a separate keyboard button`)
        assert.equal(await fallback.evaluate(button => getComputedStyle(button).pointerEvents), 'none',
          `${view.name}: the ${id} keyboard target leaves canvas picking intact`)
      }
      return omitted.map(({ id }) => id)
    }
    const pointForDisc = async (id, firstTap) => {
      const sample = await page.waitForFunction(({ id, firstTap }) => {
        const { galaxy, biomeBanner } = window.mira.shell
        const input = window.__worldInput
        input.trace = null
        // Closing the card redraws immediately, then observers can wake the captions. Opening it
        // reframes the sky. Sample in the same turn that sees a fresh idle decision after the last draw.
        const previous = input.previous
        input.previous = { frames: galaxy.frames, idle: galaxy.idle }
        if (!previous || previous.frames !== galaxy.frames || galaxy.idle <= previous.idle ||
            !galaxy.live || !galaxy.controllable || galaxy.held || galaxy.opening) return
        if (firstTap ? galaxy.selectedWorld || biomeBanner.open : !biomeBanner.open) return
        input.previous = undefined
        // A settled but covered world can still use the keyboard. Never poll for it to move.
        const canvas = document.querySelector('.galaxy-canvas'), host = canvas?.getBoundingClientRect()
        if (!canvas || !host || galaxy.opening) return { point: null }
        const disc = galaxy.screen.find(place => place.id === id && place.visible)
        if (!disc) return { point: null }
        const offsets = [[0, 0], ...[0.35, 0.65, 0.85, 0.94].flatMap(radius =>
          Array.from({ length: 24 }, (_, i) => [radius * Math.cos(i * Math.PI / 12), radius * Math.sin(i * Math.PI / 12)]))]
        for (const [dx, dy] of offsets) {
          // Check the same pixel we will hand to the touchscreen.
          const point = {
            x: Math.round(host.left + disc.x + dx * disc.radius),
            y: Math.round(host.top + disc.y + dy * disc.radius),
          }
          const x = point.x - host.left, y = point.y - host.top
          if (Math.hypot(x - disc.x, y - disc.y) >= disc.radius) continue
          const covered = [...galaxy.screen.filter(other => other.visible), galaxy.sunScreen]
            .some(other => other.depth < disc.depth && Math.hypot(x - other.x, y - other.y) < other.radius)
          if (covered || document.elementFromPoint(point.x, point.y) !== canvas) continue
          input.trace = { frames: galaxy.frames, events: [], release: null }
          return { point }
        }
        return { point: null }
      }, { id, firstTap }, { timeout: 5000 }).catch(cause => {
        throw new Error(`${view.name} ${id} waiting for the settled ${firstTap ? 'first' : 'second'} tap point`, { cause })
      })
      try { return (await sample.jsonValue()).point } finally { await sample.dispose() }
    }
    const tapDisc = async id => {
      const first = await pointForDisc(id, true)
      if (!first) return false
      const activate = ({ x, y }) => view.hasTouch ? page.touchscreen.tap(x, y) : page.mouse.click(x, y)
      const opensItsCard = async (point, which) => {
        try {
          await activate(point)
          await planetEntry(page).waitFor({ state: 'visible', timeout: 5000 })
          assert.equal(await page.evaluate(() => window.mira.shell.biomeBanner?.destinationId ?? window.mira.shell.galaxy.selectedWorld), id)
          assert.equal(await page.evaluate(() => window.mira.shell.transitioning), false)
        } catch (cause) {
          const state = await page.evaluate(() => {
            const { galaxy, biomeBanner, transitioning } = window.mira.shell
            return {
              ...window.__worldInput.trace, currentFrame: galaxy.frames, transitioning,
              banner: {
                open: biomeBanner.open, shown: biomeBanner.element.classList.contains('is-shown'),
                destination: biomeBanner.destinationId ?? null, selected: galaxy.selectedWorld ?? null,
              },
            }
          }).catch(error => ({ diagnosticsError: error.message }))
          throw new Error(`${view.name} ${id} ${which} tap ${JSON.stringify({ point, ...state })}`, { cause })
        }
      }
      await opensItsCard(first, 'first')
      // Opening the card reframes the sky even with the orbit clock held.
      const second = await pointForDisc(id, false)
      assert.ok(second, `${view.name}: ${id} still has a reachable disc with its card open`)
      await opensItsCard(second, 'second')
      return true
    }
    await open('pointer')
    const worlds = await page.evaluate(() => {
      const { shell, planets } = window.mira
      const input = window.__worldInput = { taps: [], original: shell.tapWorld }
      const { galaxy } = shell
      for (const type of ['pointerdown', 'pointerup', 'pointercancel']) {
        window.addEventListener(type, event => {
          if (!input.trace) return
          const target = event.target
          input.trace.events.push({
            type, pointer: event.pointerId, device: event.pointerType, x: event.clientX, y: event.clientY, frame: galaxy.frames,
            target: target.tagName, id: target.id, classes: target.getAttribute?.('class'),
            world: target.closest?.('[data-world]')?.dataset.world,
            ...(type === 'pointerdown' && { downPick: galaxy.pointerTarget(event, 0) ?? null }),
          })
        }, { capture: true, passive: true })
      }
      // Record what Galaxy.up actually dispatched. A later hit test would see the new camera pose.
      for (const key of ['onTap', 'onEmptyTap', 'onTwinAction']) {
        const dispatch = galaxy.options[key]
        if (!dispatch) continue
        galaxy.options[key] = function (...args) {
          if (input.trace) input.trace.release = { key, world: args[0] ?? null, frame: galaxy.frames }
          return dispatch.apply(this, args)
        }
      }
      // Keep the real input and picking code. Only suppress the descent after it dispatches.
      shell.tapWorld = id => { window.__worldInput.taps.push(id); return true }
      return planets.lobbyOrbitPlanets().map(planet => planet.id)
    })
    assert.ok(worlds.length, 'the access check has playable recipe worlds')
    for (const id of worlds) {
      const stops = await page.locator(`.galaxy-label[data-world="${id}"], .galaxy-world-key[data-world="${id}"]`)
        .evaluateAll(buttons => buttons.filter(button => button.tabIndex === 0 && !button.disabled &&
          !button.closest('[hidden], [inert]')).length)
      assert.equal(stops, 1, `${view.name}: ${id} has exactly one Tab stop`)
      // An offscreen or covered disc has no pointer target. Its keyboard route is checked below.
      if (!await tapDisc(id)) continue
      assert.deepEqual(await page.evaluate(() => window.__worldInput.taps), [])
      await planetEntry(page).click()
      assert.deepEqual(await page.evaluate(() => window.__worldInput.taps.splice(0)), [id],
        `${view.name}: the real disc pointer dispatches ${id} exactly once`)
    }
    const keyboardState = id => page.evaluate(id => {
      const describe = control => control && ({
        tag: control.tagName, className: control.className, world: control.dataset.world ?? null,
        disabled: control.matches(':disabled'), tabIndex: control.tabIndex,
        hidden: !!control.closest('[hidden], [inert]') || getComputedStyle(control).visibility !== 'visible',
        hasBox: control.getClientRects().length > 0,
      })
      const controls = [...document.querySelectorAll('.galaxy-label[data-world], .galaxy-world-key[data-world]')]
        .filter(control => control.dataset.world === id)
      const active = document.activeElement
      return {
        active: describe(active), activeWorldControl: controls.includes(active),
        controls: controls.map(describe), selected: window.mira.shell.biomeBanner?.destinationId ?? window.mira.shell.galaxy.selectedWorld ?? null,
      }
    }, id)
    const assertWorldFocus = async (id, key, phase) => {
      const state = await keyboardState(id)
      const context = `${view.name}: ${id} ${key} ${phase} ${JSON.stringify(state)}`
      assert.ok(state.activeWorldControl && state.active.tabIndex === 0 &&
        !state.active.disabled && !state.active.hidden && state.active.hasBox, context)
      assert.equal(state.controls.filter(control => control.tabIndex === 0 &&
        !control.disabled && !control.hidden && control.hasBox).length, 1, context)
    }
    const openWithKey = async (id, key, phase) => {
      await assertWorldFocus(id, key, phase)
      await page.keyboard.press(key)
      try {
        await planetEntry(page).waitFor({ state: 'visible', timeout: 5000 })
      } catch (error) {
        throw new Error(`${view.name}: ${id} ${key} ${phase} ${JSON.stringify(await keyboardState(id))}`, { cause: error })
      }
    }
    await tabThroughWorlds(page, worlds, async id => {
      for (const key of ['Enter', 'Space']) {
        await openWithKey(id, key, 'before opening')
        assert.equal(await page.evaluate(() => window.mira.shell.biomeBanner?.destinationId ?? window.mira.shell.galaxy.selectedWorld), id)
        assert.deepEqual(await page.evaluate(() => window.__worldInput.taps), [])
        await page.keyboard.press('Escape')
        await planetEntry(page).waitFor({ state: 'hidden' })
        await openWithKey(id, key, 'after Escape')
        assert.equal(await planetEntry(page).evaluate(button => button === document.activeElement), true,
          `${view.name}: ${id} ${key} focuses Enter World`)
        await page.keyboard.press('Enter')
        assert.deepEqual(await page.evaluate(() => window.__worldInput.taps.splice(0)), [id],
          `${view.name}: ${key} dispatches ${id} exactly once from its real Tab stop`)
        await assertWorldFocus(id, key, 'after stubbed entry')
      }
    })
    await page.evaluate(() => { window.mira.shell.tapWorld = window.__worldInput.original })
    assert.ok(await tapDisc('moon'), 'the held alignment offers a Moon disc for the real entry')
    await planetEntry(page).click()
    await enteredWorld(page, 'moon')

    const omitted = await open('keyboard')
    const keyboardTarget = omitted.includes('moon') ? 'moon' : omitted[0] ?? 'moon'
    await tabThroughWorlds(page, [keyboardTarget], async id => {
      if (omitted.includes(id)) assert.equal(await page.locator(`.galaxy-world-key[data-world="${id}"]:focus`).count(), 1,
        `${view.name}: the real ${id} Tab stop is its separate world button`)
      await assertWorldFocus(id, 'Enter', 'before real entry')
      await page.keyboard.press('Enter')
      await planetEntry(page).waitFor({ state: 'visible' })
      assert.equal(await planetEntry(page).evaluate(button => button === document.activeElement), true,
        `${view.name}: ${id} focuses Enter World before real entry`)
      await page.keyboard.press('Enter')
      await enteredWorld(page, id)
    })
  } finally {
    await context.close()
  }
}

async function verifyPublicBiomeEntry() {
  const context = await browser.newContext({ ...views[0], reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const rows = [1, 2, 3].map(slot => ({
      room: slot === 1 ? 'public-alpine' : `public-alpine#${slot}`,
      recipeId: 'alpine', slot, players: slot === 3 ? 12 : 2, active: slot === 3 ? 12 : 2,
      held: 0, capacity: 12, availableSeats: slot === 3 ? 0 : 10, joinable: slot !== 3,
    }))
    await page.route('**/public-rooms?*', async route => {
      const query = new URL(route.request().url()).searchParams
      await route.fulfill({ json: {
        version: 1, generatedAt: Date.now(), ttlMs: 30_000, total: query.get('recipe') === 'alpine' ? rows.length : 0,
        rows: query.get('recipe') === 'alpine' ? rows : [], next: null, nextCursor: null,
      } })
    })
    const biome = page.locator('.biome-banner')
    const lower = '.lobby-gear-dock, .lobby-version-dock, .galaxy-links, .galaxy-totals-footer'
    const activate = point => page.mouse.click(point.x, point.y)
    await page.goto(base)
    await ready(page)
    await holdGalaxyAt(page)
    await tabThroughWorlds(page, ['alpine'], async () => { await page.keyboard.press('Enter') })
    await biome.waitFor({ state: 'visible' })
    assert.ok(await page.locator(lower).evaluateAll(controls => controls.every(control => control.inert)))
    const distinct = await reachableWorld(page, 'disc', 'volcanic', 'alpine')
    await activate(distinct)
    assert.equal(await page.evaluate(() => window.mira.shell.selectedBiome?.recipe), distinct.id,
      'one real outside tap selects another world while the details stay open')
    const emptySky = () => page.evaluate(() => {
      const { galaxy } = window.mira.shell
      const canvas = galaxy.canvas
      for (let y = 30; y < innerHeight - 30; y += 35) for (let x = 30; x < innerWidth - 30; x += 35) {
        const pointer = { clientX: x, clientY: y, pointerType: 'mouse', pointerId: -1 }
        if (document.elementFromPoint(x, y) === canvas && !galaxy.pointerTarget(pointer, 22) && !galaxy.twinTarget(pointer, 22))
          return { x, y }
      }
      return null
    })
    const sky = await emptySky()
    assert.ok(sky, 'real empty sky remains reachable')
    await page.mouse.move(sky.x, sky.y)
    await page.mouse.down()
    await page.mouse.move(sky.x + 14, sky.y + 8, { steps: 5 })
    await page.mouse.up()
    assert.equal(await biome.isVisible(), true, 'a swipe outside the card leaves the card open')
    const afterSwipe = await emptySky()
    assert.ok(afterSwipe, 'empty sky remains reachable after the swipe')
    await activate(afterSwipe)
    await biome.waitFor({ state: 'hidden' })
    assert.ok(await page.locator(lower).evaluateAll(controls => controls.every(control => !control.inert)))

    for (const target of rows.slice(0, 2)) {
      await page.goto(base)
      await ready(page)
      await holdGalaxyAt(page)
      await page.waitForFunction(() => !window.mira.shell.deferEntry)
      if (target.slot === 1) {
        const title = await page.evaluate(() => {
          const invite = window.mira.shell.invite
          const room = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
          const url = new URL(location.href)
          url.searchParams.set('room', room)
          url.searchParams.set('world', 'alpine.390~world.nameSeed=621')
          const roomLine = invite.element.querySelector('.join-room')
          const qr = () => invite.element.querySelector('.invite-qr svg')
          invite.update(url.href, room, 1, 'Atlas')
          const originalQr = qr()
          const first = roomLine.textContent
          invite.update(url.href, room, 1, 'Atlas <Rim>')
          return { first, updated: roomLine.textContent, children: roomLine.children.length, qrKept: !!originalQr && originalQr === qr() }
        })
        assert.deepEqual(title, { first: 'Atlas', updated: 'Atlas <Rim>', children: 0, qrKept: true })
      }
      const labels = await page.evaluate(rows => {
        const { shell } = window.mira
        window.biomeEntry = { entered: [], proposed: [] }
        shell.play = () => { window.biomeEntry.entered.push(shell.room) }
        shell.onNewWorldForMe = async (recipe, proposal) => {
          window.biomeEntry.proposed.push({ recipe, proposal })
          return false
        }
        return rows.map(row => shell.publicPlanetName(row))
      }, rows)
      await tabThroughWorlds(page, ['alpine'], async () => { await page.keyboard.press('Enter') })
      await page.getByRole('button', { name: /New World for Me/i }).click()
      const choices = await page.evaluate(() => ({
        creation: window.biomeEntry.proposed[0],
        entered: window.biomeEntry.entered,
        preview: window.mira.shell.galaxyWorlds.find(world => world.id === 'alpine').seed,
        orbitIds: window.mira.shell.galaxyWorlds.map(world => world.id),
      }))
      assert.deepEqual(choices.entered, [], 'opening a biome does not enter a public room')
      assert.equal(choices.creation.recipe, 'alpine')
      assert.notEqual(choices.creation.proposal.seed, choices.preview)
      assert.equal(choices.orbitIds.some(id => id.startsWith('public-')), false, 'directory rows do not add orbiting globes')
      assert.equal(await page.getByRole('button', { name: new RegExp(labels[2]) }).isDisabled(), true)
      await page.getByRole('button', { name: new RegExp(labels[target.slot - 1]) }).click()
      assert.deepEqual(await page.evaluate(() => window.biomeEntry.entered), [`public-alpine#${target.slot}`])
    }
  } finally { await context.close() }
}

async function verifyCreatedWorldFlightRouting() {
  for (const reducedMotion of ['no-preference', 'reduce']) {
    const context = await browser.newContext({ ...views[0], reducedMotion })
    try {
      const page = await context.newPage()
      await page.goto(base)
      await ready(page)
      await holdGalaxyAt(page)
      await page.waitForFunction(() => !window.mira.shell.deferEntry)
      await page.evaluate(() => {
        const { shell, params } = window.mira
        const result = window.createdFlight = { claims: 0 }
        const room = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
        shell.onNewWorldForMe = async (recipe, proposal, stillSelected, enter) => {
          result.claims++
          assertSelected(recipe, stillSelected)
          result.proposal = { seed: proposal.seed, nameSeed: proposal.nameSeed }
          return enter({ room, ...result.proposal })
        }
        function assertSelected(recipe, stillSelected) {
          if (recipe !== 'alpine' || !stillSelected()) throw new Error('Expected the current Alpine proposal')
        }
        // Sample Shell's real dispatch and exact room/seed publication while leaving motion
        // and network admission to the real browser playtest.
        shell.descent = async (id, join, seed) => { result.flight = { id, seed }; join() }
        shell.enterWithoutFlight = async join => { result.covered = true; join() }
        shell.onPlay = () => {
          result.room = shell.room
          result.seeds = { seed: params.get('world.seed').value, nameSeed: params.get('world.nameSeed').value }
        }
      })
      await tabThroughWorlds(page, ['alpine'], async () => { await page.keyboard.press('Enter') })
      await page.getByRole('button', { name: /New World for Me/i }).click()
      const state = await page.evaluate(() => window.createdFlight)
      assert.equal(state.claims, 1)
      assert.match(state.room, /^public-alpine#1025~/)
      assert.deepEqual(state.seeds, state.proposal)
      if (reducedMotion === 'reduce') {
        assert.equal(state.covered, true)
        assert.equal(state.flight, undefined)
      } else {
        assert.deepEqual(state.flight, { id: 'alpine', seed: state.seeds.seed })
        assert.equal(state.covered, undefined)
      }
    } finally { await context.close() }
  }
}

async function verifyLandscapeBiomeRail() {
  for (const viewport of [{ width: 625, height: 289 }, { width: 932, height: 430 }]) {
    const context = await browser.newContext({ viewport, hasTouch: true, isMobile: true, reducedMotion: 'reduce' })
    try {
      const page = await context.newPage()
      await page.route('**/presence', route => route.fulfill({ json: {
        version: 1, generatedAt: Date.now(), ttlMs: 90_000, byRecipe: [], population: { online: 3, today: 4 },
      } }))
      await page.goto(base)
      await ready(page)
      const panel = page.locator('.biome-banner')
      const dock = page.locator('.galaxy-ui > .lobby-gear-dock')
      const notice = page.locator('.galaxy-ui > .update-banner')
      const totals = page.locator('.galaxy-totals-footer')
      await dock.waitFor({ state: 'visible' })
      await page.evaluate(async () => {
        const { shell } = window.mira
        shell.lobbyTotals.setPopulation({ online: 1, today: 2 })
        shell.galaxy.activate('alpine')
        await shell.updateNotice.show('')
        shell.lobbyTotals.setPopulation({ online: 3, today: 4 })
      })
      await panel.waitFor({ state: 'visible' })
      for (const control of [dock, totals, notice]) await control.waitFor({ state: 'hidden' })
      const state = await page.evaluate(() => {
        const { shell } = window.mira
        const box = shell.biomeBanner.element.getBoundingClientRect()
        return { noticePending: !shell.updateNotice.banner.hidden, inset: shell.updateBand(),
          top: box.top, bottom: innerHeight - box.bottom }
      })
      assert.equal(state.noticePending, true, 'a notice arriving during selection stays pending')
      assert.equal(state.inset, 0, 'the hidden notice is outside the sky framing')
      assert.ok(state.top <= 12 && state.bottom <= 12, 'the card uses the safe rail height')
      if (viewport.width === 625) {
        // Capture the first matching portrait draw before the orbit fit can settle.
        await page.emulateMedia({ reducedMotion: 'no-preference' })
        await page.evaluate(() => {
          const { shell } = window.mira
          const { galaxy } = shell
          const canvas = document.querySelector('.galaxy-canvas')
          const card = shell.biomeBanner.element
          const onLayout = galaxy.options.onLayout
          galaxy.options.onLayout = (places, chosen) => {
            onLayout?.(places, chosen)
            const rect = canvas.getBoundingClientRect()
            if (rect.width >= rect.height || galaxy.hostWidth !== canvas.clientWidth || galaxy.hostHeight !== canvas.clientHeight) return
            galaxy.options.onLayout = onLayout
            const visible = places.filter(place => place.visible && place.radius > 0)
            window.firstCardRotation = {
              count: visible.length,
              blocked: visible.filter(place => card.contains(document.elementFromPoint(rect.left + place.x, rect.top + place.y)))
                .map(place => place.id),
            }
          }
        })
      }
      await page.setViewportSize({ width: viewport.height, height: viewport.width })
      if (viewport.width === 625) {
        const first = await (await page.waitForFunction(() => window.firstCardRotation)).jsonValue()
        assert.ok(first.count > 0, 'the first portrait frame renders globe targets')
        assert.deepEqual(first.blocked, [], 'the rotated card owns no globe center hits on the first portrait frame')
        await page.emulateMedia({ reducedMotion: 'reduce' })
      }
      await notice.waitFor({ state: 'visible' })
      // The open world card owns the foreground in both orientations: once the turn settles the
      // totals stay hidden and inert under it, with their counts kept current. (They are never
      // interactive: pointer-events none in shell.css.)
      assert.equal(await page.evaluate(() => window.mira.shell.biomeBanner.open), true, 'the world card stays open across the turn')
      await totals.waitFor({ state: 'hidden' })
      assert.deepEqual(await totals.evaluate(el => ({ visibility: getComputedStyle(el).visibility, inert: el.inert })),
        { visibility: 'hidden', inert: true }, 'the totals are hidden and inert under the open card after the turn')
      assert.match(await totals.textContent(), /3 players online/)
      assert.match(await totals.textContent(), /4 players today/)
      if (viewport.width === 625) {
        const close = panel.getByRole('button', { name: 'Close biome details', exact: true })
        await close.evaluate(button => {
          const { shell, planets } = window.mira
          const { galaxy } = shell
          let before
          button.addEventListener('click', () => { before = galaxy.frames }, { once: true, capture: true })
          button.closest('.biome-banner').addEventListener('click', () => {
            const canvas = galaxy.canvas
            const bounds = canvas.getBoundingClientRect()
            const candidates = planets.lobbyOrbitPlanets().filter(planet => !planet.body?.parent)
            const target = galaxy.screen.filter(place => place.visible && candidates.some(planet => planet.id === place.id))
              .map(place => ({ id: place.id, x: place.x + bounds.left, y: place.y + bounds.top }))
              .find(({ id, x, y }) => document.elementFromPoint(x, y) === canvas &&
                galaxy.pointerTarget({ clientX: x, clientY: y, pointerId: -1 }, 16) === id)
            window.portraitClose = { before, frames: galaxy.frames, open: shell.biomeBanner.open,
              fit: galaxy.framing[1], compression: galaxy.orbitCompression, target }
          }, { once: true })
        })
        await close.tap()
        const closed = await page.evaluate(() => window.portraitClose)
        assert.ok(closed && !closed.open && closed.frames > closed.before, 'portrait Close publishes the new draw during the click')
        assert.equal(closed.fit, 0.5, 'portrait Close restores the overview framing before the next tap')
        assert.equal(closed.compression, 1, 'portrait Close removes the card compression before the next tap')
        assert.ok(closed.target, 'the committed overview has a reachable planet')
        await page.touchscreen.tap(closed.target.x, closed.target.y)
        await panel.waitFor({ state: 'visible' })
        assert.equal(await page.evaluate(() => window.mira.shell.selectedBiome?.recipe), closed.target.id)

        // Check before the next rAF, so a deferred banner measurement cannot hide a stale draw.
        const commits = await page.evaluate(async () => {
          const { shell } = window.mira
          const { galaxy, biomeBanner } = shell
          const labels = document.querySelector('.galaxy-labels')
          biomeBanner.close(false)
          const states = []
          for (const recipe of ['volcanic', 'alpine']) {
            const before = galaxy.frames
            const previousTop = galaxy.options.bannerTop()
            galaxy.activate(recipe)
            await Promise.resolve()
            const top = biomeBanner.element.getBoundingClientRect().top - labels.getBoundingClientRect().top
            const canvas = galaxy.canvas
            const bounds = canvas.getBoundingClientRect()
            const pickable = galaxy.screen.some(place => {
              const x = bounds.left + place.x, y = bounds.top + place.y
              return place.visible && document.elementFromPoint(x, y) === canvas &&
                galaxy.pointerTarget({ clientX: x, clientY: y, pointerId: -1 }, 16) === place.id
            })
            states.push({ recipe, selected: shell.selectedBiome?.recipe, top, previousTop,
              measuredTop: galaxy.options.bannerTop(), drew: galaxy.frames > before,
              sunBottom: galaxy.sunScreen.y + galaxy.sunScreen.radius, pickable })
          }
          return states
        })
        for (const state of commits) {
          assert.equal(state.selected, state.recipe)
          assert.equal(state.measuredTop, state.top, 'the visible card is measured before the next frame')
          if (state.top !== state.previousTop) assert.ok(state.drew, 'a changed banner top publishes a new draw before paint')
          assert.ok(state.sunBottom < state.top, 'the committed Sun fits above the visible card')
          assert.ok(state.pickable, 'the committed draw has a reachable globe at its projected centre')
        }
      }
      await page.setViewportSize(viewport)
      await notice.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await panel.waitFor({ state: 'hidden' })
      await notice.waitFor({ state: 'visible' })
      await dock.waitFor({ state: 'visible' })
      // Closed in the ordinary lobby, the totals show again with the fixture's counts.
      await totals.waitFor({ state: 'visible' })
      assert.match(await totals.textContent(), /3 players online/)
      assert.match(await totals.textContent(), /4 players today/)
      // A Welcome sheet hides them as well, and they come back when it closes.
      await page.evaluate(() => window.mira.shell.showLobbyAbout())
      await totals.waitFor({ state: 'hidden' })
      await page.keyboard.press('Escape')
      await totals.waitFor({ state: 'visible' })
    } finally {
      await context.close()
    }
  }
}

async function verifyLobbySpotlight(view) {
  const context = await browser.newContext({ ...view, reducedMotion: 'reduce' })
  try {
    const page = await context.newPage()
    const bookmark = {
      id: '8c378f18-14eb-4567-997d-35f1590884c4', savedAt: 1, recipeId: 'alpine', seed: 42,
      world: { mira: 'world', version: 1, values: { 'world.seed': 42, 'world.nameSeed': 77, 'terrain.look': 2 } },
    }
    await page.addInitScript(entry => localStorage.setItem('mira.savedWorlds.v1', JSON.stringify({ version: 1, entries: [entry] })), bookmark)
    let rechecks = 0
    const requestBodies = []
    await page.route('**/public-rooms', route => {
      if (route.request().method() !== 'POST') return route.continue()
      const body = route.request().postDataJSON()
      requestBodies.push(body)
      const { query } = body
      if (query === 'frame rate cap') return route.fulfill({ status: 503 })
      const room = { room: 'public-alpine#2', recipeId: 'alpine', slot: 2, joinable: true }
      const hits = query === 'north' ? [
        { kind: 'world', label: 'North Table', world: 'North Table', room },
        { kind: 'player', label: 'Northstar', world: 'North Table', room },
      ] : []
      if (query === 'northstar') {
        // The first recheck finds the same name elsewhere. Only the second confirms this room.
        const destination = ++rechecks === 1 ? { ...room, room: 'public-alpine#3', slot: 3 } : room
        hits.push({ kind: 'player', label: 'Northstar', world: 'North Table', room: destination })
      }
      return route.fulfill({ json: { hits } })
    })
    await page.goto(base)
    await ready(page)
    const trigger = page.getByRole('button', { name: 'Find', exact: true })
    const dialog = page.getByRole('dialog', { name: 'Find', exact: true })
    const input = dialog.getByRole('combobox', { name: 'Find', exact: true })
    const open = () => view.hasTouch ? trigger.tap() : trigger.click()
    await open()
    await input.evaluate(el => { if (document.activeElement !== el) throw new Error('Search did not receive focus') })
    assert.equal(await input.getAttribute('maxlength'), '64')
    // Quick settings keep Master + Music volume only; Frame rate cap is omitted until searched (#1706).
    const cap = dialog.getByRole('combobox', { name: 'Frame rate cap', exact: true })
    assert.equal(await cap.count(), 0, 'Frame rate cap is omitted from empty-query Quick settings')
    await dialog.locator('[data-id="audio.master"] input[type=range]').waitFor()
    const quickRows = await dialog.locator('.wi-row').evaluateAll(rows => {
      // Measure actual layout even for rows below the dialog's scrollport.
      const originalVisibility = rows.map(row => row.style.contentVisibility)
      for (const row of rows) row.style.contentVisibility = 'visible'
      try {
        return rows.map(row => {
          const centerY = selector => {
            const rect = row.querySelector(selector)?.getBoundingClientRect()
            return rect?.height ? rect.top + rect.height / 2 : null
          }
          return { id: row.dataset.id, height: row.getBoundingClientRect().height,
            slider: centerY('input[type=range]'), readout: centerY('.wi-num') }
        })
      } finally {
        rows.forEach((row, index) => { row.style.contentVisibility = originalVisibility[index] })
      }
    })
    const heights = quickRows.map(row => row.height)
    const roundingTolerance = 1 // CSS pixel
    assert.ok(Math.min(...heights) > 0 && Math.max(...heights) - Math.min(...heights) <= roundingTolerance,
      `Quick settings row heights agree: ${heights.join(', ')}`)
    for (const id of ['audio.master', 'audio.music']) {
      const row = quickRows.find(row => row.id === id)
      assert.ok(row && row.slider !== null && row.readout !== null && Math.abs(row.slider - row.readout) <= roundingTolerance,
        `${id} readout shares a line with its slider`)
    }
    await input.fill('frame rate cap')
    await dialog.getByRole('status').filter({ hasText: 'Public search is unavailable.' }).waitFor()
    await cap.waitFor()
    assert.equal(await page.locator('#lobby-settings').count(), 0, 'typing leaves Settings closed')
    await input.press('Enter')
    assert.equal(await cap.evaluate(el => document.activeElement === el), true, 'Enter focuses the inline editor')
    const initialCap = await cap.inputValue()
    const newCap = initialCap === '30' ? '60' : '30'
    await cap.selectOption(newCap)
    await input.fill('master')
    const volume = dialog.locator('[data-id="audio.master"] input[type=range]')
    await volume.waitFor()
    const initialVolume = await volume.inputValue()
    await volume.press(initialVolume === '0' ? 'ArrowRight' : 'ArrowLeft')
    assert.notEqual(await volume.inputValue(), initialVolume)
    // Switching away from Quick settings must not discard the row's reset binding.
    const resetVolume = dialog.locator('[data-id="audio.master"] .wi-reset-row.is-live')
    if (view.hasTouch) await resetVolume.tap()
    else await resetVolume.click()
    assert.equal(await volume.inputValue(), initialVolume, 'Reset restores the fresh profile default')
    await dialog.getByRole('button', { name: 'Clear search' }).click()
    assert.equal(await input.inputValue(), '')
    assert.equal(await cap.count(), 0, 'clearing search returns to Quick settings without Frame rate cap')
    await input.fill('frame rate cap')
    await cap.waitFor()
    assert.equal(await cap.inputValue(), newCap)
    assert.equal(await page.locator('#lobby-settings').count(), 0, 'editing leaves Settings closed')
    await page.keyboard.press('Escape')
    await trigger.waitFor({ state: 'visible' })
    await open()
    await input.fill('north')
    await dialog.getByRole('rowgroup', { name: 'Worlds' }).getByRole('button', { name: /North Table/ }).waitFor()
    const player = dialog.getByRole('rowgroup', { name: 'Players' }).getByRole('button', { name: /Northstar/ })
    await player.waitFor()
    const before = await page.evaluate(() => {
      const { shell } = window.mira
      return { started: shell.started, room: shell.roomInput.value, selected: shell.selectedBiome?.recipe }
    })
    assert.deepEqual(before, { started: false, room: '', selected: undefined }, 'typing does not select or join a destination')
    const inspectPlayer = async () => {
      if (view.hasTouch) await player.tap()
      else { await input.press('ArrowDown'); await input.press('Enter') }
    }
    await inspectPlayer()
    const refresh = dialog.getByRole('button', { name: 'Refresh results' })
    await refresh.waitFor({ state: 'visible' })
    assert.equal(rechecks, 1, 'selecting a player checks the exact room once')
    assert.equal(await page.locator('.planet-card.is-pinned.is-shown').count(), 0, 'the same player name in another room opens no card')
    await refresh.click()
    await player.waitFor()
    await inspectPlayer()
    await page.locator('.planet-card.is-pinned.is-shown').waitFor()
    const inspected = await page.evaluate(() => {
      const { shell } = window.mira
      return { id: shell.biomeBanner?.destinationId, started: shell.started, room: shell.roomInput.value }
    })
    assert.deepEqual(inspected, { id: 'public-alpine#2', started: false, room: '' }, 'a result inspects the exact public room and leaves entry explicit')
    assert.equal(rechecks, 2, 'refresh and selection perform one additional player recheck')
    await page.keyboard.press('Escape')
    await open()
    const title = await page.locator(`.saved-world-moon[data-saved-world="${bookmark.id}"]`).getAttribute('title')
    await input.fill(title.split(' · ')[0])
    await dialog.getByRole('rowgroup', { name: 'Saved worlds' }).getByRole('button').click()
    assert.deepEqual(await page.evaluate(() => {
      const { shell } = window.mira
      return { id: shell.biomeBanner?.destinationId, started: shell.started }
    }), { id: `saved:${bookmark.id}`, started: false }, 'a local result opens the existing saved world details')
    assert.ok(requestBodies.every(body => Object.keys(body).length === 1 && !body.query.includes(bookmark.id)),
      'public lookup receives only the typed query, without bookmark metadata')
    await page.keyboard.press('Escape')
    await open()
    await input.press('Escape')
    assert.equal(await trigger.evaluate(el => document.activeElement === el), true, 'Escape returns focus to Search')
  } finally { await context.close() }
}

try {
  for (const { heading, ...view } of views) {
    const context = await browser.newContext(view), page = await context.newPage()
    page.on('pageerror', e => errors.push(`${view.name}: ${e.message}`)); page.on('console', m => { if (m.type() === 'error') errors.push(`${view.name}: ${m.text()}`) })
    await page.goto(`${base}?room=galaxy-${view.name}-${Date.now()}`, { waitUntil: 'load' })
    await ready(page)
    // Headless Chrome draws slowly, and the game would step its graphics level down to the
    // lowest, which retires the galaxy. Hold the level so this checks the galaxy itself.
    await page.evaluate(() => { window.__pin = setInterval(() => window.mira.params.set('gfx.level', 2), 400) })
    // The opening (src/ui/galaxy/opening.ts) runs about nine seconds; a key skips straight to the
    // settled lobby, as for a player, and the checks below are of that lobby.
    await page.keyboard.press('Shift')
    await holdGalaxyAt(page)
    await page.evaluate(() => document.fonts.ready.then(() => true))
    const state = () => page.evaluate(() => {
      const { galaxy } = window.mira.shell
      const canvas = document.querySelector('.galaxy-canvas')
      const host = canvas.getBoundingClientRect()
      const view = { left: Math.max(0, host.left), top: Math.max(0, host.top), right: Math.min(innerWidth, host.right), bottom: Math.min(innerHeight, host.bottom) }
      const chips = [...document.querySelectorAll('.galaxy-label')]
      const drawn = chip => {
        const style = getComputedStyle(chip)
        return !chip.hidden && !chip.classList.contains('is-suppressed') && style.visibility === 'visible' && Number(style.opacity) > 0
      }
      const labels = chips.filter(drawn).map(chip => {
        const name = chip.querySelector('strong')
        const rows = [...chip.querySelector('.galaxy-caption-text').children]
          .filter(row => row.textContent.trim() && getComputedStyle(row).visibility === 'visible').map(row => {
            const range = document.createRange()
            range.selectNodeContents(row)
            return range.getBoundingClientRect().toJSON()
          })
        return { id: chip.dataset.world, rows, name: name.textContent.trim() }
      })
      const moons = new Set(window.mira.planets.PLANETS.filter(p => p.body?.parent).map(p => p.id))
      const suppressed = chips.filter(chip => chip.classList.contains('is-suppressed')).map(chip => {
        const key = document.querySelector(`button.galaxy-world-key[data-world="${chip.dataset.world}"]`)
        return {
          id: chip.dataset.world, disabled: chip.disabled, tabIndex: chip.tabIndex,
          pointerEvents: getComputedStyle(chip).pointerEvents,
          fallback: key && { disabled: key.disabled, tabIndex: key.tabIndex, pointerEvents: getComputedStyle(key).pointerEvents },
        }
      })
      const discs = galaxy.screen.filter(place => place.visible && place.radius > 0)
      const required = discs.filter(place => {
        const overlaps = [...discs, galaxy.sunScreen].some(other => other !== place && other.radius > 0 &&
          Math.hypot(place.x - other.x, place.y - other.y) < place.radius + other.radius)
        if (moons.has(place.id) || overlaps) return false
        // Probe the part of the disc the player can actually hit, including limbs at the edge.
        const offsets = [[0, 0], ...Array.from({ length: 8 }, (_, i) =>
          [0.8 * Math.cos(i * Math.PI / 4), 0.8 * Math.sin(i * Math.PI / 4)])]
        const x = host.left + place.x, y = host.top + place.y
        const limbX = Math.max(view.left + 0.01, Math.min(x, view.right - 0.01))
        const limbY = Math.max(view.top + 0.01, Math.min(y, view.bottom - 0.01))
        return (Math.hypot(limbX - x, limbY - y) < place.radius && document.elementFromPoint(limbX, limbY) === canvas) ||
          offsets.some(([dx, dy]) => document.elementFromPoint(x + dx * place.radius, y + dy * place.radius) === canvas)
      }).map(place => ({ id: place.id, x: host.left + place.x, y: host.top + place.y, radius: place.radius }))
      const seats = discs.map(place => ({ id: place.id, x: host.left + place.x, y: host.top + place.y, radius: place.radius }))
      // Whether the view has settled, read from the page: where the globes stand (to half a pixel),
      // and how many names are still being placed or faded (a finite caption transition or
      // animation running, or a placement class still on).
      const geometry = discs.map(place => `${place.id}:${Math.round(place.x * 2)},${Math.round(place.y * 2)},${Math.round(place.radius * 2)}`).join(' ')
      const moving = chips.filter(chip => /\bis-(reflowing|reanchoring|caption-arriving)\b/.test(chip.className) ||
        chip.getAnimations({ subtree: true }).some(a => a.playState === 'running' && a.effect?.getComputedTiming().endTime !== Infinity)).map(chip => chip.dataset.world)
      // For a failure message: the heading, the clock, the frame, and every name's state.
      const detail = { yaw: galaxy.swingYaw.view, pitch: galaxy.swingPitch.view, clock: galaxy.clock, clockHold: galaxy.clockHold, frames: galaxy.frames,
        captions: chips.map(chip => ({ id: chip.dataset.world, class: chip.className, opacity: getComputedStyle(chip).opacity, visibility: getComputedStyle(chip).visibility })) }
      return { open: document.querySelector('.mira-shell').classList.contains('galaxy-open'), live: galaxy.live, view, labels, suppressed, required, seats, ids: chips.map(chip => chip.dataset.world), geometry, moving, detail }
    })
    if (heading) {
      await page.waitForFunction(() => !window.mira.shell.galaxy.opening && !document.documentElement.dataset.opening, null, { timeout: 30000 })
      await holdHeading(page, heading)
    }
    let first, previous, settledAt = 0
    const started = Date.now(), settleDeadline = started + 30000
    for (;;) {
      first = await state()
      const opened = await page.evaluate(() => !window.mira.shell.galaxy.opening && !document.documentElement.dataset.opening)
      // The view has settled once the opening is over, names are up, the globes stand where they
      // stood one sample before (after the clock jump and the first frame), and no name is still
      // being placed or faded. Whether every name is present does not decide it.
      if (!settledAt && opened && first.labels.length > 0 && previous?.geometry === first.geometry && first.moving.length === 0) settledAt = Date.now()
      previous = first
      if (settledAt) {
        // Then wait past Shell's holds: CAPTION_SHOW_HOLD_MS for a name whose place has just come
        // free, and the fades of the neighbours it waits for.
        const missingNow = first.required.filter(place => !first.labels.some(label => label.id === place.id && label.name))
        if (first.required.length > 0 && (missingNow.length === 0 || Date.now() - settledAt >= NAME_WAIT_MS)) break
      }
      assert.ok(Date.now() < (settledAt ? settledAt + 2 * NAME_WAIT_MS : settleDeadline), `${view.name}: gave up after 30 s waiting for a settled view with captions after opening: ${JSON.stringify({ moving: first.moving, ...first.detail })}`)
      await page.waitForTimeout(50)
    }
    assert.equal(first.open, true); assert.equal(first.live, true)
    const planets = await page.evaluate(() => window.mira.planets.lobbyOrbitPlanets().map(p => p.id))
    assert.deepEqual(planets.filter(id => !first.ids.includes(id)), [], `${view.name}: a caption for each recipe`)
    assert.ok(first.required.length, `${view.name}: the default arrival has reachable, unoccluded discs`)
    if (heading) {
      assert.ok(Math.abs(first.detail.yaw - heading.yaw) < 0.01 && Math.abs(first.detail.pitch - heading.pitch) < 0.01,
        `${view.name}: the names are read at the held heading: ${JSON.stringify(first.detail)}`)
    }
    const missing = first.required.filter(place => !first.labels.some(label => label.id === place.id && label.name))
    assert.deepEqual(missing, [], `${view.name}: every reachable, unoccluded planet disc has a visible name (unless discs overlap): ${JSON.stringify({ settledAfterMs: settledAt - started, ...first.detail })}`)
    for (const { id, rows } of first.labels) {
      assert.ok(rows.length > 0 && rows.every(row => row.width > 0 && row.height > 0 &&
        row.left >= first.view.left && row.right <= first.view.right && row.top >= first.view.top && row.bottom <= first.view.bottom),
      `${view.name}: all of ${id}'s drawn caption lines fit; ${JSON.stringify(rows)}`)
      const disc = first.seats.find(place => place.id === id)
      const nearest = disc ? Math.min(...rows.map(row => Math.hypot(Math.max(row.left - disc.x, disc.x - row.right, 0), Math.max(row.top - disc.y, disc.y - row.bottom, 0)))) : Infinity
      const limit = (disc?.radius ?? 0) + rows[0].height * 2.5
      assert.ok(disc && nearest <= limit, `${view.name}: ${id}'s printed caption stays close to its disc (nearest=${nearest.toFixed(1)}, radius=${disc?.radius?.toFixed(1)}, line=${rows[0].height.toFixed(1)})`)
    }
    for (const item of first.suppressed) {
      assert.equal(item.disabled, true, `${view.name}: suppressed ${item.id} is a disabled button`)
      assert.equal(item.tabIndex, -1, `${view.name}: suppressed ${item.id} is outside the Tab order`)
      assert.equal(item.pointerEvents, 'none', `${view.name}: suppressed ${item.id} is not a pointer target`)
      assert.deepEqual(item.fallback, { disabled: false, tabIndex: 0, pointerEvents: 'none' }, `${view.name}: suppressed ${item.id} has an active keyboard fallback`)
    }
    await page.screenshot({ path: `${out}/${view.name}-home.png` })
    if (heading) {
      console.log(`${view.name}: at yaw ${first.detail.yaw.toFixed(4)}, tilt ${first.detail.pitch.toFixed(4)}, named ${first.labels.map(label => label.id).join(', ')}; required ${first.required.map(place => place.id).join(', ')}`)
      await releaseHeading(page)
    }
    // Dragging empty space swings the view: the worlds move across the screen.
    const before = await page.evaluate(() => {
      const { galaxy } = window.mira.shell
      galaxy.clockHold = true
      return { frames: galaxy.frames, yaw: galaxy.swingYaw.view }
    })
    const from = { x: view.viewport.width * 0.5, y: view.viewport.height * 0.16 }
    await page.mouse.move(from.x, from.y); await page.mouse.down(); await page.mouse.move(from.x + 160, from.y + 30, { steps: 8 }); await page.mouse.up()
    await waitForState(page, 'the drag changed the drawn view', ({ frames, yaw }) => {
      const { galaxy } = window.mira.shell
      return galaxy.frames > frames && galaxy.swingYaw.view !== yaw
    }, before, 30)
    await page.evaluate(() => { window.mira.shell.galaxy.clockHold = false })
    await page.screenshot({ path: `${out}/${view.name}-swung.png` })
    // Welcome is under Menu on compact screens. Behind the sheet the galaxy dims and holds still.
    const menu = page.locator('.lobby-menu-button')
    const welcome = page.getByRole('button', { name: 'Welcome', exact: true })
    if (await menu.isVisible()) {
      if (view.hasTouch) await menu.tap()
      else await menu.click()
    }
    if (view.hasTouch) await welcome.tap()
    else await welcome.click()
    await page.locator('.lobby-sheet-about').waitFor({ state: 'visible' })
    await waitForState(page, 'the galaxy backdrop to settle', () => {
      const { galaxy } = window.mira.shell
      return galaxy.dim === galaxy.backdrop
    }, undefined, 15)
    // A map arriving, or the camera still easing home, draws a frame; then it rests.
    let rests = false
    const frames = () => page.evaluate(() => window.mira.shell.galaxy.frames)
    for (let i = 0; i < 20 && !rests; i++) { const f = await frames(); await page.waitForTimeout(1200); rests = await frames() === f }
    assert.ok(rests, `${view.name}: the galaxy settles behind the sheet`)
    await page.screenshot({ path: `${out}/${view.name}-panel.png` })
    await page.keyboard.press('Escape'); await page.locator('.lobby-sheet-about').waitFor({ state: 'hidden' })
    // Tapping a world drops straight into it: no form, no panel, one motion to the ground.
    await holdGalaxyAt(page)
    // Observe the visual transition in the page. Screenshots on a busy host can miss a phase
    // and wall time includes room and graphics preparation, so report duration as a measurement.
    await page.evaluate(() => {
      const root = document.querySelector('.mira-shell'), game = document.getElementById('game')
      const drop = window.__drop = { start: performance.now(), end: 0, blurred: false, press: null, release: null }
      const canvas = document.querySelector('.galaxy-canvas'), galaxy = window.mira.shell.galaxy
      canvas.addEventListener('pointerdown', event => {
        drop.press = { trusted: event.isTrusted, world: galaxy.pointerTarget(event, 0) }
      }, { once: true, capture: true })
      // Galaxy handles pointerup on the canvas. Read its result in the same event turn.
      canvas.addEventListener('pointerup', () => {
        drop.release = { descending: root.classList.contains('is-descending') }
        const released = performance.now()
        requestAnimationFrame(() => { drop.frameAfterReleaseMs = performance.now() - released })
      }, { once: true })
      const observer = new MutationObserver(records => {
        if (/blur\(/.test(game.style.filter) || records.some(record => record.target === game && /blur\(/.test(record.oldValue ?? ''))) {
          drop.blurred = true
        }
        if (root.classList.contains('is-playing') && !root.classList.contains('is-descending')) {
          drop.end = performance.now()
          observer.disconnect()
        }
      })
      observer.observe(root, { attributeFilter: ['class'] })
      observer.observe(game, { attributeFilter: ['style'], attributeOldValue: true })
    })
    const target = await reachableWorld(page, 'disc', 'alpine')
    if (view.hasTouch) await page.touchscreen.tap(target.x, target.y)
    else await page.mouse.click(target.x, target.y)
    await planetEntry(page).click()
    const input = await page.evaluate(() => ({ press: window.__drop.press, release: window.__drop.release }))
    assert.deepEqual(input.press, { trusted: true, world: target.id }, `${view.name}: the physical disc press hits ${target.id}`)
    // On a busy machine the descent starts a moment after the click returns.
    await page.waitForFunction(() => document.querySelector('.mira-shell').classList.contains('is-descending'), null, { timeout: 20000 })
      .catch(cause => { throw new Error(`${view.name}: the physical disc press starts descent into ${target.id}`, { cause }) })
    await page.waitForTimeout(900); await page.screenshot({ path: `${out}/${view.name}-flying.png` })
    await page.waitForTimeout(1300); await page.screenshot({ path: `${out}/${view.name}-descent-dive.png` })
    await page.waitForTimeout(1500); await page.screenshot({ path: `${out}/${view.name}-descent-arrive.png` })
    await enteredWorld(page, target.id)
    const drop = await page.evaluate(() => window.__drop)
    assert.ok(drop.blurred, `${view.name}: the unskipped descent showed the blur transition`)
    assert.ok(drop.end > drop.start, `${view.name}: the descent finished`)
    console.log(`${view.name}: the drop took ${Math.round(drop.end - drop.start)} ms; first animation frame after pointer release in ${Math.round(drop.frameAfterReleaseMs)} ms`)
    // (A slow headless browser can have dropped the graphics level by now, which retires the galaxy.)
    assert.notEqual(await page.evaluate(() => window.mira.shell.galaxy?.live), true, 'the galaxy gives its graphics back')
    assert.equal(await page.evaluate(() => getComputedStyle(document.getElementById('game')).filter), 'none', 'the game is sharp again')
    assert.equal(await page.evaluate(() => window.mira.game.input.suspended), false, 'and it takes input')
    await page.waitForTimeout(700); await page.screenshot({ path: `${out}/${view.name}-landed.png` })
    await context.close()
  }
  for (const view of views) await verifyWorldInput(view)

  // The lowest graphics level keeps the galaxy, held still: no frames while nothing moves, a
  // drag draws, and a tap still flies to a world.
  {
    const page = await browser.newPage({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true })
    page.on('pageerror', e => errors.push(`still: ${e.message}`))
    await page.goto(`${base}?room=galaxy-still-${Date.now()}`, { waitUntil: 'load' }); await ready(page)
    await page.evaluate(() => { window.__pin = setInterval(() => { window.mira.shell.stopAttract(); window.mira.params.set('gfx.level', 0) }, 200) })
    // Every map painted first: each one arriving is a reason to draw.
    await page.waitForFunction(() => window.mira.shell.graphics.planetMaps >= window.mira.planets.lobbyOrbitPlanets().length, null, { timeout: 60000 })
    // Count renderer decisions. A busy machine can go a whole second without delivering
    // a frame, and a map upload or presence refresh legitimately interrupts an idle window.
    const idleWindow = await page.evaluate(() => new Promise(resolve => {
      const galaxy = window.mira.shell.galaxy
      let frames = galaxy.frames, idle = galaxy.idle, since = performance.now()
      const deadline = since + 60_000
      const sample = now => {
        if (galaxy.frames !== frames) { frames = galaxy.frames; idle = galaxy.idle; since = now }
        if (galaxy.live && galaxy.idle - idle >= 5 && now - since >= 1500) {
          resolve({ frames, settled: true })
        } else if (now >= deadline) {
          resolve({ frames, settled: false })
        } else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }))
    assert.ok(idleWindow.settled, 'the live Minimal lobby skips drawing for a sustained interval while its loop runs')
    await page.mouse.move(195, 140); await page.mouse.down(); await page.mouse.move(330, 170, { steps: 8 }); await page.mouse.up()
    await page.waitForFunction(frames => window.mira.shell.galaxy.frames > frames, idleWindow.frames)
    await page.screenshot({ path: `${out}/still-swung.png` })
    // A name is chosen only in the settled view: the drag's coast and the names' moves are over,
    // Minimal idles again (no frame for 1.5 s, longer than any caption fade), and every reachable,
    // unoccluded globe has its name. Not a name still fading from the frame after the release.
    const settled = await page.evaluate(() => new Promise(resolve => {
      const { galaxy } = window.mira.shell
      let frames = galaxy.frames, idle = galaxy.idle, since = performance.now()
      const deadline = since + 30_000
      const report = settledView => {
        const canvas = document.querySelector('.galaxy-canvas'), host = canvas.getBoundingClientRect()
        const moons = new Set(window.mira.planets.PLANETS.filter(p => p.body?.parent).map(p => p.id))
        const discs = galaxy.screen.filter(place => place.visible && place.radius > 0)
        const chip = id => document.querySelector(`.galaxy-label[data-world="${id}"]`)
        const named = id => {
          const c = chip(id), style = c && getComputedStyle(c)
          return !!c && !c.hidden && !c.classList.contains('is-suppressed') && style.visibility === 'visible' && Number(style.opacity) > 0
        }
        const required = discs.filter(place => !moons.has(place.id) &&
          ![...discs, galaxy.sunScreen].some(other => other !== place && other.radius > 0 && Math.hypot(place.x - other.x, place.y - other.y) < place.radius + other.radius) &&
          [[0, 0], ...Array.from({ length: 8 }, (_, i) => [0.8 * Math.cos(i * Math.PI / 4), 0.8 * Math.sin(i * Math.PI / 4)])]
            .some(([dx, dy]) => document.elementFromPoint(host.left + place.x + dx * place.radius, host.top + place.y + dy * place.radius) === canvas))
        return { settled: settledView, frames: galaxy.frames, yaw: galaxy.swingYaw.view, pitch: galaxy.swingPitch.view,
          missing: required.filter(place => !named(place.id)).map(place => place.id),
          captions: discs.map(place => ({ id: place.id, x: Math.round(host.left + place.x), y: Math.round(host.top + place.y), class: chip(place.id)?.className ?? null })) }
      }
      const sample = now => {
        if (galaxy.frames !== frames) { frames = galaxy.frames; idle = galaxy.idle; since = now }
        if (galaxy.live && galaxy.idle - idle >= 5 && now - since >= 1500) resolve(report(true))
        else if (now >= deadline) resolve(report(false))
        else requestAnimationFrame(sample)
      }
      requestAnimationFrame(sample)
    }))
    assert.ok(settled.settled, `the live Minimal lobby idles again after a drag: ${JSON.stringify(settled)}`)
    assert.deepEqual(settled.missing, [], `still: every reachable, unoccluded globe is named in the settled view: ${JSON.stringify(settled)}`)
    // Minimal keeps the world card and the explicit drop control.
    const target = await reachableWorld(page, 'caption', 'desert')
    await page.locator(`.galaxy-label[data-world="${target.id}"] strong`).tap()
    await planetEntry(page).tap()
    await enteredWorld(page, target.id)
    await page.close()
  }
  // A returning player: the descent is shorter, and a key lands at once.
  {
    const page = await browser.newPage({ viewport: { width: 1280, height: 800 } })
    await page.addInitScript(() => localStorage.setItem('mira.descents', '3'))
    page.on('pageerror', e => errors.push(`skip: ${e.message}`))
    await page.goto(`${base}?gfx=2&room=galaxy-skip-${Date.now()}`, { waitUntil: 'load' }); await ready(page)
    const target = await reachableWorld(page, 'caption', 'desert')
    await page.evaluate(() => {
      const canvas = document.getElementById('game')
      const probe = window.__skipEntry = { blurred: false, release: null, warmed: false }
      const observer = new MutationObserver(records => {
        if (/blur\(/.test(canvas.style.filter) || records.some(record => /blur\(/.test(record.oldValue ?? ''))) probe.blurred = true
      })
      observer.observe(canvas, { attributeFilter: ['style'], attributeOldValue: true })
      const game = window.mira.game, precompile = game.precompile.bind(game)
      // Hold the start of the real warmup until the key arrives, regardless of driver speed.
      game.precompile = async (...args) => {
        game.precompile = precompile
        await new Promise(resolve => { probe.release = resolve })
        await precompile(...args)
        probe.warmed = true
      }
    })
    await page.locator(`.galaxy-label[data-world="${target.id}"] strong`).click()
    await planetEntry(page).click()
    await waitForState(page, 'covered graphics preparation', () => !!window.__skipEntry.release, undefined, 120)
    await page.keyboard.press('w')
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
    const held = await page.evaluate(() => ({
      descending: window.mira.shell.element.classList.contains('is-descending'),
      opaque: getComputedStyle(document.querySelector('.shell-overlay')).opacity === '1',
      holdingDraws: window.mira.game.holdDraws,
    }))
    assert.deepEqual(held, { descending: true, opaque: true, holdingDraws: true }, 'skip keeps the world covered until graphics are ready')
    await page.evaluate(() => window.__skipEntry.release())
    await enteredWorld(page, target.id)
    assert.deepEqual(await page.evaluate(() => [window.__skipEntry.warmed, window.__skipEntry.blurred]), [true, false],
      'real graphics preparation finishes and the key skips the blurred fall')
    await page.close()
  }
  await verifyPublicBiomeEntry()
  await verifyCreatedWorldFlightRouting()
  await verifyLandscapeBiomeRail()
  for (const view of views) await verifyLobbySpotlight(view)
  await verifyLobbyRecovery(browser, base, out)
  // Direct entry remains available while the lobby's own graphics are down.
  const flat = await browser.newPage({ viewport: { width: 390, height: 844 } })
  await flat.addInitScript(() => { const get = HTMLCanvasElement.prototype.getContext; HTMLCanvasElement.prototype.getContext = function (kind, ...rest) { return this.className === 'galaxy-canvas' ? null : get.call(this, kind, ...rest) } })
  await flat.goto(`${base}?room=galaxy-flat-${Date.now()}`, { waitUntil: 'load' }); await ready(flat)
  await flat.getByRole('button', { name: 'Retry 3D Lobby' }).waitFor()
  // Every world must be reachable, including those in the same column as the Settings dock.
  const flatWorlds = await flat.evaluate(() => window.mira.planets.lobbyOrbitPlanets().map(planet => planet.id))
  for (const id of flatWorlds) await flat.locator(`.galaxy-label[data-world="${id}"]`).click({ trial: true })
  await flat.screenshot({ path: `${out}/flat.png` })
  await flat.locator('.galaxy-label[data-world=desert]').click()
  await planetEntry(flat).click()
  await enteredWorld(flat, 'desert')
  await flat.close()
  console.log(JSON.stringify({ ok: true, errors }))
} finally { await browser.close() }
if (errors.length) { console.log(errors); process.exitCode = 1 }
