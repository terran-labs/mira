/**
 * Mushroom grotto captures (#37): a grotto on each of three worlds, with the buggy beside it
 * for scale, by day, at dusk and at night. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/grotto-shots.mjs http://127.0.0.1:5631/ /tmp/out <treatment 1..4> [frames,stats,builds,drive,lod,approach,variety] [--phone|--desktop] [--webgl] [--worlds=swamp,archipelago,alpine]
 *
 * `frames`: per world, a wide view by day, dusk and night and a close view under the caps at
 * night; 1440x900 and 390x844 by default. `stats` (first world, desktop): mushrooms and
 * stands drawn at each graphics level, and the draw calls and triangles the grottos add.
 * `builds` (desktop): shader modules and pipelines built on entering the first world with
 * grottos off and with them on, and when dusk arrives with a grotto in view. Writes
 * report-<size>.json beside the PNGs. `drive` (desktop, elder grove): the buggy driven into the
 * tallest stem and under its cap, with what it did. `variety` (#283): the first four grottos
 * of each world, each framed by day and at night, with a sheet of the four side by side, and
 * what the GPU was asked to build on coming up to each (none is right). `--webgl` runs the
 * page on WebGL 2 (`?webgl=1`), where the count is of programs and shaders; `--control` makes
 * the same visits with the grottos never drawn, so what else is built on the way can be told apart.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { readFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { endArrival } from './lib/place-vehicle.mjs'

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
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (!window.gpuBuilt && gl) {
      // WebGL 2: a program is its pipeline, a shader its module.
      window.gpuBuilt = { modules: 0, pipelines: 0, counted: true, backend: 'webgl2' }
      for (const [fn, key] of [['createShader', 'modules'], ['createProgram', 'pipelines']]) {
        const original = gl[fn].bind(gl)
        gl[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
      }
      return
    }
    if (window.gpuBuilt || !device) { window.gpuBuilt ??= { modules: 0, pipelines: 0, counted: false }; return }
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: true, backend: 'webgpu' }
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
    }
  }
  /** The grotto with the most mushrooms (or the `index`th), and the buggy parked beside it. `back` metres from it, `up` above its ground. */
  window.frameGrotto = (back, up, lookUp, index) => {
    const t = s.terrain, sites = t.grottos?.layout?.() ?? []
    if (!sites.length) return null
    const site = index === undefined ? [...sites].sort((a, b) => b.plants.length - a.plants.length)[0] : sites[index]
    if (!site) return null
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
    return { sites: sites.length, plants: site.plants.length, style: site.style, species: site.species, tallest: +tallest.toFixed(1), at: [site.x, y, site.z].map(n => +n.toFixed(1)) }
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
      const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
      const errors = []
      page.on('pageerror', e => errors.push(`pageerror: ${e.message}`))
      page.on('console', m => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
      await page.routeWebSocket(/\/ws/, socket => socket.close())
      // A real entry: the grottos are part of the world the link names, so they are planted and
      // warmed with everything else before the veil lifts, as a player's would be.
      const webgl = flags.includes('--webgl') ? '&webgl=1' : ''
      await page.goto(grottos ? `${base}?autoplay=1&vehicle=buggy&world=${world}.1~world.grottos=${grottos}&gfx=4${webgl}` : `${base}?autoplay=1&vehicle=buggy&planet=${world}&seed=1&gfx=4${webgl}`)
      await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
      await checkProfile(page, phone, 'grotto-shots')
      await endArrival(page)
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

    if (wants.includes('variety')) for (const world of worlds) {
      const backend = flags.includes('--webgl') ? 'webgl2' : 'webgpu'
      const { page, errors } = await open(world, treatment)
      // The control: the same visits with the grottos planted but never drawn, to see what else is built on the way.
      const control = flags.includes('--control')
      if (control) await page.evaluate(() => { const g = window.mira.game.scene.getObjectByName('grottos'); g.parent.remove(g) })
      const built = () => page.evaluate(() => ({ ...window.gpuBuilt }))
      const less = (a, b) => ({ modules: a.modules - b.modules, pipelines: a.pipelines - b.pipelines })
      const rows = [], sheets = []
      let mark = await built()
      const counted = mark.counted, countedBackend = mark.backend
      for (const [light, h] of [['day', 13], ['night', 23]]) {
        if (light !== 'day') {
          // The hour turns with a grotto in view; what that builds is reported apart from the approaches.
          await hour(page, h)
          const now = await built()
          rows.push({ step: `turning to ${light}`, built: less(now, mark) })
          console.log(`variety ${size} ${backend} ${world} turning to ${light} built ${JSON.stringify(less(now, mark))}`)
          mark = now
        }
        const shots = []
        for (let index = 0; index < 4; index++) {
          // Coming up to it: from where it is a few light shapes, to the wide view, to under its caps,
          // so every level of detail of every shape it has is drawn on the way.
          let info = null
          for (const [back, up, lookUp] of [[160, 9, 3], [60, 7, 3], [7, 1.3, 4.5], [24, 5.5, 3]]) {
            info = await page.evaluate(([back, up, lookUp, index]) => window.frameGrotto(back, up, lookUp, index), [back, up, lookUp, index])
            if (!info) break
            await ticks(page, 90)
          }
          if (!info) break
          await ticks(page, 150)
          const path = `${out}/${world}-${size}-${backend}-${light}-site${index + 1}.png`
          if (!control) { await page.screenshot({ path }); shots.push(path) }
          const now = await built()
          rows.push({ step: `${light} site ${index + 1}`, style: info.style, species: info.species, plants: info.plants, frame: path, built: less(now, mark) })
          console.log(`variety${control ? ' control' : ''} ${size} ${backend} ${world} ${light} site ${index + 1} formation=${info.style} species=${info.species} plants=${info.plants} built ${JSON.stringify(less(now, mark))}`)
          mark = now
        }
        // The four side by side, each at half size.
        if (shots.length) {
          const sheet = await browser.newPage({ viewport: phone ? { width: 780, height: 1688 } : { width: 1440, height: 900 }, deviceScaleFactor: 1 })
          const images = await Promise.all(shots.map(async p => `data:image/png;base64,${(await readFile(p)).toString('base64')}`))
          await sheet.setContent(`<body style="margin:0;background:#000;display:grid;grid-template-columns:1fr 1fr;width:100vw;height:100vh">${images.map(src => `<img src="${src}" style="width:100%;height:100%;object-fit:cover;display:block">`).join('')}</body>`)
          await sheet.waitForFunction(() => [...document.images].every(i => i.complete), null, { timeout: 30000 })
          const path = `${out}/${world}-${size}-${backend}-${light}-sheet.png`
          await sheet.screenshot({ path })
          await sheet.close()
          sheets.push(path)
        }
      }
      report[`variety-${world}${control ? '-control' : ''}`] = { backend: countedBackend ?? backend, counted, rows, sheets, errors: errors.slice(0, 8) }
      console.log(`variety ${size} ${backend} ${world} counted=${counted} sheets=${JSON.stringify(sheets)} errors=${errors.length}`)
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
        // A level this machine cannot run headless (Ultra stalls here) is reported as not run.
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
      // Coming in: the camera carried toward the elder from 300 m to 5 m at a driver's height,
      // a frame at set distances. Not a drive: two attempts to drive the buggy 300 m to a
      // grotto by script stalled short of it, so the camera is moved along the same line. With
      // each frame: the level of detail the elder is in, what the grottos cost, and what has
      // been built since the first frame (none is right).
      const { page, errors } = await open(worlds[0], treatment)
      await page.evaluate((control) => { window.approachControl = control }, flags.includes('--control'))
      const line = await page.evaluate(() => {
        const s = window.mira, t = s.terrain
        const site = [...t.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)[0]
        const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
        // The way in whose ground rises least above the elder's, so nothing hides it.
        let best = null
        for (let i = 0; i < 24; i++) {
          const a = i / 24 * Math.PI * 2
          let top = -Infinity
          for (let k = 1; k <= 60; k++) top = Math.max(top, t.heightAt(tall.x + Math.cos(a) * 5 * k, tall.z + Math.sin(a) * 5 * k) - k * 0.02)
          if (!best || top < best.top) best = { a, top }
        }
        window.approach = { tall, a: best.a }
        // The control: the same move with the grottos planted but never drawn, to see what else is built along the way.
        if (window.approachControl) { const g = s.game.scene.getObjectByName('grottos'); g.parent.remove(g) }
        s.player.teleport(new s.game.camera.position.constructor(tall.x + Math.cos(best.a + 0.5) * 9, t.heightAt(tall.x + Math.cos(best.a + 0.5) * 9, tall.z + Math.sin(best.a + 0.5) * 9) + 1, tall.z + Math.sin(best.a + 0.5) * 9), best.a)
        s.game.input.external.brakes = true
        return { elderHeight: +(tall.scale * 3).toFixed(1) }
      })
      const shots = [], rows = []
      let before = null
      for (const metres of [300, 240, 190, 150, 120, 95, 75, 60, 48, 38, 30, 22, 15, 9, 5]) {
        await page.evaluate((metres) => {
          const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor, A = window.approach
          const x = A.tall.x + Math.cos(A.a) * metres, z = A.tall.z + Math.sin(A.a) * metres
          const y = Math.max(t.heightAt(x, z), t.liquidHeightAt?.(x, z) ?? -Infinity) + 1.6
          s.camera.setCinematicPose(new V(x, y, z), new V(A.tall.x, A.tall.y + A.tall.scale * 1.6, A.tall.z), 60)
        }, metres)
        await page.waitForFunction((metres) => {
          const A = window.approach, c = window.mira.game.camera.position
          return Math.abs(Math.hypot(c.x - A.tall.x, c.z - A.tall.z) - metres) < 0.5
        }, metres, { timeout: 30000 }).catch(() => {})
        await ticks(page, 20)
        before ??= await page.evaluate(() => ({ ...window.gpuBuilt }))
        const path = `${out}/approach-${size}${flags.includes('--control') ? '-control' : ''}-${String(metres).padStart(3, '0')}m.png`
        await page.screenshot({ path })
        shots.push(path)
        const row = await page.evaluate(() => {
          const s = window.mira, A = window.approach, d = s.terrain.grottos.drawn(), c = s.game.camera.position
          const elder = d.plants.find(p => p.x === A.tall.x && p.z === A.tall.z)
          return { cameraToElder: +Math.hypot(c.x - A.tall.x, c.z - A.tall.z).toFixed(0), elderLod: elder?.lod ?? -1, byLod: d.byLod, triangles: Math.round(d.triangles), draws: d.draws, built: { ...window.gpuBuilt } }
        })
        rows.push({ ...row, built: { modules: row.built.modules - before.modules, pipelines: row.built.pipelines - before.pipelines } })
        console.log(`approach ${size} ${metres}m ${JSON.stringify(rows[rows.length - 1])}`)
      }
      report.approach = { line, rows, shots, errors: errors.slice(0, 8) }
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
        const SOLID = 1.4
        // An elder grove where the formations are mixed; otherwise the biggest of the one formation.
        const all = [...t.grottos.layout()].sort((a, b) => b.plants.length - a.plants.length)
        const site = (treatment === 1 ? all.find(g => g.style === 0) : null) ?? all[0]
        const BUILD = [[1.6, 0.3], [0.8, 0.2], [2.25, 0.42]][site.style]
        const tall = site.plants.reduce((a, b) => (b.scale > a.scale ? b : a))
        const solid = site.plants.filter(p => p.scale >= SOLID)
        // A ring is driven across its middle; a grove or a stand past its tallest, under the cap.
        const aim = site.style === 1 ? { x: site.x, z: site.z } : { x: tall.x, z: tall.z }
        const capR = BUILD[0] * tall.scale
        const lines = []
        for (let i = 0; i < 24; i++) for (const aside of site.style === 1 ? [0] : [0.45, -0.45, 0.6, -0.6]) {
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
    await writeFile(`${out}/report-${size}${flags.includes('--webgl') ? '-webgl2' : ''}${flags.includes('--control') ? '-control' : ''}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
