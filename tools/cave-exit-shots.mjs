/**
 * Can a car leave the cave it drove into (#1178)? A real drive in the game, in a browser, and the
 * stills that show the hill outside one mouth. A capture for review, not a check.
 *
 *   on Nexus: add capture <commit> <name> -- 'node tools/cave-exit-shots.mjs "$NEXUS_OUT" --world=ares.4 --at=817,-352'
 *   options:  [--sizes=desktop,phone] [--vehicle=buggy]
 *
 * It films one build. A before and after is two runs, one on each commit, whose files share names:
 *
 *   inside-out   the buggy parked halfway along the level cut facing the daylight, from low behind it:
 *                the cut, and what stands at its end, a hill or a wall
 *   side         the lane out of the mouth from high and to one side of the cut's end
 *   hill-in      from the hill 22 m beyond the cut, looking back down the lane into the mouth
 *   drive-in, drive-out   the end of a real drive: the buggy driven from 12 m beyond the cut in past the
 *                portal, turned round where it stands, and driven out at a careful 6 m/s to 26 m past
 *                the mouth. The game's own physics carries it; the clock is stepped by the game's
 *                filming handle (?capture=1), so both runs see the same frames.
 *
 * The mouth is the one whose opening lies nearest `--at` (x,z): an entry mouth, or a through-tunnel's
 * exit. A phone frame is a phone page at Medium (gfx=2): a phone's user agent and touch, and the run
 * fails unless the game says it runs its mobile profile. A computer frame is High (gfx=3).
 */
import { chromium } from 'playwright-core'
import { mkdir, writeFile } from 'node:fs/promises'

const [out = '/tmp/mira-1178', ...flags] = process.argv.slice(2)
const flag = (name, fallback) => flags.find((f) => f.startsWith(`--${name}=`))?.slice(name.length + 3) ?? fallback
const base = process.env.NEXUS_URL
if (!base) { console.log('cave-exit-shots: needs a development server in NEXUS_URL'); process.exit(2) }
const PHONE_AGENT = 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36'
const world = flag('world', 'ares.4'), atXZ = flag('at', '817,-352').split(',').map(Number), vehicle = flag('vehicle', 'buggy')
await mkdir(out, { recursive: true })
setTimeout(() => { console.log('cave-exit-shots: deadline reached, giving up'); process.exit(2) }, 25 * 60 * 1000).unref()

/** In the page: everything the takes below call. `at` is the mouth's (x, z). */
async function prepare(atXZ) {
  const s = window.mira, g = s.game, V = g.camera.position.constructor
  const shape = await import('/src/world/terrain/caves/cavernShape.ts')
  const data = s.terrain.data
  // The mouth nearest the point asked for: each cave's entry, and a through-tunnel's exit too.
  let best = null
  for (const c of data.caverns ?? []) {
    for (const exit of c.through ? [false, true] : [false]) {
      const m = shape.toWorld(c, exit ? c.length : 0, 0, { x: 0, z: 0 })
      const d = Math.hypot(m.x - atXZ[0], m.z - atXZ[1])
      if (!best || d < best.d) best = { c, exit, d }
    }
  }
  const { c, exit } = best
  const floorY = exit ? c.exitY ?? c.y : c.y
  const end = (exit ? c.exitApron ?? c.apron : c.apron) + c.tunnelHalf
  const portal = exit ? c.length - (c.exitPortal ?? c.length) : c.portal
  /** Local s of a point `u` metres out of the mouth (negative is inside). */
  const sOf = (u) => exit ? c.length + u : -u
  /** A point `u` metres out of the mouth, `side` across, `up` over the ground or, inside the portal, the cave's floor. */
  const at = (u, side, up) => {
    const sl = sOf(u), w = shape.toWorld(c, sl, shape.centreline(c, sl) + side, { x: 0, z: 0 })
    return new V(w.x, (u < 0 ? shape.floorAt(c, sl) : s.terrain.heightAt(w.x, w.z)) + up, w.z)
  }
  /** Heading that points a vehicle's nose (its -Z) outward, or inward. */
  const heading = (outward) => { const k = (outward !== exit) ? 1 : -1; return Math.atan2(k * c.dirX, k * c.dirZ) }
  const pause = (ms) => new Promise((ok) => setTimeout(ok, ms))
  const built = async () => { for (let i = 0; i < 1500 && ((g.performance.pipelinesFresh ?? 0) > 0 || (s.terrain.preparing?.size ?? 0) > 0 || s.terrain.ready === false); i++) await pause(15) }
  const step = async (n, grab = false) => { for (let i = 0; i < n; i++) { if (!g.stepFrame(1000 / 60, { grab: grab && i === n - 1 })) throw new Error('a frame was not drawn'); if (i % 6 === 0 && !grab) await built() } }
  // The film camera is kept above the ground, and a dry tunnel's ground is the hill over it.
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
  const still = async () => { await step(1, true); return png(await g.captureFrame('rgba')) }
  const e = g.input.external
  const park = async (u, outward) => {
    e.y = 0; e.x = 0; e.brakes = true
    s.player.teleport(at(u, 0, 1.2), heading(outward))
    await step(120)
  }
  const pose = async (eye, look) => {
    s.camera.setCinematicPose(eye, look, 60)
    await step(200)
    const q = g.camera.position
    if (q.distanceTo(eye) > 0.3) throw new Error(`the camera is ${q.distanceTo(eye).toFixed(2)} m off its place`)
  }
  /** Where the vehicle is, in metres out of the mouth, and how it is. */
  const where = () => {
    const b = s.player.body, p = b.translation(), v = b.linvel(), l = shape.toLocal(c, p.x, p.z, { s: 0, t: 0 })
    return { u: exit ? l.s - c.length : -l.s, t: l.t - shape.centreline(c, l.s), y: p.y, speed: Math.hypot(v.x, v.z), finite: [p.x, p.y, p.z, v.x, v.y, v.z].every(Number.isFinite) }
  }
  /** Drives toward `goal` (metres out of the mouth; less is further in), under 6 m/s, steering for the centre line. */
  const driveTo = async (goal, seconds) => {
    const outward = goal > where().u, trace = []
    let bestU = where().u, finite = true
    s.camera.clearCinematicPose?.()
    e.brakes = false
    for (let i = 0; i < seconds * 60; i++) {
      const w = where(), b = s.player.body, p = b.translation(), q = b.rotation()
      finite &&= w.finite
      bestU = outward ? Math.max(bestU, w.u) : Math.min(bestU, w.u)
      if (outward ? w.u >= goal : w.u <= goal) break
      const aim = at(w.u + (outward ? 8 : -8), 0, 0)
      const fx = -2 * (q.x * q.z + q.w * q.y), fz = -(1 - 2 * (q.x * q.x + q.y * q.y))
      let turn = Math.atan2(aim.x - p.x, aim.z - p.z) - Math.atan2(fx, fz)
      while (turn > Math.PI) turn -= 2 * Math.PI
      while (turn < -Math.PI) turn += 2 * Math.PI
      e.x = Math.max(-1, Math.min(1, -turn * 1.6))
      // The drive axis every vehicle reads (the Omega reads no other), under FULL_STROKE (0.75,
      // src/core/Input.ts): a full stroke latches the throttle on, and the
      // first version of this drive reached 17 m/s on its way out, a run-up and not walking pace.
      e.y = w.speed < 6 ? 0.7 : 0
      if (i % 30 === 0) trace.push([+w.u.toFixed(1), +w.t.toFixed(1), +w.speed.toFixed(1)])
      await step(1)
    }
    e.y = 0; e.x = 0; e.brakes = true
    await step(30)
    return { goal, reached: +bestU.toFixed(1), made: outward ? bestU >= goal : bestU <= goal, finite, trace }
  }
  window.__exit = {
    async inside() {
      // The buggy halfway along the level cut, facing out; the camera low behind it, so the cut and
      // whatever stands at its end, a wall or a bank, fill the frame below the horizon.
      await park(end * 0.45, true)
      await pose(at(end * 0.45 - 9, 0.8, 2.3), at(end + 10, 0, 0.6))
      return { files: [{ name: 'inside-out', data: await still() }] }
    },
    async side() {
      await park(end * 0.45, true)
      // High and to one side of the cut's end, looking down along the lane out of the mouth.
      const eye = at(end + 2, 16, 0), look = at(end - 2, 0, 0)
      eye.y = Math.max(eye.y + 4, floorY + 11)
      look.y = floorY + 0.5
      await pose(eye, look)
      return { files: [{ name: 'side', data: await still() }] }
    },
    async hill() {
      await park(end * 0.45, true)
      // From the hill 22 m beyond the cut, looking back down the lane into the mouth.
      const eye = at(end + 22, 3, 3.2), look = at(-portal * 0.3, 0, 1.2)
      await pose(eye, look)
      return { files: [{ name: 'hill-in', data: await still() }] }
    },
    async drive() {
      // From the hill 12 m beyond the cut's end, facing in, as a player arrives.
      await park(end + 12, false)
      const into = await driveTo(-(portal + 8), 30)
      const fIn = await still()
      // Turned round where it stands, then out at the same pace.
      const p = s.player.body.translation()
      s.player.teleport(new V(p.x, p.y + 0.4, p.z), heading(true))
      await step(90)
      const outOf = await driveTo(26, 40)
      const fOut = await still()
      return { row: { into, outOf }, files: [{ name: 'drive-in', data: fIn }, { name: 'drive-out', data: fOut }] }
    },
  }
  return { kind: c.kind ?? 'cavern', exit, mouth: [best.d.toFixed(1)], floor: +floorY.toFixed(2), end: +end.toFixed(1), portal: +portal.toFixed(1),
    profile: Array.from({ length: 16 }, (_, i) => +(s.terrain.heightAt(at(i * 2, 0, 0).x, at(i * 2, 0, 0).z) - floorY).toFixed(2)) }
}

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const report = []
try {
  for (const size of flag('sizes', 'desktop,phone').split(',')) {
    const phone = size === 'phone', gfx = phone ? 2 : 3
    const page = await browser.newPage(phone
      ? { viewport: { width: 390, height: 844 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: PHONE_AGENT }
      : { viewport: { width: 1280, height: 720 }, deviceScaleFactor: 1 })
    const row = { size, world, gfx, takes: {}, errors: [] }
    page.on('pageerror', (err) => row.errors.push(`pageerror: ${err.message}`))
    page.on('console', (m) => { if (m.type() === 'error' && !/status of 405/.test(m.text())) row.errors.push(`console: ${m.text()}`.slice(0, 300)) })
    await page.routeWebSocket(/\/ws/, (socket) => socket.close())
    try {
      await page.goto(`${base}?capture=1&autoplay=1&vehicle=${vehicle}&world=${world}&gfx=${gfx}&daydream=0`)
      await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.tick > 30, null, { timeout: 240000 })
      row.profile = await page.evaluate(async () => (await import('/src/core/quality.ts')).resolvedQualityProfile())
      row.backend = await page.evaluate(() => window.mira.game.renderer.backend.isWebGPUBackend ? 'WebGPU' : 'WebGL 2')
      if (phone !== (row.profile === 'mobile')) throw new Error(`the game runs its ${row.profile} profile on a ${size} page`)
      await page.evaluate(() => {
        const s = window.mira
        s.game.quality.setAuto(false)
        for (const [id, v] of [['bots.count', 0], ['daydream.seconds', 0], ['sun.dayLength', 0], ['sun.spatialScale', 0], ['sun.timeOfDay', 15.5], ['weather.storminess', 0]]) s.params.set(id, v)
        const canvas = document.querySelector('canvas')
        for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
      })
      await page.waitForFunction(() => window.mira.player.object.userData.materializing !== true && window.mira.terrain.ready !== false, null, { timeout: 120000 })
      await page.evaluate((ratio) => window.mira.game.renderer.setPixelRatio(ratio), phone ? 2 : 1)
      row.cave = await page.evaluate(prepare, atXZ)
      await page.evaluate(() => window.mira.game.beginCapture({ seed: 'mira-1178' }))
      for (const take of ['inside', 'side', 'hill', 'drive']) {
        const { row: found = {}, files } = await page.evaluate((k) => window.__exit[k](), take)
        row.takes[take] = found
        for (const f of files) await writeFile(`${out}/${size}-${f.name}.png`, Buffer.from(f.data, 'base64'))
      }
    } catch (err) { row.errors.push(`capture: ${err.message}`.slice(0, 500)) }
    report.push(row)
    await page.close()
  }
} finally {
  await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
  await browser.close()
}
for (const r of report) {
  console.log(`${r.size} ${r.world} gfx ${r.gfx} profile ${r.profile} ${r.backend} cave ${JSON.stringify(r.cave)} errors ${r.errors.length}`)
  const d = r.takes.drive
  if (d?.into) console.log(`  drive in: ${d.into.made ? 'made it' : 'stopped'} at ${d.into.reached} m (goal ${d.into.goal}); out: ${d.outOf.made ? 'made it' : 'stopped'} at ${d.outOf.reached} m (goal ${d.outOf.goal}); finite ${d.into.finite && d.outOf.finite}`)
  if (d?.outOf) console.log(`  out trace (m out, m off line, m/s every half second): ${JSON.stringify(d.outOf.trace)}`)
  for (const e of r.errors.slice(0, 8)) console.log(`  ${e}`)
}
// The exit drive's result is the evidence, not a failure of the capture: a run that made its frames is clean.
const failed = report.some((r) => r.errors.length || !r.takes.drive?.into)
console.log(failed ? 'CAVE EXIT SHOTS: errors, see above' : `CAVE EXIT SHOTS: clean; out of the cave: ${report.map((r) => `${r.size} ${r.takes.drive.outOf.made ? 'yes' : 'NO'}`).join(', ')}`)
process.exit(failed ? 1 : 0)
