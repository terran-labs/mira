/**
 * Issue 836: what a player on an older release sees when the room server seats them apart.
 * Frames for review at desktop and phone size, not a blocking check.
 *
 *   node tools/release-notice-shots.mjs <base url> <out dir>
 *
 * The room server's message is stood in for by the event the client raises on receiving it
 * (`mira:off-release`, src/net/index.ts), so no second deployment is needed. Each size takes the
 * lobby with the notice, then a world with the panels open, where the notice is a chip.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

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
    const context = await browser.newContext({ ...(size.touch ? PHONE : {}), viewport: size.viewport, deviceScaleFactor: 2 })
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
    await checkProfile(page, size.touch, 'release-notice-shots')
    await page.waitForTimeout(2000)
    await noDevTools(page)
    await apart(page)
    await page.keyboard.press('Escape')
    await page.waitForTimeout(1500)
    const chip = await page.locator('.rail-update').isVisible().catch(() => false)
    console.log(`${size.name} in play: chip visible ${chip}`)
    await page.screenshot({ path: `${out}/notice-play-${size.name}.png` })
    await context.close()
  }
} finally {
  await browser.close()
}
console.log(failed ? 'RELEASE NOTICE SHOTS FAILED' : 'RELEASE NOTICE SHOTS OK')
process.exit(failed ? 1 : 0)
