/**
 * Issue 836: what a player on an older release sees when the room server seats them apart.
 * Frames for review at desktop and phone size, not a blocking check.
 *
 *   node tools/release-notice-shots.mjs <base url> <out dir>
 *
 * The room server's message is stood in for by the event the client raises on receiving it
 * (`mira:off-release`, src/net/index.ts), so no second deployment is needed. Each size takes the
 * lobby with the notice, then a world, where the notice is a toast with a Reload button (#902).
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5836/', out = '/tmp/mira-836'] = process.argv.slice(2)
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('release-notice-shots: deadline reached, giving up'); process.exit(2) }, 8 * 60 * 1000).unref()

const SIZES = [
  { name: 'desktop', viewport: { width: 1280, height: 800 }, touch: false },
  { name: 'phone', viewport: { width: 390, height: 844 }, touch: true },
  { name: 'phone-wide', viewport: { width: 844, height: 390 }, touch: true },
]
const CURRENT = '26.12.2310'
// The development server adds a "Lobby studies" button that players never get; keep it out of the frames.
const noDevTools = page => page.addStyleTag({ content: '.mira-logo-study-area { display: none !important }' })
const apart = page => page.evaluate(current => window.dispatchEvent(new CustomEvent('mira:off-release', { detail: { current } })), CURRENT)

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
let failed = false
try {
  for (const size of SIZES) {
    const context = await browser.newContext({ viewport: size.viewport, hasTouch: size.touch, isMobile: size.touch, deviceScaleFactor: 2 })
    const page = await context.newPage()
    page.on('pageerror', e => { failed = true; console.log(`${size.name} pageerror: ${e.message}`) })

    await page.goto(base)
    await page.waitForFunction(() => Boolean(window.mira?.shell), null, { timeout: 120000 })
    await page.waitForTimeout(2500)
    await noDevTools(page)
    await apart(page)
    await page.waitForSelector('.update-banner:not([hidden])', { timeout: 10000 })
    const words = await page.locator('.update-banner-summary').textContent()
    console.log(`${size.name} lobby notice: ${JSON.stringify(words)}`)
    if (!/other rooms/.test(words ?? '')) { failed = true; console.log(`${size.name}: the notice does not say why`) }
    await page.screenshot({ path: `${out}/notice-lobby-${size.name}.png` })

    await page.goto(`${base}?autoplay=1&world=archipelago.8526&gfx=2&room=notice-836-${size.name}-${Date.now()}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await page.waitForTimeout(2000)
    await noDevTools(page)
    // The pair shows that nothing already on screen moves when the notice appears.
    await page.screenshot({ path: `${out}/notice-play-${size.name}-before.png` })
    const placed = () => page.evaluate(() => [...document.querySelectorAll('.focus-hud .fh-read, .gear-selector, .shell-minimap, .touch-controls button')].map(el => { const r = el.getBoundingClientRect(); return `${Math.round(r.left)},${Math.round(r.top)},${Math.round(r.width)},${Math.round(r.height)}` }).join(' '))
    const before = await placed()
    await apart(page)
    // In a world the notice is said in one place (#902): the side panel's own row when the panel is
    // open and the row in view, otherwise a toast that fades, with the one tap back to the room.
    // Elements are matched, not words, so a rewording does not break this.
    await page.waitForFunction(() => document.querySelector('.toast-stack .toast-action') || document.querySelector('.rail-update[data-apart="true"]:not([hidden])'), null, { timeout: 10000 })
    await page.waitForTimeout(900)
    const toast = await page.locator('.toast-stack .toast-action').count() > 0
    const row = await page.evaluate(() => { const c = document.querySelector('.rail-update[data-apart="true"]'); if (!c || c.hidden) return ''; const r = c.getBoundingClientRect(); return r.width > 0 && r.right > 0 && r.left < innerWidth && r.top < innerHeight && c.checkVisibility({ opacityProperty: true, visibilityProperty: true }) ? c.textContent.trim() : '' })
    const said = toast ? await page.locator('.toast-stack').innerText() : row
    console.log(`${size.name} in play, ${toast ? 'toast' : 'side panel row'}: ${JSON.stringify(said)}`)
    if (!said.trim()) { failed = true; console.log(`${size.name}: the world was not told`) }
    // The notice must not lie over the readouts, and the tips it shares a band with must be out of its way.
    const over = !toast ? '' : await page.evaluate(() => {
      const l = document.querySelector('.toast-stack .toast-line[data-toast-key="apart"]').getBoundingClientRect()
      const hit = el => { const r = el.getBoundingClientRect(); return r.width > 0 && getComputedStyle(el).opacity !== '0' && getComputedStyle(el).visibility !== 'hidden' && r.left < l.right && r.right > l.left && r.top < l.bottom && r.bottom > l.top }
      return [...document.querySelectorAll('.focus-hud .fh-read, .hud-help, .gear-selector')].filter(hit).map(el => el.className).join(' | ')
    })
    if (over) { failed = true; console.log(`${size.name}: the notice lies over ${over}`) }
    const box = !toast ? null : await page.evaluate(() => { const r = document.querySelector('.toast-stack .toast-line[data-toast-key="apart"]').getBoundingClientRect(); return `${Math.round(r.width)}x${Math.round(r.height)} at ${Math.round(r.left)},${Math.round(r.top)}` })
    if (box) console.log(`${size.name} notice box: ${box}`)
    if (toast && row) { failed = true; console.log(`${size.name}: the notice is on screen twice`) }
    if (await placed() !== before) { failed = true; console.log(`${size.name}: something on screen moved when the notice appeared`) }
    // The words can be in the page and still be cut off: both buttons must be whole and on top.
    const tappable = !toast || await page.evaluate(() => {
      const line = document.querySelector('.toast-stack .toast-line[data-toast-key="apart"]')
      const whole = button => {
        if (!button || !line) return false
        const b = button.getBoundingClientRect(), l = line.getBoundingClientRect()
        const inside = b.width > 0 && b.left >= l.left && b.right <= l.right && b.top >= l.top && b.bottom <= l.bottom && b.right <= innerWidth && b.bottom <= innerHeight
        return inside && button.contains(document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2))
      }
      return whole(line?.querySelector('.toast-action')) && whole(line?.querySelector('.toast-close'))
    })
    if (!tappable) { failed = true; console.log(`${size.name}: a button in the world's notice is cut off or covered`) }
    await page.screenshot({ path: `${out}/notice-play-${size.name}.png` })
    await context.close()
  }
} finally {
  await browser.close()
}
console.log(failed ? 'RELEASE NOTICE SHOTS FAILED' : 'RELEASE NOTICE SHOTS OK')
process.exit(failed ? 1 : 0)
