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
    await apart(page)
    // In a world the notice is a toast that fades, with the one tap back to the room (#902).
    await page.waitForSelector('.toast-stack .toast-action', { timeout: 10000 })
    await page.waitForTimeout(600)
    const said = await page.locator('.toast-stack').innerText()
    console.log(`${size.name} in play: ${JSON.stringify(said)}`)
    if (!/other rooms/.test(said) || !/Reload/.test(said)) { failed = true; console.log(`${size.name}: the world was not told`) }
    // The words can be in the page and still be cut off: the button must be whole and on top.
    const tappable = await page.evaluate(() => {
      const button = document.querySelector('.toast-stack .toast-action'), line = button?.closest('.toast-line')
      if (!button || !line) return false
      const b = button.getBoundingClientRect(), l = line.getBoundingClientRect()
      const inside = b.width > 0 && b.left >= l.left && b.right <= l.right && b.top >= l.top && b.bottom <= l.bottom && b.right <= innerWidth && b.bottom <= innerHeight
      return inside && document.elementFromPoint(b.left + b.width / 2, b.top + b.height / 2) === button
    })
    if (!tappable) { failed = true; console.log(`${size.name}: the button in the world is cut off or covered`) }
    await page.screenshot({ path: `${out}/notice-play-${size.name}.png` })
    await context.close()
  }
} finally {
  await browser.close()
}
console.log(failed ? 'RELEASE NOTICE SHOTS FAILED' : 'RELEASE NOTICE SHOTS OK')
process.exit(failed ? 1 : 0)
