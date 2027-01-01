/**
 * Does a cave, or the night, dim things that make their own light (#1138)? A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/cave-light-pair.mjs "$NEXUS_OUT"'  (its server is $NEXUS_URL)
 *   options:  [--sizes=desktop,phone] [--worlds=tunnel,volcano,headlights] [--gfx=4] (levels may be a list: --gfx=1,2)
 *
 * It films one build. A before and after is two runs, one on each commit, whose files share their names:
 *
 *   mouth, deep  a buggy with its headlamps on and one Plasma Tag shot, outside a cave's mouth and about
 *                30 metres inside it, near midnight
 *   front        the same buggy inside, seen from in front of its lamps: the beams in the air and the glare
 *   splash       a splash at noon a little way into a flooded sea cave. It is not a light: it should darken, once
 *   magma        a volcano chamber's magma pool, about 75 metres in, near midnight
 *   lake-night, lake-noon   the lava lake in the open. By day it must not change
 *
 * `--worlds=headlights` films both sides of a pair in one run (#1227): the buggy parked with its lamps
 * on, 10 m before the mouth, in it, just inside and deep in, first as built and then with the game told
 * its lamps shine in no cave, as before that fix.
 *
 * The clock is stepped by the game's own filming handle (?capture=1), and the shot is caught by how far
 * it has flown, so both frames of a pair have it in one place. Its light is measured, not judged: each
 * place is drawn with and without the shot, and the difference round the bolt is its own light on screen.
 *
 * The game keeps a film camera above the ground, and a dry tunnel's ground is the hill over it. So the
 * camera is told there is no ground, in this page only, and a take whose camera is not where it was put
 * stops the run.
 *
 * The tunnel is a dry, straight through tunnel, cavern 0 of archipelago 8526; the sea cave is on the same
 * world, and the volcano is volcanic 3. Metres in are walked from the nearest opening, read from the
 * game's own darkness grid and written in the report.
 *
 * A phone frame is a phone page: a phone's user agent and touch, and the run fails unless the game
 * says it runs its mobile profile.
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [out = '/tmp/mira-1138', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = process.env.NEXUS_URL
if (!base) { console.log('cave-light-pair: needs a development server in NEXUS_URL'); process.exit(2) }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const NIGHT = 23.7, NOON = 12
/** The views of each world, in the order they are filmed. */
const WORLDS = {
  tunnel: { world: 'archipelago.8526', views: ['mouth', 'deep', 'front', 'splash'] },
  volcano: { world: 'volcanic.3', views: ['magma', 'lake-night', 'lake-noon'] },
  headlights: { world: 'archipelago.8526', views: ['road-10', 'road1', 'road9', 'road23'] },
}
/** Metres along the cave's axis from its portal: where the buggy stands. Outside is negative. */
const PLACES = { mouth: -16, deep: 23 }
/** Metres ahead of the buggy at which the shot is caught: its first frame past each. */
const CATCH = [3, 6.5, 10]
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('cave-light-pair: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

/** In the page: everything the takes below call. */
async function prepare() {
  const s = window.mira, g = s.game, V = g.camera.position.constructor
  const shape = await import('/src/world/terrain/caves/cavernShape.ts'), sky = await import('/src/world/terrain/caves/skyAccess.ts')
  const { splash } = await import('/src/world/water/splash.ts')
  const data = s.terrain.data, c = data.caverns.find((k) => k.magmaPool) ?? data.caverns[0], grids = sky.buildAccessGrids(data)
  // A dry tunnel keeps its hill whole over it (realHoles.ts), so the ground's height there is the
  // hill's top: inside, the floor is the cave's own.
  const at = (along, side, up) => {
    const w = { x: 0, z: 0 }
    shape.toWorld(c, along, shape.centreline(c, along) + side, w)
    return new V(w.x, (along > 0 ? shape.floorAt(c, along) : s.terrain.heightAt(w.x, w.z)) + up, w.z)
  }
  const metresIn = (p) => +Math.max(...grids.map((grid) => sky.gridDistanceAt(grid, p.x, p.y, p.z))).toFixed(1)
  const light = (p) => +sky.skyAccessAt(grids, p.x, p.y, p.z, sky.caveFalloff.value, sky.caveFloor.value).toFixed(3)
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const built = async () => { for (let i = 0; i < 1500 && ((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false); i++) await pause(15) }
  const step = async (n, grab = false) => { for (let i = 0; i < n; i++) { if (!g.stepFrame(1000 / 60, { grab: grab && i === n - 1 })) throw new Error('a frame was not drawn'); if (i % 6 === 0 && !grab) await built() } }
  s.camera.terrain = { heightAt: () => -1e4, liquidHeightAt: () => null }

  const png = async (f) => {
    const canvas = new OffscreenCanvas(f.width, f.height)
    for (let i = 3; i < f.pixels.length; i += 4) f.pixels[i] = 255
    canvas.getContext('2d').putImageData(new ImageData(new Uint8ClampedArray(f.pixels), f.width, f.height), 0, 0)
    const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 32768) text += String.fromCharCode(...bytes.subarray(i, i + 32768))
    return btoa(text)
  }
  const luma = (px, o) => px[o] * 0.2126 + px[o + 1] * 0.7152 + px[o + 2] * 0.0722
  /** Brightness on screen, 0 to 255, in a box round a place in the world: the mean, the brightest, and what `without` lacks. */
  const measure = (frame, spot, share, without) => {
    const p = spot.clone().project(g.camera), w = frame.width, h = frame.height, half = Math.round(h * share)
    const cx = Math.round((p.x + 1) / 2 * w), cy = Math.round((1 - p.y) / 2 * h)
    let mean = 0, most = 0, gain = 0, n = 0
    const all = []
    for (let y = Math.max(0, cy - half); y < Math.min(h, cy + half); y++) for (let x = Math.max(0, cx - half); x < Math.min(w, cx + half); x++) {
      const o = (y * w + x) * 4, l = luma(frame.pixels, o)
      mean += l; n++; all.push(l); if (l > most) most = l
      if (without) gain += l - luma(without.pixels, o)
    }
    if (!n) return { offScreen: [cx, cy] }
    all.sort((x, y) => x - y)
    return { mean: +(mean / n).toFixed(2), darkTenth: +all[Math.floor(n / 10)].toFixed(1), brightest: +most.toFixed(0), ...(without ? { adds: +(gain / n).toFixed(2) } : {}), centre: [cx, cy] }
  }

  /** The camera held at a place, and the world settled round it. */
  const aim = async (eye, look, frames) => {
    s.camera.setCinematicPose(eye, look, 60)
    await step(frames)
    const q = g.camera.position
    if (q.distanceTo(eye) > 0.2) throw new Error(`the camera is ${q.distanceTo(eye).toFixed(2)} m off its place`)
    return { cameraMetresIn: metresIn(q), cameraOff: +q.distanceTo(eye).toFixed(3), exposure: +g.renderer.toneMappingExposure.toFixed(3) }
  }
  const still = async () => { await step(1, true); return g.captureFrame('rgba') }
  const hour = (h, lamps = 1) => { s.params.set('sun.timeOfDay', h); s.params.set('light.headlightBrightness', lamps ? brightness : 0) }
  const brightness = s.params.get('light.headlightBrightness').value

  /** The buggy at rest at a place, the camera at its right shoulder, and one shot warmed up and gone. */
  const stand = async (along, shot = true) => {
    const e = g.input.external
    e.z = 0; e.x = 0; e.brakes = true
    const p = at(along, 0, 1), dir = [c.dirX, c.dirZ]
    s.player.teleport(p, Math.atan2(-dir[0], -dir[1]))
    const eye = at(along - 7, 2.1, 1.9), look = at(along + 9, 0, 0.9)
    s.camera.setCinematicPose(eye, look, 60)
    await step(300)
    if (shot) window.miraNet.fire(undefined, at(along + 45, 0, 1.2))
    await step(240)
    const v = s.player.body.linvel(), b = s.player.body.translation(), q = g.camera.position
    if (q.distanceTo(eye) > 0.2) throw new Error(`the camera is ${q.distanceTo(eye).toFixed(2)} m off its place`)
    if (along > 0 && metresIn(q) < along - 10) throw new Error(`the camera is ${metresIn(q)} m into the cave, not beside a buggy ${metresIn(b)} m in`)
    return { buggy: [b.x, b.y, b.z].map((n) => +n.toFixed(2)), speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), buggyMetresIn: metresIn(b), cameraMetresIn: metresIn(q),
      buggyOff: +Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z).toFixed(2), cameraOff: +Math.hypot(q.x - eye.x, q.y - eye.y, q.z - eye.z).toFixed(3), exposure: +g.renderer.toneMappingExposure.toFixed(3) }
  }
  window.__pair = {
    async shots({ along, marks, night }) {
      hour(night)
      const row = await stand(along), shots = []
      const before = await still()
      const road = at(along + 11, 1.2, 0.1)
      row.beam = { ...measure(before, road, 0.06), metresIn: metresIn(road) }
      const files = [{ name: 'lamps', data: await png(before) }]
      window.miraNet.fire(undefined, at(along + 45, 0, 1.2))
      const from = s.player.body.translation(), left = [...marks]
      for (let i = 1; left.length; i++) {
        await step(1, true)
        const shot = window.miraNet.lasers.shots.filter((p) => p.shooter === window.miraNet.id).at(-1)
        const flown = shot ? Math.hypot(shot.pos.x - from.x, shot.pos.z - from.z) : 0
        if (i > 20) throw new Error(`the shot was not seen past ${left} m: ${shot ? `it is ${flown.toFixed(1)} m out` : 'there is none'}`)
        if (flown < left[0]) continue
        const f = await g.captureFrame('rgba'), mark = left.shift()
        shots.push({ mark, flown: +flown.toFixed(2), metresIn: metresIn(shot.pos), skyLeft: light(shot.pos), ...measure(f, shot.pos, 0.08, before) })
        files.push({ name: `shot${shots.length}`, data: await png(f) })
      }
      await step(120)
      return { row: { ...row, shots }, files }
    },
    /** The lamps' light on the ground ahead of a parked buggy, as built and with its lamps told they shine in no cave. */
    async road({ along, night }) {
      hour(night)
      const row = await stand(along, false), files = []
      for (const name of ['after', 'before']) {
        if (name === 'before') s.terrain.lampCave = () => null
        await step(2)
        const f = await still()
        row[name] = Object.fromEntries([5, 8, 11, 16].map((m) => [`${m} m ahead`, measure(f, at(along + m, 0, 0.1), 0.03).mean]))
        row[name].pools = g.scene.getObjectByName("Other vehicles' headlight pools")?.visible ?? null
        files.push({ name, data: await png(f) })
      }
      delete s.terrain.lampCave
      return { row, files }
    },
    /** The buggy already stands inside. From ahead of it, looking back into its lamps and a little to one side. */
    async front({ along, night }) {
      hour(night)
      const nose = at(along + 1.6, 0, 0.8), row = await aim(at(along + 10, 1.7, 1.5), nose, 90)
      const f = await still()
      return { row: { ...row, lamps: { ...measure(f, nose, 0.12), metresIn: metresIn(nose) } }, files: [{ name: 'lamps', data: await png(f) }] }
    },
    /** A splash at noon, 14 m into the sea cave. The buggy waits outside, so only the sky lights it. */
    async splash({ noon }) {
      hour(noon, 0)
      const inward = (m, up) => new V(431.5 + 0.99143 * m, up, 750.93 - 0.13063 * m)
      s.player.teleport(at(-16, 0, 1), 0)
      const spot = inward(14, 0.02), row = await aim(inward(5, 1.7), inward(14, 0.9), 300)
      const before = await still()
      splash(g, spot, 'water', 14)
      const files = [], marks = []
      for (const n of [10, 14]) {
        await step(n)
        const f = await still(), up = spot.clone().setY(0.9)
        marks.push({ metresIn: metresIn(up), skyLeft: light(up), ...measure(f, up, 0.14, before) })
        files.push({ name: `spray${marks.length}`, data: await png(f) })
      }
      return { row: { ...row, shots: marks }, files }
    },
    /** The magma pool of a volcano chamber, from the tunnel side of it, with no lamp near. */
    async magma({ night }) {
      hour(night, 0)
      const m = c.magmaPool, pool = new V(m.x, m.surface, m.z), mid = shape.chamberCentreS(c)
      const row = await aim(at(mid - 10, 1.2, 2.4), pool, 400), f = await still()
      return { row: { ...row, lava: { metresIn: metresIn(pool.clone().setY(m.surface + 0.5)), skyLeft: light(pool.clone().setY(m.surface + 0.5)), ...measure(f, pool, 0.1) } }, files: [{ name: 'pool', data: await png(f) }] }
    },
    /** The lava lake in the open, from over its shore. */
    async lake({ at: time }) {
      hour(time, 0)
      const l = data.lava.lake, eye = new V(l.x + l.radius * 0.95, l.surface + 9, l.z + l.radius * 0.3), spot = new V(l.x + l.radius * 0.3, l.surface, l.z)
      const row = await aim(eye, spot, 400), f = await still()
      return { row: { ...row, lava: { metresIn: metresIn(eye), skyLeft: light(eye), ...measure(f, spot, 0.16) } }, files: [{ name: 'lava', data: await png(f) }] }
    },
  }
  return { kind: c.kind, magma: !!c.magmaPool, falloff: sky.caveFalloff.value, floor: sky.caveFloor.value }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  for (const size of flag('sizes', 'desktop,phone').split(',')) for (const name of flag('worlds', 'tunnel,volcano').split(',')) for (const gfx of flag('gfx', size === 'phone' ? '2' : '4').split(',')) {
    const phone = size === 'phone', { world, views } = WORLDS[name]
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const row = { size, world, gfx, takes: {}, errors: [], wanted: views.length }
    page.on('pageerror', (e) => row.errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) row.errors.push(`console: ${m.text()}`.slice(0, 300)) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    try {
      await page.goto(`${base}?capture=1&autoplay=1&vehicle=buggy&world=${world}&gfx=${gfx}&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet && window.mira.game.tick > 30, null, { timeout: 240000 })
      row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      row.backend = await page.evaluate(() => window.mira.game.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2')
      if (phone !== (row.profile === 'mobile')) throw new Error(`the game runs its ${row.profile} profile on a ${size} page`)
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [id, v] of [['bots.count', 0], ['daydream.seconds', 0], ['sun.dayLength', 0], ['sun.spatialScale', 0], ['weather.storminess', 0]]) s.params.set(id, v)
      })
      // The arrival holds the buggy and refuses the trigger until it is over.
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false, null, { timeout: 120000 })
      await page.evaluate((ratio) => window.mira.game.renderer.setPixelRatio(ratio), phone ? 2 : 1)
      row.cave = await page.evaluate(prepare)
      await page.evaluate(() => window.mira.game.beginCapture({ seed: 'mira-1138' }))
      for (const view of views) {
        const [kind, args] = view in PLACES ? ['shots', { along: PLACES[view], marks: CATCH, night: NIGHT }]
          : view.startsWith('road') ? ['road', { along: +view.slice(4), night: NIGHT }]
          : view.startsWith('lake') ? ['lake', { at: view.endsWith('noon') ? NOON : NIGHT }] : [view, { along: PLACES.deep, night: NIGHT, noon: NOON }]
        const { row: found, files } = await page.evaluate(([k, a]) => window.__pair[k](a), [kind, args])
        row.takes[view] = found
        for (const f of files) await writeFile(`${out}/${size}-${name === 'headlights' ? `gfx${gfx}-` : ''}${view}-${f.name}.png`, Buffer.from(f.data, 'base64'))
        if (found.speed > 0.05) row.errors.push(`${view}: the buggy was moving at ${found.speed} m/s`)
        if (found.buggyOff > 3) row.errors.push(`${view}: the buggy is ${found.buggyOff} m from where it was put`)
        if (view === 'deep' && found.shots[1].metresIn < 25) row.errors.push(`${view}: the shot is ${found.shots[1].metresIn} m in, not where this pair needs it`)
        if (/mouth|lake/.test(view) && (found.shots ?? [found.lava]).some((x) => x.metresIn > 0)) row.errors.push(`${view}: not in the open`)
        if (/magma|splash/.test(view) && (found.shots ?? [found.lava]).some((x) => !(x.skyLeft < 0.7))) row.errors.push(`${view}: not in a cave`)
      }
    } catch (e) { row.errors.push(`capture: ${e.message}`.slice(0, 500)) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
for (const r of report) {
  console.log(`${r.size} ${r.world} gfx ${r.gfx} profile ${r.profile} ${r.backend} cave ${JSON.stringify(r.cave)} errors ${r.errors.length}`)
  for (const [name, { shots = [], ...rest }] of Object.entries(r.takes)) {
    console.log(`  ${name}: ${JSON.stringify(rest)}`)
    for (const x of shots) console.log(`    ${JSON.stringify(x)}`)
  }
  for (const e of r.errors.slice(0, 8)) console.log(`  ${e}`)
}
failed = report.some((r) => r.errors.length || Object.keys(r.takes).length !== r.wanted)
console.log(failed ? 'CAVE LIGHT PAIR: errors, see above' : 'CAVE LIGHT PAIR: clean')
process.exit(failed ? 1 : 0)
