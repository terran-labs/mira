// A player vehicle switch after an in-play quality change: pipelines built and the switch's own
// script time. The vehicle-switch builder's finding (tests/ui/artifacts/switch-cost.mjs on their
// branch) was a first switch after an in-play level change building pipelines; entering at a
// level built none. Run from a built checkout:
//
//   tools/heavy.sh node tools/switch-after-climb.mjs <built checkout> [label]
//
// Per backend (WebGPU, WebGL 2): enter at Medium, then climb in play through the shell's veil
// (as a player does) to High, then Cinematic. After each climb, switch buggy, jet, hovercraft, buggy:
// each the first switch to that kind at that level. For each switch, the render pipelines
// created in the two seconds after it and the swap call's time. Also each climb's veil time.
import { tmpdir } from 'node:os'
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { serveStable } from './serve-stable.mjs'

const args = process.argv.slice(2).filter(a => !a.startsWith('--'))
const dir = args[0] ?? '.', label = args[1] ?? 'build'
const app = await serveStable({ dir, port: 0 })
const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
const out = { label, runs: [], errors: [] }
try {
  for (const webgl of [false, true]) {
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    page.on('pageerror', e => out.errors.push(`${webgl ? 'webgl' : 'webgpu'}: ${e.message}`))
    await page.routeWebSocket(/\/ws/, (s) => s.close())
    await page.goto(`http://127.0.0.1:${app.server.address().port}/?autoplay=1&vehicle=buggy&gfx=2&daydream=0${webgl ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell, null, { timeout: 120000 })
    await page.evaluate(() => window.mira.shell.play())
    await page.waitForFunction(() => window.mira.game.tick > 120 && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: 120000 })
    await page.evaluate(() => {
      const s = window.mira; s.params.set('bots.count', 0); s.game.quality.setAuto(false)
      // Each pipeline created while recording, with its material, object and the chain above it.
      const b = s.game.renderer.backend, make = b.createRenderPipeline
      window.__builds = null
      b.createRenderPipeline = function (renderObject, ...rest) {
        if (window.__builds) {
          const m = renderObject?.material, o = renderObject?.object, chain = []
          for (let p = o; p && chain.length < 6; p = p.parent) chain.push(p.name || p.type)
          window.__builds.push(`${m?.type ?? '?'}${m?.name ? ` "${m.name}"` : ''} | ${o?.type ?? '?'}${o?.name ? ` "${o.name}"` : ''} | ${chain.join(' < ')}`)
        }
        return make.call(this, renderObject, ...rest)
      }
    })
    for (const level of [3, 4]) {
      const t0 = Date.now()
      await page.evaluate(level => window.mira.game.quality.setLevel(level), level)
      await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })
      const climbMs = Date.now() - t0
      await page.waitForTimeout(1500)
      const switches = []
      for (const kind of ['jet', 'hovercraft', 'buggy']) {
        const r = await page.evaluate(async (kind) => {
          const s = window.mira, game = s.game, made = game.pipelineCounter.created
          window.__builds = []
          const t = performance.now(); s.swapVehicle(kind); const swapMs = performance.now() - t
          const end = performance.now() + 2000
          while (performance.now() < end) await new Promise(r => requestAnimationFrame(r))
          const built = window.__builds; window.__builds = null
          return { to: s.player.kind, swapMs: +swapMs.toFixed(1), pipelines: game.pipelineCounter.created - made, built }
        }, kind)
        switches.push(r)
      }
      out.runs.push({ backend: webgl ? 'webgl' : 'webgpu', level, climbMs, switches })
      console.log(`${label} ${webgl ? 'WebGL 2' : 'WebGPU'} level ${level}: climb ${climbMs} ms; ${switches.map(s => `${s.to} ${s.pipelines} pipelines ${s.swapMs} ms`).join('; ')}`)
    }
    await page.close()
  }
} catch (e) { out.errors.push(String(e)) } finally {
  const queue = `${tmpdir()}/syn3h-queue`
  await mkdir(queue, { recursive: true })
  await writeFile(`${queue}/switch-after-climb-${label}.json`, JSON.stringify(out, null, 2))
  await browser.close(); await app.close()
}
console.log(JSON.stringify({ errors: out.errors }))
process.exit(out.errors.length ? 1 : 0)
