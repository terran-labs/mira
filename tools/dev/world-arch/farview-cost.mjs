/**
 * World arch (#993): what the far view costs, on this computer.
 *
 *   node tools/dev/world-arch/farview-cost.mjs <out-dir> [--level 3] [--near alpine] [--far desert] [--at 60,25,8] [--samples 24] [--part ring|drive|phone]
 *
 * Opens farview-cost.html, which does the measuring and says how, at 1920 x 1080 (a phone's page for --part phone), and prints its lines:
 * one a case (off, painted, low rate, low rate at 512 across, live, live without the shade of its hills, and
 * live with a flat ground, with the ring in view at each distance), what the ground's shader and that shade take there, one a way to draw the drive on past the ring,
 * one for a repaint and one for what all forms hold. Also a still of each view that was measured (25m.png,
 * drive-0.png and so on, in the lines' order), and cost.json.
 *
 * With $NEXUS_URL set it uses that server and starts none; with $NEXUS_OUT set it writes there.
 * Otherwise it starts the dev server, records its process id and stops that process at the end.
 * The LOAD line is the machine's load before and after: above its core count the times are not numbers to report.
 *
 * --part phone is what a phone pays: the opening off, painted without its surface and with it, into each world of
 * --far (desert,moon). Here it runs in a phone's own page, 412 x 915, to see that it works. Its times are this computer's.
 *
 * On a phone, open the page itself:
 *   <the dev server's address>/tools/dev/world-arch/farview-cost.html?part=phone&level=3
 */
import { chromium } from 'playwright-core'
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import os from 'node:os'
import path from 'node:path'

const args = process.argv.slice(2), options = new URLSearchParams()
for (const name of ['level', 'near', 'far', 'at', 'samples', 'part']) { const i = args.indexOf(`--${name}`); if (i >= 0) options.set(name, args.splice(i, 2)[1]) }
const out = path.resolve(process.env.NEXUS_OUT ?? args[0] ?? 'farview-cost')
const nexusUrl = process.env.NEXUS_URL, port = 5600 + Math.floor(Math.random() * 300)
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const SCREEN = options.get('part') === 'phone' ? { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : { viewport: { width: 1920, height: 1080 } }
const LIMIT_MS = 15 * 60000, sleep = ms => new Promise(r => setTimeout(r, ms))
await mkdir(out, { recursive: true })

const server = nexusUrl ? null : spawn(process.execPath, ['node_modules/vite/bin/vite.js', '--port', String(port), '--strictPort', '--host', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'] })
const serverPid = server?.pid
let log = '', browser, result = { done: false, failed: 'nothing was measured', lines: [] }
server?.stdout.on('data', d => { log += d })
server?.stderr.on('data', d => { log += d })
const load = [os.loadavg()[0]]
try {
  const base = nexusUrl ? nexusUrl.replace(/\/$/, '') : `http://127.0.0.1:${port}`, up = Date.now() + 60000
  for (;;) {
    try { if ((await fetch(base)).ok) break } catch { /* not up yet */ }
    if (Date.now() > up) throw new Error('the dev server did not answer in 60 s:\n' + log.slice(-2000))
    await sleep(400)
  }
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  browser = process.env.NEXUS_CDP ? await chromium.connectOverCDP(process.env.NEXUS_CDP) : await chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--enable-webgpu-developer-features', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
  const page = await (await browser.newContext(SCREEN)).newPage(), errors = new Set()
  page.on('pageerror', e => errors.add(e.message))
  // A finished build's own server forbids showing the game inside another page, which is how this page runs it.
  await page.route(url => url.pathname === '/', async route => {
    const response = await route.fetch(), headers = { ...response.headers() }
    delete headers['x-frame-options']
    await route.fulfill({ response, headers })
  })
  await page.exposeFunction('takeStill', async name => { await sleep(1500); await page.screenshot({ path: path.join(out, `${name}.png`) }) })
  await page.goto(`${base}/tools/dev/world-arch/farview-cost.html?${options}`, { timeout: 60000 })
  let told = 0
  const by = Date.now() + LIMIT_MS
  for (;;) {
    result = await page.evaluate(() => window.farCost && { ...window.farCost }) ?? result
    for (; told < result.lines.length; told++) console.log(result.lines[told])
    if (result.done) break
    if (Date.now() > by) throw new Error(`not done after ${LIMIT_MS / 60000} minutes`)
    await sleep(2000)
  }
  for (const text of errors) console.log(`PAGE ${text.slice(0, 300)}`)
} catch (e) {
  result.failed = String(e)
  console.log(`FAILED ${e}`)
} finally {
  await browser?.close().catch(() => {})
  // Stop the one process this script started, by its recorded id.
  if (serverPid) try { process.kill(serverPid) } catch { /* already gone */ }
  load.push(os.loadavg()[0])
  console.log(`LOAD ${load.map(v => v.toFixed(1)).join(' before, ')} after, on ${os.cpus().length} cores${Math.max(...load) > os.cpus().length ? ': TOO BUSY, do not report these times' : ''}`)
  await writeFile(path.join(out, 'cost.json'), JSON.stringify({ ...result, load }, null, 2))
}
process.exit(result.failed ? 1 : 0)
