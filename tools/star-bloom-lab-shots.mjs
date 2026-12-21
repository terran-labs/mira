/**
 * Star-bloom lab frames and clips (issue 802 study). Starts a bare Vite server for
 * star-bloom-lab.html, captures in headless Chrome with WebGPU, stops the server it started.
 *
 *   tools/heavy.sh node tools/star-bloom-lab-shots.mjs /tmp/out name=view=day name2=view=dusk ...
 *   tools/heavy.sh node tools/star-bloom-lab-shots.mjs /tmp/out clip:name=view=motion
 *
 * A plain entry writes <out>/<name>.png. A `clip:` entry steps the lab through five seconds at
 * 30 frames a second (each frame drawn at its exact time, so machine load cannot change the
 * motion), writes the frames to <out>/<name>-frames and prints the ffmpeg line to join them.
 */
import { spawn } from 'node:child_process'
import { mkdir } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const [out = '/tmp/star-bloom-lab', ...jobs] = process.argv.slice(2)
const size = process.env.SIZE === 'phone' ? { width: 390, height: 844 } : { width: 1440, height: 900 }
await mkdir(out, { recursive: true })
const root = fileURLToPath(new URL('..', import.meta.url))
const probe = createServer(); probe.listen(0, '127.0.0.1'); await once(probe, 'listening')
const port = probe.address().port
await new Promise(r => probe.close(r))
const server = spawn(process.execPath, [root + 'node_modules/vite/bin/vite.js', '--config', root + 'tools/star-bloom-lab.vite.mjs', '--port', String(port), '--strictPort', '--host', '127.0.0.1'],
  { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] })
console.log('vite pid', server.pid)
// Never leave the server behind: on the deadline or a signal, stop exactly this PID.
const stopServer = () => { if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM') }
setTimeout(() => { console.log('star-bloom-lab-shots: deadline'); stopServer(); process.exit(2) }, 25 * 60 * 1000).unref()
for (const sig of ['SIGTERM', 'SIGINT']) process.once(sig, () => { stopServer(); process.exit(1) })
let browser
try {
  const origin = `http://127.0.0.1:${port}`
  for (let i = 0; i < 160; i++) {
    try { if ((await fetch(origin + '/star-bloom-lab.html', { signal: AbortSignal.timeout(500) })).ok) break } catch {}
    await delay(250)
  }
  browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  const page = await browser.newPage({ viewport: size })
  page.on('console', m => { if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text().slice(0, 600)) })
  page.on('pageerror', e => console.log('[pageerror]', e.message))
  for (const job of jobs) {
    const clip = job.startsWith('clip:')
    const [name, ...rest] = (clip ? job.slice(5) : job).split('=')
    const query = rest.join('=')
    await page.goto(`${origin}/star-bloom-lab.html?${query}`)
    await page.waitForFunction(() => window.__starBloom, null, { timeout: 300000 })
    await delay(400)
    console.log(name, JSON.stringify(await page.evaluate(() => window.__starBloom)))
    if (!clip) { await page.screenshot({ path: `${out}/${name}.png` }); continue }
    const frames = `${out}/${name}-frames`
    await mkdir(frames, { recursive: true })
    for (let f = 0; f < 150; f++) {
      await page.evaluate(t => window.__starBloomFrame(t), f / 30)
      await page.screenshot({ path: `${frames}/${String(f).padStart(4, '0')}.png` })
    }
    console.log(`ffmpeg -y -framerate 30 -i ${frames}/%04d.png -c:v libx264 -pix_fmt yuv420p -crf 16 ${out}/${name}.mp4`)
  }
} finally {
  await browser?.close()
  stopServer()
}
