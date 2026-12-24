/**
 * Cloud captures (#327): the volumetric clouds from the ground, from above the deck and at
 * dusk, for review. A capture, not a check.
 *
 *   tools/heavy.sh node tools/cloud-shots.mjs /tmp/out [shots] [--desktop|--phone] [--webgl|--webgpu]
 *       [--level=3] [--tag=name] [--params='{"post.cloudLook":0}'] [--dist=<built checkout>]
 *       [--custom='{"name":{"planet":"alpine","hour":17.6,"height":0,"pitch":4,"yaw":20}}']
 *
 *       [--toggle='{"id":"post.volumetricFog","values":[0,1],"tags":["off","on"]}']
 *
 * `--custom` adds shots to the list below for one run (the volumetric fog's low-sun frames, #328).
 * A shot with `monument` (metres) stands that far from the world's landmark, the landmark toward the sun.
 * `--toggle` takes each pose once per value of one setting, from the same camera in the same
 * page, so a before and after differ in that setting alone. With `sets` in place of `id` and
 * `values` each take applies several settings at once (the sun shaft looks, #360):
 * `--toggle='{"sets":[{"post.shaftRework":0},{"post.shaftRework":1,"post.shaftStyle":2}],"tags":["before","look2"]}'`. Changing it rebuilds the post
 * chain, so the builds counted for those frames are the rebuild's, not late ones.
 *
 * `shots` is a comma list of names from SHOTS below (default all). Each is taken at 1440x900
 * and 390x844 on WebGPU and WebGL 2 unless a flag narrows it. The page is opened on
 * beta.localhost, so every preview default is the beta's. Serves this checkout itself and
 * stops it when done. Writes a report beside the PNGs: per frame, the shader modules and
 * pipelines built while the pose was held (0 is right) and console errors. The room socket's
 * failed handshakes (the dev room server refuses a beta.localhost origin) are left out.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira327-frames', list = 'all', ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const backends = flags.includes('--webgl') ? ['webgl'] : flags.includes('--webgpu') ? ['webgpu'] : ['webgpu', 'webgl']
const dist = flag('dist')
const level = Number(flag('level') ?? 3)
const tag = flag('tag') ?? ''
const extraParams = JSON.parse(flag('params') ?? '{}')
const toggle = JSON.parse(flag('toggle') ?? 'null')
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('cloud-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()

/**
 * name: planet, hour, camera height above the sphere (0 for the ground beside spawn pad 0),
 * pitch in degrees (0 level, negative down) and yaw in degrees from the sun's bearing
 * (0 faces the sun, 180 has it behind).
 */
const SHOTS = {
  'archipelago-high-horizon': { planet: 'archipelago', hour: 13, height: 661, pitch: -52, yaw: 140 },
  'archipelago-high-sunward': { planet: 'archipelago', hour: 15, height: 661, pitch: -50, yaw: 25 },
  'archipelago-deck-level': { planet: 'archipelago', hour: 13, height: 470, pitch: -8, yaw: 70 },
  'alpine-midday-up': { planet: 'alpine', hour: 12.5, height: 0, pitch: 52, yaw: 0 },
  'alpine-midday-side': { planet: 'alpine', hour: 12.5, height: 0, pitch: 28, yaw: 100 },
  'alpine-sunset': { planet: 'alpine', hour: 17.6, height: 0, pitch: 20, yaw: 15 },
  'alpine-golden': { planet: 'alpine', hour: 17.95, height: 0, pitch: 22, yaw: 35 },
  'alpine-afterglow': { planet: 'alpine', hour: 18.2, height: 0, pitch: 24, yaw: 20 },
  'alpine-sunset-away': { planet: 'alpine', hour: 17.6, height: 0, pitch: 24, yaw: 165 },
  'archipelago-dusk': { planet: 'archipelago', hour: 18.15, height: 0, pitch: 24, yaw: 25 },
  'archipelago-high-sunset': { planet: 'archipelago', hour: 17.85, height: 661, pitch: -50, yaw: 30 },
  'archipelago-night': { planet: 'archipelago', hour: 23.5, height: 0, pitch: 36, yaw: 180 },
  'desert-day': { planet: 'desert', hour: 13, height: 0, pitch: 34, yaw: 60 },
  'badlands-day': { planet: 'badlands', hour: 14, height: 0, pitch: 30, yaw: 60 },
  'mire-day': { planet: 'swamp', hour: 13, height: 0, pitch: 34, yaw: 60 },
  'volcanic-day': { planet: 'volcanic', hour: 14, height: 0, pitch: 34, yaw: 60 },
  'obsidian-day': { planet: 'obsidian', hour: 15, height: 0, pitch: 34, yaw: 60 },
  'badlands-overhead': { planet: 'badlands', hour: 15, height: 0, pitch: 68, yaw: 40 },
  'mire-overhead': { planet: 'swamp', hour: 14, height: 0, pitch: 68, yaw: 40 },
  'volcanic-overhead': { planet: 'volcanic', hour: 15, height: 0, pitch: 68, yaw: 40 },
  'moon-day': { planet: 'moon', hour: 13, height: 0, pitch: 34, yaw: 60 },
}
Object.assign(SHOTS, JSON.parse(flag('custom') ?? '{}'))
const names = list === 'all' ? Object.keys(SHOTS) : list.split(',')
for (const n of names) if (!SHOTS[n]) { console.log(`unknown shot ${n}; known: ${Object.keys(SHOTS).join(', ')}`); process.exit(1) }
await mkdir(out, { recursive: true })

// Serve this checkout: the dev server by default, a built one with --dist.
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
// A beta hostname, so the registry's beta defaults apply (shared/channel.ts).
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
    window.gpuBuilt = { modules: 0, pipelines: 0, counted: !!(device || gl) }
    // What was built, for tracing a late build to its pass: the label and a few marks of its code.
    window.gpuBuilt.names = []
    const describe = d => `${d?.label ?? ''}${typeof d?.code === 'string' ? ` ${d.code.length}b${d.code.includes('textureSampleCompare') ? ' compare' : ''}` : ''}`
    const wrap = (target, fn, key) => { const original = target[fn].bind(target); target[fn] = (...args) => { window.gpuBuilt[key]++; if (window.gpuBuilt.names.length < 40) window.gpuBuilt.names.push(`${fn}: ${describe(args[0])}`); return original(...args) } }
    if (gl) { wrap(gl, 'createShader', 'modules'); wrap(gl, 'createProgram', 'pipelines') }
    else if (device) { wrap(device, 'createShaderModule', 'modules'); wrap(device, 'createRenderPipeline', 'pipelines'); wrap(device, 'createRenderPipelineAsync', 'pipelines') }
  }
  /** The sun's bearing on the ground plane (its direction at noon when it is below the horizon). */
  window.sunBearing = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.z / l, d.y]
  }
  window.pose = ({ height, pitch, yaw, monument }) => {
    const t = s.terrain, [sx, sz] = window.sunBearing()
    const a = yaw * Math.PI / 180
    const bx = sx * Math.cos(a) - sz * Math.sin(a), bz = sx * Math.sin(a) + sz * Math.cos(a)
    const pad = t.spawnPoint(0).position
    // On the ground: beside the pad, clear of the vehicle on it.
    // `monument` (metres): stand that far from the world's landmark with it toward the sun (#360).
    const m = monument ? t.data.monument : null
    const x = m ? m.x - sx * monument : height > 0 ? 0 : pad.x - bz * 30, z = m ? m.z - sz * monument : height > 0 ? 0 : pad.z + bx * 30
    let y = height > 0 ? height : t.heightAt(x, z) + 12
    // Toward a landmark: rise until no ground between the camera and its foot stands in the way.
    if (m) for (let i = 1; i < 10; i++) y = Math.max(y, t.heightAt(x + (m.x - x) * i / 10, z + (m.z - z) * i / 10) + 3)
    const p = pitch * Math.PI / 180
    const eye = new V(x, y, z)
    // A near target: the camera aims a far one round the planet's curve, well below its pitch.
    s.camera.setCinematicPose(eye, new V(x + bx * Math.cos(p) * 12, y + Math.sin(p) * 12, z + bz * Math.cos(p) * 12), 60)
    s.game.input.external.brakes = true
  }
}

const report = []
// A small viewport is not a phone page: src/core/device.ts calls a page a phone by its user agent, so
// isMobile and hasTouch alone still run the desktop profile, and the frame is the desktop game in a
// narrow window (#1032). A phone take sends a phone's user agent and proves the profile it ran. Only the
// Android and Mobile words are read, so the Chrome version need not match the installed one.
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const backend of backends) for (const size of sizes) {
    const byPlanet = Map.groupBy(names, n => SHOTS[n].planet)
    for (const [planet, shots] of byPlanet) {
      const page = await browser.newPage({ viewport: VIEW[size], deviceScaleFactor: size === 'phone' ? 2 : 1, ...(size === 'phone' ? { isMobile: true, hasTouch: true, userAgent: PHONE_AGENT } : {}) })
      const errors = []
      page.on('pageerror', e => errors.push(e.message))
      // The dev room server accepts localhost origins only, so this page plays alone and its
      // socket retries are noise here; they are counted apart from real errors.
      let socketRetries = 0
      page.on('console', m => { if (m.type() !== 'error') return; if (/WebSocket connection to .* failed/.test(m.text())) socketRetries++; else errors.push(m.text()) })
      await page.goto(`${base}?planet=${planet}&seed=4&autoplay=1&vehicle=jet&daydream=0&room=cloud-${backend}-${size}-${planet}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 180000 })
      const actual = await page.evaluate(() => window.mira.game.backend)
      // Before any setting is applied: the profile the page chose by itself. A wrong one fails the take in
      // either direction, since a desktop take on the phone profile is as mislabelled as the reverse.
      const profile = await page.evaluate(() => { const { mobile } = window.mira.game.quality.governor; return mobile === undefined ? 'unknown' : mobile ? 'mobile' : 'desktop' })
      const wanted = size === 'phone' ? 'mobile' : 'desktop'
      console.log(`cloud-shots profile ${profile} on a ${size} page`)
      if (profile === 'unknown') throw new Error('cannot read the profile: governor.mobile is gone (src/core/quality.ts)')
      if (profile !== wanted) throw new Error(`the game runs its ${profile} profile on a ${size} page: this take would be mislabelled`)
      await page.evaluate(helpers)
      await page.evaluate(level => {
        const { game } = window.mira
        game.quality.setAuto(false)
        game.quality.setLevel(level)
      }, level)
      // The player's quality veil prepares dormant passes and applies preset defaults.
      // Apply shot overrides only once that work has finished.
      await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), level, { timeout: 120000 })
      await page.evaluate(extraParams => {
        const { params } = window.mira
        params.set('sun.dayLength', 0)
        // One sun for the whole world, so a shot's hour means the same wherever the camera is.
        params.set('sun.spatialScale', 0)
        params.set('bots.keepCount', true); params.set('bots.count', 0)
        for (const [id, value] of Object.entries(extraParams)) params.set(id, value)
        window.hideUi()
      }, extraParams)
      // Shot overrides can trigger their own covered post-chain rebuild.
      await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
      await ticks(page, 90)
      await page.evaluate(() => window.countBuilds())
      for (const name of shots) {
        const shot = SHOTS[name]
        await page.evaluate(shot => window.mira.params.set('sun.timeOfDay', shot.hour), shot)
        await ticks(page, 5)
        const before = await page.evaluate(() => ({ ...window.gpuBuilt, names: window.gpuBuilt.names.length }))
        await page.evaluate(shot => window.pose(shot), shot)
        // The camera eases to its pose and the exposure settles.
        await ticks(page, 210)
        const after = await page.evaluate(() => ({ ...window.gpuBuilt, names: [...window.gpuBuilt.names] }))
        const info = await page.evaluate(() => {
          const { game, params } = window.mira
          return {
            y: +game.camera.position.y.toFixed(1), level: game.quality.governor.level, sunY: +window.sunBearing()[2].toFixed(3),
            scale: params.get('post.cloudScale')?.value, steps: params.get('post.cloudSteps')?.value, look: params.get('post.cloudLook')?.value ?? null,
            fog: params.get('post.volumetricFog')?.value ?? null, fogSteps: params.get('post.volumetricFogSteps')?.value ?? null,
          }
        })
        const takes = toggle
          ? (toggle.sets ?? toggle.values.map(value => ({ [toggle.id]: value }))).map((set, i) => ({ set, tag: toggle.tags?.[i] ?? Object.values(set).join('-') }))
          : [{ tag }]
        for (const take of takes) {
          if (toggle) {
            await page.evaluate(set => { for (const [id, value] of Object.entries(set)) window.mira.params.set(id, value) }, take.set)
            // A setting that rebuilds the chain is applied behind the settings veil: wait it out.
            await ticks(page, 10)
            await page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
            await ticks(page, 60)
          }
          const file = `${name}-${size}-${actual}${take.tag ? '-' + take.tag : ''}.png`
          await page.screenshot({ path: `${out}/${file}` })
          const row = { file, backend: actual, size, ...info, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, counted: after.counted, built: after.names.slice(before.names), errors: errors.splice(0) }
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
await writeFile(`${out}/report${tag ? '-' + tag : ''}-${sizes.join('+')}-${backends.join('+')}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines)
console.log(`cloud-shots: ${report.length} frames, ${bad.length} with errors or builds`)
process.exit(0)
