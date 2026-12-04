#!/usr/bin/env node
/**
 * 19-bot scale benchmark: measures frame time, GPU time, Rapier physics time, draw calls,
 * and CPU breakdown as the bot fleet scales across 0, 4, 12, and 19 bots in a fixed local world.
 *
 *   node tools/scale-19-bots.mjs http://127.0.0.1:5219/ --local
 *   node tools/scale-19-bots.mjs https://beta.mira.cc/ --serial <adb serial>
 *
 * Runs with the governor off, bots forced locally (room cap bypassed in-page for the local
 * benchmark), and fixed seed=1 so results compare cleanly across runs and devices.
 */
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const args = process.argv.slice(2)
const flag = name => args.includes(`--${name}`)
const opt = name => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : undefined }
const positional = args.filter((a, i) => !a.startsWith('--') && !['--serial', '--level', '--counts'].includes(args[i - 1]))
const url = positional[0] ?? 'http://127.0.0.1:5219/'
const local = flag('local') || !opt('serial')
const serial = opt('serial')
const level = Number(opt('level') ?? 3)
const counts = (opt('counts') ?? '0,4,12,19').split(',').map(Number).filter(Number.isFinite)

let browser, context, page
const targetUrl = `${url}${url.includes('?') ? '&' : '?'}autoplay=1&seed=1&daydream=0&gfx=${level}&room=scale19-${Date.now()}`

if (local) {
  browser = await chromium.launch({
    channel: 'chrome',
    headless: true,
    args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'],
  })
  context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1.5 })
  page = await context.newPage()
  await page.routeWebSocket(/\/ws(?:\?|$)/, s => s.close())
  await page.goto(targetUrl, { waitUntil: 'load' })
} else {
  const adb = (...a) => execFileSync('adb', [...(serial ? ['-s', serial] : []), ...a], { encoding: 'utf8', timeout: 30000 })
  const port = new URL(url).port
  if (port) adb('reverse', `tcp:${port}`, `tcp:${port}`)
  adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote')
  adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main')
  browser = await chromium.connectOverCDP('http://127.0.0.1:9333')
  context = browser.contexts()[0]
  page = await context.newPage()
  await page.goto(targetUrl, { waitUntil: 'load' })
  await page.bringToFront()
}

await page.waitForFunction(() => window.mira?.game?.performance?.firstFrameMs > 0 && window.mira?.shell?.playing, { timeout: 90000 })
await page.evaluate((lvl) => {
  const { params, game, bots } = window.mira
  params.set('gfx.auto', false)
  params.set('gfx.quality', lvl)
  params.set('gfx.frameCap', 0)
  params.set('bots.keepCount', true)
  params.set('bots.arrivalInterval', 0.1)
  // Lift local cap for the 19-bot scale test without touching server protocol limits or culling.
  if (bots) {
    bots.remote = false
    bots.suspendDiagnosticPacing = false
    window.__scaleTargetBots = 0
    Object.defineProperty(bots, 'roomBotCap', { get: () => 24, configurable: true })
    Object.defineProperty(bots, 'requested', { get: () => window.__scaleTargetBots, configurable: true })
  }
  game.profiler.meter = true
}, level)

console.log(`=== SCALE BENCHMARK (level=${level}, counts=${counts.join(',')}) ===`)
console.log('bots |   fps | frameMed  frameP90 |  gpuMed   gpuP90 | physMed | draws | tris')

for (const count of counts) {
  await page.evaluate((n) => {
    const { bots } = window.mira
    window.__scaleTargetBots = n
    // Spawn or trim synchronously when possible to reach exact fleet count quickly.
    if (bots && typeof bots.build === 'function' && typeof bots.enter === 'function') {
      while (bots.vehicles.length > n && typeof bots.removeLast === 'function') bots.removeLast()
      while (bots.vehicles.length < n) {
        const built = bots.build(bots.vehicles.length)
        if (!built) break
        bots.enter(built.bot, built.place, bots.vehicles.length)
      }
    }
  }, count)
  // Settle past bot pipeline compiles and initial dispersion
  await page.waitForTimeout(2500)

  const sample = await page.evaluate(async () => {
    const { game, bots } = window.mira
    const frameMs = [], gpuMs = [], physMs = []
    let last = performance.now()
    const end = last + 4000
    await new Promise(res => {
      const tick = now => {
        frameMs.push(now - last); last = now
        const gpu = game.profiler?.latestGpu
        if (Number.isFinite(gpu) && gpu > 0) gpuMs.push(gpu)
        if (Number.isFinite(game.performance.physicsMs)) physMs.push(game.performance.physicsMs)
        if (now < end) requestAnimationFrame(tick); else res()
      }
      requestAnimationFrame(tick)
    })
    const pct = (arr, q) => {
      if (!arr.length) return null
      arr.sort((a, b) => a - b)
      return +arr[Math.min(arr.length - 1, Math.floor(arr.length * q))].toFixed(2)
    }
    return {
      actual: bots?.vehicles?.length ?? 0,
      fps: +(frameMs.length / 4).toFixed(1),
      frameMed: pct(frameMs, 0.5),
      frameP90: pct(frameMs, 0.9),
      gpuMed: pct(gpuMs, 0.5),
      gpuP90: pct(gpuMs, 0.9),
      physMed: pct(physMs, 0.5),
      draws: game.performance.drawCalls,
      tris: game.performance.triangles,
    }
  })
  const p = (v, w) => String(v ?? '-').padStart(w)
  console.log(`${p(sample.actual, 4)} | ${p(sample.fps, 5)} | ${p(sample.frameMed, 6)}ms ${p(sample.frameP90, 7)}ms | ${p(sample.gpuMed, 5)}ms ${p(sample.gpuP90, 6)}ms | ${p(sample.physMed, 5)}ms | ${p(sample.draws, 5)} | ${sample.tris}`)
}

await browser.close()
