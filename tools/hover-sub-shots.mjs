/**
 * Frames of the vehicle lab's hover to submarine study (#373), for review: every scheme at
 * 0, 50 and 100 % from the front and rear three quarter, in Surface and Underwater lighting,
 * at desktop and phone size. A capture for review, not a blocking check.
 *
 *   tools/heavy.sh node tools/hover-sub-shots.mjs http://127.0.0.1:5295/ /tmp/pico/hover-sub-295 [desktop,phone] [surface,underwater] [mantle,dive,veil,lantern] [views] [morphs]
 *
 * `views` is a list of `name:azimuth:elevation[:distance scale]` (default `front:36:17,rear:-144:19`) and
 * `morphs` a list of percentages (default `0,50,100`), for a closer or a different look.
 *
 * Writes `<out>/<size>/<env>-<scheme>-<view>-<percent>.png`, one contact sheet per size,
 * lighting and scheme (`<out>/sheet-<size>-<env>-<scheme>.png`: one row per view, front first;
 * 0, 50 and 100 % left to right), and `<out>/<size>/panel-*.png` with the lab's own controls on show.
 * Exits non zero on any page error or console error.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { PHONE } from './lib/phone-page.mjs'

const [base = 'http://127.0.0.1:5295/', out = '/tmp/pico/hover-sub-295', sizesArg = 'desktop,phone', envsArg = 'surface,underwater', schemesArg = 'mantle,dive,veil,lantern', viewsArg = 'front:36:13,rear:-144:15', morphsArg = '0,50,100'] = process.argv.slice(2)
const SIZES = { desktop: { width: 1440, height: 900, dist: 7 }, phone: { width: 390, height: 844, dist: 14 } }
const SCHEMES = ['mantle', 'dive', 'veil', 'lantern']
const VIEWS = Object.fromEntries(viewsArg.split(',').map(v => { const [name, az, el, scale = 1] = v.split(':'); return [name, [Number(az), Number(el), Number(scale)]] }))
const MORPHS = morphsArg.split(',').map(Number)
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('hover-sub-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const browser = await chromium.launch({
  channel: 'chrome', headless: true,
  args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
})
const errors = []
try {
  for (const size of sizesArg.split(',')) {
    const { width, height, dist } = SIZES[size]
    const dir = join(out, size)
    mkdirSync(dir, { recursive: true })
    // The lab has no game to ask which profile it runs, so there is no profile check here.
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: { width, height }, deviceScaleFactor: 1 })
    page.on('pageerror', e => errors.push(`${size}: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`${size}: console: ${m.text()}`) })
    const open = async query => {
      await page.goto(new URL(`vehicle-lab.html?vehicle=hover-sub-morph&${query}`, base).href)
      await page.waitForFunction(() => window.vehicleLab?.ready, null, { timeout: 90000 })
      // The dev server's own "New build available" button is not part of the lab.
      await page.addStyleTag({ content: '#mira-build-notice{display:none!important}' })
    }

    await open('still=1')
    console.log(size, 'backend', await page.evaluate(() => window.vehicleLab.stats().backend))
    for (const env of envsArg.split(',')) for (const scheme of schemesArg.split(',')) {
      const tiles = []
      for (const [view, [az, el, scale]] of Object.entries(VIEWS)) for (const morph of MORPHS) {
        await page.evaluate(async ({ env, scheme, morph, az, el, dist }) => {
          const lab = window.vehicleLab
          lab.control('sub.underwater', env === 'underwater')
          lab.control('sub.scheme', scheme)
          lab.control('sub.morph', morph)
          lab.orbit(az, el, dist)
          await lab.frames(40)
        }, { env, scheme: SCHEMES.indexOf(scheme), morph, az, el, dist: dist * scale })
        const path = join(dir, `${env}-${scheme}-${view}-${String(morph).padStart(3, '0')}.png`)
        await page.screenshot({ path })
        tiles.push({ path, label: `${scheme} ${env} ${view} ${morph}%` })
      }
      // Contact sheet: the six frames in a grid, drawn by a blank page and photographed.
      const sheet = await browser.newPage({ viewport: { width: MORPHS.length * (Math.round(width * (size === 'phone' ? 1 : .5)) + 4) + 4, height: Object.keys(VIEWS).length * (Math.round(height * (size === 'phone' ? 1 : .5)) + 4) + 4 } })
      const cell = `width:${Math.round(width * (size === 'phone' ? 1 : .5))}px;height:${Math.round(height * (size === 'phone' ? 1 : .5))}px`
      await sheet.setContent(`<body style="margin:4px;background:#111;display:grid;grid-template-columns:repeat(${MORPHS.length},auto);gap:4px">${tiles.map(t => `<div style="position:relative;${cell}"><img style="${cell}" src="data:image/png;base64,${readFileSync(t.path).toString('base64')}"><span style="position:absolute;left:6px;top:4px;font:12px ui-monospace,monospace;color:#fff;background:#0009;padding:2px 6px;border-radius:4px">${t.label}</span></div>`).join('')}</body>`)
      const path = join(out, `sheet-${size}-${env}-${scheme}.png`)
      await sheet.screenshot({ path })
      await sheet.close()
      console.log(path)
    }

    // The lab's own controls: the panel over the view, with a scheme half way and fully morphed.
    await open('scheme=dive&morph=50&env=underwater')
    await page.evaluate(() => window.vehicleLab.frames(30))
    await page.screenshot({ path: join(dir, 'panel-dive-50-underwater.png') })
    await open('scheme=mantle&morph=100&env=surface')
    await page.evaluate(() => window.vehicleLab.frames(30))
    await page.screenshot({ path: join(dir, 'panel-mantle-100-surface.png') })
    console.log(join(dir, 'panel-*.png'))
    await page.close()
  }
} finally { await browser.close() }
if (errors.length) { console.error(`PAGE ERRORS (${errors.length})`, errors.slice(0, 12)); process.exit(1) }
console.log('no page or console errors')
