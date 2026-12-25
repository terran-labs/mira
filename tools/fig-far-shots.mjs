/**
 * Distant Cathedral Fig captures (#1013): the owner's pose on the Tropic at a low sun, held while
 * shadows and then the haze are switched off, a walk of the camera toward the far group so the
 * distance where the look changes is on film, and a close frame of bark. A capture for review,
 * not a check.
 *
 *   node tools/fig-far-shots.mjs /tmp/out [--desktop|--phone] [--tag=name] [--seed=751482] [--sunY=0.116] [--probe] [--lagoon]
 *
 * --lagoon films the nearest Tidewheel Lily Pad and Moonfire Lotus instead: each from 2.6 plant
 * sizes away against the light and with it, and from 75 m through a long lens.
 *
 * Serves the checkout it is run from (the dev server) and stops it when done, so the same file
 * run from two worktrees gives a before and an after. Writes report-<tag>.json beside the PNGs:
 * per frame the sun's height, the quality level, the flora's level counts and the distance of
 * every fig near the view's centre line.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { loadavg } from 'node:os'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira1013/frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const sizes = flags.includes('--phone') ? ['phone'] : flags.includes('--desktop') ? ['desktop'] : ['desktop', 'phone']
const seed = flag('seed', '751482')
const sunY = Number(flag('sunY', '0.116'))
const tag = flag('tag', 'tip')
const VIEW = { desktop: { width: 1440, height: 900 }, phone: { width: 390, height: 844 } }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
// The whole job is bounded: a hung page must not hold a heavy slot.
setTimeout(() => { console.log('fig-far-shots: deadline reached, giving up'); process.exit(2) }, 45 * 60 * 1000).unref()

// The owner's report, 24 December 2026: Buggy and orbit camera, looking along -X. His pitch and
// field of view are not in the report. In his frame the horizon is 12 per cent down and the buggy
// 65 per cent down, 41 degrees apart from this eye: a 77 degree view pitched 29 degrees down.
const PLAYER = { x: 411.2, z: -510.7 }
const EYE = { x: 418.2, y: 11.7, z: -510.9 }
const pitch = Number(flag('pitch', '-29')) * Math.PI / 180
const LOOK = { x: -Math.cos(pitch), y: Math.sin(pitch), z: 0.01 }
const FOV = Number(flag('fov', '77'))
/** What is switched for each held frame at the owner's pose. Every id is restored after its frame. */
const HOLDS = {
  asplayed: {},
  'aerial-off': { 'weather.aerial': 0 },
  'banks-off': { 'weather.fogBanks': 0 },
  'density-off': { 'weather.hazeDensity': 0 },
  'haze-off': { 'weather.aerial': 0, 'weather.hazeDensity': 0, 'weather.fogBanks': 0, 'weather.fogDensity': 0 },
}
/** What each probe changes on the 'Tropic canopy flora' material. */
const PROBES = {
  'coverage-off': 'alphaToCoverage off: bark is drawn solid or not at all',
  'solid': 'no alpha test, no coverage, no opacity node: every fragment solid',
  'no-fog': 'the scene fog is not applied to this material',
  'no-map': 'no atlas texture: vertex colour only',
  'no-bump': 'no bark bump: the geometry normal, as on a phone',
}
/** Metres the camera has moved along the ground toward the far group, keeping its height over the ground. */
const WALK = [15, 30, 45, 60, 75]

await mkdir(out, { recursive: true })
const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false }, logLevel: 'warn' })
await server.listen()
const base = `http://127.0.0.1:${server.httpServer.address().port}/`

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 240000 })
}

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.sunHeight = () => s.game.scene.children.find(o => o.sunDirection?.value)?.sunDirection.value.y ?? null
  window.look = (eye, dir, fov) => s.camera.setCinematicPose(new V(eye.x, eye.y, eye.z), new V(eye.x + dir.x * 40, eye.y + dir.y * 40, eye.z + dir.z * 40), fov)
  /** Figs within 20 degrees of the view's centre line on the ground, nearest first. */
  window.figsAhead = (eye, dir) => {
    const len = Math.hypot(dir.x, dir.z), fx = dir.x / len, fz = dir.z / len
    return s.terrain.tropicFlora.getLayout().canopy
      .filter(site => site.kind === 'cathedral-fig')
      .map(site => {
        const dx = site.x - eye.x, dz = site.z - eye.z, d = Math.hypot(dx, dz)
        return { d: +d.toFixed(1), off: +(Math.acos(Math.min(1, (dx * fx + dz * fz) / d)) * 180 / Math.PI).toFixed(1), scale: +site.scale.toFixed(2), x: +site.x.toFixed(1), z: +site.z.toFixed(1), y: +site.y.toFixed(1) }
      })
      .filter(f => f.off < 20 && f.d < 260)
      .sort((a, b) => a.d - b.d)
      .slice(0, 16)
  }
  window.probeFlora = name => {
    let material = null
    s.game.scene.traverse(o => { if (o.material?.name === 'Tropic canopy flora') material = o.material })
    if (!material) return false
    const kept = (window.probeKept ??= { alphaToCoverage: material.alphaToCoverage, alphaTest: material.alphaTest, opacityNode: material.opacityNode, fog: material.fog, map: material.map, normalNode: material.normalNode })
    Object.assign(material, kept)
    if (name === 'coverage-off') material.alphaToCoverage = false
    if (name === 'solid') Object.assign(material, { alphaToCoverage: false, alphaTest: 0, opacityNode: null })
    if (name === 'no-fog') material.fog = false
    if (name === 'no-map') material.map = null
    if (name === 'no-bump') material.normalNode = null
    material.needsUpdate = true
    return true
  }
  window.frameFacts = (eye, dir) => ({
    sunY: +(window.sunHeight() ?? NaN).toFixed(3),
    level: s.game.quality.governor.level,
    player: (p => ({ x: +p.x.toFixed(1), y: +p.y.toFixed(1), z: +p.z.toFixed(1) }))(s.player.object.position),
    flora: s.terrain.tropicFlora.getStats(),
    figs: window.figsAhead(eye, dir),
  })
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const size of sizes) {
    // A phone-sized window is not a phone page: the game tells a phone by its user agent (src/core/device.ts).
    const page = await browser.newPage({ viewport: VIEW[size], deviceScaleFactor: size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone', ...(size === 'phone' ? { userAgent: PHONE_AGENT } : {}) })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error') errors.push(m.text()) })
    await page.goto(`${base}?planet=archipelago&seed=${seed}&autoplay=1&vehicle=buggy&daydream=0&room=fig1013-${tag}-${size}-${Date.now().toString(36)}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 300000 })
    const profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
    if (profile !== (size === 'phone' ? 'mobile' : 'desktop')) throw new Error(`the game runs its ${profile} profile on a ${size} page`)
    await page.evaluate(helpers)
    const world = await page.evaluate(({ PLAYER }) => {
      const { params, game, terrain, player } = window.mira
      game.quality.setAuto(false)
      game.quality.setLevel(3)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      window.hideUi()
      // Parked where the owner was, brakes on, long before the first frame.
      player.teleport({ x: PLAYER.x, y: terrain.heightAt(PLAYER.x, PLAYER.z) + 1.2, z: PLAYER.z }, Math.PI / 2)
      game.input.external.brakes = true
      const read = id => params.get(id)?.value
      return { backend: game.backend, ground: terrain.heightAt(PLAYER.x, PLAYER.z), look: read('terrain.look'), seed: read('world.seed'), hazeDensity: read('weather.hazeDensity'), fogBanks: read('weather.fogBanks'), islandRadius: read('terrain.islandRadius') }
    }, { PLAYER })
    console.log(`${size}: ${JSON.stringify(world)}`)
    // The afternoon hour whose sun stands as high as in the owner's report.
    let lo = 12, hi = 19.5, hour = 17.5
    for (let i = 0; i < 9; i++) {
      hour = (lo + hi) / 2
      await page.evaluate(h => window.mira.params.set('sun.timeOfDay', h), hour)
      await ticks(page, 12)
      const y = await page.evaluate(() => window.sunHeight())
      if (y === null) break
      if (y > sunY) lo = hour; else hi = hour
    }
    const shot = async (name, eye, extra = {}) => {
      const facts = await page.evaluate(({ eye, dir }) => window.frameFacts(eye, dir), { eye, dir: LOOK })
      const file = `${tag}-${size}-${name}.png`
      await page.screenshot({ path: `${out}/${file}` })
      const row = { file, tag, size, profile, name, hour: +hour.toFixed(2), eye, ...extra, ...facts, errors: errors.splice(0) }
      report.push(row)
      console.log(JSON.stringify({ file, sunY: row.sunY, level: row.level, flora: row.flora, nearest: row.figs.slice(0, 4) }))
    }
    // The lily and the lotus (--lagoon): the nearest of each to the owner's spot. The buggy waits
    // 40 m to the side, out of every frame; the flora and the water are drawn round the camera.
    if (flags.includes('--lagoon')) {
      for (const kind of ['tidewheel', 'moonfire']) {
        const site = await page.evaluate(async ({ kind, PLAYER }) => {
          const { terrain, player, game } = window.mira, V = game.camera.position.constructor
          const sea = (await import('/src/world/seaLevel.ts')).seaLevel()
          const sites = terrain.tropicFlora.getLayout().lagoon.filter(site => site.kind === kind)
          sites.sort((a, b) => Math.hypot(a.x - PLAYER.x, a.z - PLAYER.z) - Math.hypot(b.x - PLAYER.x, b.z - PLAYER.z))
          const site = sites[0]
          if (!site) return null
          player.teleport(new V(site.x, Math.max(sea, terrain.heightAt(site.x, site.z + 40)) + 1.2, site.z + 40), Math.PI / 2)
          game.input.external.brakes = true
          return { x: site.x, z: site.z, scale: site.scale, sea, planted: sites.length }
        }, { kind, PLAYER })
        if (!site) { console.log(`${size}: no ${kind} is planted on this world`); continue }
        // side 1 looks along -X as the owner did, against the afternoon light; side -1 looks with it.
        for (const [name, side, away, up, fov] of [['near-against-light', 1, 2.6 * site.scale, 1.1 * site.scale, 45], ['near-with-light', -1, 2.6 * site.scale, 1.1 * site.scale, 45], ['far', 1, 75, 9, 6]]) {
          const eye = { x: site.x + side * away, y: site.sea + up, z: site.z + 0.2 }
          await page.evaluate(({ eye, site, fov }) => {
            const V = window.mira.game.camera.position.constructor
            window.mira.camera.setCinematicPose(new V(eye.x, eye.y, eye.z), new V(site.x, site.sea + 0.3 * site.scale, site.z), fov)
          }, { eye, site, fov })
          await ticks(page, 300)
          await shot(`${kind}-${name}`, eye, { site, fov })
        }
      }
      await page.close()
      continue
    }
    // Park the buggy where the owner's was. The entry sequence can seat the vehicle on its pad
    // after an early teleport (the first runs filmed an empty clearing), so place it again here
    // and fail the take if it is not there.
    for (let attempt = 0; attempt < 4; attempt++) {
      const off = await page.evaluate(({ PLAYER }) => {
        const { terrain, player, game } = window.mira, V = game.camera.position.constructor
        const p = player.object.position, off = Math.hypot(p.x - PLAYER.x, p.z - PLAYER.z)
        if (off > 3) player.teleport(new V(PLAYER.x, terrain.heightAt(PLAYER.x, PLAYER.z) + 1.2, PLAYER.z), Math.PI / 2)
        game.input.external.brakes = true
        return off
      }, { PLAYER })
      if (off <= 3) break
      if (attempt === 3) throw new Error(`the buggy is ${off.toFixed(0)} m from the owner's spot after three teleports`)
      await ticks(page, 90)
    }
    // The owner's pose, held. The camera eases to it, the suspension settles and the exposure adapts.
    await page.evaluate(({ eye, dir, fov }) => window.look(eye, dir, fov), { eye: EYE, dir: LOOK, fov: FOV })
    await ticks(page, 420)
    for (const [name, values] of Object.entries(HOLDS)) {
      const before = await page.evaluate(values => {
        const kept = {}
        for (const [id, value] of Object.entries(values)) { kept[id] = window.mira.params.get(id).value; window.mira.params.set(id, value) }
        return kept
      }, values)
      await ticks(page, 90)
      await shot(`owner-${name}`, EYE, { set: values })
      await page.evaluate(kept => { for (const [id, value] of Object.entries(kept)) window.mira.params.set(id, value) }, before)
      await ticks(page, 30)
    }
    // Probes of the fig's own material at the held pose (--probe): which part of it turns far bark
    // grey. Each one is undone before the next. These rebuild the material, which a capture may do.
    if (flags.includes('--probe')) {
      for (const name of Object.keys(PROBES).filter(n => !flag('only', '') || flag('only', '').split(',').includes(n))) {
        const found = await page.evaluate(name => window.probeFlora(name), name)
        await ticks(page, 150)
        await shot(`probe-${name}`, EYE, { probe: name, found })
        await page.evaluate(() => window.probeFlora(null))
        await ticks(page, 60)
      }
      await page.close()
      continue
    }
    // The walk in: the same look, the camera moved along the ground toward the far group.
    for (const metres of WALK) {
      const eye = await page.evaluate(({ EYE, LOOK, PLAYER, metres, FOV }) => {
        const t = window.mira.terrain, len = Math.hypot(LOOK.x, LOOK.z)
        const x = EYE.x + (LOOK.x / len) * metres, z = EYE.z + (LOOK.z / len) * metres
        const over = EYE.y - t.heightAt(PLAYER.x, PLAYER.z)
        const eye = { x, y: t.heightAt(x, z) + over, z }
        window.look(eye, LOOK, FOV)
        return eye
      }, { EYE, LOOK, PLAYER, metres, FOV })
      await ticks(page, 240)
      await shot(`walk-${String(metres).padStart(2, '0')}m`, eye, { metres })
    }
    // Close bark: the nearest fig ahead of the owner's pose, trunk, boughs and prop roots filling the frame.
    const close = await page.evaluate(({ EYE, LOOK }) => {
      const fig = window.figsAhead(EYE, LOOK)[0]
      if (!fig) return null
      const V = window.mira.game.camera.position.constructor
      const eye = { x: fig.x + 8.5 * fig.scale, y: fig.y + 3.2 * fig.scale, z: fig.z + 3 * fig.scale }
      window.mira.camera.setCinematicPose(new V(eye.x, eye.y, eye.z), new V(fig.x, fig.y + 3.4 * fig.scale, fig.z))
      return { eye, fig }
    }, { EYE, LOOK })
    if (close) {
      await ticks(page, 300)
      await shot('close-bark', close.eye, { fig: close.fig })
    } else console.log(`${size}: no fig ahead of the owner's pose for the close frame`)
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
await writeFile(`${out}/report-${tag}-${sizes.join('+')}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length)
console.log(`fig-far-shots: ${report.length} frames, ${bad.length} with console errors, load ${loadavg()[0].toFixed(1)}`)
process.exit(0)
