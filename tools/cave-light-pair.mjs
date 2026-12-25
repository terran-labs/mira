/**
 * Does a cave dim things that make their own light (#1138)? A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/cave-light-pair.mjs "$NEXUS_OUT"'  (its server is $NEXUS_URL)
 *   options:  [--sizes=desktop,phone] [--hour=23.7] [--gfx=4]
 *
 * One buggy with its headlamps on and one Plasma Tag shot, filmed the same way in two places of one
 * world at one pinned hour: outside a cave's mouth, and about 30 metres inside it. Then both places
 * again with the basic materials taken off the scene's lights in the page (material.lights = false):
 * where a frame and its second differ, the cave's darkness was on something that makes its own light.
 * A basic material with a map of the sky (the cockpit canopies) is left as it is, since it would lose
 * its sky with its lights and flare. Nothing in the game is changed by this file.
 *
 * The clock is stepped by the game's own filming handle (?capture=1), and the shot is caught by how far
 * it has flown, so both frames of a pair have it in one place. Its light is measured, not judged: each
 * place is drawn with and without the shot, and the difference round the bolt is its own light on screen.
 *
 * The game keeps a film camera above the ground, and a dry tunnel's ground is the hill over it. So the
 * camera is told there is no ground, in this page only, and a take whose camera is not where it was put
 * stops the run.
 *
 * The cave is a dry, straight through tunnel, cavern 0 of archipelago 8526. Metres in are walked from
 * the nearest opening, read from the game's own darkness grid and written in the report.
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
const HOUR = Number(flag('hour', 23.7)), CAVERN = 0
/** Metres along the cave's axis from its portal: where the buggy stands. Outside is negative. */
const PLACES = { mouth: -16, deep: 23 }
/** Metres ahead of the buggy at which the shot is caught: its first frame past each. */
const CATCH = [3, 6.5, 10]
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('cave-light-pair: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

/** In the page: everything the takes below call. */
async function prepare({ cavern, hour }) {
  const s = window.mira, g = s.game, V = g.camera.position.constructor
  const shape = await import('/src/world/terrain/caves/cavernShape.ts'), sky = await import('/src/world/terrain/caves/skyAccess.ts')
  const data = s.terrain.data, c = data.caverns[cavern], grid = sky.buildAccessGrid(data, c)
  // A dry tunnel keeps its hill whole over it (realHoles.ts), so the ground's height there is the
  // hill's top: inside, the floor is the cave's own.
  const at = (along, side, up) => {
    const w = { x: 0, z: 0 }
    shape.toWorld(c, along, shape.centreline(c, along) + side, w)
    return new V(w.x, (along > 0 ? shape.floorAt(c, along) : s.terrain.heightAt(w.x, w.z)) + up, w.z)
  }
  const metresIn = (p) => +sky.gridDistanceAt(grid, p.x, p.y, p.z).toFixed(1)
  const light = (p) => +sky.skyAccess(sky.gridDistanceAt(grid, p.x, p.y, p.z), sky.caveFalloff.value, sky.caveFloor.value).toFixed(3)
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const built = async () => { for (let i = 0; i < 1500 && ((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false); i++) await pause(15) }
  const step = async (n, grab = false) => { for (let i = 0; i < n; i++) { if (!g.stepFrame(1000 / 60, { grab: grab && i === n - 1 })) throw new Error('a frame was not drawn'); if (i % 6 === 0 && !grab) await built() } }
  s.params.set('sun.timeOfDay', hour)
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
    for (let y = Math.max(0, cy - half); y < Math.min(h, cy + half); y++) for (let x = Math.max(0, cx - half); x < Math.min(w, cx + half); x++) {
      const o = (y * w + x) * 4, l = luma(frame.pixels, o)
      mean += l; n++; if (l > most) most = l
      if (without) gain += l - luma(without.pixels, o)
    }
    return n ? { mean: +(mean / n).toFixed(2), brightest: +most.toFixed(0), ...(without ? { shotAdds: +(gain / n).toFixed(2) } : {}), centre: [cx, cy] } : { offScreen: [cx, cy] }
  }

  /** The buggy at rest at a place, the camera at its right shoulder, and one shot warmed up and gone. */
  const stand = async (along) => {
    const e = g.input.external
    e.z = 0; e.x = 0; e.brakes = true
    const p = at(along, 0, 1), dir = [c.dirX, c.dirZ]
    s.player.teleport(p, Math.atan2(-dir[0], -dir[1]))
    const eye = at(along - 7, 2.1, 1.9), look = at(along + 9, 0, 0.9)
    s.camera.setCinematicPose(eye, look, 60)
    await step(300)
    window.miraNet.fire(undefined, at(along + 45, 0, 1.2))
    await step(240)
    const v = s.player.body.linvel(), b = s.player.body.translation(), q = g.camera.position
    if (q.distanceTo(eye) > 0.2) throw new Error(`the camera is ${q.distanceTo(eye).toFixed(2)} m off its place`)
    if (along > 0 && metresIn(q) < along - 10) throw new Error(`the camera is ${metresIn(q)} m into the cave, not beside a buggy ${metresIn(b)} m in`)
    return { buggy: [b.x, b.y, b.z].map((n) => +n.toFixed(2)), speed: +Math.hypot(v.x, v.y, v.z).toFixed(3), buggyMetresIn: metresIn(b), cameraMetresIn: metresIn(q),
      buggyOff: +Math.hypot(b.x - p.x, b.y - p.y, b.z - p.z).toFixed(2), cameraOff: +Math.hypot(q.x - eye.x, q.y - eye.y, q.z - eye.z).toFixed(3), exposure: +g.renderer.toneMappingExposure.toFixed(3) }
  }
  window.__pair = {
    async take(along, marks) {
      const row = await stand(along), shots = []
      await step(1, true)
      const still = await g.captureFrame('rgba')
      const road = at(along + 11, 1.2, 0.1)
      row.beam = { ...measure(still, road, 0.06), metresIn: metresIn(road) }
      const files = [{ name: 'lamps', data: await png(still) }]
      window.miraNet.fire(undefined, at(along + 45, 0, 1.2))
      const from = s.player.body.translation(), left = [...marks]
      for (let i = 1; left.length; i++) {
        await step(1, true)
        const shot = window.miraNet.lasers.shots.filter((p) => p.shooter === window.miraNet.id).at(-1)
        const flown = shot ? Math.hypot(shot.pos.x - from.x, shot.pos.z - from.z) : 0
        if (i > 20) throw new Error(`the shot was not seen past ${left} m: ${shot ? `it is ${flown.toFixed(1)} m out` : 'there is none'}`)
        if (flown < left[0]) continue
        const f = await g.captureFrame('rgba'), mark = left.shift()
        shots.push({ mark, flown: +flown.toFixed(2), metresIn: metresIn(shot.pos), skyLeft: light(shot.pos), ...measure(f, shot.pos, 0.08, still) })
        files.push({ name: `shot${shots.length}`, data: await png(f) })
      }
      await step(120)
      return { row: { ...row, shots }, files }
    },
    /** Take the basic materials off the scene's lights, in this page only. Returns their names, and those left on. */
    unlight() {
      const off = new Set(), kept = new Set()
      g.scene.traverse((o) => {
        for (const m of [o.material].flat()) {
          if (!m || !(m.isMeshBasicMaterial || m.isMeshBasicNodeMaterial) || m.lights === false) continue
          if (m.envMap || m.envNode) { kept.add(m.name || m.type); continue }
          m.lights = false; m.needsUpdate = true; off.add(m.name || m.type)
        }
      })
      return { off: [...off].sort(), kept: [...kept].sort() }
    },
  }
  return { kind: c.kind, falloff: sky.caveFalloff.value, floor: sky.caveFloor.value }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
let failed = false
try {
  for (const size of flag('sizes', 'desktop,phone').split(',')) {
    const phone = size === 'phone', gfx = flag('gfx', phone ? '2' : '4')
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const row = { size, gfx, hour: HOUR, takes: {}, errors: [] }
    page.on('pageerror', (e) => row.errors.push(`pageerror: ${e.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) row.errors.push(`console: ${m.text()}`.slice(0, 300)) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    try {
      await page.goto(`${base}?capture=1&autoplay=1&vehicle=buggy&world=archipelago.8526&gfx=${gfx}&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.miraNet && window.mira.game.tick > 30, null, { timeout: 240000 })
      row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      if (phone !== (row.profile === 'mobile')) throw new Error(`the game runs its ${row.profile} profile on a ${size} page`)
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [id, v] of [['bots.count', 0], ['daydream.seconds', 0], ['sun.dayLength', 0], ['sun.spatialScale', 0], ['weather.storminess', 0]]) s.params.set(id, v)
      })
      // The arrival holds the buggy and refuses the trigger until it is over.
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false, null, { timeout: 120000 })
      await page.evaluate((ratio) => window.mira.game.renderer.setPixelRatio(ratio), phone ? 2 : 1)
      row.cave = await page.evaluate(prepare, { cavern: CAVERN, hour: HOUR })
      await page.evaluate(() => window.mira.game.beginCapture({ seed: 'mira-1138' }))
      for (const state of ['shipped', 'unlit']) {
        if (state === 'unlit') row.unlit = await page.evaluate(() => window.__pair.unlight())
        for (const place of ['mouth', 'deep']) {
          const { row: found, files } = await page.evaluate(({ along, marks }) => window.__pair.take(along, marks), { along: PLACES[place], marks: CATCH })
          row.takes[`${place}-${state}`] = found
          for (const f of files) await writeFile(`${out}/${size}-${place}-${state}-${f.name}.png`, Buffer.from(f.data, 'base64'))
          if (found.speed > 0.05) row.errors.push(`${place} ${state}: the buggy was moving at ${found.speed} m/s`)
          if (found.buggyOff > 3) row.errors.push(`${place} ${state}: the buggy is ${found.buggyOff} m from where it was put`)
          if (place === 'deep' ? found.shots[1].metresIn < 25 : found.shots.some((x) => x.metresIn > 0)) row.errors.push(`${place} ${state}: the shot is ${found.shots.map((x) => x.metresIn)} m in, not where this pair needs it`)
        }
      }
      for (const place of ['mouth', 'deep']) {
        const a = row.takes[`${place}-shipped`].shots, b = row.takes[`${place}-unlit`].shots
        a.forEach((x, i) => { if (Math.abs(x.flown - b[i].flown) > 0.5) row.errors.push(`${place}: shot ${i + 1} is ${x.flown} m out in one frame and ${b[i].flown} m in its pair`) })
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
  console.log(`${r.size} gfx ${r.gfx} profile ${r.profile} hour ${r.hour} cave ${JSON.stringify(r.cave)} errors ${r.errors.length}`)
  for (const [name, t] of Object.entries(r.takes)) {
    console.log(`  ${name}: exposure ${t.exposure} buggy ${t.buggyMetresIn} m in, camera ${t.cameraMetresIn} m in, beam on the ground ${JSON.stringify(t.beam)}`)
    for (const x of t.shots) console.log(`    shot ${JSON.stringify(x)}`)
  }
  if (r.unlit) console.log(`  taken off the lights: ${r.unlit.off.length} materials; left on: ${r.unlit.kept.join(', ') || 'none'}`)
  for (const e of r.errors.slice(0, 8)) { failed = true; console.log(`  ${e}`) }
}
console.log(failed || report.some((r) => Object.keys(r.takes).length !== 4) ? 'CAVE LIGHT PAIR: errors, see above' : 'CAVE LIGHT PAIR: clean')
process.exit(failed ? 1 : 0)
