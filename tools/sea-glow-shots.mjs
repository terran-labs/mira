/**
 * Frames of the glowing sea (#958) for review: a hovercraft already under way along an Archipelago
 * shore, at dusk and at night, in each look, at desktop and phone size.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/sea-glow-shots.mjs "$NEXUS_OUT"'  (its server is $NEXUS_URL)
 *   options:  [--sizes=desktop,phone] [--times=dusk,night] [--looks=0,1,2] [--gfx=4]
 *
 * Every look is the same moment. The clock is stepped by the game's own filming handle (?capture=1):
 * the craft runs its track once for each hour, and where it reaches the mark time stops. There the sea
 * is drawn dark and then in each look, so the waves, the wake and the spray are the very same ones, and
 * whatever differs is the glow. Three views of that moment:
 *
 *   play    the game's own camera behind the craft, which is what a player sees
 *   shore   low over the water ahead of the craft, looking back along its wake at the breaking shore
 *   hill    from 26 m up on the land side: the glowing shoreline as an invitation. On a phone from 12 m
 *           up and nearer, because its ripples, and so a wake's light, reach 32 m from the camera
 *
 * Measured, not judged: how much light each look adds to the picture over the dark sea, 0 to 255, over
 * the pixels it lights at all, and how many those are.
 *
 * Nothing starts on frame one (AGENTS.md, filming principle): the report has the craft's speed, vertical
 * speed and distance off its line over the last second, and the run fails when it was still settling.
 * It fails too when anything was built after the first dark run: the glow must build nothing in view.
 *
 * A phone frame is a phone page: a phone's user agent and touch, and the run fails unless the game says
 * it runs its mobile profile.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [out = '/tmp/mira-958', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = process.env.NEXUS_URL
if (!base) { console.log('sea-glow-shots: needs a development server in NEXUS_URL'); process.exit(2) }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const LOOKS = { 0: 'milk', 1: 'sparks', 2: 'fire' }
const looks = flag('looks', '0,1,2').split(',').map(Number), times = flag('times', 'dusk,night').split(',')
/** Metres along the track at which time stops, and the craft's speed at its start, m/s. */
const MARK = 46, LAUNCH = 9
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('sea-glow-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

/** In the page: finds the shore and the hours, and leaves window.__sea to be called for each take. */
async function prepare({ MARK, LAUNCH, phone }) {
  const s = window.mira, g = s.game, t = s.terrain, V = g.camera.position.constructor
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const built = async () => { for (let i = 0; i < 1500 && ((g.performance.pipelinesFresh ?? 0) > 0 || (t.preparing?.size ?? 0) > 0 || t.ready === false); i++) await pause(15) }
  const step = async (n, ms = 1000 / 60, grab = false) => { for (let i = 0; i < n; i++) { if (!g.stepFrame(ms, { grab: grab && i === n - 1 })) throw new Error('a frame was not drawn'); if (i % 6 === 0 && !grab) await built() } }
  const sky = g.scene.children.find((o) => 'sunDirection' in o)
  if (!sky) throw new Error('no sky with a sun direction in the scene')

  // A stretch of shore to run along: 1.2 to 2.2 m of water, the same depth band for 90 m along the
  // contour, dry land within 30 m on one side and deeper water on the other. The water is flat while
  // searching, so the depth read is the bed's and the same place is found on every page.
  const height = s.params.get('water.waveHeight').value
  s.params.set('water.waveHeight', 0)
  const size = t.wrapSize ?? t.size
  const depth = (x, z) => (t.liquidKindAt?.(x, z) === 'lava' ? NaN : t.liquidHeightAt(x, z) - t.heightAt(x, z))
  let k = null
  for (let gx = -size / 2; gx < size / 2 && !k; gx += 8) for (let gz = -size / 2; gz < size / 2 && !k; gz += 8) {
    const d = depth(gx, gz)
    if (!(d > 1.2 && d < 2.2)) continue
    const ddx = depth(gx + 4, gz) - depth(gx - 4, gz), ddz = depth(gx, gz + 4) - depth(gx, gz - 4), slope = Math.hypot(ddx, ddz)
    if (!(slope > 0.05)) continue
    // sea: unit vector toward deeper water. along: the contour.
    const sea = { x: ddx / slope, z: ddz / slope }, along = { x: -sea.z, z: sea.x }
    let clear = true, land = false
    for (let m = -10; m <= 90 && clear; m += 5) { const dd = depth(gx + along.x * m, gz + along.z * m); if (!(dd > 0.8 && dd < 5)) clear = false }
    for (let m = 6; m <= 30; m += 3) if (depth(gx + along.x * 45 - sea.x * m, gz + along.z * 45 - sea.z * m) < 0) land = true
    if (clear && land && depth(gx + along.x * 60 + sea.x * 10, gz + along.z * 60 + sea.z * 10) > 1.5) k = { x: gx, z: gz, depth: +d.toFixed(2), along, sea }
  }
  s.params.set('water.waveHeight', height)
  if (!k) throw new Error('no stretch of shore found to run along')

  await g.beginCapture({ seed: 'mira-958' })
  // Dusk is the sun just under the horizon on its way down, the sky still lit. Night is its lowest.
  const night = { hour: 0, sun: Infinity }, dusk = { hour: 0, sun: 0, miss: Infinity }
  s.params.set('sun.dayLength', 0)
  for (let h = 12; h < 36; h += 0.25) {
    s.params.set('sun.timeOfDay', h % 24)
    await step(4)
    const y = +sky.sunDirection.value.y.toFixed(3), miss = Math.abs(y + 0.045)
    if (y < night.sun) Object.assign(night, { hour: h % 24, sun: y })
    if (h < 24 && miss < dusk.miss) Object.assign(dusk, { hour: h % 24, sun: y, miss })
  }

  const png = async (f) => {
    const canvas = new OffscreenCanvas(f.width, f.height)
    for (let i = 3; i < f.pixels.length; i += 4) f.pixels[i] = 255
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.pixels), f.width, f.height), 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
    return btoa(text)
  }
  /** What a look adds to the dark picture of the same moment. */
  const added = (dark, lit) => {
    const gains = []
    let most = 0
    for (let o = 0; o < lit.pixels.length; o += 4) {
      const of = (p) => p[o] * 0.2126 + p[o + 1] * 0.7152 + p[o + 2] * 0.0722
      const d = of(lit.pixels) - of(dark.pixels)
      if (d > 2) gains.push(d)
      if (of(lit.pixels) > most) most = of(lit.pixels)
    }
    gains.sort((a, b) => a - b)
    const at = (q) => +(gains[Math.floor(gains.length * q)] ?? 0).toFixed(1)
    return { litShare: +(gains.length / (lit.width * lit.height)).toFixed(4), median: at(0.5), p95: at(0.95), most: +(gains.at(-1) ?? 0).toFixed(1), brightestInPicture: +most.toFixed(0) }
  }

  const place = (a, off, y) => new V(k.x + k.along.x * a + k.sea.x * off, y, k.z + k.along.z * a + k.sea.z * off)
  window.__sea = {
    track: k, hours: { night, dusk },
    /** Run the track to the mark at an hour, stop time, and draw that moment dark and in each look, from each view. */
    async take(hour, looks) {
      s.params.set('sun.timeOfDay', hour)
      s.params.set('weather.seaGlowFrequency', 0)
      const level = t.liquidHeightAt(k.x, k.z), input = g.input.external
      s.camera.clearCinematicPose()
      // Forward is -z at heading 0.
      s.player.teleport({ x: k.x, y: level + 0.8, z: k.z }, Math.atan2(-k.along.x, -k.along.z))
      s.player.body.setLinvel({ x: k.along.x * LAUNCH, y: 0, z: k.along.z * LAUNCH }, true)
      const trace = []
      input.brakes = false
      for (let i = 0; i < 1500; i++) {
        const p = s.player.body.translation(), v = s.player.body.linvel(), dx = p.x - k.x, dz = p.z - k.z
        const along = dx * k.along.x + dz * k.along.z, off = dx * k.sea.x + dz * k.sea.z
        trace.push({ along: +along.toFixed(2), off: +off.toFixed(2), speed: +Math.hypot(v.x, v.z).toFixed(2), vy: +v.y.toFixed(3) })
        if (along >= MARK) break
        // Toward a point 14 m on down the line, as a driver holds one. Steering is as in tools/drive-capture.mjs.
        const q = s.player.body.rotation(), fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
        const wx = k.along.x * 14 - k.sea.x * off, wz = k.along.z * 14 - k.sea.z * off
        const error = Math.atan2(fx * wz - fz * wx, fx * wx + fz * wz)
        input.x = Math.max(-1, Math.min(1, error / 0.35)); input.y = 1
        await step(1)
      }
      input.x = 0; input.y = 0
      const last = trace.slice(-60)
      const run = { reached: trace.at(-1).along, speedFrom: last[0].speed, speedTo: last.at(-1).speed, slowest: Math.min(...last.map((x) => x.speed)), mostVertical: Math.max(...last.map((x) => Math.abs(x.vy))), offLine: Math.max(...last.map((x) => Math.abs(x.off))) }
      const views = {
        play: null,
        shore: [place(MARK + 15, 6, level + 2.6), place(MARK - 4, -3, level + 0.3), 55],
        hill: phone ? [place(MARK - 15, -12, level + 12), place(MARK - 3, 1, level), 55] : [place(MARK - 34, -30, level + 26), place(MARK + 6, 2, level), 55],
      }
      const files = [], rows = {}
      for (const [view, pose] of Object.entries(views)) {
        if (pose) {
          s.camera.setCinematicPose(...pose)
          // A cut, not a glide: time stands still here, and the film camera eases by the clock.
          const c = s.camera.cinematic
          g.camera.position.copy(c.position); c.look.copy(c.target); g.camera.fov = c.fov; g.camera.updateProjectionMatrix()
        }
        let dark = null
        for (const look of [null, ...looks]) {
          s.params.set('weather.seaGlowFrequency', look === null ? 0 : 1)
          if (look !== null) s.params.set('water.seaGlowLook', look)
          // Frames a millionth of a second long: whatever gathers over frames settles, and nothing moves.
          await step(10, 0.001)
          await built()
          await step(1, 0.001, true)
          const f = await g.captureFrame('rgba')
          if (look === null) dark = f
          else rows[`${view}-${look}`] = added(dark, f)
          files.push({ view, look, data: await png(f) })
        }
      }
      s.params.set('weather.seaGlowFrequency', 0)
      const e = g.camera.position
      return { run, sun: +sky.sunDirection.value.y.toFixed(3), exposure: +g.renderer.toneMappingExposure.toFixed(3), lastCamera: [e.x, e.y, e.z].map((n) => +n.toFixed(1)), added: rows, files }
    },
  }
  // Everything the takes use is drawn once before the count starts.
  await window.__sea.take(night.hour, [])
  const b = g.renderer.backend, builder = b.createNodeBuilder, pipeline = b.createRenderPipeline
  const id = (o, m) => `${o?.name || o?.type}/${m?.name || m?.type}`
  window.__built = []
  b.createNodeBuilder = function (...args) { const node = builder.apply(this, args), build = node.build; node.build = function (...a) { window.__built.push('graph ' + id(this.object, this.material)); return build.apply(this, a) }; return node }
  b.createRenderPipeline = function (ro, ...args) { window.__built.push('pipeline ' + id(ro.object, ro.material)); return pipeline.call(this, ro, ...args) }
  return { track: k, hours: { night, dusk } }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let clean = true
try {
  for (const size of flag('sizes', 'desktop,phone').split(',')) {
    const phone = size === 'phone', gfx = flag('gfx', phone ? '2' : '4')
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const row = { size, gfx, takes: {}, errors: [] }
    page.on('pageerror', (e) => row.errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) row.errors.push(`console: ${m.text()}`.slice(0, 300)) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    try {
      await page.goto(`${base}?capture=1&autoplay=1&vehicle=hovercraft&world=archipelago.4&gfx=${gfx}&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 240000 })
      row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      if (phone !== (row.profile === 'mobile')) throw new Error(`the game runs its ${row.profile} profile on a ${size} page`)
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [id, v] of [['bots.count', 0], ['daydream.seconds', 0], ['sun.dayLength', 0], ['sun.spatialScale', 0], ['weather.storminess', 0]]) s.params.set(id, v)
      })
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false, null, { timeout: 120000 })
      await page.evaluate((ratio) => window.mira.game.renderer.setPixelRatio(ratio), phone ? 2 : 1)
      Object.assign(row, await page.evaluate(prepare, { MARK, LAUNCH, phone }))
      if (!(row.hours.night.sun < -0.2)) row.errors.push(`no night found: ${JSON.stringify(row.hours)}`)
      for (const time of times) {
        const { files, ...take } = await page.evaluate(({ hour, looks }) => window.__sea.take(hour, looks), { hour: row.hours[time].hour, looks })
        row.takes[time] = take
        for (const f of files) await writeFile(`${out}/${size}-${time}-${f.view}-${f.look === null ? 'dark' : LOOKS[f.look]}.png`, Buffer.from(f.data, 'base64'))
        const r = take.run
        if (r.reached < MARK) row.errors.push(`${time}: the craft got ${r.reached} m down its track of ${MARK}`)
        if (r.slowest < 2 || Math.abs(r.speedTo - r.speedFrom) > 0.2 * r.speedTo + 0.5 || r.mostVertical > 1.5) row.errors.push(`${time}: the craft was not under way over the last second: ${JSON.stringify(r)}`)
        if (r.offLine > 6) row.errors.push(`${time}: the craft was ${r.offLine} m off its line`)
      }
      row.built = await page.evaluate(() => window.__built)
      if (row.built.length) row.errors.push(`built in play ${row.built.length}: ${row.built.slice(0, 6).join(', ')}`)
    } catch (e) { row.errors.push(`capture: ${e.message}`.slice(0, 500)) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
for (const r of report) {
  console.log(`${r.size} gfx ${r.gfx} profile ${r.profile} hours ${JSON.stringify(r.hours)} built in play ${r.built?.length ?? 'not counted'} errors ${r.errors.length}`)
  for (const [time, t] of Object.entries(r.takes)) {
    console.log(`  ${time}: sun ${t.sun} exposure ${t.exposure} run ${JSON.stringify(t.run)}`)
    for (const [name, a] of Object.entries(t.added)) console.log(`    ${name} adds ${JSON.stringify(a)}`)
  }
  for (const e of r.errors.slice(0, 8)) { clean = false; console.log(`  ${e}`) }
  if (Object.keys(r.takes).length !== times.length) clean = false
}
console.log(clean ? 'SEA GLOW SHOTS: clean' : 'SEA GLOW SHOTS: errors, see above')
process.exit(clean ? 0 : 1)
