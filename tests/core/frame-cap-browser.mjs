// Browser check for the frame-rate cap (4 December 2026): under a cap the reported rate, the
// frame-rate meter and the frames the governor judges follow the game's draws, not the display's
// animation frames (a 60 cap on a 120 Hz phone once read 112). Headless Chrome runs at 60 Hz, so
// the check caps at 30 and expects 30; it also expects Max to return to the display's rate.
// Usage: node tests/core/frame-cap-browser.mjs [url]   (default http://127.0.0.1:5208/, a vite preview)
import { chromium } from 'playwright-core'
const url = process.argv[2] ?? 'http://127.0.0.1:5208/'
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 2 })
  const page = await context.newPage()
  await page.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
  const errors = []; page.on('pageerror', e => errors.push(e.message))
  await page.goto(`${url}?autoplay=1`)
  await page.waitForFunction(() => window.mira?.game.performance.firstFrameMs > 0, null, { timeout: 90000 })
  await page.waitForTimeout(3000)
  const read = async label => {
    await page.waitForTimeout(12000)
    const r = await page.evaluate(() => {
      const p = window.mira.game.performance, q = window.mira.game.quality.getQualityState()
      return { fps: +p.fps.toFixed(1), frameMs: +p.frameMs.toFixed(1), paced: p.paced, draws: p.draws, meter: document.querySelector('.fps-reading')?.textContent ?? null, targetFps: +(1000 / window.mira.game.quality.governor.targetMs).toFixed(1), level: q.level, rung: q.rung, boosted: q.boosted, easing: q.easing, cap: q.frameCap }
    })
    console.log(label, JSON.stringify(r))
    return r
  }
  await page.evaluate(() => { window.mira.params.set('diag.fpsMeter', true) })
  const uncapped = await read('uncapped (Max):')
  await page.evaluate(() => { window.mira.params.set('gfx.frameCap', 30) })
  const capped = await read('cap 30:        ')
  await page.evaluate(() => { window.mira.params.set('gfx.frameCap', 0) })
  const back = await read('back to Max:   ')
  const near = (a, b, tol) => Math.abs(a - b) <= tol
  const ok = capped.paced === true && near(capped.fps, 30, 2) && near(capped.frameMs, 1000 / 30, 3) && /^(2[89]|3[01])\b/.test(capped.meter ?? '') && near(capped.targetFps, 30, 0.5) && back.paced === false && back.fps > 45
  console.log(ok ? 'CAP CHECK OK' : 'CAP CHECK FAILED', errors.length ? `page errors: ${errors.join(' | ')}` : '')
  process.exitCode = ok ? 0 : 1
} finally { await browser.close() }
