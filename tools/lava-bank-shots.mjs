/**
 * Lava bank captures (#401): a river bank close up, a wider valley and a pool's rim, by day and
 * by night, with lava.bankStyle at 0 (shipped) and at each of its three looks. A capture for
 * review, not a check.
 *
 *   tools/heavy.sh node tools/lava-bank-shots.mjs /tmp/out [--desktop|--phone] [--webgl|--webgpu]
 *       [--styles=0,1,2,3] [--shots=close,valley,pool] [--hours=13,22.5] [--level=4] [--seed=4]
 *       [--dist=<built checkout>] [--set=id:value,...] [--eval=<page script, printed once a pose>]
 *
 * Every style of a shot is taken from the same camera in the same page, so the frames differ in
 * the setting alone. The report beside the PNGs counts, per frame, the shader modules and
 * pipelines built while the style was switched and the pose held (0 is right: the looks are
 * uniforms), GL or WebGPU validation errors, and console and page errors. The page is opened on
 * beta.localhost, so preview defaults are the beta's. Serves this checkout itself and stops it
 * when done.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira401-frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const styles = flag('styles', '0,1,2,3').split(',').map(Number)
const shotNames = flag('shots', 'close,valley,pool').split(',')
const hours = flag('hours', '13,22.5').split(',').map(Number)
const level = Number(flag('level', '4')), seed = flag('seed', '4'), dist = flag('dist')
const sets = flag('set', '').split(',').filter(Boolean).map(pair => { const [id, value] = pair.split(':'); return [id, Number(value)] })
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('lava-bank-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

let port, stop
if (dist) {
  const { serveStable } = await import('./serve-stable.mjs')
  const app = await serveStable({ dir: dist, port: 0 })
  port = app.server.address().port
  stop = () => new Promise(done => app.server.close(done))
} else {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, allowedHosts: ['beta.localhost'] }, logLevel: 'warn' })
  await server.listen()
  port = server.httpServer.address().port
  stop = () => server.close()
}
const base = `http://beta.localhost:${port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}
const frames = (page, n) => page.evaluate(n => new Promise(done => { let left = n; const step = () => (--left <= 0 ? done() : requestAnimationFrame(step)); requestAnimationFrame(step) }), n)

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, glErrors: 0, counted: !!(device || gl), names: [] }
    const wrap = (target, fn, key) => { const original = target[fn].bind(target); target[fn] = (...args) => { window.gpuBuilt[key]++; if (window.gpuBuilt.names.length < 40) window.gpuBuilt.names.push(`${fn}: ${args[0]?.label ?? ''}`); return original(...args) } }
    if (gl) { wrap(gl, 'createShader', 'modules'); wrap(gl, 'createProgram', 'pipelines') }
    else if (device) {
      wrap(device, 'createShaderModule', 'modules'); wrap(device, 'createRenderPipeline', 'pipelines'); wrap(device, 'createRenderPipelineAsync', 'pipelines')
      device.addEventListener?.('uncapturederror', () => { window.gpuBuilt.glErrors++ })
    }
  }
  window.glErrors = () => {
    const gl = s.game.renderer.backend?.gl
    let n = window.gpuBuilt?.glErrors ?? 0
    if (gl) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) n++
    return n
  }
  /** The longest lava river, and a place a third of the way down it with the way it runs. */
  window.riverPlace = (share = 0.35) => {
    const t = s.terrain, data = t.sampler?.data ?? t.data
    const rivers = data.lava.rivers
    let best = null, bestLen = 0
    for (const r of rivers) {
      let len = 0
      for (let i = 0; i + 1 < r.points.length; i++) len += Math.hypot(r.points[i + 1].x - r.points[i].x, r.points[i + 1].z - r.points[i].z)
      if (len > bestLen) { bestLen = len; best = r }
    }
    if (!best) return null
    let want = bestLen * share
    for (let i = 0; i + 1 < best.points.length; i++) {
      const a = best.points[i], b = best.points[i + 1], len = Math.hypot(b.x - a.x, b.z - a.z)
      if (want <= len && len > 1e-6) {
        const k = want / len
        return { x: a.x + (b.x - a.x) * k, z: a.z + (b.z - a.z) * k, ux: (b.x - a.x) / len, uz: (b.z - a.z) / len, width: best.width, rivers: rivers.length, pools: data.lava.pools.length }
      }
      want -= len
    }
    return null
  }
  window.pose = (name) => {
    const t = s.terrain, data = t.sampler?.data ?? t.data
    const ground = (x, z) => t.heightAt(x, z)
    let eye, at
    if (name === 'pool') {
      const pool = data.lava.pools[0] ?? data.lava.lake
      if (!pool) return null
      const r = pool.radius
      eye = new V(pool.x + r + 7, Math.max(ground(pool.x + r + 7, pool.z), pool.surface) + 3.2, pool.z + 2)
      at = new V(pool.x + r * 0.55, pool.surface, pool.z - r * 0.5)
    } else {
      const p = window.riverPlace()
      if (!p) return null
      const nx = -p.uz, nz = p.ux
      const side = name === 'valley' ? 46 : p.width * 0.5 + 6.5, lift = name === 'valley' ? 24 : 2.6, ahead = name === 'valley' ? 0 : 13
      const ex = p.x + nx * side - p.ux * (name === 'valley' ? 0 : 4), ez = p.z + nz * side - p.uz * (name === 'valley' ? 0 : 4)
      eye = new V(ex, ground(ex, ez) + lift, ez)
      const ax = p.x + p.ux * ahead, az = p.z + p.uz * ahead
      at = new V(ax, ground(ax, az) + 0.4, az)
    }
    s.camera.setCinematicPose(eye, at, 60)
    s.game.input.external.brakes = true
    return { eye: [+eye.x.toFixed(0), +eye.y.toFixed(0), +eye.z.toFixed(0)] }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) {
    const page = await browser.newPage(size === 'phone' ? PHONE : { viewport: VIEW[size], deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    // The dev room server accepts localhost origins only, so this page plays alone; its socket retries are left out.
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
    await page.goto(`${base}?planet=volcanic&seed=${seed}&autoplay=1&vehicle=jet&daydream=0&room=bank-${backend}-${size}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, size === 'phone', 'lava-bank-shots')
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(helpers)
    await page.evaluate(({ level, sets, first }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      game.quality.manualChange = (_level, apply) => apply()
      game.quality.setLevel(level)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      params.set('lava.bankStyle', first)
      for (const [id, value] of sets) params.set(id, value)
      window.hideUi()
    }, { level, sets, first: styles.find(s => s > 0) ?? 1 })
    await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), level, { timeout: 180000 })
    await ticks(page, 240)
    const place = await page.evaluate(() => window.riverPlace())
    const head = { backend: actual, size, level, place, errorsBeforePlay: errors.splice(0) }
    report.push(head); console.log(JSON.stringify(head))
    for (const hour of hours) for (const name of shotNames) {
      await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
      const posed = await page.evaluate(n => window.pose(n), name)
      if (!posed) { console.log(JSON.stringify({ skipped: name, reason: 'nothing to look at on this world' })); continue }
      // The camera eases to its pose, cover grows in round it and the exposure settles.
      await ticks(page, 260)
      await page.evaluate(() => window.countBuilds())
      if (flag('eval')) console.log('eval:', JSON.stringify(await page.evaluate(flag('eval'))))
      let before = await page.evaluate(() => { window.glErrors(); return { modules: window.gpuBuilt.modules, pipelines: window.gpuBuilt.pipelines, names: window.gpuBuilt.names.length } })
      for (const style of styles) {
        await page.evaluate(v => window.mira.params.set('lava.bankStyle', v), style)
        await ticks(page, 90)
        await frames(page, 40)
        const file = `${name}-h${hour}-style${style}-${size}-${actual}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const after = await page.evaluate(() => ({ modules: window.gpuBuilt.modules, pipelines: window.gpuBuilt.pipelines, names: [...window.gpuBuilt.names], gl: window.glErrors() }))
        const row = { file, shot: name, hour, style, backend: actual, size, ...posed, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, glErrors: after.gl, built: after.names.slice(before.names), errors: errors.splice(0) }
        before = { modules: after.modules, pipelines: after.pipelines, names: after.names.length }
        report.push(row); console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
  await stop()
}
await writeFile(`${out}/report-${sizes.join('+')}-${backends.join('+')}.json`, JSON.stringify(report, null, 1))
const rows = report.filter(r => r.file)
const bad = rows.filter(r => r.errors.length || r.newModules || r.newPipelines || r.glErrors)
console.log(`lava-bank-shots: ${rows.length} frames, ${bad.length} with errors or builds`)
process.exit(0)
