// Opening Welcome or Updates brings the name into view over the sheet, wherever the player had
// swiped, and closing it leaves the view where the name reads well (Galaxy.frameName). Bug
// caught (the owner, on an iPhone, 22 November 2026): swiped above the galaxy, the name was off
// the top of the screen behind Updates and still gone after closing it.
// Checked on a phone upright and on its side and a desktop, with motion and with reduced motion.
//   MIRA_URL=http://127.0.0.1:5173/ tools/heavy.sh node tests/ui/lobby-sheet-name.mjs
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium, webkit } from 'playwright-core'
import assert from 'node:assert/strict'

const base = process.env.MIRA_URL ?? 'http://127.0.0.1:5173/'
const sizes = [
  ['phone', webkit, { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true }],
  ['phone-landscape', webkit, { viewport: { width: 844, height: 390 }, hasTouch: true, isMobile: true }],
  ['desktop', chromium, { viewport: { width: 1440, height: 900 } }],
  ['desktop, reduced motion', chromium, { viewport: { width: 1440, height: 900 }, reducedMotion: 'reduce' }],
]
const arrived = page => page.waitForFunction(() => {
  const g = window.mira?.shell?.galaxy
  return document.documentElement.dataset.boot === 'done' && g && !g.opening && !g.returningHome && !document.documentElement.dataset.opening
}, null, { timeout: 180000 })
const view = page => page.evaluate(() => {
  const g = window.mira.shell.galaxy, panel = document.querySelector('dialog.lobby-sheet[open] .lobby-sheet-panel')?.getBoundingClientRect()
  return { pitch: g.pitch, distance: g.distance, want: g.freshPose(), box: g.wordmarkScreenBox(), shown: g.markShown, panelTop: panel?.top ?? null, w: innerWidth, h: innerHeight }
})
const rect = selector => page => page.locator(selector).evaluate(el => {
  const r = el.getBoundingClientRect()
  return { left: r.left, top: r.top, right: r.right, bottom: r.bottom, width: r.width, height: r.height }
})
const inside = (r, w, h, label) => {
  assert.ok(r.width > 1 && r.height > 1, `${label}: rendered (${JSON.stringify(r)})`)
  assert.ok(r.left >= -1 && r.top >= -1 && r.right <= w + 1 && r.bottom <= h + 1, `${label}: inside ${w}x${h} (${JSON.stringify(r)})`)
}
const clear = (a, b, label) => {
  const gapX = Math.min(a.right, b.right) - Math.max(a.left, b.left)
  const gapY = Math.min(a.bottom, b.bottom) - Math.max(a.top, b.top)
  assert.ok(gapX <= 1 || gapY <= 1, `${label}: must not overlap (${JSON.stringify(a)} vs ${JSON.stringify(b)})`)
}
function whole(v, what) {
  const tag = `${what} ${JSON.stringify(v)}`
  assert.ok(Math.abs(v.pitch - v.want.pitch) < 1e-3 && Math.abs(v.distance / v.want.distance - 1) < 1e-3, `${what}: at the arrival tilt and distance ${tag}`)
  assert.ok(v.shown > 0.99, `${what}: the name is lit ${tag}`)
  assert.ok(v.box && v.box.x >= 0 && v.box.y >= 0 && v.box.x + v.box.width <= v.w && v.box.y + v.box.height <= v.h, `${what}: the name is whole on screen ${tag}`)
}
async function centeredRows(page, selector, name) {
  const rows = await page.locator(selector).evaluate(nav => {
    const bounds = nav.getBoundingClientRect()
    const center = (bounds.left + bounds.right) / 2
    const rows = new Map()
    for (const child of nav.children) {
      const box = child.getBoundingClientRect()
      const key = Math.round((box.top + box.bottom) / 2)
      const row = rows.get(key)
      rows.set(key, row ? [Math.min(row[0], box.left), Math.max(row[1], box.right)] : [box.left, box.right])
    }
    return [...rows.values()].map(([left, right]) => (left + right) / 2 - center)
  })
  assert.ok(rows.length && rows.every(offset => Math.abs(offset) < 2), `${name}: ${selector} rows are centered (${rows})`)
}
/** The lobby's player count: true shown, false hidden, null when this build shows none. */
const footerShown = page => page.evaluate(() => {
  const el = document.querySelector('.galaxy-ui > .galaxy-totals-footer')
  if (!el || !el.getClientRects().length) return null
  const cs = getComputedStyle(el)
  return cs.visibility !== 'hidden' && Number(cs.opacity) > 0.99
})
const browsers = new Map()
try {
  for (const [name, engine, options] of sizes) {
    if (!browsers.has(engine)) browsers.set(engine, await (engine === chromium ? engine.launch({ channel: 'chrome', headless: true }) : engine.launch()))
    const page = await browsers.get(engine).newPage(options)
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    await page.goto(`${base}?room=lobby-sheet-name-${Date.now()}`)
    await arrived(page); await page.waitForTimeout(1200)
    const phone = options.viewport.width <= 600 || options.viewport.height <= 500
    for (const sheet of ['updatesSheet', 'aboutSheet', 'keepSheet']) {
      // Swipe up over the galaxy until the name is off the top of the screen.
      const c = await page.locator('.galaxy-canvas').boundingBox()
      await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.2); await page.mouse.down()
      await page.mouse.move(c.x + c.width * 0.5, c.y + c.height * 0.95, { steps: 12 }); await page.mouse.up()
      await page.waitForTimeout(800)
      await page.evaluate(s => window.mira.shell.openLobbySheet(window.mira.shell[s]), sheet)
      await page.waitForFunction(() => {
        const g = window.mira.shell.galaxy, want = g.freshPose()
        return Math.abs(g.pitch - want.pitch) < 1e-3 && Math.abs(g.distance / want.distance - 1) < 1e-3 && g.markShown > 0.99
      }, null, { timeout: 10000 })
      await page.evaluate(() => new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r))))
      const open = await view(page)
      whole(open, `${name}, ${sheet} open`)
      assert.ok(open.box.y <= 32, `${name}, ${sheet} open: the name sits at the full top of the screen (${JSON.stringify(open.box)})`)
      assert.ok(open.panelTop !== null && open.box.y + open.box.height <= open.panelTop + 1, `${name}, ${sheet} open: the name stands above the sheet ${JSON.stringify(open)}`)
      // The player count steps aside under a sheet, where it read over captions (#758).
      assert.equal(await footerShown(page), false, `${name}, ${sheet} open: the player count is hidden`)
      const close = await rect('dialog.lobby-sheet[open] .lobby-sheet-close')(page)
      inside(close, open.w, open.h, `${name}, ${sheet}: close`)
      assert.ok(close.width >= 44 && close.height >= 44, `${name}, ${sheet}: close is a full touch target`)
      if (sheet === 'updatesSheet') {
        await page.locator('dialog.lobby-sheet-updates[open] .updates-days').waitFor({ state: 'visible', timeout: 15000 })
        const logoBottom = open.box.y + open.box.height
        const githubBox = await rect('dialog.lobby-sheet-updates[open] .updates-github')(page)
        const closeBox = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-close')(page)
        const titleBefore = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-title')(page)
        inside(githubBox, open.w, open.h, `${name}: All releases link`)
        inside(closeBox, open.w, open.h, `${name}: Updates close button`)
        clear(githubBox, closeBox, `${name}: All releases vs close`)
        assert.ok(githubBox.top >= logoBottom - 1 && closeBox.top >= logoBottom - 1, `${name}: controls sit below the Mira logo (logoBottom=${logoBottom}, github=${githubBox.top}, close=${closeBox.top})`)
        if (phone) {
          const textBox = await rect('dialog.lobby-sheet-updates[open] .updates-github-text')(page)
          inside(textBox, open.w, open.h, `${name}: All releases label`)
          assert.ok(githubBox.top - logoBottom <= 16 && closeBox.top - logoBottom <= 16, `${name}: All releases (${githubBox.top}) and X (${closeBox.top}) sit close to the Mira logo (${logoBottom})`)
          const scrolled = await page.evaluate(() => {
            const body = document.querySelector('dialog.lobby-sheet-updates[open] .lobby-sheet-body')
            body.scrollTop = 120
            return body.scrollTop
          })
          await page.waitForTimeout(50)
          assert.ok(scrolled > 40, `${name}: updates sheet body scrolled (${scrolled})`)
          const titleAfter = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-title')(page)
          const githubAfter = await rect('dialog.lobby-sheet-updates[open] .updates-github')(page)
          const closeAfter = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-close')(page)
          assert.ok(titleAfter.top < titleBefore.top - 40, `${name}: Updates heading scrolls inside contents (${titleBefore.top} -> ${titleAfter.top})`)
          assert.ok(Math.abs(githubAfter.top - githubBox.top) < 1 && Math.abs(closeAfter.top - closeBox.top) < 1, `${name}: All releases and X stay pinned on scroll`)
        } else {
          const scrolled = await page.evaluate(() => {
            const list = document.querySelector('dialog.lobby-sheet-updates[open] .about-updates')
            list.scrollTop = 200
            return list.scrollTop
          })
          await page.waitForTimeout(50)
          assert.ok(scrolled > 40, `${name}: updates list scrolled (${scrolled})`)
          const titleAfter = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-title')(page)
          const githubAfter = await rect('dialog.lobby-sheet-updates[open] .updates-github')(page)
          const closeAfter = await rect('dialog.lobby-sheet-updates[open] .lobby-sheet-close')(page)
          assert.ok(Math.abs(titleAfter.top - titleBefore.top) < 1 && Math.abs(githubAfter.top - githubBox.top) < 1 && Math.abs(closeAfter.top - closeBox.top) < 1, `${name}: Updates header stays fixed while contents scroll`)
        }
      } else {
        const body = page.locator('dialog.lobby-sheet[open] .lobby-sheet-body')
        const before = await body.boundingBox()
        // The X may stand beside the name, above the scroll region (#758), but never on it.
        const b = open.box
        assert.ok(close.right <= b.x || close.left >= b.x + b.width || close.bottom <= b.y || close.top >= b.y + b.height, `${name}, ${sheet}: close clear of the wordmark ${JSON.stringify({ close, box: b })}`)
        // The X stands immediately above the scroll region, the right end of its drawn stroke on the
        // right edge of the content below (the body's content box), its whole button on screen (#758).
        const column = await body.evaluate(el => { const r = el.getBoundingClientRect(), cs = getComputedStyle(el); return r.right - parseFloat(cs.paddingRight) })
        const ink = await page.locator('dialog.lobby-sheet[open] .lobby-sheet-close svg').evaluate(svg => {
          const r = svg.getBoundingClientRect(), path = svg.querySelector('path'), b = path.getBBox(), k = r.width / svg.viewBox.baseVal.width
          return r.left + (b.x + b.width) * k + parseFloat(getComputedStyle(path).strokeWidth) * k / 2
        })
        assert.ok(close.bottom <= before.y + 1 && close.bottom >= before.y - 2 && Math.abs(ink - column) <= 1, `${name}, ${sheet}: close is immediately above the scroller, its stroke ending on the content's right edge (${ink.toFixed(1)} vs ${column})`)
        assert.ok(close.right <= open.w && close.top >= 0, `${name}, ${sheet}: the whole close button is on screen`)
        if (sheet === 'aboutSheet') {
          // Each machine's name on one line: HOVERCRAFT broke as HOVERCRAF / T on a phone (#758).
          const lines = await page.locator('dialog.lobby-sheet-about[open] .welcome-cards li > strong').evaluateAll(els => els.map(el => {
            const range = document.createRange(); range.selectNodeContents(el)
            return { text: el.textContent, lines: new Set([...range.getClientRects()].filter(r => r.width > 0).map(r => Math.round(r.top))).size }
          }))
          assert.ok(lines.length === 3 && lines.every(l => l.lines === 1), `${name}: machine names stay on one line ${JSON.stringify(lines)}`)
        }
        if (sheet === 'keepSheet') {
          await centeredRows(page, '.keep-actions', name)
          await centeredRows(page, '.keep-newsletter-card .policy-links', name)
        }
        const scroll = await body.evaluate(el => {
          el.scrollTop = el.scrollHeight
          return { position: el.scrollTop, max: el.scrollHeight - el.clientHeight }
        })
        assert.ok(scroll.max < 1 || scroll.position >= scroll.max - 1, `${name}, ${sheet}: bottom remains reachable`)
        assert.deepEqual(await rect('dialog.lobby-sheet[open] .lobby-sheet-close')(page), close, `${name}, ${sheet}: close stays pinned when scrolling`)
      }
      await page.keyboard.press('Escape'); await page.waitForTimeout(250)
      // Closed: the view is already there; only the name's own settle from over the sheet remains.
      whole(await view(page), `${name}, ${sheet} just closed`)
      await page.waitForTimeout(900)
      assert.notEqual(await footerShown(page), false, `${name}, ${sheet} closed: the player count is back`)
    }
    assert.deepEqual(errors, [], `${name}: no page errors`)
    console.log(`${name}: ok`)
    await page.close()
  }
} finally { for (const browser of browsers.values()) await browser.close() }
