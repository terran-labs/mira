#!/usr/bin/env node
/**
 * Fresh-load timeline of the lobby in an Android phone's Chrome, over its debugging port: every
 * few seconds, the animation-frame rate and its p90 interval in the page, the busy time of the
 * GPU process's main thread, the renderer's main thread and the compositor threads (a one-second
 * trace each sample), the renderer's pipeline count, the governor's level and rung, whether the
 * level is still loading, the view state and the phone's thermal status and GPU clock cap.
 *
 *   node tools/lobby-timeline.mjs http://localhost:5199/ 110
 *   node tools/lobby-timeline.mjs https://beta.mira.cc/ 70 --serial <adb serial>
 *
 * The URL's port is reversed to the phone (a local build), the page is closed if it is already
 * open and loaded afresh, and Chrome is brought to the front. The phone must be on adb with
 * Chrome's debugging allowed (chrome://inspect). What to read: a p90 of thousands of
 * milliseconds in the first sample is a startup stall (the lobby frozen while the GPU process
 * builds pipelines, 4 December 2026); the main thread's busy milliseconds a second behind a
 * covered lobby is the world simulation nobody sees; the pipeline count climbing while the
 * view is covered is a covered level climb. Thermal status 3 caps the GPU clock: compare runs
 * at the same status (docs/PERFORMANCE-STANDARDS.md, section 8).
 */
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const positional = args.filter((a, i) => !a.startsWith('--') && args[i - 1] !== '--serial')
const url = positional[0] ?? 'http://localhost:5199/', total = Number(positional[1] ?? 75), every = 4
const serial = opt('serial')
const adb = (...a) => execFileSync('adb', [...(serial ? ['-s', serial] : []), ...a], { encoding: 'utf8', timeout: 30000 })
const port = new URL(url).port
if (port) adb('reverse', `tcp:${port}`, `tcp:${port}`)
adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote')
adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main')
const therm = () => {
  try {
    const t = adb('shell', 'dumpsys thermalservice | grep -m1 "Thermal Status"; echo gpu=$(cat /sys/class/kgsl/kgsl-3d0/max_gpuclk 2>/dev/null)')
    return `t${/Status: (\d)/.exec(t)?.[1] ?? '?'} gpu${Math.round(Number(/gpu=(\d+)/.exec(t)?.[1] ?? 0) / 1e6)}`
  } catch { return 'n/a' }
}

const browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
const context = browser.contexts()[0]
for (const p of context.pages()) if (p.url().startsWith(url.replace(/\/$/, ''))) await p.close()
const page = await context.newPage()
const t0 = Date.now()
await page.goto(url, { waitUntil: 'load' })
await page.bringToFront()
const cdp = await context.newCDPSession(page)
/** One second of the toplevel trace: busy milliseconds per thread of interest. */
const busy = async () => {
  await cdp.send('Tracing.start', { categories: 'toplevel', transferMode: 'ReturnAsStream' })
  await page.waitForTimeout(1000)
  const stream = await new Promise(res => { cdp.once('Tracing.tracingComplete', e => res(e.stream)); cdp.send('Tracing.end') })
  let data = ''
  for (;;) { const r = await cdp.send('IO.read', { handle: stream }); data += r.base64Encoded ? Buffer.from(r.data, 'base64').toString() : r.data; if (r.eof) break }
  await cdp.send('IO.close', { handle: stream })
  const ev = JSON.parse(data).traceEvents ?? JSON.parse(data)
  const names = new Map(), b = new Map()
  for (const e of ev) {
    if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
    if (e.ph === 'X' && e.dur) { const k = `${e.pid}:${e.tid}`; b.set(k, (b.get(k) ?? 0) + e.dur) }
  }
  const by = {}
  for (const [k, us] of b) { const n = names.get(k) ?? k; by[n] = Math.max(by[n] ?? 0, us / 1000) }
  return { gpu: Math.round(by.CrGpuMain ?? 0), main: Math.round(by.CrRendererMain ?? 0), comp: Math.round(by.Compositor ?? 0), compGpu: Math.round(by.CompositorGpuThread ?? 0) }
}
console.log('  t(s)  fps  rafP90  | gpuMain  main  comp  compGpu (busy ms/s) | pipelines lvl/rung loading view | thermal')
while ((Date.now() - t0) / 1000 < total) {
  const s = await page.evaluate(async () => {
    const r = []; let last = performance.now(); const end = last + 1000
    await new Promise(res => { const tick = now => { r.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else res() }; requestAnimationFrame(tick) })
    r.sort((a, b) => a - b)
    const g = window.mira?.game, shell = document.querySelector('.mira-shell')?.className ?? ''
    let q = null; try { q = g?.quality?.getQualityState?.() } catch { /* not yet built */ }
    const view = /\bis-playing\b/.test(shell) ? 'playing' : /\bis-galaxy\b/.test(shell) && !/\bis-descending\b/.test(shell) ? 'covered' : 'lobby'
    return { fps: r.length, p90: Math.round(r[Math.floor(r.length * 0.9)] ?? 0), programs: g?.renderer?.info?.memory?.programs ?? -1, lvl: q ? `${q.level}/${q.rung}${q.easing ? '*' : ''}` : '-', loading: g?.quality?.isLoading ?? '-', view }
  })
  const b = await busy()
  const pad = (v, n) => String(v).padStart(n)
  console.log(`${pad(((Date.now() - t0) / 1000).toFixed(0), 5)}  ${pad(s.fps, 3)}  ${pad(s.p90, 5)}   | ${pad(b.gpu, 6)}  ${pad(b.main, 4)}  ${pad(b.comp, 4)}  ${pad(b.compGpu, 6)}            | ${pad(s.programs, 9)} ${pad(s.lvl, 7)}     ${pad(s.loading, 5)}   ${s.view.padEnd(8)}  | ${therm()}`)
  await page.waitForTimeout(every * 1000 - 2000)
}
await browser.close()
