/**
 * World arch (#993): frames of the far view from its bench page, at desktop and phone size.
 *
 *   node tools/dev/world-arch/farview-capture.mjs <out-dir> [--only name1,name2]
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 *
 * Starts the dev server, records its process id, takes the frames, and stops that process.
 * Writes <out-dir>/<name>-<size>.png and <out-dir>/results.json (timings, counters and page errors
 * for each frame). Every wait has a limit.
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import path from 'node:path'

// On Nexus the capture runner starts the dev server and names the output folder.
const nexusUrl = process.env.NEXUS_URL
const out = path.resolve(process.env.NEXUS_OUT ?? process.argv[2] ?? 'farview-frames')
const onlyAt = process.argv.indexOf('--only')
const only = onlyAt > 0 ? process.argv[onlyAt + 1].split(',') : null
const port = 5600 + Math.floor(Math.random() * 300)
await mkdir(out, { recursive: true })

const A = 'near=alpine&nearSeed=4', D = 'near=desert&nearSeed=7'
const SHOTS = [
  // The two pairs asked for, painted and live.
  { name: 'alpine-into-desert-painted', query: `${A}&far=desert&farSeed=7&tier=0` },
  { name: 'alpine-into-desert-live', query: `${A}&far=desert&farSeed=7&tier=2` },
  { name: 'desert-into-tropic-painted', query: `${D}&far=archipelago&farSeed=3&tier=0` },
  { name: 'desert-into-tropic-live', query: `${D}&far=archipelago&farSeed=3&tier=2` },
  { name: 'alpine-into-moon-painted', query: `${A}&far=moon&farSeed=5&tier=0` },
  { name: 'alpine-into-moon-live', query: `${A}&far=moon&farSeed=5&tier=2` },
  // Desktop only from here: the other tier, the other worlds, and the states in between.
  { name: 'alpine-into-desert-lowrate', query: `${A}&far=desert&farSeed=7&tier=1`, desktop: true },
  { name: 'alpine-into-fire-live', query: `${A}&far=volcanic&farSeed=2&tier=2`, desktop: true },
  { name: 'alpine-into-glacial-live', query: `${A}&far=ice&farSeed=2&tier=2`, desktop: true },
  { name: 'alpine-into-mire-live', query: `${A}&far=swamp&farSeed=2&tier=2`, desktop: true },
  { name: 'desert-into-alpine-live', query: `${D}&far=alpine&farSeed=4&tier=2`, desktop: true },
  { name: 'close-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=11&side=2`, desktop: true },
  { name: 'close-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=11&side=2`, desktop: true },
  { name: 'oblique-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=24&side=17`, desktop: true },
  { name: 'oblique-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=24&side=17`, desktop: true },
  { name: 'before-ground-live', query: `${A}&far=desert&farSeed=7&tier=2&hold=1`, desktop: true, hold: true },
  { name: 'before-ground-painted', query: `${A}&far=desert&farSeed=7&tier=0&hold=1`, desktop: true, hold: true },
  { name: 'fill-half-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=0.5`, desktop: true },
  { name: 'fill-full-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=1`, desktop: true },
  { name: 'fill-full-painted', query: `${A}&far=desert&farSeed=7&tier=0&dist=9&side=0&fill=1`, desktop: true },
  { name: 'dissolve-half-live', query: `${A}&far=desert&farSeed=7&tier=2&dist=9&side=0&fill=1&dissolve=0.5`, desktop: true },
  { name: 'bench-site-live', query: `${A}&far=desert&farSeed=7&tier=2&farSite=bench`, desktop: true },
  { name: 'after-change-live', query: `${A}&far=desert&farSeed=7&tier=2&change=archipelago:3`, desktop: true },
  { name: 'sliced-live', query: `${A}&far=desert&farSeed=7&tier=2&noworker=1`, desktop: true },
].filter(s => !only || only.includes(s.name))
const SIZES = [{ label: 'desktop', width: 1280, height: 800 }, { label: 'phone', width: 390, height: 844 }]
// A phone-sized window is not a phone page: the game calls a page a phone by its user agent (src/core/device.ts).
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let serverLog = ''
server?.stdout.on('data', d => { serverLog += d })
server?.stderr.on('data', d => { serverLog += d })
const results = { port, serverPid, frames: [], failures: [] }
let browser
try {
  const base = `${nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`}/src/world/arch/farViewHarness.html`
  const deadline = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > deadline) throw new Error('dev server did not start in 60 s:\n' + serverLog)
    await new Promise(r => setTimeout(r, 400))
  }
  // Chrome: over CDP at $NEXUS_CDP if set, else the binary at $NEXUS_CHROME or $CHROME_PATH, else the installed Chrome.
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  for (const size of SIZES) {
    const phone = size.label === 'phone'
    const ctx = await browser.newContext(phone ? { viewport: { width: size.width, height: size.height }, hasTouch: true, isMobile: true, deviceScaleFactor: 2, userAgent: PHONE_AGENT } : { viewport: size })
    for (const shot of SHOTS) {
      // On a phone the tier is the level's own (High here), never forced: only the painted takes are phone takes.
      if (phone && (shot.desktop || !shot.query.includes('tier=0'))) continue
      const query = phone ? shot.query.replace('&tier=0', '&level=3') : shot.query
      const page = await ctx.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') errors.push(`${m.type()}: ${m.text()}`) })
      const file = path.join(out, `${shot.name}-${size.label}.png`)
      const row = { name: shot.name, size: size.label, file, ok: false }
      try {
        await page.goto(`${base}?${query}`, { timeout: 60000 })
        if (shot.hold) { await page.waitForFunction(() => window.farViewBench?.stats?.paints + window.farViewBench?.stats?.renders > 0, null, { timeout: 60000 }); await page.waitForTimeout(2500) }
        else await page.waitForFunction(() => window.farViewBench?.settled === true, null, { timeout: 90000 })
        if (phone) {
          const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
          const bench = await page.evaluate(() => ({ profile: window.farViewBench.profile, tier: window.farViewBench.tier }))
          if (profile !== 'mobile' || bench.profile !== 'mobile' || bench.tier !== 0) throw new Error(`not a phone page: profile ${profile}, bench ${JSON.stringify(bench)}`)
        }
        await page.screenshot({ path: file })
        Object.assign(row, await page.evaluate(() => window.farViewBench), { ok: true })
      } catch (e) {
        row.error = String(e)
        try { Object.assign(row, { bench: await page.evaluate(() => window.farViewBench) }) } catch { /* page gone */ }
        try { await page.screenshot({ path: file.replace('.png', '-FAILED.png') }) } catch { /* nothing to show */ }
        results.failures.push(`${shot.name} ${size.label}: ${row.error}`)
      }
      row.pageErrors = errors.slice(0, 20)
      results.frames.push(row)
      console.log(`${row.ok ? 'FRAME' : 'FAILED'} ${shot.name} ${size.label}${errors.length ? ` (${errors.length} page messages)` : ''}`)
      await page.close()
    }
    await ctx.close()
  }
} catch (e) {
  results.failures.push(String(e))
  console.log('FAILED capture: ' + e)
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  await writeFile(path.join(out, 'results.json'), JSON.stringify(results, null, 2))
}
process.exit(results.failures.length ? 1 : 0)
