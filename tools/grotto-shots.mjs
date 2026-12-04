/**
 * Mushroom grotto captures (#37): a grotto on each of three worlds, with the buggy beside it
 * for scale, by day, at dusk and at night. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/grotto-shots.mjs http://127.0.0.1:5631/ /tmp/out <treatment 1..3> [frames,stats,builds,drive,lod,approach] [--phone|--desktop] [--worlds=swamp,archipelago,alpine]
 *
 * `frames`: per world, a wide view by day, dusk and night and a close view under the caps at
 * night; 1440x900 and 390x844 by default. `stats` (first world, desktop): mushrooms and
 * stands drawn at each graphics level, and the draw calls and triangles the grottos add.
 * `builds` (desktop): shader modules and pipelines built on entering the first world with
 * grottos off and with them on, and when dusk arrives with a grotto in view. Writes
 * report-<size>.json beside the PNGs. `drive` (desktop, elder grove): the buggy driven into the
 * tallest stem and under its cap, with what it did.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5631/', out = '/tmp/pico/grottos', treatmentArg = '1', list = 'frames', ...flags] = process.argv.slice(2)
const treatment = Number(treatmentArg)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const worlds = (flags.find(f => f.startsWith('--worlds='))?.slice(9) ?? 'swamp,archipelago').split(',')
const wants = list.split(',')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('grotto-shots: deadline reached, giving up'); process.exit(2) }, 45 * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  /** Count what the GPU is asked to build from now on. */
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device
    if (window.gpuBuilt || !device) { window.gpuBuilt ??= { modules: 0, pipelines: 0, counted: false }; return }
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: true }
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
    }
  }
  /** The grotto with the most mushrooms, and the buggy parked beside it. `back` metres from it, `up` above its ground. */
  window.frameGrotto = (back, up, lookUp) => {
    const t = s.terrain, sites = t.grottos?.layout?.() ?? []
    if (!sites.length) return null
    const site = [...sites].sort((a, b) => b.plants.length - a.plants.length)[0]
    const y = t.heightAt(site.x, site.z)
    // From the side the ground is lowest between, so no rise hides the stand.
    let best = null
    for (let i = 0; i < 16; i++) {
      const a = i / 16 * Math.PI * 2
      let top = -Infinity
      for (let k = 1; k <= 6; k++) top = Math.max(top, t.heightAt(site.x + Math.cos(a) * back * k / 6, site.z + Math.sin(a) * back * k / 6))
      if (!best || top < best.top) best = { a, top }
    }
    const a = best.a, cx = site.x + Math.cos(a) * back, cz = site.z + Math.sin(a) * back
    s.camera.setCinematicPose(new V(cx, Math.max(t.heightAt(cx, cz) + 1.2, y + up), cz), new V(site.x, y + lookUp, site.z), 55)
    // The buggy between the camera and the stand, a little to one side, so it is in a phone's narrow frame too.
    const bx = site.x + Math.cos(a + 0.2) * Math.min(11, back * 0.5), bz = site.z + Math.sin(a + 0.2) * Math.min(11, back * 0.5)
    s.player.teleport(new V(bx, t.heightAt(bx, bz) + 1, bz), a + 1.2)
    s.game.input.external.brakes = true
    const tallest = Math.max(...site.plants.map(p => p.scale)) * 3
    return { sites: sites.length, plants: site.plants.length, tallest: +tallest.toFixed(1), at: [site.x, y, site.z].map(n => +n.toFixed(1)) }
  }
  window.grottoStats = () => {
    const g = s.terrain.grottos, m = s.game.performance
    let stands = 0, shown = 0
    s.game.scene.getObjectByName('grottos')?.traverse(o => { if (o.isInstancedMesh) { stands++; if (o.visible) shown++ } })
    return { mushrooms: g?.count ?? 0, standsInView: shown, standsInWorld: stands, draws: m.drawCalls, triangles: m.triangles }
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const phone = size === 'phone', report = {}
    const open = async (world, grottos) => {
      const page = await browser.newPage({ viewport: phone ? { width: 390, height: 844 } : { width: 1440, height: 900 }, deviceScaleFactor: phone ? 2 : 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      // A real entry: the grottos are part of the world the link names, so they are planted and
      // warmed with everything else before the veil lifts, as a player's would be.
      await page.goto(grottos ? `${base}?autoplay=1&vehicle=buggy&world=${world}.1~world.grottos=${grottos}&gfx=4` : `${base}?autoplay=1&vehicle=buggy&planet=${world}&seed=1&gfx=4`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
      await page.evaluate(helpers)
      await page.evaluate(() => {
        const s = window.mira
        window.countBuilds()
        s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
        // One time of day everywhere: by default the hour turns with the place on the tile.
        s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
        s.params.set('gfx.quality', 4); s.params.set('weather.storminess', 0)
        window.hideUi()
      })
      // Long enough for the start-up veil to lift and everything to settle.
      await ticks(page, 480)
      return { page, errors }
    }
    const hour = async (page, h) => { await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), h); await ticks(page, 240) }

    if (wants.includes('frames')) for (const world of worlds) {
      const { page, errors } = await open(world, treatment)
      const shots = []
      let info = null
      for (const [light, h] of [['day', 13], ['dusk', 17.9], ['night', 23]]) {
        info = await page.evaluate(() => window.frameGrotto(24, 5.5, 3))
        if (!info) break
        await hour(page, h)
        const path = `${out}/${world}-${size}-${light}-wide.png`
        await page.screenshot({ path })
        shots.push(path)
      }
      if (info) {
        // Under the caps, looking up at the gills.
        await page.evaluate(() => window.frameGrotto(7, 1.3, 4.5))
        await ticks(page, 300)
        const path = `${out}/${world}-${size}-night-under.png`
        await page.screenshot({ path })
        shots.push(path)
      }
      report[world] = { info, shots, errors: errors.slice(0, 8) }
      console.log(`frames ${size} ${world} ${JSON.stringify(info)} frames=${shots.length} errors=${errors.length}`)
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
      await page.close()
    }

    if (wants.includes('stats') && !phone) {
      const { page } = await open(worlds[0], treatment)
      await page.evaluate(() => window.frameGrotto(24, 5.5, 3))
      const rows = []
      for (let level = 0; level <= 5; level++) {
        await page.evaluate((level) => window.mira.params.set('gfx.quality', level), level)
        await ticks(page, 300)
        const on = await page.evaluate(() => window.grottoStats())
        // The same view without them: what they add.
        await page.evaluate(() => { window.mira.game.scene.getObjectByName('grottos').visible = false })
        await ticks(page, 20)
        const off = await page.evaluate(() => window.grottoStats())
        await page.evaluate(() => { window.mira.game.scene.getObjectByName('grottos').visible = true })
        const row = { level, mushrooms: on.mushrooms, standsInView: on.standsInView, standsInWorld: on.standsInWorld, drawsAdded: on.draws - off.draws, trianglesAdded: on.triangles - off.triangles }
        rows.push(row)
        console.log(`stats ${worlds[0]} ${JSON.stringify(row)}`)
      }
      report.stats = rows
      await page.close()
    }

    if (wants.includes('lod') && !phone) {
      // What the grottos cost by distance: the camera at 10, 40, 120 and 300 m from the biggest
      // grotto's elder, at each graphics level. Counted from the grotto's own meshes (what each
      // holds times its triangles), so nothing else in the frame is mixed in.
      const { page } = await open(worlds[0], treatment)
      const rows = []
      for (let level = 0; level <= 5; level++) {
        await page.evaluate((level) => window.mira.params.set('gfx.quality', level), level)
        // A level this machine cannot run headless (Cinematic stalls here) is reported as not run.
        if (!await ticks(page, 240).then(() => true, () => false)) { console.log(`lod ${worlds[0]} level ${level}: the game did not advance; not measured`); rows.push({ level, notRun: true }); break }
        const row = { level }
        // From far to near, so each figure is the level a mushroom settles at on the way in.
        for (const metres of [300, 120, 40, 10]) {
          await page.evaluate((metres) => {
            const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
            const site = [...t.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)[0]
            const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
            s.camera.setCinematicPose(new V(tall.x + metres, tall.y + 3, tall.z), new V(tall.x, tall.y + 3, tall.z), 55)
          }, metres)
          // Until the camera has arrived and the levels have settled.
          await page.waitForFunction((metres) => {
            const s = window.mira, site = [...s.terrain.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)[0]
            const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a)), c = s.game.camera.position
            return Math.abs(Math.hypot(c.x - tall.x, c.z - tall.z) - metres) < 1
          }, metres, { timeout: 30000 }).catch(() => {})
          await ticks(page, 30)
          const d = await page.evaluate(() => { const d = window.mira.terrain.grottos.drawn(); return { mushrooms: d.plants.length, byLod: d.byLod, triangles: Math.round(d.triangles), draws: d.draws } })
          row[`at${metres}m`] = d
        }
        rows.push(row)
        console.log(`lod ${worlds[0]} ${JSON.stringify(row)}`)
      }
      report.lod = rows
      await page.close()
    }

    if (wants.includes('approach')) {
      // Driving in: the buggy held at 20 m/s from 300 m out to the elder, the game's own chase
      // camera behind it, a frame at set distances. With each: the level of detail every
      // mushroom of the grotto is in, and what has been built since the drive began (none is right).
      const { page, errors } = await open(worlds[0], treatment)
      const start = await page.evaluate(() => {
        const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
        const site = [...t.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)[0]
        const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
        // The way in with no liquid and the least climbing.
        let best = null
        for (let i = 0; i < 24; i++) {
          const a = i / 24 * Math.PI * 2
          let rough = 0, last = t.heightAt(tall.x, tall.z)
          for (let k = 1; k <= 60; k++) {
            const x = tall.x + Math.cos(a) * 5 * k, z = tall.z + Math.sin(a) * 5 * k, h = t.heightAt(x, z)
            if (t.liquidKindAt?.(x, z)) rough += 1000
            rough += Math.abs(h - last); last = h
          }
          if (!best || rough < best.rough) best = { a, rough }
        }
        const dx = -Math.cos(best.a), dz = -Math.sin(best.a)
        const from = { x: tall.x - dx * 300, z: tall.z - dz * 300 }
        s.camera.clearCinematicPose(0)
        s.params.set('camera.mode', 0)
        s.player.teleport(new V(from.x, t.heightAt(from.x, from.z) + 1, from.z), Math.atan2(-dx, -dz))
        window.approach = { tall, dx, dz, from }
        return { rough: +best.rough.toFixed(0), elderHeight: +(tall.scale * 3).toFixed(1) }
      })
      await ticks(page, 240)
      const before = await page.evaluate(() => {
        const s = window.mira, input = s.game.input.external
        delete input.brakes; input.x = 0
        clearInterval(window.driver)
        window.driver = setInterval(() => {
          const A = window.approach, p = s.player.body.translation(), v = s.player.body.linvel(), q = s.player.object.quaternion
          // Throttle to 20 m/s, and steer back to the line to the elder.
          input.y = Math.max(0, Math.min(1, (20 - Math.hypot(v.x, v.z)) * 0.5))
          const fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
          const tx = A.tall.x - p.x, tz = A.tall.z - p.z, n = Math.hypot(tx, tz) || 1
          input.x = Math.max(-1, Math.min(1, (fx * tz - fz * tx) / n * 2.5))
        }, 8)
        return { ...window.gpuBuilt }
      })
      const shots = [], rows = []
      for (const metres of [300, 240, 190, 150, 120, 95, 75, 60, 48, 38, 30, 22, 15, 9, 5]) {
        const reached = await page.waitForFunction((metres) => {
          const s = window.mira, A = window.approach, p = s.player.body.translation()
          if (Math.hypot(p.x - A.tall.x, p.z - A.tall.z) > metres) return false
          s.game.pause()
          return true
        }, metres, { timeout: 40000 }).then(() => true, () => false)
        if (!reached) { console.log(`approach ${size}: did not reach ${metres} m`); break }
        const path = `${out}/approach-${size}-${String(metres).padStart(3, '0')}m.png`
        await page.screenshot({ path })
        shots.push(path)
        const row = await page.evaluate(() => {
          const s = window.mira, A = window.approach, d = s.terrain.grottos.drawn(), c = s.game.camera.position
          const elder = d.plants.find(p => p.x === A.tall.x && p.z === A.tall.z)
          return { cameraToElder: +Math.hypot(c.x - A.tall.x, c.z - A.tall.z).toFixed(0), elderLod: elder?.lod ?? -1, byLod: d.byLod, triangles: Math.round(d.triangles), draws: d.draws, built: { ...window.gpuBuilt } }
        })
        rows.push({ buggyToElder: metres, ...row, built: { modules: row.built.modules - before.modules, pipelines: row.built.pipelines - before.pipelines } })
        console.log(`approach ${size} ${metres}m ${JSON.stringify(rows[rows.length - 1])}`)
        await page.evaluate(() => window.mira.game.resume())
      }
      await page.evaluate(() => { clearInterval(window.driver); const i = window.mira.game.input.external; i.y = 0; i.x = 0; i.brakes = true })
      report.approach = { start, rows, shots, errors: errors.slice(0, 8) }
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
      await page.close()
    }

    if (wants.includes('drive') && !phone) {
      // A real drive: the buggy held at 12 m/s at the tallest stem, then along lines through
      // the grotto that clear every solid stem: under the cap for a grove or a stand, across the
      // middle for a ring. Each step checks every number is finite.
      const { page, errors } = await open(worlds[0], treatment)
      const plan = await page.evaluate((treatment) => {
        const s = window.mira, t = s.terrain
        const BUILD = [[1.6, 0.3], [0.8, 0.2], [2.25, 0.42]][treatment - 1], SOLID = 1.4
        const site = [...t.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)[0]
        const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
        const solid = site.plants.filter(p => p.scale >= SOLID)
        // A ring is driven across its middle; a grove or a stand past its tallest, under the cap.
        const aim = treatment === 2 ? { x: site.x, z: site.z } : { x: tall.x, z: tall.z }
        const capR = BUILD[0] * tall.scale
        const lines = []
        for (let i = 0; i < 24; i++) for (const aside of treatment === 2 ? [0] : [0.45, -0.45, 0.6, -0.6]) {
          const a = i / 24 * Math.PI * 2, dx = Math.cos(a), dz = Math.sin(a), off = aside * capR
          const ox = aim.x - dz * off, oz = aim.z + dx * off
          // How near the line passes each solid stem's edge, less the buggy's half width.
          let room = Infinity
          for (const p of solid) {
            const rx = p.x - ox, rz = p.z - oz, along = rx * dx + rz * dz
            if (Math.abs(along) > 26) continue
            room = Math.min(room, Math.abs(rx * -dz + rz * dx) - BUILD[1] * p.scale * 0.9 - 1.05)
          }
          lines.push({ a, off: +off.toFixed(2), room: +room.toFixed(2), ox, oz })
        }
        lines.sort((p, q) => q.room - p.room)
        // The two clearest lines that are not the same lane driven the other way.
        const picked = []
        for (const l of lines) if (picked.length < 2 && l.room > 0.3 && !picked.some(p => Math.abs(Math.cos(p.a - l.a)) > 0.9 && Math.abs(Math.abs(p.off) - Math.abs(l.off)) < 0.5)) picked.push(l)
        return { tall: { x: tall.x, z: tall.z, y: tall.y, scale: tall.scale }, aim, capR: +capR.toFixed(2), stemR: +(BUILD[1] * tall.scale).toFixed(2), solidStems: solid.length, plants: site.plants.length, picked, bestRoom: lines[0]?.room ?? null }
      }, treatment)
      console.log(`drive ${worlds[0]} plan ${JSON.stringify({ capR: plan.capR, stemR: plan.stemR, solidStems: plan.solidStems, plants: plan.plants, clearLines: plan.picked.length, bestRoom: plan.bestRoom })}`)
      const runs = []
      const tasks = [{ label: 'into-stem', a: 0.7, ox: plan.tall.x, oz: plan.tall.z, through: false }, ...plan.picked.map((l, i) => ({ label: `through-${i + 1}`, a: l.a, ox: l.ox, oz: l.oz, through: true, off: l.off, room: l.room }))]
      for (const task of tasks) {
        const result = await page.evaluate(({ task, plan }) => new Promise(done => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
          const dx = Math.cos(task.a), dz = Math.sin(task.a)
          const from = { x: task.ox - dx * 26, z: task.oz - dz * 26 }
          s.player.teleport(new V(from.x, t.heightAt(from.x, from.z) + 1, from.z), Math.atan2(-dx, -dz))
          const side = { x: plan.aim.x - dz * 20, z: plan.aim.z + dx * 20 }
          s.camera.setCinematicPose(new V(side.x, t.heightAt(side.x, side.z) + 5, side.z), new V(plan.aim.x, plan.tall.y + 3, plan.aim.z), 62)
          const input = s.game.input.external
          delete input.brakes; input.x = 0
          let nearest = Infinity, furthest = -Infinity, finite = true, fastest = 0, speed = 0
          const startTick = s.game.tick
          const timer = setInterval(() => {
            const p = s.player.body.translation(), v = s.player.body.linvel(), r = s.player.body.rotation()
            finite = finite && [p.x, p.y, p.z, v.x, v.y, v.z, r.x, r.y, r.z, r.w].every(Number.isFinite)
            speed = Math.hypot(v.x, v.z)
            fastest = Math.max(fastest, speed)
            input.y = Math.max(0, Math.min(1, (12 - speed) * 0.6))
            nearest = Math.min(nearest, Math.hypot(p.x - plan.tall.x, p.z - plan.tall.z))
            const along = (p.x - from.x) * dx + (p.z - from.z) * dz
            furthest = Math.max(furthest, along)
            // Stop the clock at 40 m (14 m past the middle), or after 7 seconds.
            if (along > 40 || s.game.tick - startTick > 420) {
              clearInterval(timer)
              const out = { nearestToTallestStem: +nearest.toFixed(2), wentAlong: +furthest.toFixed(1), middleAt: 26, cameOutTheFarSide: furthest > 38, speedAtEnd: +speed.toFixed(1), fastest: +fastest.toFixed(1), finite, heightOverGround: +(p.y - t.heightAt(p.x, p.z)).toFixed(2) }
              input.y = 0; input.brakes = true
              done(out)
            }
          }, 8)
        }), { task, plan })
        const path = `${out}/drive-${size}-${task.label}.png`
        await page.screenshot({ path })
        runs.push({ ...task, ...result, frame: path })
        console.log(`drive ${worlds[0]} ${task.label} ${JSON.stringify({ lineAside: task.off, roomOnPaper: task.room, ...result })}`)
      }
      report.drive = { plan, runs, errors: errors.slice(0, 8) }
      for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
      await page.close()
    }

    if (wants.includes('builds') && !phone) {
      // A real page load into the first world, once with grottos off and once with them on.
      // Counting starts as soon as the game answers, so `settling` is whatever was still being
      // built after that at the spawn; then a grotto is brought into view, then dusk and night.
      const rows = []
      for (const grottos of [0, treatment]) {
        const { page } = await open(worlds[0], grottos)
        const settled = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const info = await page.evaluate(() => window.frameGrotto?.(24, 5.5, 3))
        await ticks(page, 600)
        const seen = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await page.evaluate(() => window.frameGrotto?.(7, 1.3, 4.5))
        await ticks(page, 300)
        const close = await page.evaluate(() => ({ ...window.gpuBuilt }))
        await hour(page, 17.9); await hour(page, 23)
        const dark = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const d = (a, b) => ({ modules: a.modules - b.modules, pipelines: a.pipelines - b.pipelines })
        const row = { grottos, counted: settled.counted, grottoInView: !!info, settling: { modules: settled.modules, pipelines: settled.pipelines }, onFirstSight: d(seen, settled), underTheCaps: d(close, seen), asDuskAndNightArrive: d(dark, close) }
        rows.push(row)
        console.log(`builds ${worlds[0]} ${JSON.stringify(row)}`)
        await page.close()
      }
      report.builds = rows
    }
    await writeFile(`${out}/report-${size}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
