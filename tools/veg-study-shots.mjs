/**
 * WebGPU capture runner for the Tropic & Mire Biome Vegetation Upgrade Study (#802).
 *
 * Launches a bare Vite server for `veg-study-lab.html`, captures all 5 high-res 1440x900
 * beauty shots plus a smooth 5-second 30fps WebGPU motion clip (`mire-alien-star-bloom-motion.mp4`)
 * via ffmpeg, prints complete triangle/draw-call/atlas/impostor telemetry, and cleanly stops its own PID.
 *
 *   tools/heavy.sh node tools/veg-study-shots.mjs /tmp/biome-veg-study/tropic-mire
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { once } from 'node:events'
import { setTimeout as delay } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'

const outDir = process.argv[2] || '/tmp/biome-veg-study/tropic-mire'
const onlyFilter = process.argv[3] || ''
await mkdir(outDir, { recursive: true })
const root = fileURLToPath(new URL('..', import.meta.url))

const probe = createServer()
probe.listen(0, '127.0.0.1')
await once(probe, 'listening')
const port = probe.address().port
await new Promise(r => probe.close(r))

const server = spawn(
  process.execPath,
  [
    root + 'node_modules/vite/bin/vite.js',
    '--config',
    root + 'tools/veg-study-lab.vite.mjs',
    '--port',
    String(port),
    '--strictPort',
    '--host',
    '127.0.0.1',
  ],
  { cwd: root, stdio: ['ignore', 'ignore', 'inherit'] },
)
console.log('vite pid', server.pid)

const stopServer = () => {
  if (server.exitCode === null && server.signalCode === null) server.kill('SIGTERM')
}
setTimeout(() => {
  console.error('veg-study-shots: deadline reached')
  stopServer()
  process.exit(2)
}, 8 * 60 * 1000).unref()
for (const sig of ['SIGTERM', 'SIGINT']) {
  process.once(sig, () => {
    stopServer()
    process.exit(1)
  })
}

const SHOTS = [
  { key: 'tropic-grove', file: 'tropic-giant-ferns-and-palms.png', query: 'shot=tropic-grove&static=1&impostors=1' },
  { key: 'tropic-lotus', file: 'tropic-lotus-lilypads-closeup.png', query: 'shot=tropic-lotus&static=1' },
  { key: 'mire-star-day', file: 'mire-alien-star-bloom-day.png', query: 'shot=mire-star-day&static=1' },
  { key: 'mire-star-dusk', file: 'mire-alien-star-bloom-dusk.png', query: 'shot=mire-star-dusk&static=1' },
  { key: 'mire-grove', file: 'mire-jurassic-ferns-and-lotus.png', query: 'shot=mire-grove&static=1' },
]

let browser
try {
  const origin = `http://127.0.0.1:${port}`
  for (let i = 0; i < 80; i++) {
    try {
      if ((await fetch(origin + '/veg-study-lab.html', { signal: AbortSignal.timeout(500) })).ok) break
    } catch {}
    await delay(250)
  }

  browser = await chromium.launch({
    channel: 'chrome',
    args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
  page.on('console', m => {
    if (m.type() === 'error' || m.type() === 'warning') console.log('[page]', m.text().slice(0, 300))
  })
  page.on('pageerror', e => console.log('[pageerror]', e.message))

  const allTelemetry = {}

  for (const s of SHOTS) {
    if (onlyFilter && !onlyFilter.includes(s.key)) continue
    await page.goto(`${origin}/veg-study-lab.html?${s.query}`)
    await page.waitForFunction(() => Boolean(window.__vegLab), null, { timeout: 120000 })
    await delay(300)
    const report = await page.evaluate(() => window.__vegLab.report)
    const dest = `${outDir}/${s.file}`
    await page.screenshot({ path: dest })
    allTelemetry[s.key] = report
    console.log('CAPTURED', s.file, JSON.stringify(report))
  }

  // Capture smooth 5.0-second 30fps WebGPU clip of the Alien Star-Bloom opening & tendrils swaying
  if (!onlyFilter || onlyFilter.includes('motion')) {
    const framesDir = `${outDir}/_motion_frames`
    await rm(framesDir, { recursive: true, force: true })
    await mkdir(framesDir, { recursive: true })
    await page.goto(`${origin}/veg-study-lab.html?shot=mire-star-motion&static=1`)
    await page.waitForFunction(() => Boolean(window.__vegLab), null, { timeout: 120000 })
    const fps = 30
    const durationSec = 5.0
    const totalFrames = Math.round(fps * durationSec)
    for (let f = 0; f < totalFrames; f++) {
      const t = (f / (totalFrames - 1)) * durationSec
      await page.evaluate(sec => window.__vegLab.renderAt(sec), t)
      const framePath = `${framesDir}/frame_${String(f).padStart(4, '0')}.png`
      await page.screenshot({ path: framePath })
    }
    const mp4Path = `${outDir}/mire-alien-star-bloom-motion.mp4`
    const ff = spawnSync(
      'ffmpeg',
      [
        '-y',
        '-framerate',
        String(fps),
        '-i',
        `${framesDir}/frame_%04d.png`,
        '-c:v',
        'libx264',
        '-pix_fmt',
        'yuv420p',
        '-crf',
        '18',
        '-movflags',
        '+faststart',
        mp4Path,
      ],
      { stdio: 'inherit' },
    )
    if (ff.status !== 0) {
      throw new Error(`ffmpeg failed with exit code ${ff.status}`)
    }
    await rm(framesDir, { recursive: true, force: true })
    console.log('CAPTURED', 'mire-alien-star-bloom-motion.mp4', `${totalFrames} frames @ ${fps}fps`)
  }

  console.log('SUMMARY', JSON.stringify(allTelemetry, null, 2))
} finally {
  await browser?.close()
  stopServer()
}
