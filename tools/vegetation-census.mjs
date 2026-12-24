/**
 * Vegetation census (#864): what grows in every biome, as a player meets it. Captures for
 * review, not a check.
 *
 *   node tools/vegetation-census.mjs <page url> <out dir> [--seeds=373048,4242] [--worlds=alpine,swamp] [--sizes=desktop,phone] [--gfx=N] [--distant]
 *
 * For each world recipe and seed it opens the world by day and takes five frames:
 *   arrival    the game's own camera where the player lands
 *   tallest    a walk-up to the tallest plant found near the landing, the buggy beside it for scale
 *   densest    ground level inside the stand with the most plants
 *   shore      the nearest shoreline with the most plants beside it
 *   underwater just above the bed off that shore, only where the liquid is water
 * The places are found once, at desktop size, by moving the camera round the landing and
 * reading the plants each system has drawn there (it knows nothing of any one system: it
 * reads instanced meshes under the plant groups by name). The phone frames reuse the same
 * poses, so each pair shows one view at two sizes and graphics levels (4 and 2).
 * Every frame records the game's own draw calls and triangles and which plant meshes are
 * loaded. Writes report-<seed>.json and a contact sheet per world and seed.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [base = 'http://127.0.0.1:5173/', out = '/tmp/vegetation-census', ...flags] = process.argv.slice(2)
const list = (name, all) => (flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? all).split(',')
const RECIPES = 'volcanic,desert,alpine,archipelago,ice,obsidian,badlands,moon,swamp,ares'
const NAMES = { volcanic: 'Fire', desert: 'Desert', alpine: 'Alpine', archipelago: 'Tropic', ice: 'Glacial', obsidian: 'Obsidian', badlands: 'Badlands', moon: 'Moon', swamp: 'Mire', ares: 'Mars' }
const worlds = list('worlds', RECIPES), seeds = list('seeds', '373048,4242'), sizes = list('sizes', 'desktop,phone')
const SHOTS = ['arrival', 'tallest', 'densest', 'shore', 'underwater']
if (process.argv.includes('--distant')) SHOTS.push('distant')
await mkdir(out, { recursive: true })
// The whole job is bounded: a hung page must not hold a browser slot.
/** --gfx=N pins one quality level for every page, for a frame per level; otherwise 4 on desktop and 2 on a phone. */
const gfxFlag = flags.find((f) => f.startsWith('--gfx='))?.slice(6)
const limitMinutes = Number(flags.find((f) => f.startsWith('--minutes='))?.slice(10) ?? 48)
setTimeout(() => { console.log('vegetation-census: deadline reached, giving up'); process.exit(2) }, limitMinutes * 60 * 1000).unref()

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

/** In-page helpers, installed once per page load. */
const helpers = () => {
  const s = window.mira, t = s.terrain, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.lookAt = (px, py, pz, tx, ty, tz, fov = 55) => s.camera.setCinematicPose(new V(px, py, pz), new V(tx, ty, tz), fov)
  window.parkBuggy = (x, z, yaw = 0.7) => {
    s.player.teleport(new V(x, t.heightAt(x, z) + 1, z), yaw)
    s.game.input.external.brakes = true
  }
  const wet = (x, z) => t.liquidKindAt?.(x, z) ?? null
  /** Which plant system a mesh belongs to, by its own name and its parents', or null. */
  const PLANT = /trees|conifer|needle|shrub|canopy|groundcover|succulent|fern|seabed-kelp|seabed-grass|seabed-flora|benthic-coral|biome-flora|desert flora|sunvault|ember harp|dawnwheel|windbells|tropic|mire flora|^fire |glacial flora|star-bloom/i
  const NOT = /^canopy$|warm|fireflies|fish|cobble|rock|crystal|stone/i
  const systemOf = (o) => {
    if (NOT.test(o.name)) return null
    let label = null
    for (let p = o; p; p = p.parent) {
      if (/warm/i.test(p.name)) return null
      if (PLANT.test(p.name)) label = p.name
    }
    if (!label && PLANT.test(o.material?.name ?? '')) label = o.material.name
    // One system whatever the detail level drawing it.
    return label?.replace(/ (hero|mid|far|near)$/i, '') ?? null
  }
  const shown = (o) => { for (let p = o; p; p = p.parent) if (!p.visible) return false; return true }
  const boxOf = (g) => { if (!g.boundingBox) g.computeBoundingBox(); return g.boundingBox }
  const trianglesOf = (g) => { const n = (g.index ? g.index.count : g.getAttribute('position')?.count ?? 0) / 3; return Number.isFinite(n) ? n : 0 }
  /** Every plant drawn now, except the ground cover: [system, mesh name, x, foot y, z, height]. */
  window.plantsNow = () => {
    const found = []
    const p = new V(), e = (m) => m.elements
    s.game.scene.traverse((o) => {
      if (!o.isMesh || !o.geometry || !shown(o)) return
      const system = systemOf(o)
      if (!system || /groundcover/i.test(system)) return
      const box = boxOf(o.geometry), tall = box.max.y - box.min.y
      if (!(tall > 0) || !Number.isFinite(tall)) return
      if (o.isInstancedMesh) {
        const a = o.instanceMatrix.array, w = e(o.matrixWorld), n = Math.min(o.count, 20000)
        for (let i = 0; i < n; i++) {
          const k = i * 16, sy = Math.hypot(a[k + 4], a[k + 5], a[k + 6])
          if (!(sy > 1e-4)) continue
          p.set(a[k + 12], a[k + 13], a[k + 14]).applyMatrix4(o.matrixWorld)
          found.push([system, o.name, p.x, p.y + box.min.y * sy * Math.hypot(w[4], w[5], w[6]), p.z, tall * sy * Math.hypot(w[4], w[5], w[6])])
        }
        return
      }
      const origin = ['floraOrigin', 'grassOrigin', 'aOrigin'].map((n) => o.geometry.getAttribute(n)).find(Boolean)
      if (origin) {
        const n = Math.min(origin.count, o.geometry.instanceCount ?? origin.count, 20000)
        for (let i = 0; i < n; i++) {
          p.set(origin.getX(i), origin.getY(i), origin.getZ(i)).applyMatrix4(o.matrixWorld)
          found.push([system, o.name, p.x, p.y, p.z, tall * (origin.itemSize > 3 ? origin.getW(i) || 1 : 1)])
        }
        return
      }
      p.set((box.min.x + box.max.x) / 2, box.min.y, (box.min.z + box.max.z) / 2).applyMatrix4(o.matrixWorld)
      const w = e(o.matrixWorld)
      found.push([system, o.name, p.x, p.y, p.z, tall * Math.hypot(w[4], w[5], w[6])])
    })
    return found
  }
  /** Add what is drawn now to the running census, one entry per plant (a trunk and its crown are one). */
  window.census = new Map()
  window.addToCensus = () => {
    for (const [system, name, x, y, z, h] of window.plantsNow()) {
      if (!Number.isFinite(x + y + z + h) || h > 90) continue
      const key = `${system}|${Math.round(x)}|${Math.round(z)}`, old = window.census.get(key)
      if (!old) window.census.set(key, { system, name, x, y, z, h })
      else { const top = Math.max(old.y + old.h, y + h); old.y = Math.min(old.y, y); old.h = top - old.y; if (h > old.h * 0.6) old.name = name }
    }
    return window.census.size
  }
  /** What the frame carries: the game's own counters and the plant meshes loaded round the camera. */
  window.frameReport = () => {
    const m = s.game.performance, systems = {}
    let plantTriangles = 0
    s.game.scene.traverse((o) => {
      if (!o.isMesh || !o.geometry || !shown(o)) return
      const system = systemOf(o)
      if (!system) return
      const count = o.isInstancedMesh ? o.count : Number.isFinite(o.geometry.instanceCount) ? o.geometry.instanceCount : 1
      if (!(count > 0) || !Number.isFinite(count)) return
      const row = systems[system] ??= { meshes: 0, instances: 0, triangles: 0 }
      row.meshes++; row.instances += count; row.triangles += Math.round(count * trianglesOf(o.geometry))
      plantTriangles += count * trianglesOf(o.geometry)
    })
    let cover = null
    try { const st = t.cover.stats(); cover = { drawn: st.drawn, near: st.near } } catch { /* no cover on this build */ }
    const c = s.game.camera.position
    return { drawCalls: m.drawCalls, triangles: m.triangles, fps: +(+m.fps).toFixed(1), plantMeshes: Object.values(systems).reduce((n, r) => n + r.meshes, 0), plantTrianglesLoaded: Math.round(plantTriangles), systems, cover, camera: [c.x, c.y, c.z].map((n) => +n.toFixed(1)) }
  }
  /** Places to look from, round the landing. */
  window.surveyPoints = () => {
    const at = s.player.body.translation(), pts = [{ x: at.x, z: at.z }]
    for (const [r, n] of [[70, 6], [150, 8], [250, 10], [370, 10]]) for (let i = 0; i < n; i++) {
      const a = i / n * Math.PI * 2 + r * 0.011
      pts.push({ x: at.x + Math.cos(a) * r, z: at.z + Math.sin(a) * r })
    }
    return pts
  }
  window.surveyFrom = (x, z) => {
    const ground = Math.max(t.heightAt(x, z), wet(x, z) ? t.liquidHeightAt(x, z) : -Infinity)
    window.lookAt(x, ground + 22, z, x + 6, ground, z + 6)
  }
  /** The four found views, as plain numbers, from the census so far. */
  window.findViews = () => {
    const home = s.player.body.translation(), all = [...window.census.values()]
    // Land plants only: what grows on the bed is the underwater frame's.
    const dry = all.filter((p) => !/seabed|benthic/i.test(p.system) && (!wet(p.x, p.z) || p.y + p.h > t.liquidHeightAt(p.x, p.z) + 0.5))
    const views = { counted: all.length, bySystem: {} }
    for (const p of all) { const r = views.bySystem[p.system] ??= { plants: 0, tallest: 0 }; r.plants++; r.tallest = Math.max(r.tallest, +p.h.toFixed(1)) }
    // From the side where the ground is nearest the plant's own level and dry.
    const standOff = (p, d, up) => {
      let best = null
      for (let i = 0; i < 16; i++) {
        const a = i / 16 * Math.PI * 2, x = p.x + Math.cos(a) * d, z = p.z + Math.sin(a) * d
        if (wet(x, z)) continue
        const h = t.heightAt(x, z)
        let block = 0
        for (let k = 1; k < 6; k++) block = Math.max(block, t.heightAt(p.x + Math.cos(a) * d * k / 6, p.z + Math.sin(a) * d * k / 6) - (h + up))
        const score = Math.abs(h - p.y) + Math.max(0, block) * 4
        if (!best || score < best.score) best = { a, x, z, h, score }
      }
      return best
    }
    const tall = dry.slice().sort((a, b) => b.h - a.h)[0]
    if (tall) {
      const d = Math.min(45, Math.max(5, tall.h * 1.5)), from = standOff(tall, d, 1.7)
      if (from) {
        const side = from.a + Math.PI / 2, off = Math.max(3.5, tall.h * 0.3)
        views.tallest = { plant: { ...tall }, cam: [from.x, from.h + 1.7, from.z], look: [tall.x, tall.y + tall.h * 0.48, tall.z], fov: 55, buggy: [tall.x + Math.cos(side) * off, tall.z + Math.sin(side) * off] }
      }
    }
    // The 10 m cell with the most plants, counted with its neighbours.
    const cells = new Map(), cell = (x, z) => `${Math.floor(x / 10)}|${Math.floor(z / 10)}`
    for (const p of dry) cells.set(cell(p.x, p.z), (cells.get(cell(p.x, p.z)) ?? 0) + 1)
    let dense = null
    for (const p of dry) {
      let n = 0
      for (let i = -1; i <= 1; i++) for (let j = -1; j <= 1; j++) n += cells.get(cell(p.x + i * 10, p.z + j * 10)) ?? 0
      if (!dense || n > dense.n) dense = { x: p.x, z: p.z, n }
    }
    if (dense) {
      const centre = { x: dense.x, y: t.heightAt(dense.x, dense.z), z: dense.z }, from = standOff(centre, 7, 1.2)
      if (from) views.densest = { plantsWithin15m: dense.n, cam: [from.x, from.h + 1.2, from.z], look: [centre.x - Math.cos(from.a) * 8, centre.y + 1.6, centre.z - Math.sin(from.a) * 8], fov: 62, buggy: [centre.x - Math.cos(from.a) * 9 + Math.sin(from.a) * 3, centre.z - Math.sin(from.a) * 9 - Math.cos(from.a) * 3] }
      // The same stand from 130 m off and 32 m up through a long lens, where plants draw at their far level (--distant).
      if (from) views.distant = { cam: [centre.x + Math.cos(from.a) * 130, centre.y + 32, centre.z + Math.sin(from.a) * 130], look: [centre.x, centre.y + 1, centre.z], fov: 16 }
    }
    // Shores: dry ground with liquid 8 m off. The one with the most plants within 30 m, then the nearest.
    const shores = []
    for (let r = 20; r <= 900; r += 20) for (let i = 0; i < 24; i++) {
      const a = i / 24 * Math.PI * 2 + r * 0.007, x = home.x + Math.cos(a) * r, z = home.z + Math.sin(a) * r
      if (wet(x, z)) continue
      for (let k = 0; k < 8; k++) {
        const b = k / 8 * Math.PI * 2, kind = wet(x + Math.cos(b) * 8, z + Math.sin(b) * 8)
        if (!kind || wet(x + Math.cos(b) * 3, z + Math.sin(b) * 3)) continue
        let plants = 0
        for (const p of dry) if (Math.hypot(p.x - x, p.z - z) < 30) plants++
        shores.push({ x, z, wx: Math.cos(b), wz: Math.sin(b), kind, plants, r, score: Math.min(plants, 40) - r / 60 })
        break
      }
    }
    shores.sort((a, b) => b.score - a.score)
    views.shores = shores.length
    const sh = shores[0]
    if (sh) {
      const tx = -sh.wz, tz = sh.wx, cx = sh.x - sh.wx * 3, cz = sh.z - sh.wz * 3
      // Mostly out over the liquid, a little along the bank.
      const lx = sh.x + tx * 9 + sh.wx * 16, lz = sh.z + tz * 9 + sh.wz * 16
      views.shore = { liquid: sh.kind, plantsWithin30m: sh.plants, fromLanding: sh.r, cam: [cx, t.heightAt(cx, cz) + 1.8, cz], look: [lx, Math.max(t.heightAt(lx, lz), wet(lx, lz) ? t.liquidHeightAt(lx, lz) : -Infinity) + 0.6, lz], fov: 60, buggy: [sh.x + tx * 8 - sh.wx * 2, sh.z + tz * 8 - sh.wz * 2] }
    }
    // Off a water shore, the first place five metres deep.
    for (const w of shores) {
      if (w.kind !== 'water' || views.underwater) continue
      for (let d = 10; d <= 160; d += 5) {
        const x = w.x + w.wx * d, z = w.z + w.wz * d
        if (wet(x, z) !== 'water') break
        const bed = t.heightAt(x, z), top = t.liquidHeightAt(x, z)
        if (top - bed < 5) continue
        const tx = -w.wz, tz = w.wx, lx = x + tx * 10 + w.wx * 5, lz = z + tz * 10 + w.wz * 5
        views.underwater = { depth: +(top - bed).toFixed(1), surface: top, cam: [x, Math.min(bed + 1.6, top - 1), z], look: [lx, Math.min(t.heightAt(lx, lz) + 1.2, top - 1), lz], fov: 62 }
        break
      }
    }
    if (!views.underwater) views.noUnderwater = shores.some((w) => w.kind === 'lava') ? 'the liquid found is lava' : shores.length ? 'no water five metres deep within 160 m of a shore' : 'no shore within 900 m of the landing'
    return views
  }
  /** Under water: turn toward the nearest bed plant within 40 m, if the bed grows any. */
  window.aimAtBedPlant = (view) => {
    let best = null
    for (const [system, , x, y, z, h] of window.plantsNow()) {
      if (!/seabed|benthic/i.test(system) || y > view.surface) continue
      const d = Math.hypot(x - view.cam[0], z - view.cam[2])
      if (d > 4 && d < 40 && (!best || d < best.d)) best = { x, y, z, h, d }
    }
    if (best) window.lookAt(...view.cam, best.x, Math.min(best.y + Math.min(best.h, 4) * 0.5, view.surface - 1), best.z, view.fov)
    return best
  }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = {}
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 16; Pixel 11) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/140.0.0.0 Mobile Safari/537.36'

/** A page in the world, by day, settled. */
async function open(world, seed, size) {
  const phone = size === 'phone'
  // A phone is more than a small window: the game picks its phone budgets from the browser's name and
  // touch (src/core/device.ts), so a "phone" frame has to announce itself as one.
  const page = await browser.newPage(phone
    ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_UA }
    : { viewport: { width: 1440, height: 900 }, deviceScaleFactor: 1 })
  const errors = []
  page.on('pageerror', (e) => errors.push(`pageerror: ${e.message}`))
  page.on('console', (m) => { if (m.type() === 'error') errors.push(`console: ${m.text()}`) })
  await page.routeWebSocket(/\/ws/, (socket) => socket.close())
  // The ordinary start a new player gets (?planet= with a seed), never a ?world= link: a link
  // opens the bare recipe at its link version, so Alpine comes without its Sierra forest.
  const which = `planet=${world}&seed=${seed}`
  await page.goto(`${base}?autoplay=1&vehicle=buggy&${which}&gfx=${gfxFlag ?? (phone ? 2 : 4)}&daydream=0`)
  await page.waitForFunction(() => window.mira?.game.tick > 10, null, { timeout: 240000 })
  await page.evaluate(helpers)
  const setting = await page.evaluate(() => {
    const s = window.mira, set = (id, v) => { try { s.params.set(id, v) } catch { /* not on this build */ } }
    set('bots.count', 0); set('daydream.seconds', 0)
    // One hour everywhere: by default the hour turns with the place on the tile.
    set('sun.dayLength', 0); set('sun.spatialScale', 0); set('sun.timeOfDay', 13); set('weather.storminess', 0)
    window.hideUi()
    const value = (id) => { const p = s.params.get(id); return p?.value ?? p }
    return { look: value('terrain.look'), seed: s.terrain.data?.seed, quality: value('gfx.quality'), backend: s.game.renderer.backend?.device ? 'webgpu' : 'webgl2', phoneBrowser: /Mobile/.test(navigator.userAgent), touchPoints: navigator.maxTouchPoints }
  })
  console.log(`OPEN ${world} seed=${seed} ${size} ${JSON.stringify(setting)}`)
  // Long enough for the start-up veil to lift and the landing to settle.
  await ticks(page, 480)
  return { page, errors, setting }
}

async function settle(page, wait = 240) {
  await ticks(page, 30)
  await page.waitForFunction(() => { try { return window.mira.terrain.cover.stats().settled } catch { return true } }, null, { timeout: 60000 }).catch(() => {})
  await ticks(page, wait)
}

async function frame(page, path, row) {
  let black = 0
  // A black frame compresses to almost nothing: take it again, a few times at most.
  for (let tries = 0; tries < 4; tries++) {
    const png = await page.screenshot({ path })
    if (png.length > 40000) break
    black++
    await ticks(page, 120)
  }
  Object.assign(row, await page.evaluate(() => window.frameReport()), { path, blackRetries: black })
  console.log(`FRAME ${row.world} seed=${row.seed} ${row.size} ${row.shot} draws=${row.drawCalls} triangles=${row.triangles} plantTrianglesLoaded=${row.plantTrianglesLoaded} plantMeshes=${row.plantMeshes} ${path}`)
}

async function sheet(world, seed, rows) {
  const cell = (r) => r ? `<figure><img src="${r.path.split('/').pop()}" style="height:${r.size === 'phone' ? 520 : 450}px"><figcaption>${r.shot} · ${r.size} · ${r.drawCalls} draws · ${Math.round(r.triangles / 1000)}k triangles</figcaption></figure>` : '<figure class="none">not taken</figure>'
  const html = `<!doctype html><meta charset="utf-8"><style>body{margin:0;padding:18px;background:#14161a;color:#e8e6e1;font:15px/1.3 system-ui}h1{font-size:22px;margin:0 0 12px}.row{display:flex;gap:12px;align-items:flex-end;margin-bottom:14px}figure{margin:0}figcaption{padding:4px 0;color:#b9b6ae}.none{width:240px;height:120px;color:#777}</style>
<h1>${NAMES[world] ?? world} (${world}), seed ${seed}: vegetation census</h1>
<p>Entered as an ordinary fresh start (?planet=${world}&amp;seed=${seed}), not a world link. Desktop frames are level 4 at 1440 by 900. Phone frames are level 2 in a browser that presents as an Android phone with touch, so the game's phone budgets apply; it is still this machine's GPU, not a phone's.</p>
${SHOTS.map((shot) => `<div class="row">${sizes.map((size) => cell(rows.find((r) => r.shot === shot && r.size === size && r.path))).join('')}</div>`).join('\n')}`
  const file = `${out}/sheet-${world}-${seed}.html`, png = `${out}/sheet-${world}-${seed}.png`
  await writeFile(file, html)
  const page = await browser.newPage({ viewport: { width: 1840, height: 1000 } })
  await page.goto(`file://${file}`)
  await page.screenshot({ path: png, fullPage: true })
  await page.close()
  console.log(`SHEET ${world} seed=${seed} ${png}`)
  return png
}

try {
  for (const seed of seeds) for (const world of worlds) {
    const entry = report[`${world}.${seed}`] = { world, seed, rows: [], errors: [] }
    let views = null
    for (const size of sizes) {
      let page
      try {
        const opened = await open(world, seed, size)
        page = opened.page
        entry[`setting-${size}`] = opened.setting
        const row = (shot) => { const r = { world, seed, size, shot }; entry.rows.push(r); return r }
        // The arrival, before anything is moved.
        await frame(page, `${out}/${world}-${seed}-${size}-arrival.png`, row('arrival'))
        if (!views) {
          // Found once; the first size listed does the looking.
          for (const p of await page.evaluate(() => window.surveyPoints())) {
            await page.evaluate((p) => window.surveyFrom(p.x, p.z), p)
            await ticks(page, 50)
            await page.evaluate(() => window.addToCensus())
          }
          views = await page.evaluate(() => window.findViews())
          entry.views = views
          console.log(`VIEWS ${world} seed=${seed} plants=${views.counted} systems=${JSON.stringify(views.bySystem)} shores=${views.shores} tallest=${views.tallest ? `${views.tallest.plant.h.toFixed(1)}m ${views.tallest.plant.system}/${views.tallest.plant.name}` : 'none'} densest=${views.densest?.plantsWithin15m ?? 'none'} underwater=${views.underwater ? `${views.underwater.depth}m` : views.noUnderwater}`)
        }
        for (const shot of SHOTS.slice(1)) {
          const v = views[shot]
          if (!v) { entry.rows.push({ world, seed, size, shot, skipped: shot === 'underwater' ? views.noUnderwater : 'no plants or no place found' }); continue }
          await page.evaluate((v) => { if (v.buggy) window.parkBuggy(v.buggy[0], v.buggy[1]); window.lookAt(...v.cam, ...v.look, v.fov) }, v)
          await settle(page)
          const r = row(shot)
          if (shot === 'underwater') { r.bedPlant = await page.evaluate((v) => window.aimAtBedPlant(v), v); await settle(page, 90) }
          await frame(page, `${out}/${world}-${seed}-${size}-${shot}.png`, r)
        }
        entry.errors.push(...opened.errors.slice(0, 6).map((e) => `${size}: ${e.slice(0, 300)}`))
      } catch (e) {
        entry.errors.push(`${size}: failed: ${String(e?.message ?? e).slice(0, 400)}`)
        console.log(`FAILED ${world} seed=${seed} ${size}: ${String(e?.message ?? e).slice(0, 300)}`)
      } finally {
        await page?.close().catch(() => {})
      }
    }
    entry.sheet = await sheet(world, seed, entry.rows).catch((e) => { entry.errors.push(`sheet: ${e.message}`); return null })
    for (const e of entry.errors) console.log(`  ${e}`)
    await writeFile(`${out}/report-${seeds.join('-')}.json`, JSON.stringify(report, null, 1))
  }
} finally {
  await browser.close()
}
console.log(`vegetation-census: done, ${Object.values(report).reduce((n, e) => n + e.rows.filter((r) => r.path).length, 0)} frames`)
