/**
 * Tropic ground captures (#926): the generated ground against the biome ground pack, matched.
 * A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/tropic-ground-shots.mjs /tmp/out [--desktop|--phone] [--seed=7]
 *     [--shots=beach,cliff,jungle,wide] [--modes=generated,pack] [--set=id=value]
 *
 * Desktop is 1280x720 at gfx 3, phone 390x844 at gfx 2. Each size is loaded twice on the same
 * seed: once with `?pbrRocks=0` (generated ground, and the run must make no pack request) and
 * once with the pack. The clock is pinned and every pose is found from the world's own height
 * data, so both loads use the same eye, target and hour:
 *  - beach: on the sand at the waterline nearest the pad, eye at buggy height (1.6 m), looking
 *    along the shore so the wet edge crosses the frame.
 *  - cliff: a face near 45 degrees between 2 and 30 m up, seen from 12 m downhill at buggy
 *    height.
 *  - jungle: level ground more than 8 m up, 45 m or more from the pad, eye at buggy height, looking down
 *    at the floor 9 m ahead.
 *  - wide: 70 m over the pad, facing the highest ground.
 *
 * Writes <shot>-<size>-<mode>.png, a side by side sheet per shot and size (generated left, pack
 * right), and report.json. The report carries the pack's own numbers from the page
 * (`__miraPbrRocksStats`: bytes on the wire, fetch and transcode ms), every pack and transcoder
 * request seen, and the machine's load at the start and end. It measures no frame cost and no
 * time to first frame: those need the rig and a quiet machine (docs/PERFORMANCE-STANDARDS.md).
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { createServer as createNetServer } from 'node:net'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira-926-tropic', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const seed = flag('seed', '7')
const shotList = flag('shots', 'beach,cliff,jungle,wide').split(',')
const modes = flag('modes', 'generated,pack').split(',')
const sets = flags.filter(f => f.startsWith('--set=')).map(f => { const [k, v] = f.slice(6).split('='); return [k, Number(v)] })
const VIEW = { desktop: { width: 1280, height: 720, gfx: 3 }, phone: { width: 390, height: 844, gfx: 2 } }
const HOURS = { beach: 10.5, cliff: 14.5, jungle: 12.5, wide: 15.5 }
const PINNED_NOW = Date.UTC(2026, 11, 22, 20, 0, 0)
const root = process.cwd()
setTimeout(() => { console.log('tropic-ground-shots: deadline reached, giving up'); process.exit(2) }, 30 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

// A free port chosen once and held strictly, and no file watching: a dev server that restarts
// itself mid capture (it did on the first run, twice) comes back on another port when the port
// is 0, and every later load is refused. Nothing in a capture needs a reload.
const port = await new Promise((resolve, reject) => {
  const probe = createNetServer().once('error', reject).listen(0, '127.0.0.1', () => {
    const { port } = probe.address()
    probe.close(() => resolve(port))
  })
})
const { createServer } = await import('vite')
const server = await createServer({
  root, configFile: `${root}/vite.config.ts`, cacheDir: `/tmp/mira-926-tropic-vite-${process.pid}`,
  server: { port, host: '127.0.0.1', strictPort: true, watch: null, hmr: false }, logLevel: 'warn',
})
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** Poses from the height field, so the generated and pack loads use the same eyes and targets. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor, d = s.terrain.data
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  const h = (x, z) => s.terrain.heightAt(x, z)
  const half = d.size / 2 - 40
  const pad = d.layout.spawns[0]
  const EYE = 1.6
  const grad = (x, z) => { const e = 2; return [(h(x + e, z) - h(x - e, z)) / (2 * e), (h(x, z + e) - h(x, z - e)) / (2 * e)] }
  const slopeAt = (x, z) => Math.hypot(...grad(x, z))
  const near = (x, z) => Math.hypot(x - pad.x, z - pad.z)
  let summit = { x: 0, z: 0, y: -1e9 }
  for (let x = -half; x <= half; x += 16) for (let z = -half; z <= half; z += 16) {
    const y = h(x, z)
    if (y > summit.y) summit = { x, y, z }
  }
  /** The best sample on a grid: `score` returns null to skip a point, lower is better. */
  const search = (step, score) => {
    let best = null
    for (let x = -half; x <= half; x += step) for (let z = -half; z <= half; z += step) {
      const y = h(x, z), v = score(x, z, y)
      if (v !== null && (!best || v < best.v)) best = { x, z, y, v }
    }
    return best
  }
  window.poses = {
    beach() {
      // Gentle sand just over the water, at least 25 m from the pad so the vehicle is out of frame.
      const at = search(3, (x, z, y) => (y < 0.25 || y > 0.7 || slopeAt(x, z) > 0.12 || near(x, z) < 25 ? null : near(x, z)))
      if (!at) return window.poses.wide()
      const [gx, gz] = grad(at.x, at.z), l = Math.hypot(gx, gz) || 1
      // Stand 2 m up the beach and look along the shore, a little toward the water.
      const ex = at.x + (gx / l) * 2, ez = at.z + (gz / l) * 2
      const tx = -gz / l, tz = gx / l
      const lx = at.x + tx * 12 - (gx / l) * 2.5, lz = at.z + tz * 12 - (gz / l) * 2.5
      return { eye: new V(ex, h(ex, ez) + EYE, ez), look: new V(lx, Math.max(h(lx, lz), 0) + 0.2, lz), fov: 62, at }
    },
    cliff() {
      // A face near 45 degrees, low enough to carry shore rock. The steepest ground on the island
      // is the rim of a cave mouth (seed 7: slope 7.7), and from below that is the inside of a hole.
      const at = search(4, (x, z, y) => {
        const sl = slopeAt(x, z)
        return y < 2 || y > 30 || sl < 0.6 || sl > 2 ? null : Math.abs(sl - 1.1) + y * 0.01 + near(x, z) * 0.0004
      })
      if (!at) return window.poses.wide()
      const [gx, gz] = grad(at.x, at.z), l = Math.hypot(gx, gz) || 1
      const ex = at.x - (gx / l) * 12, ez = at.z - (gz / l) * 12
      // Over the sea when downhill of the face is water: buggy height above the surface.
      return { eye: new V(ex, Math.max(h(ex, ez), 0) + EYE, ez), look: new V(at.x, at.y + 1.5, at.z), fov: 60, at: { ...at, slope: slopeAt(at.x, at.z) } }
    },
    jungle() {
      const at = search(4, (x, z, y) => (y < 8 || slopeAt(x, z) > 0.1 || near(x, z) < 45 ? null : near(x, z)))
      if (!at) return window.poses.wide()
      const l = Math.hypot(summit.x - at.x, summit.z - at.z) || 1
      const dx = (summit.x - at.x) / l, dz = (summit.z - at.z) / l
      const lx = at.x + dx * 9, lz = at.z + dz * 9
      return { eye: new V(at.x, at.y + EYE, at.z), look: new V(lx, h(lx, lz) + 0.2, lz), fov: 62, at }
    },
    wide() {
      const l = Math.hypot(summit.x - pad.x, summit.z - pad.z) || 1
      const ex = pad.x - ((summit.x - pad.x) / l) * 60, ez = pad.z - ((summit.z - pad.z) / l) * 60
      return { eye: new V(ex, Math.max(h(ex, ez), 0) + 70, ez), look: new V(summit.x, summit.y * 0.4, summit.z), fov: 58 }
    },
  }
}

const report = { seed, load: { start: loadavg() }, frames: [], loads: [] }
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    for (const mode of modes) {
      const v = VIEW[size]
      const context = await browser.newContext({ viewport: { width: v.width, height: v.height }, deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone' })
      await context.addInitScript(t => { Date.now = () => t }, PINNED_NOW)
      const page = await context.newPage()
      const errors = []
      const packRequests = []
      page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
      page.on('console', m => { if (m.type() === 'error') { errors.push(m.text()); console.error(m.text()) } })
      page.on('response', async (resp) => {
        const path = new URL(resp.url()).pathname
        if (!/\.ktx2$|basis_transcoder/.test(path)) return
        const bytes = await resp.body().then(b => b.length, () => -1)
        packRequests.push({ path, status: resp.status(), bytes })
      })
      const off = mode === 'generated' ? '&pbrRocks=0' : ''
      await page.goto(`${base}?world=archipelago.${seed}&autoplay=1&vehicle=jet&daydream=0&gfx=${v.gfx}${off}&room=tropic926-${size}-${mode}-${process.pid}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
      if (mode === 'pack') {
        await page.waitForFunction(() => window.__miraPbrRocksStats?.ready || window.__miraPbrRocksStats?.failed, null, { timeout: 120000 })
          .catch(() => errors.push('the pack was neither ready nor failed after 120 s'))
      }
      await page.evaluate(helpers)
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
        await ticks(page, 5)
        const pose = await page.evaluate(name => {
          const p = window.poses[name]()
          window.mira.camera.setCinematicPose(p.eye, p.look, p.fov)
          window.mira.game.input.external.brakes = true
          return { eye: [p.eye.x, p.eye.y, p.eye.z].map(n => +n.toFixed(1)), look: [p.look.x, p.look.y, p.look.z].map(n => +n.toFixed(1)), at: p.at }
        }, name)
        await ticks(page, 300)
        const level = await page.evaluate(() => window.mira.game.quality.governor?.level)
        const file = `${name}-${size}-${mode}.png`
        await page.screenshot({ path: `${out}/${file}` })
        const row = { file, shot: name, size, mode, hour: HOURS[name], gfx: v.gfx, level, pose, errors: errors.splice(0) }
        report.frames.push(row)
        console.log(JSON.stringify(row))
      }
      const stats = await page.evaluate(() => window.__miraPbrRocksStats ?? null)
      const backend = await page.evaluate(() => window.mira.game.backend)
      const loadRow = { size, mode, backend, packStats: stats, packRequests, errors: errors.splice(0) }
      report.loads.push(loadRow)
      console.log(`TROPIC LOAD ${size} ${mode}: ${JSON.stringify(loadRow)}`)
      await context.close()
    }
  }
} finally {
  await browser.close()
  await server.close()
}

// Side by side sheets: generated on the left, pack on the right, same shot and size.
if (modes.includes('generated') && modes.includes('pack')) {
  const sharp = (await import('sharp')).default
  for (const size of sizes) {
    for (const name of shotList) {
      const left = `${out}/${name}-${size}-generated.png`, right = `${out}/${name}-${size}-pack.png`
      const meta = await sharp(left).metadata()
      const gap = 8
      await sharp({ create: { width: meta.width * 2 + gap, height: meta.height, channels: 3, background: '#000' } })
        .composite([{ input: left, left: 0, top: 0 }, { input: right, left: meta.width + gap, top: 0 }])
        .png().toFile(`${out}/sheet-${name}-${size}.png`)
    }
  }
}
report.load.end = loadavg()
await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
console.log(`tropic-ground-shots: ${report.frames.length} frames, load ${report.load.start.map(n => n.toFixed(1)).join(' ')} -> ${report.load.end.map(n => n.toFixed(1)).join(' ')}`)
