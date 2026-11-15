/**
 * Post effects and cinematic look frame cost, after the Bots, Performance and QA lane's bloom profile: headed
 * Chrome on the GPU, vsync and the frame limit off (frame time shows the cost), a fresh
 * context per case, graphics level 2, pixel ratio 1, the governor held still, 2.5 s warm-up
 * and 5 s of samples. Cases run off, base, full, full, base, off, so drift shows.
 *
 *   tools/heavy.sh node tools/post-profile.mjs [URL] [output JSON]
 *
 * base is the colour look, vignette and grain only (one pass); full adds glow, sun shafts and
 * the lens flare. The renderer's GPU timestamps overcount on multi-pass pipelines, so frame
 * time is the measure. Load average is recorded per case; treat spread as noise.
 */
import { chromium } from 'playwright-core'
import { loadavg } from 'node:os'
import { writeFile } from 'node:fs/promises'

const url = process.argv[2] ?? 'http://127.0.0.1:5207/'
const output = process.argv[3] ?? '/tmp/post-profile.json'
const sep = url.includes('?') ? '&' : '?'
const giOnly = process.argv.includes('--gi')
const cloudsOnly = process.argv.includes('--clouds')
const temporalOnly = process.argv.includes('--temporal')
// --ablate: everything at normal-entry defaults, then one costly effect removed per case.
const ABLATE = { noGI: { 'post.gi': 0 }, noClouds: { 'post.clouds': 0 }, noTemporal: { 'post.temporal': false }, noAO: { 'post.ao': 0 }, noContact: { 'post.contact': 0 },
  noMotionBlur: { 'post.motionBlur': 0 }, noBloom: { 'post.bloom': 0 }, noShafts: { 'post.shafts': 0, 'post.flare': 0 }, noHeavy: { 'post.gi': 0, 'post.clouds': 0, 'post.temporal': false, 'post.ao': 0, 'post.contact': 0 } }
const ablate = process.argv.includes('--ablate')
const cases = ablate ? ['all', ...Object.keys(ABLATE), 'off', 'all'] : temporalOnly ? ['temporal-off', 'temporal-on', 'temporal-on', 'temporal-off'] : cloudsOnly ? ['clouds-off', 'clouds-on', 'clouds-on', 'clouds-off'] : giOnly ? ['gi-off', 'gi-on', 'gi-on', 'gi-off'] : ['off', 'cinematic', 'cinematic', 'off']
const percentile = (values, p) => { const v = values.filter(Number.isFinite).sort((a, b) => a - b); return v.length ? v[Math.min(v.length - 1, Math.floor(p * v.length))] : null }
const results = []
// Pacing control: a blank page's animation-frame interval in this same browser, taken before
// and after the cases. This run disables vsync and the frame limit, so a healthy browser
// paces a blank page far below any scene cost. A slow or erratic control means the host or
// the compositor set the intervals, not the game: those rows are kept as raw evidence but
// marked invalid and left out of the table.
const CONTROL_LIMIT = { p50: 2, p95: 6 }
// Two modes that answer different questions and must not be mixed:
//   uncapped (default)  vsync and the frame limit off. Diagnoses relative submission cost
//                       between cases only. Says nothing about presented frames or GPU time.
//   --cadence           headed, vsync on. The control must sit on the display's real refresh
//                       (within 10 percent of 120, 90, 60 or 30 Hz, p95 under 1.5 intervals).
//                       Cases then report the share of frames that missed that refresh.
const cadence = process.argv.includes('--cadence')
const REFRESH = [1000 / 120, 1000 / 90, 1000 / 60, 1000 / 30]
const refreshOf = ms => REFRESH.find(r => Math.abs(ms - r) / r <= 0.1) ?? null
const controls = []
async function control(label) {
  const context = await browser.newContext({ viewport: { width: 1920, height: 1080 }, deviceScaleFactor: 1 })
  const page = await context.newPage()
  await page.goto('about:blank')
  const gaps = await page.evaluate(() => new Promise(done => {
    const out = []; let last = performance.now()
    const tick = now => { out.push(now - last); last = now; out.length < 400 ? requestAnimationFrame(tick) : done(out.slice(40)) }
    requestAnimationFrame(tick)
  }))
  await context.close()
  const row = { label, load: +loadavg()[0].toFixed(2), p50: percentile(gaps, 0.5), p95: percentile(gaps, 0.95) }
  row.refreshMs = cadence ? refreshOf(row.p50) : null
  row.valid = cadence ? row.refreshMs !== null && row.p95 <= row.refreshMs * 1.5 : row.p50 <= CONTROL_LIMIT.p50 && row.p95 <= CONTROL_LIMIT.p95
  controls.push(row); console.log(JSON.stringify({ control: row }))
}
const browser = await chromium.launch({ channel: 'chrome', headless: false, args: ['--enable-unsafe-webgpu', '--enable-features=Vulkan', '--use-angle=metal', '--ignore-gpu-blocklist', ...(cadence ? [] : ['--disable-gpu-vsync', '--disable-frame-rate-limit'])] })
try {
  await control('before')
  for (const [width, height] of [[1920, 1080]]) {
    for (const name of cases) {
      const context = await browser.newContext({ viewport: { width, height }, deviceScaleFactor: 1 })
      const page = await context.newPage()
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      await page.goto(`${url}${sep}autoplay=1&gfx=2&room=post-profile-${Date.now()}`)
      await page.waitForFunction(() => window.syn3h?.game?.tick > 30, null, { timeout: 90000 })
      const setup = await page.evaluate(([name, ablation]) => {
        const s = window.syn3h, g = s.game, r = g.renderer
        s.params.set('bots.count', 0); s.params.set('sun.dayLength', 0); s.params.set('sun.timeOfDay', 17.6)
        g.quality.frame = () => {}; r.setPixelRatio(1)
        s.params.set('post.on', name !== 'off')
        for (const [k, v] of Object.entries(ablation ?? {})) s.params.set(k, v)
        if (name.startsWith('gi-')) s.params.set('post.gi', name === 'gi-on' ? 1 : 0)
        if (name.startsWith('clouds-')) s.params.set('post.clouds', name === 'clouds-on' ? 1 : 0)
        if (name.startsWith('temporal-')) s.params.set('post.temporal', name === 'temporal-on')
        // cinematic: the post chain plus the light rig, aerial perspective and terrain material.
        if (name === 'cinematic') for (const [k, v] of Object.entries({ 'light.bounce': 1, 'weather.aerial': 1, 'terrain.detailNormal': 1, 'terrain.surfaceResponse': 1, 'terrain.macroColour': 1, 'terrain.accent': 1 })) s.params.set(k, v)
        const chain = g.postChain
        let drawMs = 0
        const render = chain.render.bind(chain)
        chain.render = (...a) => { const t = performance.now(); render(...a); drawMs += performance.now() - t }
        const samples = []; let collecting = false
        g.add({ update() { if (collecting) samples.push({ frameMs: g.performance.frameMs, drawMs, drawCalls: g.performance.drawCalls }); drawMs = 0 } })
        window.postProfile = { start() { samples.length = 0; collecting = true }, stop() { collecting = false; return samples } }
        window.postProfile.builds = () => chain.builds
        return { backend: g.backend, drawingBuffer: [r.domElement.width, r.domElement.height], cloudCoverage: s.params.get('weather.cloudCoverage').value }
      }, [name, ABLATE[name]])
      await page.waitForTimeout(2500)
      const buildsBefore = await page.evaluate(() => window.postProfile.builds())
      await page.evaluate(() => window.postProfile.start())
      await page.waitForTimeout(5000)
      const samples = await page.evaluate(() => window.postProfile.stop())
      // A chain rebuilt while sampling means a shader compile was measured, not a steady frame.
      const rebuilds = await page.evaluate(() => window.postProfile.builds()) - buildsBefore
      const tier = await page.evaluate(() => window.syn3h.game.postChain.tier)
      const row = { width, height, case: name, tier, load: +loadavg()[0].toFixed(2), ...setup, rebuilds, frames: samples.length,
        intervals: cadence ? samples.map(s => +s.frameMs.toFixed(2)) : undefined,
        frameMs: percentile(samples.map(s => s.frameMs), 0.5), p95Ms: percentile(samples.map(s => s.frameMs), 0.95),
        renderCpuMs: percentile(samples.map(s => s.drawMs), 0.5), drawCalls: percentile(samples.map(s => s.drawCalls), 0.5), errors }
      results.push(row)
      console.log(JSON.stringify(row))
      await context.close()
    }
  }
  await control('after')
} finally { await browser.close() }
const paced = controls.length === 2 && controls.every(c => c.valid) && (!cadence || controls[0].refreshMs === controls[1].refreshMs)
const refreshMs = cadence && paced ? controls[0].refreshMs : null
for (const r of results) r.pacingValid = paced
await writeFile(output, JSON.stringify({ url, mode: cadence ? 'cadence (vsync on)' : 'uncapped (relative submission cost only)', controlLimit: cadence ? 'within 10% of a standard refresh, p95 under 1.5 intervals, same refresh before and after' : CONTROL_LIMIT, refreshMs, controls, paced, results }, null, 2))
if (!paced) { console.log('\nPACING INVALID: blank-page control outside its limit. Intervals are raw evidence only, not results.'); process.exitCode = 2 }
if (refreshMs) for (const r of results) r.missedShare = +(r.intervals.filter(ms => ms > refreshMs * 1.5).length / Math.max(1, r.intervals.length)).toFixed(4)
if (refreshMs) await writeFile(output, JSON.stringify({ url, mode: 'cadence (vsync on)', refreshMs, controls, paced, results }, null, 2))
console.log(`\nMode: ${cadence ? `cadence, vsync on, refresh ${refreshMs?.toFixed(2) ?? 'unknown'} ms` : 'uncapped: relative submission cost only, not presented frames or GPU time'}`)
const fmt = v => v === null ? 'n/a' : v.toFixed(2)
console.log('\n| Size | Case | Tier | Load | Frame ms | p95 ms | Render CPU ms | Draws | Missed |\n|---|---|---|---:|---:|---:|---:|---:|---:|')
for (const r of paced ? results : []) console.log(`| ${r.width}x${r.height} | ${r.case} | ${r.tier} | ${r.load} | ${fmt(r.frameMs)} | ${fmt(r.p95Ms)} | ${fmt(r.renderCpuMs)} | ${r.drawCalls} | ${r.missedShare === undefined ? 'n/a' : (r.missedShare * 100).toFixed(1) + '%'} |`)
