/**
 * Sun shaft and land shadow captures (#357): a volcano's shadow across the land and sea, ridge
 * beams, and the beams past a monolith or an arch, for review. A capture, not a check.
 *
 *   tools/heavy.sh node tools/shaft-shots.mjs /tmp/out shots.json [--desktop|--phone] [--webgl|--webgpu]
 *       [--level=4] [--dist=<built checkout>] [--probe]
 *
 * shots.json: { "shots": { name: shot }, "takes": [ { "tag": "a", "params": { id: value } } ],
 *               "before": { id: value } }
 *
 * `before` is set at the start of every shot, ahead of its pose: it puts back what a last take
 * turned off (a "before" frame with the previews off rebuilds the lit materials, and so does
 * turning them on again), so that rebuild is not counted against the first take.
 *
 * A shot: { planet, hour, subject, bearing, dist, height, aim: { along, side, up }, fov, seed }
 *   subject  "summit" (the main volcano), "peak" (the highest ground), "landmark:N" (a monument),
 *            "arch:N" (a natural arch), "pad", or [x, z]
 *   bearing  where the camera stands from the subject, degrees from the sun's bearing: 0 on the
 *            sunward side, 180 down its shadow looking back into the sun
 *   dist     metres from the subject; height: metres above the ground under the camera
 *   aim      the point looked at: `along` metres from the subject down its shadow, `side`
 *            metres to the shadow's right, `up` metres above the ground there
 *
 * Every take is made from the same camera in the same page, so the takes of a shot differ in
 * their settings alone. A take's settings should be uniforms (the looks are): the report counts
 * the shader modules and pipelines built while a pose was held and across its takes (0 is
 * right) and lists console and page errors. `--probe` also writes where the planet's summit,
 * monuments and arches are. The page is opened on beta.localhost, so preview defaults are the
 * beta's. Serves this checkout itself and stops it when done.
 *
 * Phone frames from before 24 December 2026 (#1135) are the desktop game in a narrow window. Do not
 * compare across that date.
 */
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira357-frames', specPath, ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const dist = flag('dist')
const level = Number(flag('level') ?? 4)
const probe = flags.includes('--probe')
if (!specPath) { console.log('usage: shaft-shots.mjs <out> <shots.json> [flags]'); process.exit(1) }
const spec = JSON.parse(await readFile(specPath, 'utf8'))
const SHOTS = spec.shots ?? {}
const TAKES = spec.takes?.length ? spec.takes : [{ tag: '', params: {} }]
const VIEW = { desktop: { viewport: { width: 1440, height: 900 } }, phone: PHONE }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('shaft-shots: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

let port, stop
if (dist) {
  const { serveStable } = await import('./serve-stable.mjs')
  const app = await serveStable({ dir: dist, port: 0 })
  port = app.server.address().port
  stop = () => new Promise(done => app.server.close(done))
} else {
  const { createServer } = await import('vite')
  const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, allowedHosts: ['beta.localhost'] }, logLevel: 'warn' })
  await server.listen()
  port = server.httpServer.address().port
  stop = () => server.close()
}
const base = `http://beta.localhost:${port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device, gl = device ? null : s.game.renderer.backend?.gl
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, glErrors: 0, counted: !!(device || gl), names: [] }
    const wrap = (target, fn, key) => { const original = target[fn].bind(target); target[fn] = (...args) => { window.gpuBuilt[key]++; if (window.gpuBuilt.names.length < 40) window.gpuBuilt.names.push(`${fn}: ${args[0]?.label ?? ''}`); return original(...args) } }
    if (gl) { wrap(gl, 'createShader', 'modules'); wrap(gl, 'createProgram', 'pipelines') }
    else if (device) {
      wrap(device, 'createShaderModule', 'modules'); wrap(device, 'createRenderPipeline', 'pipelines'); wrap(device, 'createRenderPipelineAsync', 'pipelines')
      device.addEventListener?.('uncapturederror', () => { window.gpuBuilt.glErrors++ })
    }
  }
  /** GL errors raised since the last call (WebGL 2), or validation errors caught so far (WebGPU). */
  window.glErrors = () => {
    const gl = s.game.renderer.backend?.gl
    let n = window.gpuBuilt?.glErrors ?? 0
    if (gl) for (let i = 0; i < 8 && gl.getError() !== gl.NO_ERROR; i++) n++
    return n
  }
  window.sunBearing = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.z / l, d.y]
  }
  window.places = () => {
    const t = s.terrain, size = t.size
    let peak = { x: 0, z: 0, y: -Infinity }
    for (let j = 0; j < 128; j++) for (let i = 0; i < 128; i++) {
      const x = (i + 0.5) / 128 * size - size / 2, z = (j + 0.5) / 128 * size - size / 2, y = t.heightAt(x, z)
      if (y > peak.y) peak = { x, z, y }
    }
    const summit = t.summit?.() ?? null
    // Natural arches from the world's own layout; monument structures from what is in the scene.
    const data = t.sampler?.data ?? t.data ?? {}
    const arches = (data.arches ?? []).map(a => ({ x: +a.x.toFixed(1), z: +a.z.toFixed(1), y: +a.y.toFixed(1), yaw: +a.yaw.toFixed(2), halfSpan: +a.halfSpan.toFixed(1), archHeight: +a.archHeight.toFixed(1) }))
    const structures = []
    s.game.scene.traverse(o => {
      if (!o.isMesh || !/^monument-(structure|architecture)/.test(o.name ?? '')) return
      const p = o.getWorldPosition(new V())
      structures.push({ x: +p.x.toFixed(1), z: +p.z.toFixed(1), y: +p.y.toFixed(1), name: o.name })
    })
    return {
      size, sea: s.terrain.seaLevel ?? null, peak, pad: t.spawnPoint(0).position,
      summit: summit ? { x: summit.x, z: summit.z, rimRadius: summit.rimRadius, rimHeight: summit.rimHeight } : null,
      landmarks: (t.landmarks?.() ?? []).map(l => ({ x: +l.x.toFixed(1), z: +l.z.toFixed(1), y: +t.heightAt(l.x, l.z).toFixed(1) })),
      arches, structures: structures.slice(0, 24),
    }
  }
  window.pose = (shot) => {
    const t = s.terrain, [sx, sz] = window.sunBearing(), places = window.places()
    const pick = shot.subject ?? 'peak'
    let at
    if (Array.isArray(pick)) at = { x: pick[0], z: pick[1] }
    else if (pick === 'summit') at = places.summit ?? places.peak
    else if (pick === 'pad') at = places.pad
    else if (pick.startsWith('landmark:')) at = places.landmarks[Number(pick.slice(9))] ?? places.peak
    else if (pick.startsWith('arch:')) at = places.arches[Number(pick.slice(5))] ?? places.peak
    else at = places.peak
    const a = (shot.bearing ?? 0) * Math.PI / 180
    const bx = sx * Math.cos(a) - sz * Math.sin(a), bz = sx * Math.sin(a) + sz * Math.cos(a)
    const x = at.x + bx * shot.dist, z = at.z + bz * shot.dist
    const y = Math.max(t.heightAt(x, z), places.sea ?? -Infinity) + (shot.height ?? 12)
    // The aim point: down the shadow (away from the sun), and to its right.
    const aim = shot.aim ?? {}
    const tx = at.x - sx * (aim.along ?? 0) + sz * (aim.side ?? 0), tz = at.z - sz * (aim.along ?? 0) - sx * (aim.side ?? 0)
    const ty = Math.max(t.heightAt(tx, tz), places.sea ?? -Infinity) + (aim.up ?? 0)
    // The planet is drawn as a sphere seen from the camera (curve.ts): a point `flat` metres off
    // round the ground is drawn nearer and lower. Aim at where it is drawn.
    const curve = Number(s.params.get('world.curve')?.value ?? 0)
    const R = curve > 0 ? t.size / (2 * Math.sqrt(Math.PI)) / curve : Infinity
    const flat = Math.hypot(tx - x, tz - z) || 1
    const round = Number.isFinite(R) ? flat / R : 0
    const across = Number.isFinite(R) ? (R + ty) * Math.sin(round) : flat
    const up = Number.isFinite(R) ? (R + ty) * Math.cos(round) - R : ty
    const dx = (tx - x) / flat * across, dy = up - y, dz = (tz - z) / flat * across, len = Math.hypot(dx, dy, dz) || 1
    const eye = new V(x, y, z)
    s.camera.setCinematicPose(eye, new V(x + dx / len * 12, y + dy / len * 12, z + dz / len * 12), shot.fov ?? 60)
    s.game.input.external.brakes = true
    return { eye: [+x.toFixed(0), +y.toFixed(0), +z.toFixed(0)], subject: [+at.x.toFixed(0), +at.z.toFixed(0)] }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) {
    const byWorld = Map.groupBy(Object.keys(SHOTS), n => `${SHOTS[n].planet}:${SHOTS[n].seed ?? 4}`)
    for (const [world, shots] of byWorld) {
      const [planet, seed] = world.split(':')
      const page = await browser.newPage(VIEW[size])
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      // The dev room server accepts localhost origins only, so this page plays alone and its
      // socket retries are noise here; they are left out.
      page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
      await page.goto(`${base}?planet=${planet}&seed=${seed}&autoplay=1&vehicle=jet&daydream=0&room=shaft-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      await checkProfile(page, size === 'phone', 'shaft-shots')
      const actual = await page.evaluate(() => window.mira.game.backend)
      await page.evaluate(helpers)
      await page.evaluate(({ level, first }) => {
        const { params, game } = window.mira
        game.quality.setAuto(false)
        game.quality.manualChange = (_level, apply) => apply()
        game.quality.setLevel(level)
        params.set('sun.dayLength', 0)
        params.set('sun.spatialScale', 0)
        params.set('bots.keepCount', true); params.set('bots.count', 0)
        for (const [id, value] of Object.entries(first)) params.set(id, value)
        window.hideUi()
      }, { level, first: TAKES[0].params ?? {} })
      await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })
      await ticks(page, 90)
      await page.evaluate(() => window.countBuilds())
      if (probe) {
        const places = await page.evaluate(() => window.places())
        console.log(JSON.stringify({ planet, seed, places }))
        report.push({ planet, seed, places })
      }
      for (const name of shots) {
        const shot = SHOTS[name]
        await page.evaluate(({ shot, before }) => {
          for (const [id, value] of Object.entries(before)) window.mira.params.set(id, value)
          window.mira.params.set('sun.timeOfDay', shot.hour)
        }, { shot, before: spec.before ?? {} })
        await ticks(page, 10)
        await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
        const posed = await page.evaluate(shot => window.pose(shot), shot)
        // The camera eases to its pose, the shadows are drawn from it and the exposure settles.
        await ticks(page, 210)
        // What the pose itself built (a landmark coming into view) is not a take's doing.
        const before = await page.evaluate(() => { window.glErrors(); return { ...window.gpuBuilt, names: window.gpuBuilt.names.length } })
        for (const take of TAKES) {
          await page.evaluate(values => { for (const [id, value] of Object.entries(values)) window.mira.params.set(id, value) }, take.params ?? {})
          await ticks(page, 10)
          await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
          await ticks(page, take.settle ?? 70)
          const file = `${name}${take.tag ? '-' + take.tag : ''}-${size}-${actual}.png`
          await page.screenshot({ path: `${out}/${file}` })
          const after = await page.evaluate(() => ({ ...window.gpuBuilt, names: [...window.gpuBuilt.names], gl: window.glErrors() }))
          const info = await page.evaluate(() => ({ level: window.mira.game.quality.governor.level, sunY: +window.sunBearing()[2].toFixed(3), y: +window.mira.game.camera.position.y.toFixed(0) }))
          const row = { file, backend: actual, size, ...info, ...posed, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, glErrors: after.gl, counted: after.counted, built: after.names.slice(before.names), errors: errors.splice(0) }
          before.modules = after.modules; before.pipelines = after.pipelines; before.names = after.names.length
          report.push(row)
          console.log(JSON.stringify(row))
        }
      }
      await page.close()
    }
  }
} finally {
  await browser.close()
  await stop()
}
await writeFile(`${out}/report-${sizes.join('+')}-${backends.join('+')}.json`, JSON.stringify(report, null, 1))
const frames = report.filter(r => r.file)
const bad = frames.filter(r => r.errors.length || r.newModules || r.newPipelines || r.glErrors)
console.log(`shaft-shots: ${frames.length} frames, ${bad.length} with errors or builds`)
process.exit(0)
