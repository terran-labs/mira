#!/usr/bin/env node
/**
 * Lobby profiler: measures steady-state lobby cost on desktop Chrome (--local) or on an Android
 * phone's Chrome over adb (--serial <serial>).
 *
 *   node tools/lobby-profile.mjs http://127.0.0.1:5219/ --local
 *   node tools/lobby-profile.mjs https://beta.mira.cc/ --serial <adb serial>
 *
 * Reports:
 *   - Canvas dimensions and visibility (galaxy, wordmark-crisp, game)
 *   - Active CSS/Web Animations running during the lobby
 *   - Per-second LayoutCount, RecalcStyleCount, ScriptDuration, LayoutDuration, RecalcStyleDuration
 *   - Top style/layout invalidation stacks over a 3 s trace
 *   - Top CPU self-time hotspots over a 5 s V8 CPU profile
 */
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
const flag = (name) => args.includes(`--${name}`)
const opt = (name) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const positional = args.filter((a, i) => !a.startsWith('--') && !['--serial', '--settle', '--viewport', '--dpr'].includes(args[i - 1]))
const url = positional[0] ?? 'http://127.0.0.1:5219/'
const local = flag('local') || !opt('serial')
const serial = opt('serial')
const settleMs = Number(opt('settle') ?? 3000)
const [vw, vh] = (opt('viewport') ?? '932x567').split('x').map(Number)
const dpr = Number(opt('dpr') ?? 2.625)

let browser, context, page
if (local) {
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  context = await browser.newContext({ viewport: { width: vw, height: vh }, deviceScaleFactor: dpr, hasTouch: true })
  page = await context.newPage()
  await page.routeWebSocket(/\/ws(?:\?|$)/, s => s.close())
  const sep = url.includes('?') ? '&' : '?'
  await page.goto(`${url}${sep}room=lobby-prof-${Date.now()}`, { waitUntil: 'load' })
} else {
  const adb = (...a) => execFileSync('adb', [...(serial ? ['-s', serial] : []), ...a], { encoding: 'utf8', timeout: 30000 })
  const port = new URL(url).port
  if (port) adb('reverse', `tcp:${port}`, `tcp:${port}`)
  adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote')
  adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main')
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  context = browser.contexts()[0]
  for (const p of context.pages()) if (p.url().startsWith(url.replace(/\/$/, ''))) await p.close()
  page = await context.newPage()
  await page.goto(url, { waitUntil: 'load' })
  await page.bringToFront()
}

const cdp = await context.newCDPSession(page)
await cdp.send('Performance.enable')
await page.waitForFunction(() => window.miraStartup?.phases?.some(p => p.name === 'frame 1 render end to next animation frame'), { timeout: 90000 })
await page.waitForTimeout(settleMs)

const state = await page.evaluate(() => {
  const anims = document.getAnimations({ subtree: true })
    .filter(a => a.playState === 'running')
    .map(a => ({
      name: a.animationName ?? a.transitionProperty ?? a.constructor.name,
      target: a.effect?.target ? `${a.effect.target.tagName.toLowerCase()}.${typeof a.effect.target.className === 'string' ? a.effect.target.className : ''}${a.effect.pseudoElement || ''}` : 'none',
      iterations: a.effect?.getTiming?.().iterations,
    }))
  const canvases = [...document.querySelectorAll('canvas')].map(c => ({
    cls: c.className || c.id,
    w: c.width,
    h: c.height,
    css: `${c.clientWidth}x${c.clientHeight}`,
    vis: getComputedStyle(c).visibility,
  }))
  const g = window.mira?.game
  const phases = (window.miraStartup?.phases ?? [])
    .filter(p => /wordmark|frame 1|frame 2|frame 3|lobby/i.test(p.name))
    .map(p => ({ name: p.name, start: Math.round(p.startMs), ms: Math.round(p.ms), detail: p.detail }))
  return {
    boot: document.documentElement.dataset.boot,
    canvases,
    runningAnims: anims,
    bots: window.mira?.bots?.vehicles?.length ?? 0,
    quality: g?.quality?.getQualityState?.() ? {
      level: g.quality.getQualityState().level,
      rung: g.quality.getQualityState().rung,
      pixelRatio: g.quality.getQualityState().pixelRatio,
    } : null,
    phases,
  }
})
console.log('=== LOBBY STATE ===')
console.log(JSON.stringify(state, null, 2))

const m0 = (await cdp.send('Performance.getMetrics')).metrics
const t0 = performance.now()
const raf = await page.evaluate(async () => {
  const d = []; let last = performance.now(); const end = last + 4000
  await new Promise(res => {
    const tick = now => { d.push(now - last); last = now; if (now < end) requestAnimationFrame(tick); else res() }
    requestAnimationFrame(tick)
  })
  d.sort((a, b) => a - b)
  return { fps: +(d.length / 4).toFixed(1), p50: +(d[Math.floor(d.length * 0.5)] ?? 0).toFixed(1), p90: +(d[Math.floor(d.length * 0.9)] ?? 0).toFixed(1), max: +(d.at(-1) ?? 0).toFixed(1) }
})
const m1 = (await cdp.send('Performance.getMetrics')).metrics
const dt = (performance.now() - t0) / 1000
const delta = n => (m1.find(x => x.name === n)?.value ?? 0) - (m0.find(x => x.name === n)?.value ?? 0)
console.log('=== STEADY 4s ===')
console.log('rAF:', JSON.stringify(raf))
console.log(['LayoutCount', 'RecalcStyleCount', 'ScriptDuration', 'LayoutDuration', 'RecalcStyleDuration', 'TaskDuration']
  .map(n => `${n}=${(delta(n) / dt).toFixed(n.endsWith('Count') ? 1 : 4)}`).join('  '))

await cdp.send('Tracing.start', {
  categories: 'devtools.timeline,disabled-by-default-devtools.timeline,disabled-by-default-devtools.timeline.stack,disabled-by-default-devtools.timeline.invalidationTracking',
  transferMode: 'ReturnAsStream',
})
await page.waitForTimeout(3000)
const stream = await new Promise(res => { cdp.once('Tracing.tracingComplete', e => res(e.stream)); cdp.send('Tracing.end') })
let data = ''
for (;;) { const r = await cdp.send('IO.read', { handle: stream }); data += r.base64Encoded ? Buffer.from(r.data, 'base64').toString() : r.data; if (r.eof) break }
await cdp.send('IO.close', { handle: stream })
const events = JSON.parse(data).traceEvents ?? JSON.parse(data)
const stacks = new Map()
for (const e of events) {
  if (!['ScheduleStyleRecalculation', 'InvalidateLayout', 'StyleInvalidatorInvalidationTracking', 'StyleRecalcInvalidationTracking', 'Layout'].includes(e.name)) continue
  const st = e.args?.data?.stackTrace ?? e.args?.data?.stack ?? []
  const k = `${e.name} <- ` + st.slice(0, 3).map(f => `${f.functionName || '?'}@${(f.url || '').split('/').pop()}:${f.lineNumber}:${f.columnNumber}`).join(' <- ') +
    (e.args?.data?.reason ? ` [${e.args.data.reason} ${e.args.data.selectorPart ?? ''} ${e.args.data.extraData ?? ''}]` : '') +
    (e.args?.data?.nodeName ? ` <${e.args.data.nodeName}>` : '')
  stacks.set(k, (stacks.get(k) ?? 0) + 1)
}
console.log('=== INVALIDATIONS (3s) ===')
for (const [k, n] of [...stacks.entries()].sort((a, b) => b[1] - a[1]).slice(0, 15)) {
  console.log(`  ${String(n).padStart(4)}  ${k}`)
}

await cdp.send('Profiler.enable')
await cdp.send('Profiler.setSamplingInterval', { interval: 500 })
await cdp.send('Profiler.start')
await page.waitForTimeout(5000)
const { profile } = await cdp.send('Profiler.stop')
const nodes = new Map(profile.nodes.map(n => [n.id, n]))
const self = new Map()
const pdt = (profile.endTime - profile.startTime) / 1e6
for (let i = 0; i < profile.samples.length; i++) {
  const n = nodes.get(profile.samples[i]), cf = n.callFrame
  const k = `${cf.functionName || '(anon)'} ${(cf.url || '').split('/').pop()}:${cf.lineNumber + 1}:${cf.columnNumber + 1}`
  self.set(k, (self.get(k) ?? 0) + (profile.timeDeltas[i] ?? 0))
}
console.log(`=== CPU SELF TIME ms/s over ${pdt.toFixed(1)}s ===`)
for (const [k, us] of [...self.entries()].sort((a, b) => b[1] - a[1]).slice(0, 20)) {
  console.log(`  ${(us / 1000 / pdt).toFixed(2).padStart(6)}  ${k}`)
}
await browser.close()
