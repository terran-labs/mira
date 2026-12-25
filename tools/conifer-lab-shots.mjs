/**
 * Conifer lab frames (issue 762). Starts a bare Vite server for conifer-lab.html, captures
 * each requested view in headless Chrome with WebGPU, stops the server it started.
 *
 *   tools/heavy.sh node tools/conifer-lab-shots.mjs /tmp/out 'form=fir&view=near&light=front' ...
 *
 * Writes <out>/<n>-<query>.png and prints the lab's report for each.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { spawn } from 'node:child_process'
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/conifer-lab', ...queries] = process.argv.slice(2)
// The lab has no game to ask which profile it runs, so there is no profile check here.
const size = process.env.SIZE === 'phone' ? { ...PHONE, deviceScaleFactor: 1 } : { viewport: { width: 1440, height: 900 } }
await mkdir(out, { recursive: true })
const root = fileURLToPath(new URL('..', import.meta.url))
const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening')
const port = probe.address().port
await new Promise(r => probe.close(r))
const server = spawn(process.execPath, [root + 'node_modules/vite/bin/vite.js', '--config', root + 'tools/conifer-lab.vite.mjs', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
  { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
console.log('vite pid', server.pid)
// Never leave the server behind: on the deadline or a signal, stop exactly this PID.
const stopServer = () => { if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM') }
setTimeout(() => { console.log('conifer-lab-shots: deadline'); stopServer(); process.exit(2) }, 6 * 60 * 1000).unref()
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopServer(); process.exit(1) })
let browser
try {
  const origin = `http://127.0.0.1:${port}`
  for (let i = 0; i < 80; i++) {
    try { if ((await fetch(origin + '/conifer-lab.html', { signal: AbortSignal.timeout(500) })).ok) break } catch {}
    await delay(250)
  }
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage(size)
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text().slice(0, 300)) })
  page.on('pageerror', e => console.log('[pageerror]', e.message))
  let n = 0
  for (const query of queries) {
    await page.goto(`${origin}/conifer-lab.html?${query}`)
    await page.waitForFunction(() => window.__conifer, null, { timeout: 120000 })
    await delay(400)
    const report = await page.evaluate(() => window.__conifer)
    const name = `${String(++n).padStart(2, '0')}-${query.replace(/[^a-z0-9=]+/gi, '_')}.png`
    await page.screenshot({ path: `${out}/${name}` })
    console.log(name, JSON.stringify(report))
  }
} finally {
  await browser?.close()
  stopServer()
}
