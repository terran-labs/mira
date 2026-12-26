// Actual glass controls can pick up a shadow from their own text, a nested path, or
// the SVG or wrapper that composites the entire glyph. Check every painted layer.
// MIRA_URL=http://127.0.0.1:5213/ node tests/ui/liquid-card-material.mjs
import '../../tools/lib/legacy-env.mjs'
import assert from 'node:assert/strict'
import { chromium } from 'playwright-core'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5213/'
const controls = [
  'button.liquid-glass', 'button.wi-glass', 'button.inspector-toggle',
  ':is(.liquid-glass, .wi-glass, .lobby-sheet, .in-play-about, .exit-confirm-card, .join-card) :is(button, summary, .s3-switch-field, .wi-row.is-switch)',
  '.rail-command > :is(.wi-search, .rail-search-icon)',
].join(',')

async function cleanInk(page, root, required) {
  await page.waitForFunction(selector => [...document.querySelectorAll(selector)].some(element => {
    if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
    const rect = element.getBoundingClientRect()
    return rect.width > 0 && rect.height > 0 && rect.bottom > 0 && rect.top < innerHeight
  }), required)
  const seen = await page.evaluate(({ controls, root }) => {
    const region = document.querySelector(root)
    const visible = element => {
      if (!element.checkVisibility({ opacityProperty: true, visibilityProperty: true })) return false
      const rect = element.getBoundingClientRect()
      // A straight stroked SVG path can have zero geometric width and still paint.
      const hasInk = element instanceof SVGElement ? rect.width > 0 || rect.height > 0 : rect.width > 0 && rect.height > 0
      return hasInk && rect.bottom > 0 && rect.top < innerHeight
    }
    const result = { count: 0, ink: [], ancestors: [], layers: {} }
    for (const control of [...region.querySelectorAll(controls)].filter(visible)) {
      result.count++
      const label = control.getAttribute('aria-label') || control.getAttribute('placeholder') || control.textContent.trim()
      for (const node of [control, ...control.querySelectorAll('*')]) {
        if (node !== control && !visible(node)) continue
        result.layers[node.localName] = (result.layers[node.localName] ?? 0) + 1
        for (const pseudo of ['', '::before', '::after', ...(node.matches('input[placeholder]') ? ['::placeholder'] : [])]) {
          const style = getComputedStyle(node, pseudo || null)
          if (pseudo && pseudo !== '::placeholder' && (['none', 'normal'].includes(style.content) ||
              style.display === 'none' || style.visibility === 'hidden' || Number(style.opacity) === 0)) continue
          if (style.textShadow !== 'none' || style.filter !== 'none') result.ink.push({ label, node: node.localName, pseudo, textShadow: style.textShadow, filter: style.filter })
        }
      }
      // A filter on a wrapper composites the button even when each of its glyphs is clean.
      for (let ancestor = control.parentElement; ancestor; ancestor = ancestor.parentElement) {
        const filter = getComputedStyle(ancestor).filter
        if (filter.includes('drop-shadow(')) result.ancestors.push({ label, ancestor: ancestor.className, filter })
      }
    }
    return result
  }, { controls, root })
  assert.ok(seen.count, root + ' shows actual controls')
  assert.deepEqual(seen.ink, [], root + ' paints no glyph shadows')
  assert.deepEqual(seen.ancestors, [], root + ' has no composited shadow on its control ancestors')
  return seen.layers
}

async function setMaterial(page, value, material) {
  await page.evaluate(value => {
    mira.params.set('hud.glass', value)
    mira.params.set('hud.surfaceCoverage', 25)
  }, value)
  await page.waitForFunction(material => document.documentElement.dataset.glassMaterial === material, material)
  await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
}

async function qualityFallback(page, material) {
  await page.evaluate(() => {
    mira.shell.requestResume()
    mira.game.quality.setAuto(false)
  })
  await page.waitForFunction(() => !mira.shell.userPaused)
  const selected = material === 'liquid' ? 0 : 2
  const savedStyle = await page.evaluate(() => localStorage.getItem('mira.glassMaterial.v2'))
  const fillAt = async (quality, tint) => {
    await page.evaluate(quality => mira.params.set('gfx.quality', quality), quality)
    const effective = quality < 2 ? 'flat' : material
    await page.waitForFunction(({ effective, quality }) => document.documentElement.dataset.glassMaterial === effective &&
      mira.params.get('gfx.quality').value === quality && mira.game.quality.governor.level === quality, { effective, quality })
    const state = await page.evaluate(() => ({
      selected: mira.params.get('hud.glass').value,
      tint: mira.params.get('hud.surfaceCoverage').value,
      saved: localStorage.getItem('mira.glassMaterial.v2'),
      savedTint: localStorage.getItem('mira.surfaceCoverage'),
      fill: document.documentElement.style.getPropertyValue('--interface-tint'),
    }))
    assert.deepEqual([state.selected, state.tint, state.saved, state.savedTint],
      [selected, tint, savedStyle, String(tint)], 'the quality tier preserves the selection and stored tint')
    return state.fill
  }
  const readPainted = await page.evaluateHandle(async () => (await import('/src/ui/glassMaterial.ts')).currentTint)
  try {
    const setTint = async tint => {
      await page.evaluate(tint => mira.params.set('hud.surfaceCoverage', tint), tint)
      await page.waitForFunction(({ readPainted, tint }) => readPainted() === tint, { readPainted, tint })
    }
    const { flatDefault, floor } = await page.evaluate(async () => {
      const { defaultTint, liquidFallbackTintFloor } = await import('/src/ui/glassMaterial.ts')
      return { flatDefault: defaultTint(2), floor: liquidFallbackTintFloor() }
    })
    await setTint(floor)
    const floorFill = await fillAt(3, floor)
    for (const tint of material === 'liquid' ? [28, 78] : [28, flatDefault]) {
      await setTint(tint)
      const original = await fillAt(3, tint)
      const minimal = await fillAt(0, tint)
      const low = await fillAt(1, tint)
      assert.equal(minimal, low, 'both ineligible tiers use the same effective fill')
      if (material === 'liquid' && tint === 28) {
        assert.equal(minimal, floorFill, 'a low Liquid tint paints the fallback floor')
      } else {
        assert.equal(minimal, original, 'a higher tint or native Flat keeps its exact CSS fill')
      }
      assert.equal(await fillAt(3, tint), original, 'returning to Medium or higher restores the exact fill')
    }
  } finally { await readPainted.dispose() }
  console.log(material, 'low-tier tint and persistence ok')
}

async function lobbyMarkerOwnership(page) {
  await page.waitForFunction(() => document.querySelector('.mira-shell[data-lobby-glass]'))
  await page.evaluate(() => {
    const shell = document.querySelector('.mira-shell')
    const dialog = shell.querySelector('dialog.lobby-sheet[open]')
    const body = dialog.querySelector('.lobby-sheet-body')
    const spacer = document.createElement('div')
    spacer.style.height = '1800px'
    const test = document.createElement('div')
    test.style.cssText = 'width: 180px; padding: 8px'
    const make = (text, marker) => {
      const button = document.createElement('button')
      button.type = 'button'
      button.textContent = text
      button.style.cssText = 'width: 120px; height: 40px'
      if (marker) button.dataset.glassSurface = marker
      test.append(button)
      return button
    }
    const persistent = document.createElement('div')
    persistent.dataset.glassSurface = 'scroll'
    shell.append(persistent)
    window.markerProof = {
      test, spacer, persistent, owned: make('Owned'), removed: make('Removed'),
      external: make('External', 'scroll'), replaced: make('Replaced'),
    }
    body.prepend(test, spacer)
    body.scrollTop = 0
  })
  await page.waitForFunction(() => ['owned', 'removed', 'replaced'].every(key => markerProof[key].dataset.glassSurface === 'shader') &&
    document.querySelector('dialog.lobby-sheet[open] .lobby-sheet-body > canvas.rail-liquid-face'))
  await page.evaluate(() => {
    markerProof.removed.remove()
    markerProof.replaced.dataset.glassSurface = 'custom'
  })
  await page.waitForFunction(() => markerProof.removed.dataset.glassSurface === undefined)
  await setMaterial(page, 2, 'flat')
  await page.waitForFunction(() => !document.querySelector('.mira-shell[data-lobby-glass]'))
  assert.deepEqual(await page.evaluate(() => ['owned', 'external', 'persistent', 'replaced'].map(key =>
    markerProof[key].dataset.glassSurface ?? null)), [null, 'scroll', 'scroll', 'custom'],
  'disabling lobby glass clears only its own current markers')
  await setMaterial(page, 0, 'liquid')
  await page.waitForFunction(() => markerProof.owned.dataset.glassSurface === 'shader')
}

async function railStates(page) {
  const rail = '.mira-shell > .world-inspector:not(.lobby-settings)'
  const pause = rail + ' .rail-pause'
  const check = () => cleanInk(page, rail, pause)
  const layers = await check()
  assert.ok(layers.svg && layers.path && layers.input, 'the rail test includes icon root, path and Search')
  await page.locator(pause).hover()
  await check()
  await page.mouse.down()
  try {
    await check()
    await page.mouse.move(2, 2)
  } finally { await page.mouse.up() }
  // The real offer uses the same history publisher as the bottom-stack test.
  await page.evaluate(() => {
    const quality = mira.game.quality
    const history = quality.history, level = quality.governor.level
    const offer = Object.freeze({ level, targetLevel: level > 0 ? level - 1 : 1, observedFps: 24, bots: 4, fewerBots: false })
    const sample = history.sample.bind(history)
    history.sample = (...args) => { const change = sample(...args); history.recommendation = offer; return change }
    history.recommendation = offer
    quality.publishPerformance()
  })
  await cleanInk(page, '.mira-shell > .bottom-stack', '.bottom-stack > .performance-recommendation button:not([hidden])')
  for (const section of ['performance', 'chat', 'you', 'game', 'world', 'vehicles', 'players']) {
    const card = rail + ' .wi-card[data-section="' + section + '"]'
    if (!(await page.locator(card).count())) continue
    await page.evaluate(section => mira.shell.showCard(section), section)
    await cleanInk(page, card, card + ' > .wi-head')
    if (section === 'performance') {
      for (const selector of ['.wi-res-auto-switch input', '[data-quality=reset-all]', '[data-quality=up]', '[data-quality=down]', '.wi-auto input']) {
        assert.ok(await page.locator(card + ' ' + selector).isVisible(), selector + ' renders in the Performance card')
      }
    }
    if (section === 'chat') assert.ok(await page.locator(card).getByRole('button', { name: 'Send' }).isVisible(), 'Chat renders its Send control')
  }
}

const browser = await chromium.launch({
  channel: 'chrome', args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist', '--use-angle=metal'],
})
try {
  for (const [width, height, touch] of [[1280, 800, false], [390, 844, true]]) {
    for (const [value, material] of [[0, 'liquid'], [2, 'flat']]) {
      const context = await browser.newContext({ viewport: { width, height }, hasTouch: touch, isMobile: touch })
      await context.routeWebSocket(/\/ws\?/, socket => socket.close().catch(() => {}))
      try {
        const page = await context.newPage()
        page.setDefaultTimeout(60000)
        const url = new URL(base)
        url.search = new URLSearchParams({ tap: '0', gfx: '3', planet: 'alpine', seed: '1' })
        await page.goto(url.href)
        await page.waitForFunction(() => window.mira?.shell && document.documentElement.dataset.boot === 'done')
        await setMaterial(page, value, material)
        await page.waitForTimeout(350)
        await cleanInk(page, '.mira-shell .galaxy-ui', touch ? '.lobby-menu-button' : '.lobby-gear')
        await page.evaluate(() => mira.shell.updateNotice.show('26.11.9999'))
        await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))))
        if (material === 'liquid') {
          await page.waitForFunction(() => document.querySelector('.update-banner')?.dataset.glassSurface === 'shader')
        }
        await cleanInk(page, '.mira-shell .galaxy-ui', '.update-banner')
        const bannerParity = await page.evaluate(() => {
          const banner = document.querySelector('.update-banner')
          const actions = [...banner.querySelectorAll('.update-banner-actions .liquid-glass')]
          const style = getComputedStyle(banner)
          const probe = document.createElement('div')
          probe.style.background = 'var(--interface-tint)'
          document.body.append(probe)
          const tint = getComputedStyle(probe).backgroundColor
          probe.remove()
          return {
            bannerSurface: banner.dataset.glassSurface ?? null,
            actionSurfaces: actions.map(a => a.dataset.glassSurface ?? null),
            backdrop: style.backdropFilter || style.webkitBackdropFilter,
            border: style.borderTopWidth,
            background: style.backgroundColor,
            tint,
          }
        })
        assert.deepEqual(bannerParity.actionSurfaces, [null], 'the Reload pill does not claim shader glass')
        if (material === 'liquid') {
          assert.equal(bannerParity.bannerSurface, 'shader', 'update banner uses the Liquid shader in Liquid mode')
        } else {
          assert.equal(bannerParity.backdrop, 'none', 'Flat update banner uses no backdrop filter')
          assert.equal(bannerParity.border, '0px', 'Flat update banner has no border')
          assert.equal(bannerParity.background, bannerParity.tint, 'Flat update banner matches --interface-tint')
        }
        await page.locator('.update-banner .update-dismiss').click()
        await page.locator('.update-banner').waitFor({ state: 'hidden' })
        await page.evaluate(() => { try { sessionStorage.removeItem('mira.update.dismissed') } catch {} })
        if (touch && !(await page.locator('.lobby-gear').isVisible())) await page.locator('.lobby-menu-button').click()
        await page.locator('.lobby-gear').click()
        await cleanInk(page, '#lobby-settings', '#lobby-settings .lobby-settings-close')
        await page.locator('#lobby-settings .lobby-settings-close').click()
        if (touch && !(await page.locator('.lobby-about').isVisible())) await page.locator('.lobby-menu-button').click()
        await page.locator('.lobby-about').click()
        await page.locator('.lobby-sheet[open] .welcome-ring-arrow').first().waitFor({ state: 'visible' })
        await cleanInk(page, '.lobby-sheet[open]', '.lobby-sheet[open] .welcome-ring-arrow')
        const welcomeParity = await page.evaluate(() => {
          const dots = [...document.querySelectorAll('.lobby-sheet[open] .welcome-ring-dot')]
          const arrows = [...document.querySelectorAll('.lobby-sheet[open] .welcome-ring-arrow')]
          const about = document.querySelector('.lobby-control.lobby-about.is-current')
          const probe = document.createElement('div')
          probe.style.background = 'var(--interface-tint)'
          document.body.append(probe)
          const tint = getComputedStyle(probe).backgroundColor
          probe.remove()
          return {
            dotSurfaces: dots.map(d => {
              const s = getComputedStyle(d)
              return { surface: d.dataset.glassSurface ?? null, backdrop: s.backdropFilter || s.webkitBackdropFilter }
            }),
            arrows: arrows.map(a => {
              const s = getComputedStyle(a)
              return { surface: a.dataset.glassSurface ?? null, backdrop: s.backdropFilter || s.webkitBackdropFilter }
            }),
            aboutCurrent: about ? {
              surface: about.dataset.glassSurface ?? null,
              visibility: getComputedStyle(about).visibility,
              shadow: getComputedStyle(about).boxShadow,
              bg: getComputedStyle(about).backgroundColor,
            } : null,
            tint,
          }
        })
        assert.ok(welcomeParity.dotSurfaces.every(d => d.surface === null && d.backdrop === 'none'), 'carousel pagination dots stay plain without shader surfaces or backdrop blur')
        assert.ok(welcomeParity.arrows.every(a => a.surface === null && a.backdrop === 'none'), 'Welcome carousel arrows stay plain without shader surfaces or backdrop blur')
        if (!touch) {
          assert.ok(welcomeParity.aboutCurrent, 'desktop Welcome sheet marks its dock button .is-current')
          // While a lobby sheet dialog is open, lobby-sheet.css hides .lobby-gear-dock and lobby.ts
          // scopes shader faces strictly to dialog[open], releasing hidden dock surfaces.
          assert.equal(welcomeParity.aboutCurrent.visibility, 'hidden', 'lobby dock hides while a lobby sheet dialog is open')
          if (material === 'liquid') assert.equal(welcomeParity.aboutCurrent.surface, null, 'hidden dock button releases its shader surface behind open modal sheet')
          else {
            assert.notEqual(welcomeParity.aboutCurrent.shadow, 'none', 'Flat .is-current dock button shows its on ring')
            assert.notEqual(welcomeParity.aboutCurrent.bg, welcomeParity.tint, 'Flat .is-current dock button uses the on fill')
          }
        }
        if (!touch && material === 'liquid') await lobbyMarkerOwnership(page)
        await page.keyboard.press('Escape')
        await page.evaluate(() => { mira.params.set('bots.count', 0); mira.shell.play(false, true) })
        await page.waitForFunction(() => mira.shell.playing && !mira.shell.transitioning)
        if (!touch && material === 'liquid') {
          assert.deepEqual(await page.evaluate(() => {
            const markers = ['owned', 'external', 'persistent'].map(key => markerProof[key].dataset.glassSurface ?? null)
            markerProof.test.remove()
            markerProof.spacer.remove()
            markerProof.persistent.remove()
            delete window.markerProof
            return markers
          }), [null, 'scroll', 'scroll'], 'entering a world releases lobby-owned faces and preserves gameplay markers')
        }
        if (touch) {
          await page.evaluate(() => mira.shell.returnToDriving())
          await cleanInk(page, '.mira-shell', '.touch-actions .glass-round:not([hidden])')
          await cleanInk(page, '.touch-controls', '.touch-actions .glass-round:not([hidden])')
          await cleanInk(page, '.mira-shell .hud-navigation', '.hud-navigation .inspector-toggle')
        }
        await page.evaluate(() => mira.shell.showPanels())
        if (touch) {
          const closePanels = await page.locator('.mira-shell > .world-inspector:not(.lobby-settings) .panels-close').evaluate(el => {
            const s = getComputedStyle(el)
            return { bg: s.backgroundColor, surface: el.dataset.glassSurface ?? null, shadow: s.textShadow }
          })
          assert.equal(closePanels.bg, 'rgba(0, 0, 0, 0)', 'Close panels stays bare without a button fill')
          assert.equal(closePanels.surface, null, 'Close panels never claims a shader glass surface')
          assert.notEqual(closePanels.shadow, 'none', 'Close panels keeps the world title drop shadow')
        }
        await railStates(page)
        if (!touch && material === 'liquid') {
          await page.evaluate(() => mira.shell.inspector.collapseAll())
          await page.setViewportSize({ width, height: 220 })
          try {
            await page.waitForFunction(() => document.querySelector(
              '.mira-shell > .world-inspector:not(.lobby-settings) .wi-cards > .wi-card[data-glass-surface="shader"]') &&
              document.querySelector('.mira-shell > .world-inspector:not(.lobby-settings) .wi-cards > canvas.rail-liquid-face'))
          } finally {
            await page.setViewportSize({ width, height })
          }
          const faces = await page.evaluate(() => {
            const root = document.documentElement
            const shell = document.querySelector('.mira-shell')
            const external = document.createElement('aside')
            external.dataset.glassSurface = 'scroll'
            shell.append(external)
            const probe = document.createElement('div')
            probe.style.background = 'var(--interface-tint)'
            shell.append(probe)
            const read = element => {
              const css = getComputedStyle(element)
              return [css.backgroundColor, css.backdropFilter || css.webkitBackdropFilter, css.borderTopColor, css.boxShadow]
            }
            const drive = root.getAttribute('data-drive-glass')
            const frost = shell.getAttribute('data-ui-frost')
            const gfx = root.getAttribute('data-gfx')
            try {
              return [['on', 'on', '3'], ['shed', 'on', '3'], ['on', 'off', '3'], ['on', 'on', '0']].map(([mode, budget, tier]) => {
                root.dataset.driveGlass = mode
                shell.dataset.uiFrost = budget
                root.dataset.gfx = tier
                return { mode, budget, tier, tint: getComputedStyle(probe).backgroundColor, external: read(external) }
              })
            } finally {
              external.remove()
              probe.remove()
              if (drive === null) root.removeAttribute('data-drive-glass')
              else root.setAttribute('data-drive-glass', drive)
              if (frost === null) shell.removeAttribute('data-ui-frost')
              else shell.setAttribute('data-ui-frost', frost)
              if (gfx === null) root.removeAttribute('data-gfx')
              else root.setAttribute('data-gfx', gfx)
            }
          })
          for (const { external, tint } of faces) {
            assert.equal(external[0], tint, 'scroll faces share the --interface-tint fallback in Liquid mode')
            assert.equal(external[1], 'none', 'scroll faces use no backdrop filter in Liquid mode')
            assert.equal(external[3], 'none', 'scroll faces use no box shadow in Liquid mode')
          }
        }
        await page.evaluate(() => mira.shell.requestPause())
        const pauseBar = '.mira-shell > .bottom-stack > .pause-actions'
        const pauseExit = pauseBar + ' .pause-exit'
        const layers = await cleanInk(page, pauseBar, pauseExit)
        assert.ok(layers.svg && layers.path && layers.span && (touch || layers.kbd), 'pause covers SVG, path, labels and desktop shortcut')
        if (material === 'flat') {
          const localFace = await page.locator(pauseBar).evaluate(bar => {
            const shot = getComputedStyle(bar.querySelector('.pause-shot'))
            const exit = getComputedStyle(bar.querySelector('.pause-exit'))
            return shot.backgroundColor !== exit.backgroundColor || shot.backgroundImage !== exit.backgroundImage
          })
          assert.equal(localFace, !touch, 'the keyboard shortcut gets its own Flat button face')
        }
        if (!touch) {
          await page.keyboard.press('Tab')
          await page.locator(pauseExit).focus()
          assert.ok(await page.locator(pauseExit).evaluate(el => el.matches(':focus-visible') &&
            getComputedStyle(el).outlineStyle !== 'none' && parseFloat(getComputedStyle(el).outlineWidth) > 0),
          'the pause Exit button retains its keyboard focus outline')
          await cleanInk(page, pauseBar, pauseExit)
        }
        await qualityFallback(page, material)
        console.log(width + 'x' + height, material, await page.evaluate(() => mira.game.backend), 'glass ink ok')
      } finally { await context.close() }
    }
  }
} finally { await browser.close() }
