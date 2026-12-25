/**
 * Production-build check that the physics engine's WebAssembly ships and loads as its own file.
 *
 *   tools/heavy.sh node tools/physics-wasm-check.mjs URL DIST [chrome|webkit|both] [shot dir]
 *
 * URL serves the built game (vite preview, wrangler dev or the stable server); DIST is the
 * build directory it serves. Static part: no script in DIST carries a base64 run of 100 KB or
 * more, there is exactly one Rapier .wasm of the package's size, and index.html starts its
 * download from the head.
 * In each browser: a healthy start fetches that file once, served as application/wasm, and
 * compiles it by streaming, never from bytes decoded in the page. In flaky and blocked cases the
 * lobby opens without the engine (no failure veil). With the first two requests failed (phone and
 * desktop), the gate retries automatically bypassing the cache and the engine instantiates once.
 * With every request failed (phone and desktop), Settings works in the open lobby, tapping a world
 * waits with the calm status line (after five tries showing the persistent-failure message and Try
 * again now clear of corner docks), and unblocking + Try again now enters the world on the same
 * page without a reload.
 * Screenshots of each in the shot directory.
 * Prints one JSON line per case and exits non zero if anything fails.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium, webkit } from 'playwright-core'
import { readFileSync, readdirSync, statSync } from 'node:fs'
import { mkdir } from 'node:fs/promises'
import { join } from 'node:path'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [base, dist, which = 'both', shots = '/tmp/physics-wasm-check'] = process.argv.slice(2)
if (!base || !dist) { console.error('usage: physics-wasm-check.mjs URL DIST [chrome|webkit|both] [shot dir]'); process.exit(2) }
await mkdir(shots, { recursive: true })
let failed = 0
const report = (row, pass) => { if (!pass) failed++; console.log(JSON.stringify({ pass, ...row })) }

// ---- Static: what the build contains ----
const assets = readdirSync(join(dist, 'assets'))
const scripts = assets.filter(f => f.endsWith('.js')).map(f => ({ file: f, text: readFileSync(join(dist, 'assets', f), 'utf8') }))
const inlined = scripts.filter(s => /[A-Za-z0-9+/=]{100000,}/.test(s.text)).map(s => s.file)
const wasm = assets.filter(f => f.endsWith('.wasm'))
const wasmBytes = wasm.map(f => statSync(join(dist, 'assets', f)).size)
const html = readFileSync(join(dist, 'index.html'), 'utf8')
const head = html.slice(0, html.indexOf('</head>'))
const preload = wasm.length === 1 && head.includes(`window.__miraPhysicsWasm={url:"/assets/${wasm[0]}",abort:`) && head.includes(`response:fetch("/assets/${wasm[0]}",`) && !/rel="preload"[^>]+\.wasm/.test(html)
report({ case: 'build contents', scripts: scripts.map(s => ({ file: s.file, bytes: Buffer.byteLength(s.text) })), inlinedOver100KB: inlined, wasm, wasmBytes, earlyFetchInHead: preload },
  inlined.length === 0 && wasm.length === 1 && /^rapier_wasm3d_bg-[\w-]+\.wasm$/.test(wasm[0]) && wasmBytes[0] === 3082103 && preload)

// ---- In the browser ----
/** Records how WebAssembly is compiled and how many animation frame callbacks run. */
const watch = () => {
  const w = window; w.__wasm = []; w.__frames = 0
  const size = x => x instanceof ArrayBuffer || ArrayBuffer.isView(x) ? x.byteLength : 0
  const kind = x => x instanceof Response || (x && typeof x.then === 'function') ? 'response' : x instanceof WebAssembly.Module ? 'module' : 'bytes'
  for (const name of ['compileStreaming', 'instantiateStreaming', 'compile', 'instantiate']) {
    const original = WebAssembly[name]; if (typeof original !== 'function') continue
    // For a Response: its content type, and whether its body is a stream not yet read (what
    // compileStreaming needs to compile while the bytes arrive).
    const body = x => x instanceof Response ? { type: x.headers.get('content-type') ?? '', stream: typeof ReadableStream === 'function' && x.body instanceof ReadableStream && !x.bodyUsed } : {}
    WebAssembly[name] = function (source, ...rest) { w.__wasm.push({ api: name, from: kind(source), bytes: size(source), ...body(source) }); return original.call(WebAssembly, source, ...rest) }
  }
  // The cache mode of each request for the engine: a retry must bypass the HTTP cache.
  w.__wasmFetches = []
  const get = w.fetch.bind(w)
  w.fetch = (input, init) => { if (/\.wasm(\?|$)/.test(String(input?.url ?? input))) w.__wasmFetches.push(init?.cache ?? 'default'); return get(input, init) }
  const raf = w.requestAnimationFrame.bind(w)
  w.requestAnimationFrame = callback => raf(time => { w.__frames++; callback(time) })
}
const sep = base.includes('?') ? '&' : '?'
const SIZES = { phone: { ...PHONE, deviceScaleFactor: 1 }, desktop: { viewport: { width: 1280, height: 800 } } }
const WASM = /\.wasm(\?|$)/
const started = page => page.waitForFunction(() => window.mira?.game?.tick > 5, null, { timeout: 90000 }).then(() => true, () => false)
const instantiations = s => s.filter(c => c.api === 'instantiate' || c.api === 'instantiateStreaming').length
for (const name of which === 'both' ? ['chrome', 'webkit'] : [which]) {
  const browser = name === 'webkit' ? await webkit.launch({ headless: true }) : await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist'] })
  try {
    // healthy: one request, streamed. flaky: the first two requests fail, and it recovers by
    // itself. blocked: every request fails, the veil offers Try again, which recovers.
    const cases = [['healthy', 'desktop'], ['flaky', 'phone'], ['flaky', 'desktop'], ['blocked', 'phone'], ['blocked', 'desktop']]
    for (const [kind, size] of cases) {
      const context = await browser.newContext(SIZES[size])
      const page = await context.newPage(), errors = [], responses = [], requests = []
      page.on('pageerror', e => errors.push(e.message))
      page.on('request', r => { if (WASM.test(r.url())) requests.push(r.url()) })
      page.on('response', r => { if (WASM.test(r.url())) responses.push({ status: r.status(), type: r.headers()['content-type'] ?? '', path: new URL(r.url()).pathname }) })
      await page.routeWebSocket(/\/ws(?:\?|$)/, socket => socket.close())
      await page.addInitScript(watch)
      let failures = kind === 'flaky' ? 2 : kind === 'blocked' ? Infinity : 0
      await page.route(WASM, route => { if (failures > 0) { failures--; return route.abort() } return route.continue() })
      const t0 = Date.now(), tag = `${name}-${size}-${kind}`
      await page.goto(`${base}${sep}room=physics-${Date.now()}`)
      const veil = () => page.evaluate(() => ({ boot: document.documentElement.dataset.boot, retry: document.documentElement.dataset.bootRetry ?? null, line: document.querySelector('.boot-status')?.textContent ?? null, lineOpacity: getComputedStyle(document.querySelector('.boot-status')).opacity, button: document.querySelector('.boot-retry')?.textContent ?? null, fatal: getComputedStyle(document.getElementById('fatal')).display }))
      if (kind === 'healthy') {
        const ok = await started(page)
        const s = await page.evaluate(() => ({ wasm: window.__wasm, backend: window.mira?.game?.backend, fatal: getComputedStyle(document.getElementById('fatal')).display,
          phases: (window.miraStartup?.phases ?? []).filter(p => /physics|quality initialise|renderer\.init|fetch and run|game\.start/.test(p.name)).map(p => ({ name: p.name, startMs: Math.round(p.startMs), ms: Math.round(p.ms) })),
          firstDrawMs: window.mira?.game?.performance?.firstFrameMs ?? null }))
        await page.screenshot({ path: `${shots}/${tag}.png` })
        const streamed = s.wasm.filter(c => c.api === 'compileStreaming' && c.from === 'response' && c.stream === true && /^application\/wasm\b/.test(c.type)).length === 1
        const fromBytes = s.wasm.filter(c => c.from === 'bytes' && c.bytes > 100000)
        report({ browser: name, size, case: 'healthy start', loadMs: Date.now() - t0, responses, compiles: s.wasm, backend: s.backend, phases: s.phases, firstDrawMs: s.firstDrawMs, errors },
          ok && streamed && fromBytes.length === 0 && responses.length === 1 && responses[0].status === 200 && /^application\/wasm\b/.test(responses[0].type) && s.fatal === 'none' && !errors.length)
      } else if (kind === 'flaky') {
        // The lobby opens while physics retries in place, and the world finishes loading by itself.
        const lobby = await page.waitForFunction(() => document.documentElement.dataset.boot === 'done' && !!window.mira?.shell?.galaxy, null, { timeout: 30000 }).then(() => true, () => false)
        const ok = await started(page)
        if (ok) await checkProfile(page, size === 'phone', 'physics-wasm-check')
        await page.screenshot({ path: `${shots}/${tag}-recovered.png` })
        const after = await page.evaluate(() => ({ wasm: window.__wasm, fetches: window.__wasmFetches, gateState: window.mira?.physics?.state ?? null, fatal: getComputedStyle(document.getElementById('fatal')).display }))
        report({ browser: name, size, case: 'first two downloads fail', loadMs: Date.now() - t0, lobbyOpened: lobby, requests: requests.length, cacheModes: after.fetches, gateState: after.gateState, responses, instantiations: instantiations(after.wasm), errors },
          lobby && ok && requests.length === 3 && after.fetches.join() === 'default,reload,reload' && after.gateState === 'ready' && instantiations(after.wasm) === 1 && after.fatal === 'none' && !errors.length)
      } else {
        // Every request blocked: the lobby opens without the engine and Settings works.
        const lobby = await page.waitForFunction(() => document.documentElement.dataset.boot === 'done' && !!window.mira?.shell?.galaxy, null, { timeout: 90000 }).then(() => true, () => false)
        await page.keyboard.press('Shift')
        await page.waitForFunction(() => !!document.querySelector('.galaxy-label.is-current') && !window.mira.shell.galaxy.opening, null, { timeout: 60000 }).catch(() => {})
        await page.locator('.lobby-gear').first().click()
        const settings = await page.waitForFunction(() => !!document.querySelector('#lobby-settings:not([hidden])'), null, { timeout: 20000 }).then(() => true, () => false)
        await page.locator('.lobby-settings-close').first().click()
        const noWorld = await page.evaluate(() => !window.mira.player && window.mira.physics?.state !== 'ready')
        // Choosing a planet queues entry, waits with `.entry-wait`, and after 5 failed attempts offers Try again now cleanly above/between docks.
        await page.evaluate(() => {
          const cur = window.mira.planets.currentPlanet().id
          const chip = document.querySelector(`.galaxy-label[data-world="${cur}"]`)
          const key = document.querySelector(`.galaxy-world-key[data-world="${cur}"]`)
          ;(chip && !chip.disabled ? chip : key)?.focus()
        })
        await page.keyboard.press('Enter')
        const shown = await page.waitForFunction(() => window.mira?.physics?.state === 'failed' && !document.querySelector('.entry-wait button')?.hidden, null, { timeout: 90000 }).then(() => true, () => false)
        await page.waitForTimeout(250)
        const tries = requests.length
        const final = await page.evaluate(() => {
          const wait = document.querySelector('.entry-wait')
          const rect = wait?.getBoundingClientRect()
          const overlaps = (a, b) => !!a && !!b && a.left < b.right - 1 && a.right > b.left + 1 && a.top < b.bottom - 1 && a.bottom > b.top + 1
          const docksClear = [...document.querySelectorAll('.lobby-gear-dock, .lobby-version-dock')]
            .filter(el => el.getClientRects().length && getComputedStyle(el).visibility !== 'hidden')
            .every(el => !overlaps(rect, el.getBoundingClientRect()))
          return {
            message: wait?.querySelector('span')?.textContent ?? null,
            button: wait?.querySelector('.entry-wait-retry')?.textContent ?? null,
            docksClear,
            playing: window.mira.shell.playing,
            gateState: window.mira.physics?.state ?? null,
            fatal: getComputedStyle(document.getElementById('fatal')).display,
            origin: performance.timeOrigin,
          }
        })
        await page.screenshot({ path: `${shots}/${tag}-final.png` })
        // Reachable again: Try again now recovers without a reload and enters the world in the same page.
        failures = 0
        await page.locator('.entry-wait-retry').click()
        const entered = await page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.mira.game?.tick > 5, null, { timeout: 120000 }).then(() => true, () => false)
        const after = await page.evaluate(() => ({ wasm: window.__wasm, gateState: window.mira.physics?.state ?? null, waitLeft: !!document.querySelector('.entry-wait'), fatal: getComputedStyle(document.getElementById('fatal')).display, origin: performance.timeOrigin }))
        report({ browser: name, size, case: 'every download fails, then Try again', lobby, settings, noWorld, final, triesBeforeFinal: tries, requests: requests.length, instantiations: instantiations(after.wasm), gateState: after.gateState, entered, samePage: after.origin === final.origin, waitLeft: after.waitLeft, errors },
          lobby && settings && noWorld && shown && /could not be downloaded/.test(final.message ?? '') && final.button === 'Try again now' && final.docksClear && !final.playing && final.gateState === 'failed' && final.fatal === 'none'
          && tries === 5 && entered && after.origin === final.origin && !after.waitLeft && requests.length === 6 && instantiations(after.wasm) === 1 && after.gateState === 'ready' && after.fatal === 'none' && !errors.length)
      }
      await context.close()
    }
  } finally { await browser.close() }
}
process.exit(failed ? 1 : 0)
