/**
 * Frame pacing of leaving a world, for issue 89 (the owner, 30 November 2026: planets "dropping
 * frames, even skipping around in their orbit when I'm transitioning out of a world and back into
 * the lobby"). A report, not a gate: for WebGPU and WebGL 2, desktop and phone, it enters a world
 * by the descent, waits, leaves by Exit world and prints, from the confirming tap until the lobby
 * rests:
 *
 *   - animation frame gaps: the longest, and how many passed 33 ms and 50 ms;
 *   - the long tasks (over 50 ms) and long animation frames with the scripts that held them;
 *   - the planets' largest step on screen in one drawn galaxy frame against their median step,
 *     which is the skip the owner saw.
 *
 * It opens a Chrome window (headless frames are paced at about 15 a second); HEADED=0 runs headless.
 * PROFILE=1 also takes a CPU profile and lists the app functions in each busy stretch over 100 ms.
 *
 *   MIRA_URL=http://127.0.0.1:5193/ /Users/vtn/dev/Syn3h/tools/heavy.sh node tests/ui/lobby-return-frames.mjs
 *   ONLY=webgl2-phone, RUNS=2 to narrow or repeat.
 */
import '../../tools/lib/legacy-env.mjs' // legacy environment names, see docs/NAMES.md
import { chromium } from 'playwright-core'
import { serverUrl } from './lib/server.mjs'
import { waitForState, settledLobby } from './stateWait.mjs'
const base = serverUrl('lobby-return-frames'), runs = Number(process.env.RUNS ?? 1), profiling = !!process.env.PROFILE
// Headless Chrome on macOS paces animation frames at about 15 a second even on a blank page, so
// frame gaps only mean something in a window: HEADED=1 (the default here) opens one.
const headless = process.env.HEADED === '0'
const browser = await chromium.launch({ channel: 'chrome', headless, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-renderer-backgrounding', '--disable-background-timer-throttling', '--disable-backgrounding-occluded-windows'] })
const cases = []
for (const engine of ['webgpu', 'webgl2']) for (const view of [{ name: 'desktop', viewport: { width: 1440, height: 900 } }, { name: 'phone', viewport: { width: 390, height: 844 }, deviceScaleFactor: 3, hasTouch: true, isMobile: true }]) cases.push({ engine, view, tag: `${engine}-${view.name}` })
const errors = []
const stats = values => { const s = [...values].sort((a, b) => a - b); return { max: s.at(-1) ?? 0, median: s[Math.floor(s.length / 2)] ?? 0, p95: s[Math.floor(s.length * 0.95)] ?? 0 } }
try {
  for (const c of cases) {
    if (process.env.ONLY && !c.tag.includes(process.env.ONLY)) continue
    const { view, viewport = view.viewport, ...rest } = { ...c.view }
    const context = await browser.newContext({ viewport, ...Object.fromEntries(Object.entries(rest).filter(([k]) => k !== 'name')) })
    // GLTIME=1: every WebGL call on the galaxy's canvas that holds the main thread 3 ms or more.
    if (process.env.GLTIME) await context.addInitScript(() => {
      const w = window; w.__gl = []
      for (const proto of [WebGL2RenderingContext.prototype]) for (const k of Object.getOwnPropertyNames(proto)) {
        const d = Object.getOwnPropertyDescriptor(proto, k); if (!d || typeof d.value !== 'function') continue
        const f = d.value
        proto[k] = function (...a) { const t = performance.now(), r = f.apply(this, a), ms = performance.now() - t; if (ms >= 3 && this.canvas?.classList?.contains('galaxy-canvas')) w.__gl.push([k, t, ms]); return r }
      }
    })
    const page = await context.newPage()
    page.on('pageerror', e => errors.push(`${c.tag}: ${e.message}`))
    await page.goto(`${base}?room=return-frames-${c.tag}-${Date.now()}${c.engine === 'webgl2' ? '&webgl=1' : ''}`, { waitUntil: 'load' })
    // Pre-entry the lobby runs no world simulation (3a858055b), so game.tick stays 0: wait for the galaxy's own renderer instead (#745).
    await page.waitForFunction(() => window.mira?.shell?.galaxy?.live && document.documentElement.dataset.boot === 'done', null, { timeout: 120000 })
    await settledLobby(page)
    await page.evaluate(() => window.mira.params.set('bots.count', 0))
    // The settled lobby's own pacing on this machine, for comparison: frame gaps over 3 s.
    const settled = await page.evaluate(() => new Promise(done => { const t = []; const tick = now => { t.push(now); if (now - t[0] < 3000) requestAnimationFrame(tick); else done(t.slice(1).map((x, i) => x - t[i])) }; requestAnimationFrame(tick) }))
    { const r = stats(settled); console.log(`\n== ${c.tag} settled lobby before entering: frame gaps max ${r.max.toFixed(1)} ms, median ${r.median.toFixed(1)}; over 33 ms: ${settled.filter(x => x > 33.4).length} of ${settled.length}`) }
    for (let run = 0; run < runs; run++) {
      const world = ['alpine', 'desert', 'volcanic'][run % 3]
      await page.locator(`.galaxy-label[data-world="${world}"]`).dispatchEvent('click')
      await page.locator('.planet-card.is-pinned.is-shown .pc-enter').click()
      // 120 s: on a loaded machine (27 December 2026, load 30 to 56) 24 entries took 5.6 to 79 s from the click, none stuck.
      await waitForState(page, `playing on ${world}`, () => { const s = document.querySelector('.mira-shell'); return s.classList.contains('is-playing') && !s.classList.contains('is-descending') }, undefined, 120)
      await page.waitForTimeout(3000)
      const cdp = profiling ? await context.newCDPSession(page) : null
      if (cdp) { await cdp.send('Profiler.enable'); await cdp.send('Profiler.setSamplingInterval', { interval: 500 }); await cdp.send('Profiler.start') }
      await page.evaluate(() => {
        const w = window; w.__f = []; w.__long = []; w.__loaf = []; w.__done = false; w.__observers = []
        ;(w.__observers[0] = new PerformanceObserver(list => { for (const e of list.getEntries()) w.__long.push([e.startTime, e.duration]) })).observe({ type: 'longtask' })
        try {
          ;(w.__observers[1] = new PerformanceObserver(list => { for (const e of list.getEntries()) if (e.duration > 50) w.__loaf.push({ at: e.startTime, ms: e.duration, block: e.blockingDuration, render: e.renderStart ? e.startTime + e.duration - e.renderStart : 0, scripts: e.scripts.map(s => ({ ms: Math.round(s.duration), fn: s.sourceFunctionName, src: (s.sourceURL || '').split('/').slice(-2).join('/').split('?')[0], inv: s.invoker })) }) })).observe({ type: 'long-animation-frame' })
        } catch { /* not supported */ }
        const tick = t => {
          const g = w.mira.shell.galaxy, s = document.querySelector('.mira-shell')
          w.__f.push({ t, clock: g.clock, yaw: g.yaw, pitch: g.pitch, frames: g.frames, desc: s.classList.contains('is-descending'), home: g.returningHome, held: g.flight?.start === Infinity, reach: g.reach, pts: (g.screen ?? []).filter(p => p.visible && p.depth > 1 && p.x >= 0 && p.y >= 0 && p.x <= innerWidth && p.y <= innerHeight).map(p => [p.id, p.x, p.y]) })
          if (!w.__done) requestAnimationFrame(tick)
        }
        requestAnimationFrame(tick)
        w.__t0 = performance.now()
        const sh = w.mira.shell; sh.askExit(); sh.answerExit(true)
      })
      await waitForState(page, 'the lobby back', () => !window.mira.shell.transitioning && !window.mira.shell.galaxy.returningHome && window.mira.shell.galaxy.returning === null, undefined, 60)
      await page.waitForTimeout(1500)
      const info = await page.evaluate(() => { window.__done = true; for (const o of window.__observers) o?.disconnect(); return { f: window.__f, long: window.__long, loaf: window.__loaf, t0: window.__t0, gl: (window.__gl ?? []).filter(x => x[1] >= window.__t0 - 50) } })
      const profile = cdp ? (await cdp.send('Profiler.stop')).profile : null
      const t0 = info.t0, f = info.f
      const gaps = f.slice(1).map((x, i) => x.t - f[i].t)
      const g = stats(gaps)
      // Planet steps on screen per drawn galaxy frame (the galaxy's frame counter moved), from the
      // first drawn frame with the galaxy shown on: the largest against the median.
      const steps = []
      let prev = null
      for (const x of f) {
        if (prev && x.frames !== prev.frames) {
          const before = new Map(prev.pts.map(p => [p[0], p]))
          let worst = 0
          for (const p of x.pts) { const q = before.get(p[0]); if (q) worst = Math.max(worst, Math.hypot(p[1] - q[1], p[2] - q[2])) }
          steps.push({ t: x.t - t0, px: worst, dclock: x.clock - prev.clock, gap: x.t - prev.t, desc: x.desc })
        }
        prev = x
      }
      const lobby = steps.filter(s => !s.desc)
      const ps = stats(lobby.map(s => s.px)), dc = stats(lobby.map(s => s.dclock))
      const end = f.at(-1).t - t0, descEnd = (f.findLast(x => x.desc)?.t ?? t0) - t0
      console.log(`\n== ${c.tag} run ${run + 1} (from ${world}): ${f.length} frames over ${Math.round(end)} ms, climb ends ${Math.round(descEnd)} ms`)
      console.log(`  frame gaps: max ${g.max.toFixed(1)} ms, p95 ${g.p95.toFixed(1)}, median ${g.median.toFixed(1)}; over 33 ms: ${gaps.filter(x => x > 33.4).length}; over 50 ms: ${gaps.filter(x => x > 50).length}`)
      console.log(`  slow frames (ms@ms): ${f.slice(1).map((x, i) => [x.t - f[i].t, f[i].t - t0]).filter(([d]) => d > 33.4).map(([d, at]) => `${Math.round(d)}@${Math.round(at)}`).join(' ')}`)
      console.log(`  lobby galaxy frames: ${lobby.length}; planet step max ${ps.max.toFixed(1)} px, median ${ps.median.toFixed(1)} px; orbit clock step max ${(dc.max * 1000).toFixed(0)} ms, median ${(dc.median * 1000).toFixed(0)} ms`)
      console.log(`  largest planet steps (px@ms, frame gap, clock step): ${[...lobby].sort((a, b) => b.px - a.px).slice(0, 5).map(s => `${s.px.toFixed(0)}@${Math.round(s.t)} (${Math.round(s.gap)} ms, ${Math.round(s.dclock * 1000)} ms)`).join(' ')}`)
      if (process.env.DUMP) for (const x of f.filter(x => Math.abs(x.t - t0 - descEnd) < 200)) console.log(`   ${Math.round(x.t - t0)} frames ${x.frames} clock ${x.clock.toFixed(3)} yaw ${x.yaw.toFixed(3)} pitch ${x.pitch.toFixed(3)} held ${x.held} reach ${x.reach?.toFixed(3)} ${JSON.stringify(x.pts.map(p => [p[0], Math.round(p[1]), Math.round(p[2])]).slice(0, 3))}`)
      console.log(`  long tasks: ${info.long.map(([at, d]) => `${Math.round(d)}ms@${Math.round(at - t0)}`).join(' ') || 'none'}`)
      for (const l of info.loaf) console.log(`  LoAF ${Math.round(l.ms)} ms @${Math.round(l.at - t0)} (render ${Math.round(l.render)}): ${l.scripts.filter(s => s.ms >= 5).map(s => `${s.ms}ms ${s.fn || '?'} ${s.src} [${s.inv}]`).join('; ')}`)
      if (info.gl.length) console.log(`  galaxy GL calls over 3 ms: ${info.gl.map(([k, at, ms]) => `${k} ${Math.round(ms)}ms@${Math.round(at - t0)}`).join(' ')}`)
      if (profile) {
        const nodes = new Map(profile.nodes.map(n => [n.id, n])), parent = new Map()
        for (const n of profile.nodes) for (const ch of n.children ?? []) parent.set(ch, n.id)
        const name = n => `${n.callFrame.functionName || '(anonymous)'} ${n.callFrame.url.split('/').slice(-2).join('/').split('?')[0]}:${n.callFrame.lineNumber + 1}`
        let t = profile.startTime, cur = null; const busy = []
        profile.samples.forEach((id, i) => { t += profile.timeDeltas[i]; const idle = nodes.get(id).callFrame.functionName === '(idle)'; if (!idle) { cur ??= { start: t, end: t, samples: [] }; cur.end = t; cur.samples.push([id, profile.timeDeltas[i]]) } else if (cur) { busy.push(cur); cur = null } })
        if (cur) busy.push(cur)
        for (const b of busy.filter(b => b.end - b.start > 100000)) {
          const incl = new Map()
          for (const [id, dt] of b.samples) { const seen = new Set(); for (let at = id; at; at = parent.get(at)) { const k = name(nodes.get(at)); if (!seen.has(k)) { seen.add(k); incl.set(k, (incl.get(k) ?? 0) + dt) } } }
          console.log(`  busy ${Math.round((b.end - b.start) / 1000)} ms at ${Math.round((b.start - profile.startTime) / 1000)} ms into the profile:`)
          console.log([...incl].filter(([n]) => /src\//.test(n) || /^\((garbage|program)/.test(n)).sort((a, b) => b[1] - a[1]).slice(0, 14).map(([n, v]) => `     ${String(Math.round(v / 1000)).padStart(5)} ms  ${n}`).join('\n'))
        }
      }
      await page.waitForTimeout(1500)
    }
    await context.close()
  }
} finally { await browser.close() }
if (errors.length) { console.log('page errors:', errors); process.exit(1) }
