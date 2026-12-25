/**
 * Alpine surface captures (#807 track 4): matched views of Alpine for judging ground, rock, snow and
 * light together. A capture for review, not a check.
 *
 *   tools/heavy.sh node tools/alpine-surface-shots.mjs /tmp/out [--desktop|--phone] [--tag=name] [--seed=4]
 *     [--shots=vista,lake,snowline,dusk] [--root=/path/to/checkout] [--set=id=value]
 *
 * Desktop is 1280x720 at gfx 4, phone 390x844 at gfx 2. The clock is pinned (Date.now) so the
 * sun's season matches between builds, and every pose is found from the world's own height data:
 *  - vista: behind the first spawn pad, eye 4 m up, facing the highest summit.
 *  - lake: on the shore of the low basin nearest the summit, looking up at it.
 *  - snowline: 26 m downhill of a moderate slope at the snowline, nearest the pad.
 *  - dusk: 150 m over the pad at golden hour, facing the summit.
 * `--root` serves another checkout (a before build) with the same poses. Writes report.json.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira-807-rd4', ...flags] = process.argv.slice(2)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const tag = flags.find(f => f.startsWith('--tag='))?.slice(6) ?? 'run'
const seed = flags.find(f => f.startsWith('--seed='))?.slice(7) ?? '4'
const root = flags.find(f => f.startsWith('--root='))?.slice(7) ?? process.cwd()
const probe = flags.includes('--probe')
const shotList = (flags.find(f => f.startsWith('--shots='))?.slice(8) ?? 'vista,lake,snowline,snowfield,dusk').split(',')
const sets = flags.filter(f => f.startsWith('--set=')).map(f => { const [k, v] = f.slice(6).split('='); return [k, Number(v)] })
const VIEW = { desktop: { width: 1280, height: 720, gfx: 4 }, phone: { width: 390, height: 844, gfx: 2 } }
const HOURS = { vista: 13, lake: 15.5, snowline: 12.5, snowfield: 11, dusk: 16.9 }
const PINNED_NOW = Date.UTC(2026, 11, 22, 20, 0, 0)
setTimeout(() => { console.log('alpine-surface-shots: deadline reached, giving up'); process.exit(2) }, 30 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const { createServer } = await import('vite')
const server = await createServer({
  root, configFile: `${root}/vite.config.ts`, cacheDir: `/tmp/mira-807-rd4-vite-${root.split('/').pop()}`,
  server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn',
})
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 180000 })
}

/** Poses from the height field, so both builds use the same eyes and targets. */
const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor, d = s.terrain.data
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  const h = (x, z) => s.terrain.heightAt(x, z)
  const half = d.size / 2 - 40
  const pad = d.layout.spawns[0]
  // Summit: highest sample on a coarse grid, then the sorted heights for the zone top.
  let summit = { x: 0, z: 0, y: -1e9 }
  const all = []
  for (let x = -half; x <= half; x += 16) for (let z = -half; z <= half; z += 16) {
    const y = h(x, z); all.push(y)
    if (y > summit.y) summit = { x, y, z }
  }
  all.sort((a, b) => a - b)
  const top = all[Math.floor(all.length * 0.995)]
  const snowY = top * 0.42
  const slopeAt = (x, z) => { const e = 2; return Math.hypot(h(x + e, z) - h(x - e, z), h(x, z + e) - h(x, z - e)) / (2 * e) }
  const toward = (from, to) => { const l = Math.hypot(to.x - from.x, to.z - from.z) || 1; return [(to.x - from.x) / l, (to.z - from.z) / l] }
  window.poses = {
    vista() {
      const [dx, dz] = toward(pad, summit)
      const ex = pad.x - dx * 14, ez = pad.z - dz * 14
      const eye = new V(ex, h(ex, ez) + 4, ez)
      return { eye, look: new V(summit.x, summit.y * 0.55 + eye.y * 0.45, summit.z), fov: 62 }
    },
    lake() {
      // The primary inland lake (revision 2): stand on its shore opposite the highest ground within 900 m and
      // look across the water at it.
      const lake = (d.inlandLakes ?? []).find(l => l.primary) ?? (d.inlandLakes ?? [])[0]
      if (!lake) return window.poses.vista()
      let peak = { x: lake.x, z: lake.z, y: -1e9 }
      for (let x = lake.x - 900; x <= lake.x + 900; x += 12) for (let z = lake.z - 900; z <= lake.z + 900; z += 12) {
        if (Math.abs(x) > half || Math.abs(z) > half) continue
        const y = h(x, z)
        if (y > peak.y) peak = { x, y, z }
      }
      const [dx, dz] = toward(lake, peak)
      // Walk out from the centre, away from the peak, to the first dry ground: the water's edge.
      let ex = lake.x, ez = lake.z
      for (let i = 0; i < 200 && h(ex, ez) < lake.surface + 0.3; i++) { ex -= dx * 1.5; ez -= dz * 1.5 }
      ex -= dx * 3; ez -= dz * 3
      // Hover over the water near the shore: no tree grows there to fill the lens.
      ex += dx * 10; ez += dz * 10
      const eye = new V(ex, lake.surface + 4, ez)
      // Pitch about 9 degrees up so the water fills the lower frame and the walls the upper.
      const far = Math.hypot(peak.x - ex, peak.z - ez)
      return { eye, look: new V(peak.x, eye.y + far * 0.16, peak.z), fov: 62, at: { lake, peak } }
    },
    snowfield() {
      // Gentle ground 20 to 80 m over the snow line, nearest the pad: the terrain's own snow, not the outcrops'.
      let best = null
      for (let x = -half; x <= half; x += 8) for (let z = -half; z <= half; z += 8) {
        const y = h(x, z)
        if (y < snowY + 20 || y > snowY + 80) continue
        if (slopeAt(x, z) > 0.3) continue
        const dist = Math.hypot(x - pad.x, z - pad.z)
        if (!best || dist < best.dist) best = { x, z, y, dist }
      }
      if (!best) return window.poses.snowline()
      const [dx, dz] = toward(best, pad)
      const ex = best.x + dx * 45, ez = best.z + dz * 45
      const eye = new V(ex, h(ex, ez) + 9, ez)
      return { eye, look: new V(best.x - dx * 30, best.y, best.z - dz * 30), fov: 60, at: best }
    },
    snowline() {
      let best = null
      for (let x = -half; x <= half; x += 6) for (let z = -half; z <= half; z += 6) {
        const y = h(x, z)
        if (Math.abs(y - snowY) > 10) continue
        const sl = slopeAt(x, z)
        if (sl < 0.3 || sl > 0.75) continue
        const dist = Math.hypot(x - pad.x, z - pad.z)
        if (!best || dist < best.dist) best = { x, z, y, dist, sl }
      }
      // Step downhill along the gradient for the eye.
      const e = 2, gx = h(best.x + e, best.z) - h(best.x - e, best.z), gz = h(best.x, best.z + e) - h(best.x, best.z - e)
      const l = Math.hypot(gx, gz) || 1
      const ex = best.x - (gx / l) * 26, ez = best.z - (gz / l) * 26
      const eye = new V(ex, Math.max(h(ex, ez) + 3, best.y - 4), ez)
      return { eye, look: new V(best.x, best.y + 4, best.z), fov: 60, at: best }
    },
    dusk() {
      // Low sun behind the eye: stand 800 m from the summit on the sun's side, 120 m over the ground.
      let sky = null
      s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
      const sd = sky?.sunDirection.value, sl = sd ? Math.hypot(sd.x, sd.z) || 1 : 1
      const [bx, bz] = sd ? [sd.x / sl, sd.z / sl] : toward(summit, pad)
      let ex = summit.x + bx * 800, ez = summit.z + bz * 800
      ex = Math.max(-half, Math.min(half, ex)); ez = Math.max(-half, Math.min(half, ez))
      const eye = new V(ex, h(ex, ez) + 120, ez)
      return { eye, look: new V(summit.x, summit.y * 0.6, summit.z), fov: 56 }
    },
  }
  window.summitInfo = { summit, top, snowY, pad: { x: pad.x, z: pad.z } }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    const v = VIEW[size]
    const context = await browser.newContext(size === 'phone' ? PHONE : { viewport: { width: v.width, height: v.height }, deviceScaleFactor: 1 })
    await context.addInitScript(t => { Date.now = () => t }, PINNED_NOW)
    const page = await context.newPage()
    const errors = []
    page.on('pageerror', e => { errors.push(e.message); console.error(e.message) })
    page.on('console', m => { if (m.type() === 'error') { errors.push(m.text()); console.error(m.text()) } })
    await page.goto(`${base}?world=alpine.${seed}~terrain.alpineRevision=2&autoplay=1&vehicle=jet&daydream=0&gfx=${v.gfx}&room=surf807-${size}-${Date.now().toString(36)}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, size === 'phone', 'alpine-surface-shots')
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
      const meta = await page.evaluate(() => ({ level: window.mira.game.quality.governor?.level, backend: window.mira.game.backend, info: window.summitInfo }))
      // What each part of the frame is: the mesh and material under a few screen points.
      // Snow under the cover: CPU snow cover (surfaceAt's mirror) and the cover's zone share on a grid ahead.
      if (probe) meta.snowDiag = await page.evaluate(async () => {
        const gc = await import('/src/world/terrain/groundcover.ts')
        const sc = await import('/src/world/terrain/snowCover.ts')
        const t = window.mira.terrain, cam = window.mira.game.camera
        const f16 = t.cover?.snowF16?.() ?? 'n/a'
        const field = gc.zoneFloorField(t.data, (x, z) => t.heightAt(x, z), f16 === true, (x, z, n) => t.sampler.heightAndNormalAt(x, z, n))
        const out = { f16, rows: [] }, zf = { share: 0, tundra: 0, scour: 0, lee: 0 }
        const dir = new cam.position.constructor(); cam.getWorldDirection(dir)
        for (const along of [8, 14, 20, 30]) for (const side of [-10, -5, 0, 5]) {
          const x = cam.position.x + dir.x * along - dir.z * side, z = cam.position.z + dir.z * along + dir.x * side
          field(x, z, zf)
          out.rows.push([Math.round(x), Math.round(z), +t.heightAt(x, z).toFixed(0), t.surfaceAt(x, z), +zf.share.toFixed(2), +zf.tundra.toFixed(2)].join(' '))
        }
        return out
      }).catch(e => String(e))
      if (probe) meta.probe = await page.evaluate(async () => {
        const T = await import('/node_modules/three/build/three.webgpu.js').catch(() => null)
        if (!T) return 'no three'
        const { game } = window.mira
        const rc = new T.Raycaster(), out = []
        for (const [u, v] of [[0.5, 0.5], [0.25, 0.7], [0.6, 0.62], [0.06, 0.72], [0.55, 0.38], [0.33, 0.85]]) {
          rc.setFromCamera(new T.Vector2(u * 2 - 1, 1 - v * 2), game.camera)
          const hit = rc.intersectObjects(game.scene.children, true).find(h => h.object.visible && h.object.isMesh)
          out.push(hit ? `${u},${v}: ${hit.object.name || hit.object.type} / ${hit.object.material?.name || hit.object.material?.type} @${hit.distance.toFixed(0)}m` : `${u},${v}: none`)
        }
        return out
      }).catch(e => String(e))
      const file = `${name}-${size}-${tag}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = { file, size, ...meta, pose, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify(row))
    }
    await context.close()
  }
} finally {
  await browser.close()
  await server.close()
}
await writeFile(`${out}/report-${tag}-${sizes.join('+')}.json`, JSON.stringify(report, null, 1))
console.log(`alpine-surface-shots: ${report.length} frames`)
