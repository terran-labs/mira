// Throwaway check driver for issue 535 branch 2 (camera paths and bot choreography). Not in the repo.
// node driver.mjs <base-url> explore <planet> <seed> <out.json>
// node driver.mjs <base-url> scene <scene.json> <outdir>
import { chromium } from '/Users/vtn/dev/Syn3h/node_modules/playwright-core/index.mjs'
import { readFile, writeFile, mkdir } from 'node:fs/promises'
import { join } from 'node:path'

const [base, mode, ...rest] = process.argv.slice(2)
const GPU_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']

function installClock() {
  const realNow = performance.now.bind(performance)
  const realRaf = window.requestAnimationFrame.bind(window)
  const realCancel = window.cancelAnimationFrame.bind(window)
  const st = { virtual: false, now: 0, queue: new Map(), next: 2 ** 30, frames: 0 }
  performance.now = () => st.virtual ? st.now : realNow()
  window.requestAnimationFrame = (cb) => { if (!st.virtual) return realRaf(cb); const id = st.next++; st.queue.set(id, cb); return id }
  window.cancelAnimationFrame = (id) => { if (!st.queue.delete(id)) realCancel(id) }
  const gpuIdle = () => window.mira?.game?.renderer?.backend?.device?.queue.onSubmittedWorkDone()
  const clock = window.__clock = {
    start() { if (!st.virtual) { st.now = realNow(); st.virtual = true } },
    async step(n = 1, ms = 1000 / 60) {
      for (let i = 0; i < n; i++) {
        st.now += ms; st.frames++
        try { window.__onFrame?.() } catch (e) { console.error(e) }
        const due = [...st.queue.values()]; st.queue.clear()
        for (const cb of due) { try { cb(st.now) } catch (e) { console.error(e) } }
        await gpuIdle()
      }
    },
    async until(fn, max) {
      for (let i = 0; i < max; i++) { try { if (fn()) return i } catch { } await clock.step(1) }
      return -1
    },
  }
}

async function open(browser, world) {
  const context = await browser.newContext({ viewport: { width: Number(process.env.VW ?? 1280), height: Number(process.env.VH ?? 720) }, deviceScaleFactor: 1 })
  await context.addInitScript(installClock)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(String(e.message).slice(0, 300)))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
  const url = new URL(base)
  url.searchParams.set('room', `cinema535-${Math.random().toString(36).slice(2, 8)}`)
  if (world.planet) url.searchParams.set('planet', world.planet)
  url.searchParams.set('seed', String(world.seed))
  if (world.vehicle) url.searchParams.set('vehicle', world.vehicle)
  for (const [k, v] of Object.entries(world.query ?? {})) url.searchParams.set(k, String(v))
  url.searchParams.set('autoplay', '1'); url.searchParams.set('name', 'Cinema')
  await page.goto(url.href, { waitUntil: 'load' })
  await page.waitForFunction(() => window.mira?.game?.tick > 30, null, { timeout: 180000 })
  await page.evaluate((q) => {
    const s = window.mira, set = (id, v) => { if (s.params.get(id)) s.params.set(id, v) }
    set('gfx.auto', false); set('gfx.quality', q); set('daydream.seconds', 0); set('sun.dayLength', 0); set('hud.mode', 2)
    window.__clock.start(); s.shell.play(); document.activeElement?.blur?.()
  }, world.quality ?? 3)
  const entered = await page.evaluate(() => window.__clock.until(() => {
    const s = window.mira, p = s.player
    return s.shell.playing && !s.shell.dropping && s.terrain.ready !== false && !s.game.holdDraws && (p.kind === 'jet' || p.kind === 'hovercraft' || p.wheelsGrounded > 0)
  }, 3600))
  if (entered < 0) throw new Error('world did not enter')
  return { context, page, errors }
}

const browser = await chromium.launch({ channel: 'chrome', headless: false, args: GPU_ARGS })
try {
  if (mode === 'explore') {
    const [planet, seed, out] = rest
    const { page, errors } = await open(browser, { planet, seed: Number(seed) })
    const info = await page.evaluate(() => {
      const s = window.mira, t = s.terrain
      const summit = t.summit?.() ?? null
      const roads = (t.roadPaths?.() ?? []).map((r) => {
        let len = 0; for (let i = 1; i < r.points.length; i++) len += Math.hypot(r.points[i].x - r.points[i - 1].x, r.points[i].z - r.points[i - 1].z)
        const pick = r.points.filter((_, i) => i % 8 === 0 || i === r.points.length - 1).map((p) => [+p.x.toFixed(1), +p.y.toFixed(1), +p.z.toFixed(1)])
        return { kind: r.kind, closed: r.closed, width: r.width, n: r.points.length, length: +len.toFixed(0), sample: r.kind === 'volcano' ? pick : pick.slice(0, 6) }
      })
      const p = s.player.body.translation()
      const sp = t.spawnPoint(0)
      const grid = []
      const fine = []
      for (let z = -1024; z < 1024; z += 32) { const row = []; for (let x = -1024; x < 1024; x += 32) { const g = t.heightAt(x, z), l = t.liquidHeightAt?.(x, z); row.push(Math.round(l != null && l > g ? l : g)) } fine.push(row) }
      window.__fine = fine
      for (let z = -896; z <= 896; z += 128) { const row = []; for (let x = -896; x <= 896; x += 128) { const g = t.heightAt(x, z), l = t.liquidHeightAt?.(x, z); row.push(l != null && l > g ? 'w' + Math.round(l) : Math.round(g)) } grid.push(row.join(' ')) }
      return { fine, grid, size: t.size, wrap: t.wrapSize ?? null, summit, roads, player: [p.x, p.y, p.z], spawn0: [sp.position.x, sp.position.y, sp.position.z, sp.heading], bots: s.bots.vehicles.length, remote: s.bots.remote, time: s.game.time }
    })
    info.errors = errors
    await writeFile(out, JSON.stringify(info, null, 1))
    console.log(JSON.stringify(info).slice(0, 4000))
  } else if (mode === 'scout') {
    // scout <plan.json> <outDir>: plan = [{ world, timeOfDay, weather, info, grid, poses: [{ name, position, target, fov, steps }] }]
    const [planFile, outDir] = rest
    const plan = JSON.parse(await readFile(planFile, 'utf8'))
    await mkdir(outDir, { recursive: true })
    for (const item of plan) {
      const w = item.world, tag = `${w.planet}${w.seed}${item.tag ? '-' + item.tag : ''}`
      const { page, context, errors } = await open(browser, { ...w, quality: item.quality ?? 5 })
      await page.evaluate((item) => {
        const s = window.mira, set = (id, v) => { if (s.params.get(id)) s.params.set(id, v) }
        set('sun.dayLength', 0); if (item.timeOfDay !== undefined) set('sun.timeOfDay', item.timeOfDay)
        for (const [id, v] of Object.entries(item.params ?? {})) set(id, v)
      }, item)
      await page.evaluate(() => window.__clock.step(30))
      if (item.info !== false) {
        const info = await page.evaluate((grid) => {
          const s = window.mira, t = s.terrain, r1 = (v) => Math.round(v * 10) / 10
          const P = (p) => p && [r1(p.x), r1(p.y), r1(p.z)]
          const roads = (t.roadPaths?.() ?? []).map((r) => ({ kind: r.kind, n: r.points.length, first: P(r.points[0]), mid: P(r.points[r.points.length >> 1]), last: P(r.points[r.points.length - 1]) }))
          const caverns = (t.data?.caverns ?? []).map((c) => ({ x: r1(c.x), y: r1(c.y), z: r1(c.z), dir: [r1(c.dirX * 100) / 100, r1(c.dirZ * 100) / 100], length: r1(c.length), bend: r1(c.bend), half: r1(c.tunnelHalf), h: r1(c.tunnelHeight), portal: r1(c.portal) }))
          const sp = t.spawnPoint(0), sea = t.liquidHeightAt?.(t.size * 0.49, t.size * 0.49)
          const out = { size: t.size, summit: t.summit?.() ?? null, spawn: [r1(sp.position.x), r1(sp.position.y), r1(sp.position.z), r1(sp.heading)], sea, roads, caverns, params: Object.fromEntries(['sun.timeOfDay', 'sun.spatialScale', 'sun.tilt', 'world.seaLevel'].map((id) => [id, s.params.get(id)?.value])) }
          if (grid) { const f = []; for (let z = -1024; z < 1024; z += 32) { const row = []; for (let x = -1024; x < 1024; x += 32) { const g = t.heightAt(x, z), l = t.liquidHeightAt?.(x, z); row.push(Math.round(l != null && l > g ? l : g) + (l != null && l > g ? 0.5 : 0)) } f.push(row) } out.fine = f }
          return out
        }, Boolean(item.grid))
        await writeFile(join(outDir, `${tag}.json`), JSON.stringify(info))
        console.log(tag, JSON.stringify({ ...info, fine: undefined }).slice(0, 3000))
      }
      if (item.probe) {
        const r = await page.evaluate(item.probe)
        await writeFile(join(outDir, `${tag}-probe.json`), JSON.stringify(r))
        console.log(tag, 'probe', JSON.stringify(r).slice(0, 2500))
      }
      for (const pose of item.poses ?? []) {
        if (pose.params) { await page.evaluate((p) => { for (const [id, v] of Object.entries(p)) window.mira.params.get(id) && window.mira.params.set(id, v) }, pose.params); await page.evaluate(() => window.__clock.step(10)) }
        await page.evaluate((p) => window.mira.camera.playPath({ type: 'free', safety: p.safety ?? true, keys: [{ t: 0, position: p.position, target: p.target, fov: p.fov ?? 40 }] }), pose)
        await page.evaluate((n) => window.__clock.step(n), pose.steps ?? 20)
        await page.locator('canvas').first().screenshot({ path: join(outDir, `${tag}-${pose.name}.png`) })
        const sun = await page.evaluate(() => { const k = window.mira.game.scene.children.find((o) => 'sunDirection' in o); return k?.sunDirection?.value.y })
        console.log(`${tag}-${pose.name}.png sunY ${sun?.toFixed(3)}`)
      }
      if (errors.length) console.log(tag, 'errors', errors.slice(0, 3).join(' | '))
      await context.close()
    }
  } else if (mode === 'probe') {
    const [outDir, hour, ...planets] = rest
    await mkdir(outDir, { recursive: true })
    for (const planet of planets) {
      const { page, context } = await open(browser, { planet, seed: 7 })
      const before = await page.evaluate(() => { const g = (id) => window.mira.params.get(id)?.value; return { tod: g('sun.timeOfDay'), len: g('sun.dayLength'), epoch: g('sun.dayEpoch'), scale: g('sun.spatialScale'), rayleigh: g('sky.rayleigh') } })
      await page.evaluate((h) => { const s = window.mira; s.params.set('sun.dayLength', 0); s.params.set('sun.timeOfDay', Number(h)) }, hour)
      await page.evaluate(() => window.__clock.step(90))
      const info = await page.evaluate(() => {
        const s = window.mira, g = (id) => s.params.get(id)?.value, c = s.game.camera.position
        let light = null; s.game.scene.traverse((o) => { if (o.isDirectionalLight && !light) light = o })
        const d = light ? light.position.clone().sub(light.target.position).normalize() : null
        const lon = 2 * Math.PI * Math.round(g('sun.spatialScale')) / s.terrain.size * c.x
        return { tod: g('sun.timeOfDay'), len: g('sun.dayLength'), epoch: g('sun.dayEpoch'), cam: [c.x, c.y, c.z].map(Math.round), localHour: ((g('sun.timeOfDay') + lon * 12 / Math.PI) % 24 + 24) % 24, sunY: d && +d.y.toFixed(3), intensity: light && +light.intensity.toFixed(2) }
      })
      await page.locator('canvas').first().screenshot({ path: join(outDir, `${planet}.png`) })
      console.log(planet, JSON.stringify({ before, info }))
      await context.close()
    }
  } else if (mode === 'scene') {
    const [file, outDir] = rest
    const scene = JSON.parse(await readFile(file, 'utf8'))
    await mkdir(outDir, { recursive: true })
    const { page, errors } = await open(browser, { ...scene.world, quality: 5 })
    await page.evaluate((p) => { for (const [id, v] of Object.entries(p ?? {})) if (window.mira.params.get(id)) window.mira.params.set(id, v) }, scene.world.params)
    const pinned = await page.evaluate(() => { const g = (id) => window.mira.params.get(id)?.value; return { quality: g('gfx.quality'), auto: g('gfx.auto'), tod: g('sun.timeOfDay'), len: g('sun.dayLength'), canvas: [window.mira.game.renderer.domElement.width, window.mira.game.renderer.domElement.height] } })
    console.log('pinned', JSON.stringify(pinned))
    // Settle a second after entry, as a capture would.
    await page.evaluate(() => window.__clock.step(60))
    const started = await page.evaluate((scene) => {
      const s = window.mira
      const choreo = s.bots.choreo.play(scene.bots)
      const path = s.camera.playPath(scene.camera)
      return { choreo, path, t0: s.game.time, bots: s.bots.vehicles.map((v) => v.kind) }
    }, scene)
    console.log('started', JSON.stringify(started))
    const fps = 30, frames = Math.round(scene.duration * fps)
    const shots = new Set(scene.check?.frames ?? [Math.round(frames / 4), Math.round(frames / 2), Math.round(frames * 3 / 4), frames - 1])
    const log = []
    for (let f = 0; f < frames; f++) {
      if (f > 0) await page.evaluate(() => window.__clock.step(1, 1000 / 30))
      const row = await page.evaluate(() => {
        const s = window.mira, c = s.game.camera.position, t = s.terrain
        const ground = t.heightAt(c.x, c.z), liq = t.liquidHeightAt?.(c.x, c.z)
        return {
          t: +(s.camera.pathTime).toFixed(3), ct: +(s.bots.choreo.time).toFixed(3), active: s.bots.choreo.active,
          cam: [c.x, c.y, c.z].map((v) => +v.toFixed(2)), sun: (() => { const k = s.game.scene.children.find((o) => 'sunDirection' in o); const v = k?.sunDirection?.value; return v ? [v.x, v.y, v.z].map((n) => +n.toFixed(3)) : null })(), camAboveGround: +(c.y - ground).toFixed(2), liquid: liq ?? null, fov: s.game.camera.fov,
          bots: s.bots.vehicles.map((v, i) => { const p = v.body.translation(), l = v.body.linvel(); return { i, k: v.kind, p: [p.x, p.y, p.z].map((x) => +x.toFixed(1)), v: +Math.hypot(l.x, l.y, l.z).toFixed(1), d: s.bots.brainList[i]?.directive?.kind ?? null } }),
          player: (() => { const p = s.player.body.translation(); return [p.x, p.y, p.z].map((x) => +x.toFixed(1)) })(),
        }
      })
      log.push(row)
      if (shots.has(f)) await page.locator('canvas').first().screenshot({ path: join(outDir, `f${String(f).padStart(4, '0')}.png`) })
    }
    // After the timeline: bots back to their own minds.
    await page.evaluate(() => window.__clock.step(30, 1000 / 30))
    const after = await page.evaluate(() => ({ active: window.mira.bots.choreo.active, directives: window.mira.bots.brainList.map((b) => b.directive?.kind ?? null), pathActive: window.mira.camera.pathActive }))
    const nonFinite = log.some((r) => r.bots.some((b) => b.p.some((x) => !Number.isFinite(x))) || r.cam.some((x) => !Number.isFinite(x)))
    const minAbove = Math.min(...log.map((r) => r.camAboveGround))
    const summary = { started, frames, nonFinite, minCamAboveGround: minAbove, after, errors: errors.slice(0, 20) }
    await writeFile(join(outDir, 'log.json'), JSON.stringify({ summary, log }, null, 1))
    console.log('summary', JSON.stringify(summary))
    for (const f of [...shots].sort((a, b) => a - b)) { const r = log[f]; if (r) console.log(`f${f} t=${r.t} sun=${r.sun} cam=${r.cam} above=${r.camAboveGround} bots=${r.bots.map((b) => `${b.i}:${b.k}@${b.p}/${b.v}/${b.d}`).join(' ')}`) }
  }
} finally {
  await browser.close()
}
