/**
 * Matched desktop + phone WebGPU verification for issue #1589
 * (Direct ?planet=<id>&seed=<n> URL without &room= enters that exact world cleanly).
 *
 * Usage (via Nexus capture queue):
 *   node tools/planet-seed-1589-shots.mjs "$NEXUS_OUT" --url="$NEXUS_URL" --tag=before|after
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira1589', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const tag = flag('tag', 'after')
const baseUrl = flag('url', process.env.NEXUS_URL || '')

if (!baseUrl) {
  console.error('planet-seed-1589-shots: --url or NEXUS_URL is required')
  process.exit(2)
}

const VIEW = {
  desktop: { width: 1440, height: 900, dpr: 1, mobile: false, gfx: 3 },
  phone: { width: 390, height: 844, dpr: 2, mobile: true, gfx: 2 },
}

await mkdir(out, { recursive: true })

const report = []
const browser = await chromium.launch({
  channel: 'chrome',
  headless: true,
  args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
})

async function stateOf(page) {
  return page.evaluate(() => {
    const m = window.mira
    const p = m?.planets?.currentPlanet?.()
    return {
      href: location.href,
      boot: document.documentElement.dataset.boot ?? null,
      playing: Boolean(m?.shell?.playing),
      transitioning: Boolean(m?.shell?.transitioning),
      lobbyOpen: Boolean(document.querySelector('.mira-shell.galaxy-open')),
      planet: p?.id ?? null,
      seed: m?.params?.get?.('world.seed')?.value ?? null,
      alpineRelief: m?.params?.get?.('terrain.alpineRelief')?.value ?? null,
      room: new URL(location.href).searchParams.get('room'),
      world: new URL(location.href).searchParams.get('world'),
      backend: m?.game?.backend ?? null,
      tick: m?.game?.tick ?? 0,
    }
  })
}

try {
  for (const [size, cfg] of Object.entries(VIEW)) {
    const context = await browser.newContext({
      viewport: { width: cfg.width, height: cfg.height },
      deviceScaleFactor: cfg.dpr,
      isMobile: cfg.mobile,
      hasTouch: cfg.mobile,
    })
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })

    // 1. Direct ?planet=alpine&seed=373048 WITHOUT &room= and WITHOUT &autoplay=1
    const directUrl = `${baseUrl}?planet=alpine&seed=373048&gfx=${cfg.gfx}`
    await page.goto(directUrl, { waitUntil: 'domcontentloaded', timeout: 180000 })
    await page.waitForFunction(() => Boolean(window.mira?.shell), null, { timeout: 180000 })
    if (tag === 'after') {
      await page.waitForFunction(
        () => Boolean(window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game?.tick > 15),
        null,
        { timeout: 240000 },
      )
      await page.waitForTimeout(800)
    } else {
      // On before (release/beta-3601), it stops at the lobby; wait for boot + settled lobby so screenshot proves it.
      await page.waitForFunction(() => document.documentElement.dataset.boot === 'done', null, { timeout: 180000 })
      await page.keyboard.press('Shift')
      await page.waitForTimeout(2500)
    }
    const directState = await stateOf(page)
    const directFile = `alpine-seed-373048-${size}-${tag}.png`
    await page.screenshot({ path: `${out}/${directFile}` })
    const directRow = { case: 'direct-planet-seed', size, tag, file: directFile, ...directState, errors: errors.splice(0) }
    report.push(directRow)
    console.log(JSON.stringify(directRow))

    if (tag === 'after' && size === 'desktop') {
      // 2. Reload saved-pose resume check on the entered world
      await page.waitForTimeout(1800)
      await page.reload({ waitUntil: 'domcontentloaded', timeout: 180000 })
      await page.waitForFunction(
        () => Boolean(window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game?.tick > 15),
        null,
        { timeout: 240000 },
      )
      const resumeState = await stateOf(page)
      const resumeRow = { case: 'reload-resume', size, tag, ...resumeState, errors: errors.splice(0) }
      report.push(resumeRow)
      console.log(JSON.stringify(resumeRow))

      // 3. Explicit &room= without &autoplay=1 stays in lobby (unchanged behavior)
      const roomPage = await context.newPage()
      const roomErrors = []
      roomPage.on('pageerror', e => roomErrors.push(e.message))
      roomPage.on('console', m => { if (m.type() === 'error') roomErrors.push(m.text()) })
      await roomPage.goto(`${baseUrl}?planet=alpine&seed=373048&room=squad1589&gfx=${cfg.gfx}`, { waitUntil: 'domcontentloaded', timeout: 180000 })
      await roomPage.waitForFunction(() => document.documentElement.dataset.boot === 'done' && Boolean(window.mira?.shell), null, { timeout: 180000 })
      await roomPage.keyboard.press('Shift')
      await roomPage.waitForTimeout(1500)
      const roomState = await stateOf(roomPage)
      const roomRow = { case: 'with-room-lobby', size, tag, ...roomState, errors: roomErrors.splice(0) }
      report.push(roomRow)
      console.log(JSON.stringify(roomRow))
      await roomPage.close()
    }

    if (tag === 'after') {
      // 4. Plain / root lobby regression check (Desktop + Phone)
      const rootPage = await context.newPage()
      const rootErrors = []
      rootPage.on('pageerror', e => rootErrors.push(e.message))
      rootPage.on('console', m => { if (m.type() === 'error') rootErrors.push(m.text()) })
      await rootPage.goto(`${baseUrl}?gfx=${cfg.gfx}`, { waitUntil: 'domcontentloaded', timeout: 180000 })
      await rootPage.waitForFunction(() => document.documentElement.dataset.boot === 'done' && Boolean(window.mira?.shell), null, { timeout: 180000 })
      await rootPage.keyboard.press('Shift')
      await rootPage.waitForTimeout(1500)
      const rootState = await stateOf(rootPage)
      const rootFile = `plain-lobby-${size}-${tag}.png`
      await rootPage.screenshot({ path: `${out}/${rootFile}` })
      const rootRow = { case: 'plain-root-lobby', size, tag, file: rootFile, ...rootState, errors: rootErrors.splice(0) }
      report.push(rootRow)
      console.log(JSON.stringify(rootRow))
      await rootPage.close()
    }

    await context.close()
  }
} finally {
  await browser.close()
}

await writeFile(`${out}/report-${tag}.json`, JSON.stringify(report, null, 2))
const bad = []
for (const r of report) {
  if (r.errors.length > 0) bad.push(`${r.case}/${r.size}: errors=${r.errors.join('; ')}`)
  if (tag === 'before' && r.case === 'direct-planet-seed' && r.playing) {
    bad.push(`${r.case}/${r.size}: expected before baseline to stop at lobby`)
  }
  if (tag === 'after' && (r.case === 'direct-planet-seed' || r.case === 'reload-resume')) {
    if (!r.playing || r.planet !== 'alpine' || r.seed !== 373048 || r.alpineRelief !== 4 || !/^p-/.test(r.room || '')) {
      bad.push(`${r.case}/${r.size}: expected playing alpine seed 373048 relief 4 in p-* room, got ${JSON.stringify(r)}`)
    }
  }
  if (tag === 'after' && (r.case === 'plain-root-lobby' || r.case === 'with-room-lobby')) {
    if (r.playing) bad.push(`${r.case}/${r.size}: expected lobby, got playing=true`)
  }
}
console.log(`planet-seed-1589-shots (${tag}): ${report.length} checks, ${bad.length} failures`)
if (bad.length > 0) {
  console.error(bad.join('\n'))
  process.exit(1)
}
process.exit(0)
