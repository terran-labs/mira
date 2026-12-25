/**
 * Issue 717: what whale sharks cost to draw, per quality level. An observation for the issue and
 * the pull request, not a gate (ops/RELEASE-PERFORMANCE.md).
 *
 *   tools/heavy.sh node tools/whale-shark-frame-cost.mjs http://127.0.0.1:5617/ [/tmp/out]
 *
 * Archipelago seed 7 at night, WebGPU, 1280x720. The camera is held underwater beside a family
 * cruising near the surface (the same scene search as the look captures, the sharks' clock held),
 * so the families are in view at every level. At each level the frame is timed the way
 * tools/quality-frame-cost.mjs times it (WebGPU timestamp queries around one drawn frame, the
 * queue drained between samples), first with the level's own shark setting, then with
 * water.whaleSharkDrawn at 0. The difference is the sharks' cost. Also recorded: sharks drawn
 * at each level of detail and bubbles, and the machine's one-minute load before and after.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { cpus, loadavg } from 'node:os'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

const [base = 'http://127.0.0.1:5617/', out = '/tmp/mira-717/cost', ...flags] = process.argv.slice(2)
// --phone: a phone's viewport (390x844 at 2x) on this desktop GPU, with the mobile presets. Not a
// phone measurement: the reference phone is measured with tools/device-bench.mjs.
const phone = flags.includes('--phone')
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('whale-shark-frame-cost: deadline reached'); process.exit(2) }, 30 * 60 * 1000).unref()
const loads = [loadavg()[0]]
const q = (v, f) => { if (!v.length) return null; const o = v.toSorted((a, b) => a - b); return +o[Math.ceil(o.length * f) - 1].toFixed(3) }

const browser = await chromium.launch({ channel: 'chrome', args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const rows = []
try {
  const page = await browser.newPage(phone
    ? PHONE
    : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', e => errors.push(e.message))
  await page.routeWebSocket(/\/ws/, socket => socket.close())
  await page.goto(`${base}?autoplay=1&vehicle=hovercraft&world=archipelago.7&daydream=0`)
  await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.whaleSharks, null, { timeout: 300000 })
  await checkProfile(page, phone, 'whale-shark-frame-cost')
  await endArrival(page)
  await page.evaluate(() => {
    const { params, game } = window.mira
    game.quality.setAuto(false)
    game.quality.manualChange = (_l, apply) => apply()
    params.set('gfx.frameCap', 0); params.set('bots.count', 0); params.set('daydream.seconds', 0)
    params.set('sun.timeOfDay', 23); params.set('sun.dayLength', 0); params.set('weather.storminess', 0)
    const ws = window.mira.whaleSharks, plan = ws.currentPlan(), V = game.camera.position.constructor
    let pick = null
    for (let fi = 0; fi < plan.families.length && !pick; fi++) {
      const f = plan.families[fi]
      for (let k = 0; k < plan.cycle && !pick; k += 6) {
        const p = ws.poseAt(fi, 0, k - f.phase)
        if (p.mood === 'migrating' && p.y > plan.sea - 8) pick = { t: k - f.phase, p }
      }
    }
    const p = pick.p, rx = Math.cos(p.yaw), rz = -Math.sin(p.yaw)
    ws.holdClock(pick.t)
    window.mira.player.teleport(new V(p.x + rx * 6, plan.sea + 0.6, p.z + rz * 6), p.yaw)
    window.placeCam = () => window.mira.camera.setCinematicPose(new V(p.x - rx * 26, p.y + 2, p.z - rz * 26), new V(p.x, p.y, p.z), 60)
  })
  const measure = () => page.evaluate(async () => {
    const { game } = window.mira
    const frame = () => new Promise(r => requestAnimationFrame(r))
    window.placeCam()
    for (let i = 0; i < 90; i++) await frame()
    const b = game.renderer.backend, device = b.device
    if (!device) throw Error('WebGPU only')
    const drain = () => device.queue.onSubmittedWorkDone()
    const native = device.features.has('timestamp-query')
    const pool = native ? device.createQuerySet({ type: 'timestamp', count: 256 }) : null
    const resBuf = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.QUERY_RESOLVE | GPUBufferUsage.COPY_SRC })
    const read = pool && device.createBuffer({ size: 2048, usage: GPUBufferUsage.COPY_DST | GPUBufferUsage.MAP_READ })
    const init = b.initTimestampQuery, tracking = b.trackTimestamp, original = game.frame
    let slots = 0
    const stamp = (type, uid, d) => { d.timestampWrites = { querySet: pool, beginningOfPassWriteIndex: slots++, endOfPassWriteIndex: slots++ } }
    const script = [], full = [], gpu = []
    game.frame = () => {}
    try {
      await drain()
      for (let i = 0; i < 80; i++) {
        await frame()
        const timed = i % 4 === 3 && native
        b.trackTimestamp = false
        slots = 0
        b.initTimestampQuery = timed ? stamp : init
        const start = performance.now()
        original.call(game)
        const submitted = performance.now()
        await drain()
        const finished = performance.now()
        if (timed && slots) {
          const enc = device.createCommandEncoder()
          enc.resolveQuerySet(pool, 0, slots, resBuf, 0)
          enc.copyBufferToBuffer(resBuf, 0, read, 0, slots * 8)
          device.queue.submit([enc.finish()])
          await read.mapAsync(GPUMapMode.READ, 0, slots * 8)
          const s = new BigUint64Array(read.getMappedRange(0, slots * 8))
          let first = s[0], last = s[1]
          for (let j = 2; j < slots; j += 2) { if (s[j] < first) first = s[j]; if (s[j + 1] > last) last = s[j + 1] }
          if (first > 0n && last > first) gpu.push(Number(last - first) / 1e6)
          read.unmap()
        } else if (!timed) { script.push(submitted - start); full.push(finished - start) }
      }
    } finally {
      game.frame = original; b.trackTimestamp = tracking; b.initTimestampQuery = init
      pool?.destroy(); resBuf?.destroy(); read?.destroy()
    }
    const ws = window.mira.whaleSharks
    const counts = ws.meshes.slice(0, 3).map(m => m.geometry.instanceCount)
    return { name: game.quality.getQualityState().name, script, full, gpu, counts, bubbles: ws.bubbles.geometry.instanceCount }
  })
  for (const level of [0, 1, 2, 3, 4, 5]) {
    await page.evaluate(l => window.mira.game.quality.setLevel(l), level)
    await page.waitForFunction(l => window.mira.game.quality.governor.level === l && !document.querySelector('.quality-change-veil'), level, { timeout: 90000 })
    const drawn = await page.evaluate(() => window.mira.params.get('water.whaleSharkDrawn').value)
    const on = await measure()
    await page.evaluate(() => window.mira.params.set('water.whaleSharkDrawn', 0))
    const off = await measure()
    await page.evaluate(d => window.mira.params.set('water.whaleSharkDrawn', d), drawn)
    loads.push(loadavg()[0])
    const row = {
      level, name: on.name, familiesDrawn: drawn, counts: on.counts, bubbles: on.bubbles,
      on: { scriptP50: q(on.script, 0.5), fullP50: q(on.full, 0.5), gpuP50: q(on.gpu, 0.5) },
      off: { scriptP50: q(off.script, 0.5), fullP50: q(off.full, 0.5), gpuP50: q(off.gpu, 0.5) },
    }
    rows.push(row)
    console.log(JSON.stringify(row))
  }
  if (errors.length) console.log('page errors:', errors.slice(0, 3).join(' | '))
} finally { await browser.close() }
loads.push(loadavg()[0])
const summary = { cores: cpus().length, loadMin: Math.min(...loads), loadMax: Math.max(...loads), rows }
await writeFile(`${out}/frame-cost${phone ? '-phone' : ''}.json`, JSON.stringify(summary, null, 1))
console.log(phone ? 'Phone viewport 390x844 at 2x, mobile presets, on this desktop GPU' : 'Desktop 1280x720')
console.log(`| Level | Families | Sharks near / mid / far | Bubbles | GPU ms with / without | Script ms with / without |`)
console.log(`|---|---|---|---|---|---|`)
for (const r of rows) console.log(`| ${r.level} ${r.name} | ${r.familiesDrawn} | ${r.counts.join(' / ')} | ${r.bubbles} | ${r.on.gpuP50} / ${r.off.gpuP50} | ${r.on.scriptP50} / ${r.off.scriptP50} |`)
console.log(`load ${summary.loadMin.toFixed(1)} to ${summary.loadMax.toFixed(1)} on ${summary.cores} cores`)
