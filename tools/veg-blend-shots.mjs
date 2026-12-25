/**
 * Ground blending captures (#330): the same views with `terrain.vegBlend` off and on, at
 * desktop and phone size, on WebGPU and WebGL 2. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/veg-blend-shots.mjs http://beta.localhost:5730/ /tmp/out [--worlds=badlands,alpine,archipelago] [--sizes=desktop,phone] [--backends=webgpu,webgl] [--only=before,after]
 *
 * Use a `beta.` address so every other preview is at its beta value, as the owner sees it.
 * Views are found once per world, size and renderer, with the preview on, and reused for its
 * off and on runs (what the seabed grows differs by graphics level, so a phone's views are its own):
 *   badlands     sparse plants on open sand under a low sun: from the buggy's height, from
 *                close to the ground, and from above (where shade on the ground shows)
 *   alpine       the steepest grassy slope near the pad seen across the slope (hovering roots
 *                would show against it), and a meadow looking into a low sun
 *   archipelago  under water: a kelp holdfast, a seagrass tuft, and the bed between them
 * Each run also reports what the GPU was asked to build while the camera moved about and the
 * preview was switched off and on again (none is right), console errors, and what is drawn.
 * A frame that comes back black is taken again, and the retries are reported: headless Chrome
 * on WebGL 2 sometimes returns a black canvas for the first frames of a page (it does on the
 * commit this branch started from too). Writes a report-<worlds>.json.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'
import { checkProfile, PHONE } from './lib/phone-page.mjs'
import { placeVehicle } from './lib/place-vehicle.mjs'
import { worldToday } from './lib/world-link.mjs'

const [base = 'http://beta.localhost:5730/', out = '/tmp/mira330', ...flags] = process.argv.slice(2)
const list = (name, all) => (flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? all).split(',')
const worlds = list('worlds', 'badlands,alpine,archipelago'), sizes = list('sizes', 'desktop,phone'), backends = list('backends', 'webgpu,webgl')
const states = list('only', 'before,after')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('veg-blend-shots: deadline reached, giving up'); process.exit(2) }, 28 * 60 * 1000).unref()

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
    if (gl) {
      window.gpuBuilt = { modules: 0, pipelines: 0, backend: 'webgl2' }
      for (const [fn, key] of [['createShader', 'modules'], ['createProgram', 'pipelines']]) {
        const original = gl[fn].bind(gl)
        gl[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) }
      }
      return
    }
    window.gpuBuilt = { modules: 0, pipelines: 0, backend: device ? 'webgpu' : 'none', what: [] }
    if (!device) return
    for (const [fn, key] of [['createShaderModule', 'modules'], ['createRenderPipeline', 'pipelines'], ['createRenderPipelineAsync', 'pipelines']]) {
      const original = device[fn].bind(device)
      device[fn] = (...args) => {
        window.gpuBuilt[key]++
        // What was built, by the label three gives it, at the game tick it was asked for.
        if (window.gpuBuilt.what.length < 200) window.gpuBuilt.what.push(`${key}@${s.game.tick}:${args[0]?.label ?? ''}`)
        return original(...args)
      }
    }
  }
  window.coverStats = () => {
    const st = s.terrain.cover.stats(), m = s.game.performance
    return { drawn: st.drawn, near: st.near, draws: m?.drawCalls, triangles: m?.triangles }
  }
  /** Camera `up` metres over the ground at (x, z), looking at the ground `ahead` metres along (ax, az), `lookUp` over it. */
  // The camera never goes nearer the ground than a metre and its clearance (ChaseCamera.ts), so
  // a close frame is a long lens from about a metre up: `fov` in degrees.
  window.lookFrom = (x, z, up, ax, az, ahead, lookUp, fov = 55) => {
    const t = s.terrain
    s.camera.setCinematicPose(new V(x, t.heightAt(x, z) + up, z), new V(x + ax * ahead, t.heightAt(x + ax * ahead, z + az * ahead) + lookUp, z + az * ahead), fov)
  }
  window.lookAt = (px, py, pz, tx, ty, tz, fov = 55) => s.camera.setCinematicPose(new V(px, py, pz), new V(tx, ty, tz), fov)
  /** Where the sun is: a level unit vector toward it and its height in degrees. */
  window.sunAt = () => {
    let sun = null
    s.game.scene.traverse((o) => { if (!sun && o.isDirectionalLight && o.castShadow) sun = o })
    if (!sun) return null
    const d = sun.position.clone().sub(sun.target.position).normalize(), flat = Math.hypot(d.x, d.z) || 1
    return { ax: d.x / flat, az: d.z / flat, height: Math.asin(d.y) * 180 / Math.PI }
  }
  /** Plants of the layers that are not the main grass (kind 'plants') and of the main grass, near the camera. */
  window.plantsNear = () => {
    const cam = s.game.camera.position, sparse = [], grass = []
    for (const layer of s.terrain.cover.layers) {
      if (layer.spec.motes) continue
      const O = layer.slotOrigin, P = layer.slotParam, into = layer.cover ? grass : sparse
      // How many vertices the plant has: a rosette has many leaves, a pebble few.
      const detail = layer.spec.geometry.getAttribute('position').count
      for (let k = 0; k < P.length / 4; k++) {
        if (!(P[k * 4 + 1] > 0)) continue
        const x = O[k * 3], z = O[k * 3 + 2]
        if (Math.hypot(x - cam.x, z - cam.z) < 60) into.push([x, z, P[k * 4 + 1], detail])
      }
    }
    return { sparse, grass }
  }
  /** World positions of the feet of seabed plants drawn by meshes named `name`, nearest the camera first. */
  window.seabedFeet = (name, attr) => {
    const cam = s.game.camera.position, feet = []
    s.game.scene.getObjectByName('seabed-life')?.traverse((o) => {
      if (o.name !== name || !o.geometry) return
      const a = o.geometry.getAttribute(attr), count = o.geometry.instanceCount ?? a.count
      for (let k = 0; k < Math.min(count, a.count); k++) {
        const p = new V(a.getX(k), a.getY(k), a.getZ(k)).applyMatrix4(o.matrixWorld)
        feet.push({ x: p.x, y: p.y, z: p.z, size: a.getW(k), d: Math.hypot(p.x - cam.x, p.z - cam.z) })
      }
    })
    return feet.sort((a, b) => a.d - b.d).slice(0, 400)
  }
}

/** Set the clock so the sun stands `want` degrees up in the afternoon, and report where it is. */
async function lowSun(page, want) {
  let best = null
  for (let hour = 14; hour <= 20.01; hour += 0.25) {
    await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), hour)
    await ticks(page, 3)
    const sun = await page.evaluate(() => window.sunAt())
    if (sun && sun.height > 2 && (!best || Math.abs(sun.height - want) < Math.abs(best.sun.height - want))) best = { hour, sun }
  }
  if (!best) return null
  await page.evaluate((h) => window.mira.params.set('sun.timeOfDay', h), best.hour)
  await ticks(page, 6)
  return { hour: best.hour, ...(await page.evaluate(() => window.sunAt())) }
}

/** Places to stand round the first pad, each given `ticks` for the cover to replant. */
async function* roundPad(page, rings = 3, step = 55) {
  const pad = await page.evaluate(() => { const p = window.mira.terrain.data.layout.spawns[0]; return { x: p.x, z: p.z } })
  for (let ring = 1; ring <= rings; ring++) for (let i = 0; i < 6; i++) {
    const a = i / 6 * Math.PI * 2 + ring * 0.37
    const x = pad.x + Math.cos(a) * ring * step, z = pad.z + Math.sin(a) * ring * step
    await page.evaluate(([x, z]) => window.lookFrom(x, z, 1.8, 1, 0, 14, 0.3), [x, z])
    await ticks(page, 5)
    yield { x, z }
  }
}

const FINDERS = {
  /** A lone leafy plant and a lone grass tuft on open ground with few neighbours, on gentle ground. */
  async badlands(page) {
    let best = null
    for await (const _ of roundPad(page)) {
      const pose = await page.evaluate(() => {
        const t = window.mira.terrain, { sparse, grass } = window.plantsNear()
        const all = [...sparse, ...grass]
        const leafiest = Math.max(0, ...sparse.map((p) => p[3]))
        const lone = (list, want) => {
          let best = null
          for (const [x, z, scale, detail] of list) {
            if (want && detail !== want) continue
            const h = t.heightAt(x, z)
            if (Math.abs(t.heightAt(x + 4, z) - h) > 0.9 || Math.abs(t.heightAt(x, z + 4) - h) > 0.9) continue
            let close = 0, around = 0
            for (const [px, pz] of all) {
              const d = Math.hypot(px - x, pz - z)
              if (d < 1.2) close++
              if (d < 9) around++
            }
            // Big, alone at its foot, with a few others in view behind it.
            const score = scale * 3 - (close - 1) * 2 + Math.min(around, 14) * 0.15
            if (!best || score > best.score) best = { x, z, scale, score }
          }
          return best
        }
        const plant = lone(sparse, leafiest)
        if (!plant) return null
        // The nearest lone tuft of the main grass, for the seam where a blade meets sand.
        let tuft = null
        for (const [x, z, scale] of grass) {
          const d = Math.hypot(x - plant.x, z - plant.z)
          if (d < 4 || d > 30 || scale < 0.6) continue
          let close = 0
          for (const [px, pz] of all) if (Math.hypot(px - x, pz - z) < 1) close++
          if (close === 1 && (!tuft || d < tuft.d)) tuft = { x, z, scale, d }
        }
        return { ...plant, leafiest, tuft }
      })
      if (pose && (!best || pose.score > best.score)) best = pose
    }
    if (!best) throw new Error('no lone plant found on badlands')
    return best
  },
  /** The steepest ground that still grows grass, and the densest grass near it. */
  async alpine(page) {
    let best = null
    for await (const _ of roundPad(page)) {
      const pose = await page.evaluate(() => {
        const t = window.mira.terrain, { grass } = window.plantsNear()
        let best = null
        for (let k = 0; k < grass.length; k += 7) {
          const [x, z] = grass[k], h = t.heightAt(x, z)
          const gx = (t.heightAt(x + 1.5, z) - t.heightAt(x - 1.5, z)) / 3, gz = (t.heightAt(x, z + 1.5) - t.heightAt(x, z - 1.5)) / 3
          const slope = Math.hypot(gx, gz)
          if (slope < 0.3) continue
          let around = 0
          for (const [px, pz] of grass) if (Math.hypot(px - x, pz - z) < 5) around++
          const score = slope * 20 + Math.min(around, 60) * 0.2
          if (!best || score > best.score) best = { x, z, h, gx: gx / slope, gz: gz / slope, slope, around, score }
        }
        return best
      })
      if (pose && (!best || pose.score > best.score)) best = pose
    }
    if (!best) throw new Error('no grassy slope found on alpine')
    return best
  },
  /** A kelp holdfast and a seagrass tuft near the first pad's shore. */
  async archipelago(page) {
    let kelp = null, grass = null
    for await (const _ of roundPad(page, 4, 70)) {
      const found = await page.evaluate(() => ({ kelp: window.seabedFeet('seabed-kelp-detail', 'floraOrigin')[0] ?? window.seabedFeet('seabed-kelp', 'floraOrigin')[0], grass: window.seabedFeet('seabed-grass', 'grassOrigin')[0] }))
      if (found.kelp && (!kelp || found.kelp.d < kelp.d)) kelp = found.kelp
      if (found.grass && (!grass || found.grass.d < grass.d)) grass = found.grass
      if (kelp && grass && kelp.d < 40 && grass.d < 40) break
    }
    if (!kelp && !grass) throw new Error('no seabed plants found on archipelago')
    return { kelp, grass }
  },
}

/** Each world's frames: [name, pose the camera]. `v` is the world's found view, `sun` the low sun. */
const SHOTS = {
  badlands: (v, sun) => {
    // Side-lit: the sun to the camera's left, so shade and root contact read.
    const ax = sun ? -sun.az : 1, az = sun ? sun.ax : 0
    const shots = [
      ['wide', async (page) => {
        await placeVehicle(page, { x: v.x + ax * 7 - az * 3, z: v.z + az * 7 + ax * 3, heading: 0.9 })
        await page.evaluate(([v, ax, az]) => window.lookFrom(v.x - ax * 6, v.z - az * 6, 1.7, ax, az, 6, 0.2), [v, ax, az])
      }],
      ['close', (page) => page.evaluate(([v, ax, az]) => window.lookFrom(v.x - ax * 4.5, v.z - az * 4.5, 1.1, ax, az, 4.5, 0.12, 13), [v, ax, az])],
      ['above', (page) => page.evaluate(([v, ax, az]) => window.lookFrom(v.x - ax * 1.6, v.z - az * 1.6, 2.6, ax, az, 1.6, 0), [v, ax, az])],
    ]
    if (v.tuft) shots.push(['tuft', (page) => page.evaluate(([t, ax, az]) => window.lookFrom(t.x - ax * 4.5, t.z - az * 4.5, 1.1, ax, az, 4.5, 0.15, 11), [v.tuft, ax, az])])
    return shots
  },
  alpine: (v, sun) => {
    // Across the slope: the hillside is a line through the frame and roots stand against it.
    const cx = -v.gz, cz = v.gx
    const sx = sun ? sun.ax : 1, sz = sun ? sun.az : 0
    return [
      ['slope', (page) => page.evaluate(([v, cx, cz]) => window.lookFrom(v.x - cx * 5, v.z - cz * 5, 1.1, cx, cz, 5, 0.2, 16), [v, cx, cz])],
      ['slopewide', (page) => page.evaluate(([v, cx, cz]) => window.lookFrom(v.x - cx * 7, v.z - cz * 7, 1.6, cx, cz, 7, 0.2), [v, cx, cz])],
      // Into the sun, low over the grass.
      ['backlit', (page) => page.evaluate(([v, sx, sz]) => window.lookFrom(v.x - sx * 6, v.z - sz * 6, 1.1, sx, sz, 6, 0.5, 30), [v, sx, sz])],
    ]
  },
  archipelago: (v) => {
    const at = (p, back, up, lift, fov) => (page) => page.evaluate(([p, back, up, lift, fov]) => {
      const t = window.mira.terrain
      // From the side on which the bed is lowest, so the bed does not hide the foot.
      let best = null
      for (let i = 0; i < 12; i++) {
        const a = i / 12 * Math.PI * 2, x = p.x + Math.cos(a) * back, z = p.z + Math.sin(a) * back, h = t.heightAt(x, z)
        if (!best || h < best.h) best = { x, z, h }
      }
      window.lookAt(best.x, Math.max(best.h + 1.1, p.y + up), best.z, p.x, p.y + lift, p.z, fov)
    }, [p, back, up, lift, fov])
    const shots = []
    if (v.kelp) shots.push(['kelp', at(v.kelp, 5, 1.1, 0.3, 18)], ['kelpwide', at(v.kelp, 7, 1.8, 1.2, 55)])
    if (v.grass) shots.push(['seagrass', at(v.grass, 4.5, 1.1, 0.25, 16)])
    return shots
  },
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
const views = {}
try {
  /** A page in the world, settled: `on` is the preview. */
  const open = async (world, size, backend, on) => {
    const phone = size === 'phone'
    const page = await browser.newPage(phone ? PHONE : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
    const errors = []
    page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    await page.goto(`${base}?autoplay=1&vehicle=buggy&world=${worldToday(`${world}.1`, { 'terrain.vegBlend': on ? 1 : 0 })}&gfx=${phone ? 2 : 4}&daydream=0${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 180000 })
    await checkProfile(page, phone, 'veg-blend-shots')
    await page.evaluate(helpers)
    const setting = await page.evaluate(() => {
      const s = window.mira
      s.params.set('bots.count', 0); s.params.set('daydream.seconds', 0)
      // One time of day everywhere: by default the hour turns with the place on the tile.
      s.params.set('sun.dayLength', 0); s.params.set('sun.spatialScale', 0); s.params.set('sun.timeOfDay', 13)
      s.params.set('weather.storminess', 0)
      s.params.set('camera.clearance', 0)
      window.hideUi()
      const value = (id) => { const p = s.params.get(id); return p?.value ?? p }
      return { vegBlend: value('terrain.vegBlend'), host: location.hostname, backend: s.game.renderer.backend?.device ? 'webgpu' : 'webgl2' }
    })
    // Long enough for the start-up veil to lift and everything to settle.
    await ticks(page, 480)
    return { page, errors, setting }
  }
  const settle = async (page) => {
    await ticks(page, 30)
    await page.waitForFunction(() => window.mira.terrain.cover.stats().settled, null, { timeout: 120000 })
    await ticks(page, 120)
  }
  for (const world of worlds) for (const size of sizes) for (const backend of backends) {
    // Found once, with the preview on, on a page of its own: the search visits places the
    // captures do not, and what it wakes there must not count against either run.
    const finder = await open(world, size, backend, true)
    await finder.page.evaluate(() => { window.mira.terrain.cover.sliceMs = 1000 })
    views[`${world}-${size}-${backend}`] = await FINDERS[world](finder.page)
    console.log(`views ${world} ${size} ${backend} ${JSON.stringify(views[`${world}-${size}-${backend}`])}`)
    await finder.page.close()
  }
  for (const world of worlds) for (const size of sizes) for (const backend of backends) for (const state of states) {
    const on = state === 'after'
    const { page, errors, setting } = await open(world, size, backend, on)
    const view = views[`${world}-${size}-${backend}`]
    // Stand in the view before the clock is set, so the sun is found where the frames are taken.
    const anchor = view.kelp ?? view.grass ?? view
    await page.evaluate((a) => window.lookFrom(a.x, a.z, 2, 1, 0, 10, 0), anchor)
    const sun = world === 'archipelago' ? null : await lowSun(page, world === 'alpine' ? 9 : 14)
    const shots = [], stats = {}
    let counting = false, black = 0
    for (const [name, pose] of SHOTS[world](view, sun)) {
      await pose(page)
      await settle(page)
      const path = `${out}/${world}-${size}-${backend}-${state}-${name}.png`
      // A black frame compresses to almost nothing: take it again, a few times at most.
      for (let tries = 0; tries < 5; tries++) {
        const png = await page.screenshot({ path })
        if (png.length > 40000) break
        black++
        await ticks(page, 120)
      }
      shots.push(path)
      stats[name] = await page.evaluate(() => window.coverStats())
      // Counted from the first frame on: the camera stays in this place.
      if (!counting) { counting = true; await page.evaluate(() => window.countBuilds()) }
    }
    const builtMoving = await page.evaluate(() => ({ ...window.gpuBuilt, tick: window.mira.game.tick }))
    // The switch itself: off and on again (or on and off) in view must build nothing.
    await page.evaluate((on) => window.mira.params.set('terrain.vegBlend', on ? 0 : 1), on)
    await ticks(page, 90)
    await page.evaluate((on) => window.mira.params.set('terrain.vegBlend', on ? 1 : 0), on)
    await ticks(page, 90)
    // Pipelines are labelled with their material's name: the cover's, the seabed plants' and the terrain's are named.
    const built = await page.evaluate(() => {
      const names = [...new Set((window.gpuBuilt.what ?? []).map((w) => w.replace(/^\w+@\d+:/, '')))]
      return { ...window.gpuBuilt, names, plants: names.filter((n) => /groundcover|seabed-|terrain/.test(n)) }
    })
    const row = { world, size, backend, state, setting, sun, blackRetries: black, built, builtMoving, errors: errors.slice(0, 8), errorCount: errors.length, stats, shots }
    report.push(row)
    console.log(`RUN ${world} ${size} ${backend} ${state} vegBlend=${setting.vegBlend} host=${setting.host} drew=${setting.backend} sun=${sun ? `${sun.hour}h ${sun.height.toFixed(1)}deg` : 'n/a'} built=${JSON.stringify({ modules: built.modules, pipelines: built.pipelines })} beforeSwitch=${builtMoving.pipelines}@tick${builtMoving.tick} ofPlantsOrGround=${JSON.stringify(built.plants ?? [])} names=${JSON.stringify(built.names ?? [])} errors=${errors.length} frames=${shots.length} blackRetries=${black}`)
    for (const e of errors.slice(0, 8)) console.log(`  ${e.slice(0, 300)}`)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report-${worlds.join('-')}.json`, JSON.stringify({ views, report }, null, 2))
  await browser.close()
}
