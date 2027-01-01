/**
 * Volcanic sky captures (#1373): each of the four skies over Fire's obsidian country and over Fire,
 * by day, at dusk and at night, from one camera that never moves between the hours. A capture for
 * review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/volcanic-sky-shots.mjs "$NEXUS_OUT" --size=desktop --level=3'
 *     [--size=desktop|phone] [--level=N] [--worlds=obsidian:1,obsidian:2,...] [--hours=day:13,dusk:18.45,night:23.5]
 *     [--seed=47] [--set=id:value,...] [--tag=name] [--jpg]
 *
 * Its server is $NEXUS_URL. A world is `planet:sky`, the sky by its number (1 ion ring, 2 lenticular
 * anvil, 3 dry lightning, 4 ash rays). Each world is a fresh page opened by the sky's link name, the
 * way a player would open it. The camera stands 700 m from the vent on the side away from the dusk
 * sun, so the dusk frame looks into the light and the same view is kept for day and night. The camera
 * is placed before the hour is set, and the hour settles before the frame is taken.
 *
 * Dry lightning gets two frames an hour: one between strokes and one as near a stroke as the page can
 * catch (the report says how bright the stroke still was when the frame was taken).
 *
 * The report lists, per frame: the sky the page chose, the level, the sun's and moon's height, the
 * exposure, shader modules and pipelines built while the pose was held (0 is right), and errors.
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { chromium } from 'playwright-core'
import { checkProfile, PHONE } from './lib/phone-page.mjs'

const [out = '/tmp/mira1373-frames', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = process.env.NEXUS_URL
if (!base) { console.log('volcanic-sky-shots: needs a development server in NEXUS_URL'); process.exit(2) }
const size = flag('size', 'desktop')
const level = Number(flag('level', size === 'phone' ? 2 : 3))
const seed = flag('seed', '47')
const tag = flag('tag', '')
const ext = flags.includes('--jpg') ? 'jpg' : 'png'
const SKIES = ['auto', 'void-ion-ring', 'lenticular-anvil', 'pyrocumulus-lightning', 'laminar-strata-rays']
const SHORT = ['auto', 'ring', 'lenticular', 'lightning', 'ash']
const worlds = flag('worlds', 'obsidian:1,obsidian:2,obsidian:3,obsidian:4,volcanic:3,volcanic:4')
  .split(',').map(w => { const [planet, sky] = w.split(':'); return { planet, sky: Number(sky) } })
const hours = flag('hours', 'day:13,dusk:18.45,night:23.5').split(',').map(h => { const [name, hour] = h.split(':'); return { name, hour: Number(hour) } })
const sets = flag('set', '').split(',').filter(Boolean).map(pair => { const [id, value] = pair.split(':'); return [id, Number(value)] })
const VIEW = { desktop: { viewport: { width: 1440, height: 900 } }, phone: PHONE }
// The hour the camera is placed by: it looks into this sun.
const PLACE_HOUR = 18.45
// The whole job is bounded: a hung page must not hold a browser slot.
setTimeout(() => { console.log('volcanic-sky-shots: deadline reached, giving up'); process.exit(2) }, 40 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.mira.game.tick)
  await page.waitForFunction(({ from, n }) => window.mira.game.tick >= from + n, { from, n }, { timeout: 120000 })
}
const frames = (page, n) => page.evaluate(n => new Promise(done => { let left = n; const step = () => (--left <= 0 ? done() : requestAnimationFrame(step)); requestAnimationFrame(step) }), n)

const helpers = () => {
  const s = window.mira, V = s.game.camera.position.constructor
  window.hideUi = () => {
    const canvas = document.querySelector('canvas')
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.countBuilds = () => {
    const device = s.game.renderer.backend?.device
    if (window.gpuBuilt) return
    window.gpuBuilt = { modules: 0, pipelines: 0, gpuErrors: 0, counted: !!device }
    if (!device) return
    const wrap = (fn, key) => { const original = device[fn].bind(device); device[fn] = (...args) => { window.gpuBuilt[key]++; return original(...args) } }
    wrap('createShaderModule', 'modules'); wrap('createRenderPipeline', 'pipelines'); wrap('createRenderPipelineAsync', 'pipelines')
    device.addEventListener?.('uncapturederror', () => { window.gpuBuilt.gpuErrors++ })
  }
  window.skyMesh = () => {
    let sky = null
    s.game.scene.traverse(o => { if (o.sunDirection?.value && o.volcanicStorm) sky = o })
    return sky
  }
  /** Where the camera stands and looks: fixed by the dusk sun's bearing, then left alone. */
  window.place = () => {
    const t = s.terrain, sky = window.skyMesh(), d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    const sx = d.x / l, sz = d.z / l
    const summit = t.summit?.()
    const at = summit ? { x: summit.x, z: summit.z, top: summit.rimHeight } : { x: 0, z: 0, top: t.heightAt(0, 0) }
    // Away from the sun, so the view crosses the vent into the light.
    const x = at.x - sx * 700, z = at.z - sz * 700
    const y = t.heightAt(x, z) + 14
    // Aim above the vent, at the height the caps and the plume stand. setCinematicPose bends a far aim
    // round the planet, so aim 12 m along the straight line instead.
    const tx = at.x, ty = at.top + 260, tz = at.z
    const dx = tx - x, dy = ty - y, dz = tz - z, len = Math.hypot(dx, dy, dz) || 1
    window.held = { eye: new V(x, y, z), at: new V(x + dx / len * 12, y + dy / len * 12, z + dz / len * 12) }
    s.camera.setCinematicPose(window.held.eye, window.held.at, 62)
    s.game.input.external.brakes = true
    return { eye: [Math.round(x), Math.round(y), Math.round(z)], vent: [Math.round(at.x), Math.round(at.top), Math.round(at.z)], pitch: +(Math.asin(dy / len) * 180 / Math.PI).toFixed(1) }
  }
  window.readSky = () => {
    const sky = window.skyMesh(), r = v => +(+v).toFixed(3)
    return {
      sky: s.params.get('weather.volcanicSkyRegime')?.value, look: s.params.get('terrain.look')?.value,
      level: s.game.quality.governor.level, sunY: r(sky.sunDirection.value.y), moonY: r(sky.moonDirection.value.y),
      flash: r(sky.volcanicStorm.value.x), steps: sky.volcanicStorm.value.z, air: r(sky.volcanicVent.value.w),
      exposure: r(s.game.renderer.toneMappingExposure),
    }
  }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  for (const world of worlds) {
    const page = await browser.newPage(VIEW[size])
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
    const room = `sky1373-${size}-${level}-${world.planet}-${world.sky}-${Date.now().toString(36)}`
    await page.goto(`${base}?planet=${world.planet}&seed=${seed}&weather.volcanicSkyRegime=${SKIES[world.sky]}&autoplay=1&vehicle=jet&daydream=0&room=${room}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning, null, { timeout: 240000 })
    await checkProfile(page, size === 'phone', 'volcanic-sky-shots')
    await page.evaluate(helpers)
    await page.evaluate(({ level, sets, hour }) => {
      const { params, game } = window.mira
      game.quality.setAuto(false)
      game.quality.manualChange = (_level, apply) => apply()
      game.quality.setLevel(level)
      params.set('sun.dayLength', 0)
      params.set('sun.spatialScale', 0)
      params.set('bots.keepCount', true); params.set('bots.count', 0)
      for (const [id, value] of sets) params.set(id, value)
      params.set('sun.timeOfDay', hour)
      window.hideUi()
    }, { level, sets, hour: PLACE_HOUR })
    await page.waitForFunction(level => window.mira.game.quality.governor.level === level && !document.querySelector('.quality-change-veil'), level, { timeout: 180000 })
    await ticks(page, 90)
    const placed = await page.evaluate(() => window.place())
    await ticks(page, 150)
    await page.evaluate(() => window.countBuilds())
    for (const { name, hour } of hours) {
      await page.evaluate(hour => window.mira.params.set('sun.timeOfDay', hour), hour)
      await ticks(page, 200)
      await frames(page, 40)
      const before = await page.evaluate(() => ({ ...window.gpuBuilt }))
      const takes = world.sky === 3 ? ['calm', 'stroke'] : ['']
      for (const take of takes) {
        // Between strokes, or as a stroke begins. The room's storm clock runs a stroke every 12 s.
        if (take === 'calm') await page.waitForFunction(() => window.skyMesh().volcanicStorm.value.x < 0.01, null, { timeout: 30000, polling: 'raf' }).catch(() => {})
        if (take === 'stroke') await page.waitForFunction(() => window.skyMesh().volcanicStorm.value.x > 0.7, null, { timeout: 30000, polling: 'raf' }).catch(() => {})
        const file = `${world.planet}-${SHORT[world.sky]}-${name}${take ? '-' + take : ''}-${size}-L${level}${tag ? '-' + tag : ''}.${ext}`
        await page.screenshot({ path: `${out}/${file}`, ...(ext === 'jpg' ? { type: 'jpeg', quality: 92 } : {}) })
        const info = await page.evaluate(() => window.readSky())
        const after = await page.evaluate(() => ({ ...window.gpuBuilt }))
        const row = { file, size, hour, ...info, ...placed, newModules: after.modules - before.modules, newPipelines: after.pipelines - before.pipelines, gpuErrors: after.gpuErrors, counted: after.counted, errors: errors.splice(0) }
        report.push(row)
        console.log(JSON.stringify(row))
      }
    }
    await page.close()
  }
} finally {
  await browser.close()
}
await writeFile(`${out}/report-${size}-L${level}${tag ? '-' + tag : ''}.json`, JSON.stringify(report, null, 1))
const bad = report.filter(r => r.errors.length || r.newModules || r.newPipelines || r.gpuErrors)
const wrong = report.filter(r => r.level !== level)
console.log(`volcanic-sky-shots: ${report.length} frames, ${bad.length} with errors or builds, ${wrong.length} at another level than asked`)
process.exit(0)
