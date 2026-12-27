/**
 * Ground pack captures (#926): any world's generated ground against its ground pack, matched.
 * A capture for review, not a check.
 *
 *   node tools/ground-pack-shots.mjs <out> [--url=http://127.0.0.1:5173/] [--world=archipelago]
 *     [--seed=7] [--sizes=desktop,phone] [--shots=beach,soil,slope,rock,wall,wide]
 *     [--modes=generated,pack] [--variants=file.json] [--set=id=value] [--soil-min=6]
 *
 * With --url it uses a running dev server, otherwise it starts one. Desktop is 1280x720 at gfx 3,
 * phone 390x844 at gfx 2 with a phone's user agent; a phone take fails unless the game itself says
 * it runs the mobile profile, so the frames show the phone's file. Every mode loads the same seed.
 * `generated` is `?pbrRocks=0` and fails if a pack is requested. The clock is pinned and every pose
 * comes from the world's own height data, so all modes share eye, target and hour:
 *  - beach: on the shore at the waterline, eye 1.6 m up, looking along the wet edge.
 *  - soil: level ground well inland and `--soil-min` metres over the water, eye 1.6 m up, looking
 *    down at the ground 6 m ahead. Lower it for a flat world such as the Mire.
 *  - slope: a broad hillside seen from about 40 m away, with no tree in the way.
 *  - rock: a broad face steeper than 55 degrees and more than 20 m up, seen from about 12 m.
 *  - wall: a tall face seen along its length from about 25 m, where a repeat in the rock shows best.
 *  - wide: 70 m over the pad, facing the highest ground.
 * Soil, slope, rock and wall stand clear of roads and pads, where the pack is off by design.
 * A pose the world has no place for is reported as missing and skipped, never faked.
 *
 * `--variants` compares tunings in one run: a JSON list of { name, look?, query? }. `look` is laid
 * over the pack's own look numbers in the page; the source is not touched.
 *
 * Writes <shot>-<size>-<mode>.png, sheet-<shot>-<size>.png (modes left to right) and report.json
 * with the pack's bytes, fetch and transcode ms, and the load at the start and end. It measures no
 * frame cost and no time to first frame (docs/PERFORMANCE-STANDARDS.md).
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-926-ground', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const world = flag('world', 'archipelago')
const seed = flag('seed', '7')
// A bare Alpine code is the landform from before the granite one, and that one has no pack.
const code = `${world}.${seed}${world === 'alpine' ? '~terrain.alpineRevision=2' : ''}`
const sizes = flag('sizes', 'desktop,phone').split(',')
const soilMin = Number(flag('soil-min', '6'))
const shotList = flag('shots', 'beach,soil,slope,rock,wide').split(',')
const sets = flags.filter(f => f.startsWith('--set=')).map(f => { const [k, v] = f.slice(6).split('='); return [k, Number(v)] })
const variants = flag('variants', null) ? JSON.parse(await readFile(flag('variants', ''), 'utf8')) : []
const modes = [...flag('modes', 'generated,pack').split(',').filter(Boolean).map(name => ({ name })), ...variants]
const VIEW = { desktop: { width: 1280, height: 720, gfx: 3 }, phone: { width: 390, height: 844, gfx: 2 } }
const PHONE_UA = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const HOURS = { beach: 10.5, soil: 10.5, slope: 14.5, rock: 14.5, wall: 14.5, wide: 15.5 }
const PINNED_NOW = Date.UTC(2026, 11, 22, 20, 0, 0)
setTimeout(() => { console.log('ground-pack-shots: deadline reached, giving up'); process.exit(2) }, 20 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

let server = null
let base = flag('url', null)
if (!base) {
  // One free port held strictly and no file watching, so the server cannot restart mid capture.
  const port = await new Promise((resolve, reject) => {
    const probe = createNetServer().once('error', reject).listen(0, '127.0.0.1', () => {
      const { port } = probe.address()
      probe.close(() => resolve(port))
    })
  })
  const { createServer } = await import('vite')
  const root = process.cwd()
  server = await createServer({
    root, configFile: `${root}/vite.config.ts`, cacheDir: `/tmp/mira-926-ground-vite-${process.pid}`,
    server: { port, host: '127.0.0.1', strictPort: true, watch: null, hmr: false }, logLevel: 'error',
  })
  await server.listen()
  base = `http://127.0.0.1:${port}/`
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** Poses from the height field, so every mode uses the same eyes and targets. */
const helpers = soilMin => {
  const s = window.mira, V = s.game.camera.position.constructor, d = s.terrain.data
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  const h = (x, z) => s.terrain.heightAt(x, z)
  const half = d.size / 2 - 40
  const pad = d.layout.spawns[0]
  const EYE = 1.6
  const grad = (x, z, e = 2) => [(h(x + e, z) - h(x - e, z)) / (2 * e), (h(x, z + e) - h(x, z - e)) / (2 * e)]
  const slopeAt = (x, z, e) => Math.hypot(...grad(x, z, e))
  const near = (x, z) => Math.hypot(x - pad.x, z - pad.z)
  const roadAt = (x, z) => d.roadDist[Math.round((z + d.size / 2) / d.cell) * d.resolution + Math.round((x + d.size / 2) / d.cell)] ?? 0
  /** Natural ground: off every road's shoulder and every pad's collar. */
  const wild = (x, z) => roadAt(x, z) > 22 && d.layout.spawns.every(q => Math.hypot(x - q.x, z - q.z) > 40)
  /** Every trunk as x, z, the metres its crown needs and how fast that widens along the view: `d.trees` holds five numbers a tree, x and z first, and the Tropic keeps its great trees apart. */
  const trunks = []
  for (let i = 0; i < d.trees.length; i += 5) trunks.push([d.trees[i], d.trees[i + 1], 7, 0])
  for (const t of s.terrain.tropicFlora?.layout?.canopy ?? []) trunks.push([t.x, t.z, 11 * t.scale, 0.3])
  /** Whether a tree's crown reaches the line from one point to another. */
  const treeBetween = (ax, az, bx, bz) => {
    const lx = bx - ax, lz = bz - az, ll = lx * lx + lz * lz || 1
    return trunks.some(([x, z, gap, widen]) => {
      const t = Math.max(0, Math.min(1, ((x - ax) * lx + (z - az) * lz) / ll))
      return Math.hypot(ax + lx * t - x, az + lz * t - z) < gap + widen * t * Math.sqrt(ll)
    })
  }
  let summit = { x: 0, z: 0, y: -1e9 }
  for (let x = -half; x <= half; x += 16) for (let z = -half; z <= half; z += 16) { const y = h(x, z); if (y > summit.y) summit = { x, y, z } }
  /** The best sample on a grid: `score` returns null to skip a point, lower is better. */
  const search = (step, score) => {
    let best = null
    for (let x = -half; x <= half; x += step) for (let z = -half; z <= half; z += step) {
      const y = h(x, z), v = score(x, z, y)
      if (v !== null && (!best || v < best.v)) best = { x, z, y, v }
    }
    return best
  }
  /** An eye `away` metres downhill of `at` with a clear line to it, or null. */
  const facing = (at, away) => {
    const [gx, gz] = grad(at.x, at.z, 6), l = Math.hypot(gx, gz) || 1
    for (const turn of [0, 0.4, -0.4, 0.8, -0.8]) {
      const c = Math.cos(turn), n = Math.sin(turn), ux = (gx * c - gz * n) / l, uz = (gx * n + gz * c) / l
      const ex = at.x - ux * away, ez = at.z - uz * away, ey = Math.max(h(ex, ez), 0) + EYE + 0.6
      let clear = Math.max(h(ex, ez), 0) < at.y
      for (let t = 0.1; t < 0.85 && clear; t += 0.08) clear = h(ex + (at.x - ex) * t, ez + (at.z - ez) * t) < ey + (at.y + 1 - ey) * t
      if (clear && !treeBetween(ex, ez, at.x, at.z)) return new V(ex, ey, ez)
    }
    return null
  }
  /** The best face whose slope lies in a band at both a small and a broad scale (a cave's rim is steep only at the small one). */
  const face = (lo, hi, minY, away) => {
    let best = null
    for (let x = -half; x <= half; x += 6) for (let z = -half; z <= half; z += 6) {
      const y = h(x, z)
      if (y < minY || !wild(x, z)) continue
      const a = slopeAt(x, z, 2), b = slopeAt(x, z, 8)
      if (a < lo || a > hi || b < lo * 0.75 || b > hi) continue
      const v = near(x, z) * 0.002 + Math.abs(a - b)
      if (best && v >= best.v) continue
      const eye = facing({ x, y, z }, away)
      if (eye) best = { x, y, z, v, slope: a, eye }
    }
    return best && { eye: best.eye, look: new V(best.x, best.y + 0.5, best.z), fov: 58, at: { x: best.x, y: best.y, z: best.z, slope: best.slope } }
  }
  window.poses = {
    beach() {
      const at = search(3, (x, z, y) => (y < 0.25 || y > 0.7 || slopeAt(x, z) > 0.12 || near(x, z) < 25 ? null : near(x, z)))
      if (!at) return null
      const [gx, gz] = grad(at.x, at.z), l = Math.hypot(gx, gz) || 1
      const ex = at.x + (gx / l) * 2, ez = at.z + (gz / l) * 2, tx = -gz / l, tz = gx / l
      const lx = at.x + tx * 8 - (gx / l) * 2.5, lz = at.z + tz * 8 - (gz / l) * 2.5
      return { eye: new V(ex, h(ex, ez) + EYE, ez), look: new V(lx, Math.max(h(lx, lz), 0), lz), fov: 62, at }
    },
    soil() {
      const at = search(4, (x, z, y) => (y < soilMin || !wild(x, z) || slopeAt(x, z) > 0.12 || slopeAt(x, z, 8) > 0.12 || near(x, z) < 60 ? null : near(x, z)))
      if (!at) return null
      const l = Math.hypot(summit.x - at.x, summit.z - at.z) || 1
      const lx = at.x + ((summit.x - at.x) / l) * 6, lz = at.z + ((summit.z - at.z) / l) * 6
      return { eye: new V(at.x, at.y + EYE, at.z), look: new V(lx, h(lx, lz) + 0.1, lz), fov: 62, at }
    },
    slope: () => face(0.35, 1.0, 4, 40) ?? face(0.35, 1.0, 4, 26),
    rock: () => face(1.43, 4, 20, 12) ?? face(1.43, 4, 8, 12),
    wall() {
      let best = null
      for (let x = -half; x <= half; x += 6) for (let z = -half; z <= half; z += 6) {
        const y = h(x, z)
        if (y < 6 || !wild(x, z) || slopeAt(x, z, 2) < 1.2 || slopeAt(x, z, 8) < 1) continue
        const [gx, gz] = grad(x, z, 6), l = Math.hypot(gx, gz) || 1, ux = gx / l, uz = gz / l
        // Tall: how far the face climbs above and below here before it eases. Long: as steep a way along it.
        let top = y, foot = y
        for (let t = 3; t <= 30 && slopeAt(x + ux * t, z + uz * t, 2) > 0.9; t += 3) top = h(x + ux * t, z + uz * t)
        for (let t = 3; t <= 30 && slopeAt(x - ux * t, z - uz * t, 2) > 0.9; t += 3) foot = h(x - ux * t, z - uz * t)
        const tall = top - foot
        if (tall < 6 || (best && tall <= best.tall)) continue
        for (const side of [1, -1]) {
          if (slopeAt(x + uz * side * 14, z - ux * side * 14, 3) < 0.9) continue
          // 55 degrees off square, so the face runs away from the eye.
          const ex = x - (ux * 0.574 + uz * side * 0.819) * 25, ez = z - (uz * 0.574 - ux * side * 0.819) * 25
          const ground = Math.max(h(ex, ez), 0), ey = Math.max(ground + 2.2, Math.min(y, ground + 10))
          let clear = Math.abs(ex) < half && Math.abs(ez) < half
          for (let t = 0.1; t < 0.85 && clear; t += 0.08) clear = h(ex + (x - ex) * t, ez + (z - ez) * t) < ey + (y + 1 - ey) * t
          if (clear && !treeBetween(ex, ez, x, z)) { best = { x, y, z, tall, eye: new V(ex, ey, ez) }; break }
        }
      }
      return best && { eye: best.eye, look: new V(best.x, best.y + 1, best.z), fov: 58, at: { x: best.x, y: best.y, z: best.z, tall: best.tall } }
    },
    wide() {
      const l = Math.hypot(summit.x - pad.x, summit.z - pad.z) || 1
      const ex = pad.x - ((summit.x - pad.x) / l) * 60, ez = pad.z - ((summit.z - pad.z) / l) * 60
      return { eye: new V(ex, Math.max(h(ex, ez), 0) + 70, ez), look: new V(summit.x, summit.y * 0.4, summit.z), fov: 58 }
    },
  }
}

const report = { world, seed, load: { start: loadavg() }, frames: [], loads: [] }
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) for (const mode of modes) {
    const v = VIEW[size], phone = size === 'phone'
    const context = await browser.newContext({
      viewport: { width: v.width, height: v.height }, deviceScaleFactor: phone ? 2 : 1, isMobile: phone, hasTouch: phone,
      ...(phone ? { userAgent: PHONE_UA } : {}),
    })
    await context.addInitScript(t => { Date.now = () => t }, PINNED_NOW)
    const page = await context.newPage()
    const errors = [], packRequests = []
    page.on('pageerror', e => { errors.push(e.message) })
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text().slice(0, 300)) })
    page.on('response', async (resp) => {
      const url = new URL(resp.url())
      if (!url.pathname.endsWith('.ktx2') || url.search) return
      packRequests.push({ path: url.pathname, status: resp.status(), bytes: await resp.body().then(b => b.length, () => -1) })
    })
    if (mode.look) {
      await page.route('**/pbrTerrainPackRegistry.ts*', async (route) => {
        const resp = await route.fetch()
        const body = `${await resp.text()}\n;for (const spec of Object.values(TERRAIN_PBR_PACKS)) if (spec.ground.kind === 'layered') Object.assign(spec.ground.look, ${JSON.stringify(mode.look)});\n`
        await route.fulfill({ response: resp, body })
      })
    }
    const off = mode.name === 'generated' ? '&pbrRocks=0' : ''
    await page.goto(`${base}?world=${code}&autoplay=1&vehicle=jet&daydream=0&gfx=${v.gfx}${off}${mode.query ?? ''}&room=g926-${size}-${mode.name}-${process.pid}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== (phone ? 'mobile' : 'desktop')) throw new Error(`${size} take runs the ${profile} profile`)
    if (off === '') {
      await page.waitForFunction(() => window.__miraPbrRocksStats?.ready || window.__miraPbrRocksStats?.failed, null, { timeout: 120000 })
        .catch(() => errors.push('the pack was neither ready nor failed after 120 s'))
    }
    await page.evaluate(helpers, soilMin)
    await page.evaluate((sets) => {
      const { params, game } = window.mira
      game.quality.setAuto?.(false)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      for (const [k, val] of sets) params.set(k, val)
      window.hideUi()
    }, sets)
    for (const name of shotList) {
      await page.evaluate(hour => window.mira.params.set('sun.timeOfDay', hour), HOURS[name])
      const pose = await page.evaluate((name) => {
        const p = window.poses[name]()
        if (!p) return null
        const { camera, game } = window.mira
        camera.setCinematicPose(p.eye, p.look, p.fov)
        // Cut to the pose instead of easing to it: the camera is at rest from the first frame.
        const shot = camera.cinematic
        game.camera.position.copy(shot.position); shot.look.copy(shot.target); game.camera.fov = p.fov
        game.input.external.brakes = true
        return { eye: [p.eye.x, p.eye.y, p.eye.z].map(n => +n.toFixed(1)), look: [p.look.x, p.look.y, p.look.z].map(n => +n.toFixed(1)), at: p.at }
      }, name)
      if (!pose) { console.log(`GROUND SHOT missing: ${name} has no place on ${world}.${seed}`); continue }
      await ticks(page, 150)
      const file = `${name}-${size}-${mode.name}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const state = await page.evaluate(() => ({ level: window.mira.game.quality.governor?.level, ratio: window.mira.game.renderer.getPixelRatio() }))
      const row = { file, shot: name, size, mode: mode.name, hour: HOURS[name], ...state, pose, errors: errors.splice(0) }
      report.frames.push(row)
      console.log(JSON.stringify(row).slice(0, 700))
    }
    const packStats = await page.evaluate(() => window.__miraPbrRocksStats ?? null)
    if (off && packRequests.length) throw new Error(`generated ground requested ${packRequests[0].path}`)
    // What this browser's adapter offers and what the game was granted, for the texture budget (#772).
    const textures = await page.evaluate(async () => ({
      granted: (await import('/src/core/textureBudget.ts')).grantedSampledTextures(),
      adapter: (await navigator.gpu?.requestAdapter({ featureLevel: 'compatibility' }))?.limits.maxSampledTexturesPerShaderStage ?? null,
      ground: await import('/src/core/groundReport.ts').then(m => m.groundReportLine(), () => null),
    }))
    const row = { size, mode: mode.name, profile, backend: await page.evaluate(() => window.mira.game.backend), textures, packStats, packRequests }
    report.loads.push(row)
    console.log(`GROUND LOAD ${size} ${mode.name}: ${JSON.stringify(row)}`)
    await context.close()
  }
} finally {
  await browser.close()
  await server?.close()
}

// One sheet per shot and size, the modes from left to right.
const sharp = (await import('sharp')).default
for (const size of sizes) for (const name of shotList) {
  const files = report.frames.filter(f => f.size === size && f.shot === name).map(f => `${out}/${f.file}`)
  if (files.length < 2) continue
  const { width, height } = await sharp(files[0]).metadata()
  const gap = 8
  await sharp({ create: { width: (width + gap) * files.length - gap, height, channels: 3, background: '#000' } })
    .composite(files.map((input, i) => ({ input, left: i * (width + gap), top: 0 })))
    .png().toFile(`${out}/sheet-${name}-${size}.png`)
}
report.load.end = loadavg()
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
const broken = report.frames.filter(f => f.errors.length).length
console.log(`ground-pack-shots: ${report.frames.length} frames, ${broken} with page errors, load ${report.load.start.map(n => n.toFixed(1)).join(' ')} -> ${report.load.end.map(n => n.toFixed(1)).join(' ')}`)
