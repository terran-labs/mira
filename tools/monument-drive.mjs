/**
 * A real drive at the landmark: into a solid part of it, and through its opening where it has
 * one. A review tool for a change to the landmark's colliders, not a blocking check.
 *
 *   tools/heavy.sh node tools/monument-drive.mjs http://127.0.0.1:5397/ /tmp/out [planet:seed,...] [through planets]
 *
 * On each world it:
 *   1. counts the shader modules and render pipelines built while `world.monumentVariant` is
 *      switched through all nine designs and back to the world's own (it should be none);
 *   2. drives the buggy, throttle held, at the landmark's outermost ground-level collider from
 *      14 m outside it, and reports how far it got (it must stop short of the collider's centre);
 *   3. on the worlds named last, drives along the landmark's own axis from one side to the
 *      other, and reports whether it came out and how far it strayed sideways.
 * Writes drive.json and one frame per run beside it. Exits 1 if a run fails or the page logs
 * an error.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5397/', out = '/tmp/mira-monument-9worlds/drive', worldsArg = 'volcanic:1,alpine:1,archipelago:1,badlands:1', throughArg = 'volcanic,alpine,archipelago,badlands'] = process.argv.slice(2)
const through = new Set(throughArg.split(','))
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('monument-drive: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** Helpers every step in the page uses. */
const install = () => {
  const s = window.mira, m = s.terrain.data.monument, V = s.game.camera.position.constructor
  const yaw = Math.atan2(m.dirX, m.dirZ), c = Math.cos(yaw), sn = Math.sin(yaw), k = m.scale
  window.md = {
    m, k,
    world: (lx, lz) => ({ x: m.x + (lx * c + lz * sn) * k, z: m.z + (-lx * sn + lz * c) * k }),
    local: p => { const dx = p.x - m.x, dz = p.z - m.z; return { x: (dx * c - dz * sn) / k, z: (dx * sn + dz * c) / k } },
    // teleport's heading is the way the tail points, so this faces the buggy at (tx, tz).
    put: (x, z, tx, tz) => s.player.teleport(new V(x, s.terrain.heightAt(x, z) + 1.2, z), Math.atan2(x - tx, z - tz)),
    key: (code, down) => window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true })),
    speed: () => { const v = s.player.body.linvel(); return Math.hypot(v.x, v.z) },
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = 0
try {
  for (const spec of worldsArg.split(',')) {
    const [planet, seed] = spec.split(':')
    const page = await browser.newPage({ viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, socket => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=buggy&planet=${planet}&seed=${seed}&gfx=4`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    const start = await page.evaluate(() => {
      const s = window.mira
      s.shell?.play(); document.activeElement?.blur?.()
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      s.params.set('sun.timeOfDay', 15); s.params.set('sun.dayLength', 0); s.params.set('weather.storminess', 0)
      const device = s.game.renderer.backend?.device
      window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!device, labels: [] }
      if (device) for (const [name, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
        const original = device[name].bind(device)
        device[name] = (...args) => {
          window.gpuBuilt[key]++
          // What was built, so a stray build can be put down to its owner.
          if (key === 'pipelines') window.gpuBuilt.labels.push(String(args[0]?.label ?? '(unnamed)'))
          return original(...args)
        }
      }
      const m = s.terrain.data.monument
      return { variant: s.params.get('world.monumentVariant')?.value, kind: m.kind, seed: m.seed, scale: m.scale, backend: s.game.renderer.backend?.constructor?.name }
    })
    await page.evaluate(install)
    console.log(`${planet}:${seed} start ${JSON.stringify(start)}`)
    // Look at the landmark from nearby so every switch is drawn, then count what each one builds.
    await page.evaluate(() => { const p = window.md.world(-6, 30); window.md.put(p.x, p.z, window.md.m.x, window.md.m.z) })
    // Let the start-up's own shader work finish, so what is counted below is the landmark's.
    for (let i = 0, last = -1, quiet = 0; i < 40 && quiet < 3; i++) {
      await ticks(page, 120)
      if (i === 0) console.log(`${planet}:${seed} settling`)
      const now = await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)
      quiet = now === last ? quiet + 1 : 0
      last = now
    }
    // The same length of time with nothing switched: what the game builds on its own.
    const idleFrom = await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)
    await ticks(page, 600)
    const idle = (await page.evaluate(() => window.gpuBuilt.modules + window.gpuBuilt.pipelines)) - idleFrom
    const before = await page.evaluate(() => ({ modules: window.gpuBuilt.modules, pipelines: window.gpuBuilt.pipelines, labels: window.gpuBuilt.labels.length }))
    console.log(`${planet}:${seed} settled with ${before.modules} modules, ${before.pipelines} pipelines built since start`)
    const counts = [], perSwitch = []
    for (const v of [0, 1, 2, 3, 4, 5, 6, 7, 8, -1]) {
      const was = await page.evaluate(v => { const b = window.gpuBuilt.modules + window.gpuBuilt.pipelines; window.mira.params.set('world.monumentVariant', v); return b }, v)
      await ticks(page, 60)
      const got = await page.evaluate(() => ({ colliders: window.mira.terrain.monument.colliders.length, built: window.gpuBuilt.modules + window.gpuBuilt.pipelines }))
      counts.push(got.colliders)
      perSwitch.push(got.built - was)
    }
    const after = await page.evaluate(from => ({ modules: window.gpuBuilt.modules, pipelines: window.gpuBuilt.pipelines, counted: window.gpuBuilt.counted, built: window.gpuBuilt.labels.slice(from) }), before.labels)
    // A pipeline built for the landmark's own two materials is the fault this looks for.
    const ours = after.built.filter(label => /monument|MeshStandardNodeMaterial_|SpriteNodeMaterial_/i.test(label))
    const switches = { newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, idleBuilds: idle, perSwitch, built: after.built, colliderCounts: counts }
    console.log(`${planet}:${seed} ten live switches: modules+${switches.newModules} pipelines+${switches.newPipelines} per switch ${perSwitch.join(',')} (idle window built ${idle}) colliders ${counts.join(',')}`)
    for (const label of after.built) console.log(`  built during switches: ${label}`)
    void ours
    if (switches.newModules || switches.newPipelines || !switches.counted) failed++

    // 2. Into the outermost collider that stands at vehicle height.
    const target = await page.evaluate(() => {
      const { m, world, local, put } = window.md
      let best = null
      for (const c of window.mira.terrain.monument.colliders) {
        const t = c.collider.translation(), ground = window.mira.terrain.heightAt(t.x, t.z)
        const half = c.collider.halfExtents?.() ?? { y: c.collider.halfHeight?.() ?? 1 }
        // It has to span the buggy's height where it stands.
        if (t.y - half.y > ground + 0.6 || t.y + half.y < ground + 1.6) continue
        const l = local(t), r = Math.hypot(l.x, l.z)
        if (r < 2) continue
        // Stout: at least 1.6 m across its second narrowest way, so a buggy cannot glance off it.
        const sizes = half.x === undefined ? [c.collider.radius(), c.collider.radius(), half.y] : [half.x, half.y, half.z]
        const stout = [...sizes].sort((a, b) => a - b)[1] >= 0.8
        const cand = { r, lx: l.x, lz: l.z, x: t.x, z: t.z, stout }
        if (!best || (cand.stout && !best.stout) || (cand.stout === best.stout && r > best.r)) best = cand
      }
      if (!best) return null
      const from = world(best.lx * (1 + 14 / best.r), best.lz * (1 + 14 / best.r))
      put(from.x, from.z, best.x, best.z)
      return { ...best, from, dist: Math.hypot(from.x - best.x, from.z - best.z), m: { x: m.x, z: m.z } }
    })
    if (!target) { console.log(`${planet}:${seed} no ground-level collider found`); failed++ } else {
      await ticks(page, 90)
      await page.evaluate(() => window.md.key('KeyW', true))
      let maxS = -Infinity, lateral = 0, moved = 0, endSpeed = 0
      for (let i = 0; i < 24; i++) {
        await ticks(page, 20)
        const r = await page.evaluate(t => {
          const p = window.mira.player.body.translation()
          const ax = (t.x - t.from.x) / t.dist, az = (t.z - t.from.z) / t.dist
          const s = (p.x - t.from.x) * ax + (p.z - t.from.z) * az
          return { s, lat: (p.x - t.from.x) * -az + (p.z - t.from.z) * ax, speed: window.md.speed(), finite: [p.x, p.y, p.z].every(Number.isFinite) }
        }, target)
        if (r.s > maxS) { maxS = r.s; lateral = r.lat }
        moved = Math.max(moved, r.s); endSpeed = r.speed
        if (!r.finite) failed++
      }
      await page.screenshot({ path: `${out}/${planet}-seed${seed}-solid.png` })
      await page.evaluate(() => window.md.key('KeyW', false))
      // Blocked: it moved under throttle and either never reached the collider's centre, or
      // (a leaning part, whose foot is not under its centre) ended stalled against it.
      const blocked = moved > 3 && (maxS < target.dist - 0.4 || (maxS < target.dist + 3 && endSpeed < 1))
      const row = { planet, seed, run: 'solid', blocked, stout: target.stout, startDistance: +target.dist.toFixed(1), furthest: +maxS.toFixed(1), lateralThere: +lateral.toFixed(1), endSpeed: +endSpeed.toFixed(1), colliderLocal: [+target.lx.toFixed(1), +target.lz.toFixed(1)] }
      report.push(row)
      console.log(`${planet}:${seed} solid ${JSON.stringify(row)}`)
      if (!blocked) failed++
    }

    // 3. Through the opening, along the landmark's own axis.
    if (through.has(planet)) {
      await page.evaluate(() => { const { world, put } = window.md, a = world(0, -21), b = world(0, 21); put(a.x, a.z, b.x, b.z) })
      await ticks(page, 90)
      await page.evaluate(() => window.md.key('KeyW', true))
      let z = -21, stray = 0, steps = 0, strayInside = 0
      for (; steps < 45 && z < 17; steps++) {
        await ticks(page, 20)
        const l = await page.evaluate(() => window.md.local(window.mira.player.body.translation()))
        z = l.z
        stray = Math.max(stray, Math.abs(l.x))
        if (Math.abs(l.z) < 6) strayInside = Math.max(strayInside, Math.abs(l.x))
        if (Math.abs(l.z) < 1.5) await page.screenshot({ path: `${out}/${planet}-seed${seed}-through.png` })
      }
      await page.evaluate(() => window.md.key('KeyW', false))
      // Through: it came out the far side having stayed in the opening while inside it.
      const passed = z >= 17 && strayInside < 3
      const row = { planet, seed, run: 'through', passed, endZ: +z.toFixed(1), strayInsideOpening: +strayInside.toFixed(2), strayOverall: +stray.toFixed(2), ticks: steps * 20 }
      report.push(row)
      console.log(`${planet}:${seed} through ${JSON.stringify(row)}`)
      if (!passed) failed++
    }
    report.push({ planet, seed, run: 'switches', ...switches, start, errors })
    console.log(`${planet}:${seed} errors=${errors.length}`)
    for (const e of errors) console.log(`  ${e.slice(0, 300)}`)
    if (errors.length) failed++
    await page.close()
  }
} finally {
  await writeFile(`${out}/drive.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
console.log(failed ? `monument-drive: ${failed} failure(s)` : 'monument-drive: all runs passed')
process.exit(failed ? 1 : 0)
