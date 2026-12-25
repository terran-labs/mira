/**
 * A real drive: opens a link the way a visitor does and drives the car with real keys (#1065).
 *
 *   node tools/real-drive.mjs LINK OUT [round|meet|camp]
 *   node tools/real-drive.mjs 'http://127.0.0.1:5397/?planet=alpine&seed=7' /tmp/drive
 *   node tools/real-drive.mjs 'https://beta.mira.cc/?planet=ice&meet=polar-bear' /tmp/drive
 *
 * LINK is a served build, a development server or a published address. Nothing in the game is moved or
 * set: the tool only reads where things are and presses W, A, S, D and Shift, as a hand would. Routes:
 *   round  out 150 m over open ground, back beside its own tracks, stop. Any world.
 *   meet   up to the nearest animal, past it, back past it, once round it, stop.
 *   camp   round the Yetis' camp, through their shelter, 150 m away and back, stop.
 * Left out, the route follows the link: `meet=yeti` is camp, any other `meet=` is meet, the rest is round.
 *
 * The world is a tile that repeats, so every place is steered to at its copy nearest the car. By its numbers an
 * animal across the seam is 2 km off; on 24 December 2026 a drive that believed them left the bears beside it and
 * drove away. The seed and the width the world wraps at are in the result, since a link that names no seed does
 * not say which world was driven.
 *
 * From the moment the veil lifts it counts materials and pipelines built in view, frames over 50 ms, the car's
 * height and tilt, and for each animal how near the car came and when it walked aside. Page and console errors
 * count from the start of loading. Writes drive.json and eight pictures into OUT. Open the pictures: a clean line
 * says nothing about how it looked. The interface is hidden for them during the whole drive, so frame times leave
 * its cost out, and they count only on a quiet machine (docs/PERFORMANCE-STANDARDS.md).
 *
 * Ends in DRIVE CLEAN (exit 0) or DRIVE FAULTS and which (exit 1). A fault is an error, something built in view,
 * WebGL where the link did not ask for it, a picture missing, or a route not driven; up to three places given up
 * are only named. Long frames, height and tilt are reported for a person to judge. Exit 2 is the ten minute limit.
 * A review tool, not a blocking check. On the shared Macs run it as one job of the machine's queue.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'
import { nearestImage } from '../shared/wrap.ts'

const TAU = Math.PI * 2, PICTURES = 8, LONG = 50
/** How long each route takes, seconds: only the spacing of the pictures hangs on it. */
const LASTS = { round: 38, meet: 60, camp: 116 }

const [address, out, asked] = process.argv.slice(2)
if (!address || !out || (asked && !LASTS[asked])) {
  console.error('Usage: node tools/real-drive.mjs LINK OUT [round|meet|camp]')
  process.exit(1)
}
const link = new URL(address)
link.searchParams.set('autoplay', '1')
const meets = link.searchParams.get('meet')
const route = asked ?? (meets === 'yeti' ? 'camp' : meets ? 'meet' : 'round')
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = [], notes = []
let zero
/** Seconds since the veil lifted. */
const at = () => zero ? +((Date.now() - zero) / 1000).toFixed(1) : 0
const note = text => { notes.push({ at: at(), text }); console.log(`${String(at()).padStart(6)} s  ${text}`) }
const wrong = (from, text) => errors.push({ from, at: zero ? at() : 'while loading', text: String(text).slice(0, 300) })
page.on('pageerror', e => wrong('page', e))
page.on('console', m => { if (m.type() === 'error') wrong('console', m.text()) })
const errorLine = () => `ERRORS ${errors.length} ${JSON.stringify(errors.slice(0, 6))}`
setTimeout(() => { console.log(errorLine()); console.log('DRIVE FAULTS the ten minutes are up'); process.exit(2) }, 600_000).unref()

/** In the page, before play: notes every material graph and pipeline built once `drive.from` is set. */
function countBuilds() {
  const backend = window.mira.game.renderer.backend, builder = backend.createNodeBuilder, pipeline = backend.createRenderPipeline
  const drive = window.drive = { from: 0, built: [] }
  const path = o => { const names = []; for (let n = o; n; n = n.parent) if (n.name) names.push(n.name); return names.slice(0, 4).join(' < ') || o?.type }
  const record = (what, o, m) => { if (drive.from) drive.built.push({ at: +((performance.now() - drive.from) / 1000).toFixed(2), what: `${what} ${path(o)} / ${m?.name || m?.type}` }) }
  backend.createNodeBuilder = function (...a) {
    const node = builder.apply(this, a), build = node.build
    node.build = function (...b) { record('graph', this.object, this.material); return build.apply(this, b) }
    return node
  }
  backend.createRenderPipeline = function (ro, ...a) { record('pipeline', ro.object, ro.material); return pipeline.call(this, ro, ...a) }
}

/** In the page, as the veil lifts: hides the interface from the pictures and notes the car on every frame, the animals on every sixth. */
function watch() {
  const m = window.mira, t = m.terrain, fauna = t.fauna, animals = fauna?.residents?.all ?? [], drive = window.drive
  // Bears and Yetis stand on the top of the sea ice; anywhere else the surface is the land or the liquid on it.
  const ice = animals.find(one => one.ground)?.ground
  drive.ground = (x, z) => ice ? ice(x, z) : Math.max(t.heightAt(x, z), t.liquidHeightAt?.(x, z) ?? -Infinity)
  m.game.renderer.domElement.dataset.drive = '1'
  const css = document.createElement('style')
  css.textContent = 'body *{visibility:hidden!important}canvas[data-drive]{visibility:visible!important}'
  document.head.append(css)
  drive.car = () => {
    const p = m.player.body.translation(), q = m.player.body.rotation(), v = m.player.body.linvel(), V = m.game.camera.position.constructor
    const nose = new V(0, 0, -1).applyQuaternion(q), flat = Math.hypot(nose.x, nose.z) || 1
    return { x: p.x, y: p.y, z: p.z, fx: nose.x / flat, fz: nose.z / flat, speed: v.x * nose.x + v.y * nose.y + v.z * nose.z, up: new V(0, 1, 0).applyQuaternion(q).y }
  }
  drive.animal = i => ({ x: animals[i].pose.x, z: animals[i].pose.z })
  drive.frames = []; drive.levels = []; drive.tracks = animals.map(() => [])
  drive.from = performance.now()
  let last = drive.from
  const frame = () => {
    const now = performance.now(), c = drive.car(), at = +((now - drive.from) / 1000).toFixed(3), level = m.params.get('gfx.quality')?.value
    drive.frames.push({ at, ms: +(now - last).toFixed(1), x: c.x, z: c.z, over: +(c.y - drive.ground(c.x, c.z) - m.player.restHeight()).toFixed(3), speed: +c.speed.toFixed(2), up: +c.up.toFixed(3) })
    last = now
    if (drive.levels.at(-1)?.level !== level) drive.levels.push({ at, level })
    if (drive.frames.length % 6 === 1) animals.forEach((one, i) => drive.tracks[i].push({ at, x: one.pose.x, z: one.pose.z, carX: c.x, carZ: c.z, trip: one.trip ? one.trip.gaze ? 'visit' : 'aside' : '' }))
    requestAnimationFrame(frame)
  }
  requestAnimationFrame(frame)
  const g = fauna?.plans?.gathering
  return {
    planet: m.planets.currentPlanet().id, seed: m.params.get('world.seed').value, wrap: t.wrapSize ?? 0, backend: m.game.renderer.backend.device ? 'webgpu' : 'webgl', level: m.params.get('gfx.quality')?.value,
    vehicle: m.player.kind ?? m.player.constructor.name, car: drive.car(), animals: animals.map(one => one.kind),
    camp: g ? { x: g.hearth.x, z: g.hearth.z, ax: g.approach.x, az: g.approach.z } : undefined,
  }
}

let start
async function open() {
  await page.goto(link.href, { timeout: 120_000 })
  await page.waitForFunction(() => window.mira?.game?.renderer?.backend, null, { timeout: 120_000 })
  await page.evaluate(countBuilds)
  await page.waitForFunction(animals => window.mira.shell?.playing && !window.mira.shell.transitioning && document.documentElement.dataset.boot === 'done' && (!animals || window.mira.terrain.fauna?.residents),
    route !== 'round', { timeout: 240_000, polling: 'raf' }).catch(() => { throw Error(`the world never opened for play${route === 'round' ? '' : ', or it has no animals this tool can read'}`) })
  start = await page.evaluate(watch)
  zero = Date.now()
  note(`the veil lifted: ${start.backend}, graphics ${start.level}, ${start.vehicle}`)
}

// ---- The hand on the keys ----

/** A place at its copy nearest the car. */
const from = (car, place) => ({ x: nearestImage(place.x, car.x, start.wrap), z: nearestImage(place.z, car.z, start.wrap) })
const apart = (a, b) => { const n = from(a, b); return Math.hypot(n.x - a.x, n.z - a.z) }
const car = () => page.evaluate(() => window.drive.car())
const held = new Set()
async function keys(...want) {
  for (const k of [...held]) if (!want.includes(k)) { await page.keyboard.up(k); held.delete(k) }
  for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k) }
}
const pictures = [], taking = [], missed = []
/** The next picture, when its time has come. It is taken beside the driving, and holds the page a moment: its span is kept. */
function look() {
  const n = taking.length
  if (n >= PICTURES || at() < 4 + n * (LASTS[route] - 6) / (PICTURES - 1)) return
  const began = at(), name = `drive-${route}-${n + 1}.jpg`
  taking.push(page.screenshot({ path: join(out, name), type: 'jpeg', quality: 88 }).then(() => pictures.push({ name, from: began, to: at() })).catch(e => note(`picture ${n + 1} failed: ${String(e).slice(0, 80)}`)))
}
let taps = 0, lastAngle = 0
/** Steers to within `reach` metres of a place, or of a moving one given as a function, at about this speed. Gives up after `limit` seconds. */
async function go(place, speed, reach = 3, limit = 14) {
  const began = Date.now()
  for (let still = 0; ;) {
    const c = await car(), goal = from(c, typeof place === 'function' ? await place() : place), dx = goal.x - c.x, dz = goal.z - c.z, off = Math.hypot(dx, dz)
    look()
    if (off < reach) return
    if (Date.now() - began > limit * 1000) { missed.push({ at: at(), off: +off.toFixed(1) }); return note(`gave up a place ${off.toFixed(1)} m off`) }
    const angle = Math.atan2(dx * c.fz - dz * c.fx, dx * c.fx + dz * c.fz) // to the left is positive
    const ahead = angle + (angle - lastAngle) * 2 // where the nose will point by the time a key is felt
    lastAngle = angle
    still = Math.abs(c.speed) < .4 ? still + 1 : 0
    if (still > 45) {
      note(`stood still for 3 s at ${c.x.toFixed(0)}, ${c.z.toFixed(0)}: backing out`)
      await keys('KeyS', angle > 0 ? 'KeyD' : 'KeyA'); await page.waitForTimeout(1600); still = 0
      continue
    }
    const pace = Math.abs(angle) > .9 ? Math.min(speed, 5) : speed, want = []
    if (c.speed < pace) want.push('KeyW'); else if (c.speed > pace + 2.5) want.push('KeyS')
    if (Math.abs(ahead) > .22 || (Math.abs(ahead) > .05 && ++taps % 3 === 0)) want.push(ahead > 0 ? 'KeyA' : 'KeyD') // small angles are tapped, not held
    await keys(...want); await page.waitForTimeout(50)
  }
}
async function stop(seconds) {
  const began = Date.now(); await keys('ShiftLeft')
  while (Date.now() - began < seconds * 1000) { look(); await page.waitForTimeout(100); if (Date.now() - began > 2500) await keys() }
  note(`stopped for ${seconds} s, now at ${(await car()).speed.toFixed(2)} m/s`)
}
/** Once round a place on a circle, starting from `first` (radians, 0 is +z), in steps of a twelfth. */
async function circle(centre, first, turn, radius, speed) {
  const steps = Math.max(1, Math.ceil(Math.abs(turn) / (TAU / 12)))
  for (let i = 1; i <= steps; i++) {
    const a = first + turn * i / steps
    await go(async () => { const p = typeof centre === 'function' ? await centre() : centre; return { x: p.x + radius * Math.sin(a), z: p.z + radius * Math.cos(a) } }, speed, 3.5)
  }
}
/** The way from one place to another on the ground: a unit vector and its angle. */
const toward = (a, b) => { const n = from(a, b), x = n.x - a.x, z = n.z - a.z, d = Math.hypot(x, z) || 1; return { x: x / d, z: z / d, angle: Math.atan2(x, z) } }
/**
 * A dry, open way out from a place, from `near` metres on, wide enough to go out on and come back beside. The longest of 150,
 * 100 and 60 m that is no steeper than an easy hill, or else the gentlest there is. The page looks at one direction a frame.
 */
async function openWay(place, near) {
  if (!await page.evaluate(() => 'meetClear' in window.mira.terrain)) note('this build cannot tell where trees stand: a car against a trunk is not a fault of the game')
  const way = await page.evaluate(async ({ x: px, z: pz, near }) => {
    const { terrain: t, game, player } = window.mira, ground = window.drive.ground, EASY = .35, ways = []
    // A start in a base's yard stands inside the one circle the game keeps for the whole base, which would shut every way
    // out. In there the ways are held against the walls themselves: a ray from place to place at the height of the bonnet.
    const size = t.wrapSize ?? 0, short = v => size ? v - size * Math.round(v / size) : v
    const inside = (o, x, z) => Math.hypot(short(x - o.x), short(z - o.z)) < o.radius + 3
    const home = (t.staticObstacles?.() ?? []).filter(o => !o.airOnly && inside(o, px, pz))
    const wall = (ax, az, bx, bz) => {
      const from = { x: ax, y: ground(ax, az) + .9, z: az }, to = { x: bx, y: ground(bx, bz) + .9, z: bz }, far = Math.hypot(bx - ax, to.y - from.y, bz - az)
      if (!far) return false
      const dir = { x: (bx - ax) / far, y: (to.y - from.y) / far, z: (bz - az) / far }, NO_SENSORS = 8, HEIGHTFIELD = 7
      return game.world.castRay({ origin: from, dir }, far, true, NO_SENSORS, undefined, undefined, player.body, c => c.shapeType() !== HEIGHTFIELD) !== null
    }
    const shut = (x, z) => {
      if (!t.meetClear || t.meetClear(x, z, 3)) return false
      if (!home.some(o => inside(o, x, z))) return true
      let stem = t.faunaClear?.(x, z, 3) === false
      t.forEachSolidObstacleNear?.(x, z, 3, (ox, oz, r) => { if (Math.hypot(short(x - ox), short(z - oz)) < r + 3) stem = true })
      return stem
    }
    for (const far of [150, 100, 60]) {
      for (let k = 0; k < 72; k++) {
        await new Promise(requestAnimationFrame)
        const angle = k * Math.PI / 36, ux = Math.sin(angle), uz = Math.cos(angle)
        let steepest = 0, open = true
        for (let d = near; d <= far * 1.1 + 8 && open; d += 4) for (const side of [-3, 1, 5, 9, 12]) { // out along 0, back along 9 (awayAndBack)
          const at = (d, side) => [px + d * ux + side * uz, pz + d * uz - side * ux], [x, z] = at(d, side), liquid = t.liquidHeightAt?.(x, z) ?? -Infinity
          const wet = liquid > t.heightAt(x, z) + .05 && ground(x, z) < liquid + .05 // sea ice carries a car over the water
          if (wet || shut(x, z)) { open = false; break }
          if (side > 1 && d < (side === 5 ? 8 : 20)) continue // the way back leaves its lane 24 m out and comes straight in
          if (home.some(o => inside(o, x, z)) && (wall(...at(d - 4, side), x, z) || (side > -3 && wall(...at(d, side - 4), x, z)))) { open = false; break }
          steepest = Math.max(steepest, Math.abs(ground(x + 1.5 * ux, z + 1.5 * uz) - ground(x - 1.5 * ux, z - 1.5 * uz)) / 3)
        }
        if (open) ways.push({ x: ux, z: uz, angle, far, steepest: +steepest.toFixed(2) })
      }
      const gentlest = ways.sort((a, b) => a.steepest - b.steepest)[0]
      if (gentlest && (gentlest.steepest <= EASY || far === 60)) return gentlest
    }
  }, { ...place, near })
  if (!way) throw Error('no open way of 60 m from here')
  return way
}
async function awayAndBack(place, way) {
  const on = (d, side = 0) => ({ x: place.x + d * way.x + side * way.z, z: place.z + d * way.z - side * way.x })
  note(`drives ${way.far} m away (steepest ${way.steepest})`)
  for (const d of [.25, .5, .75, 1, 1.1]) await go(on(way.far * d), 13, 6)
  note(`turns ${apart(await car(), place).toFixed(0)} m off and comes back`)
  for (const d of [.95, .65, .4]) await go(on(way.far * d, 9), 13, 7)
  await go(on(24, 9), 8, 7)
}

// ---- The routes ----

const ROUTES = {
  async round() {
    const { x, z } = start.car, place = { x, z }, way = await openWay(place, 4)
    await awayAndBack(place, way)
    note('comes back to where it began'); await go(place, 6, 5); await stop(3)
  },

  async meet() {
    const animal = i => page.evaluate(i => window.drive.animal(i), i)
    const all = await Promise.all(start.animals.map(async (_, i) => ({ i, off: apart(start.car, await animal(i)) })))
    const nearest = all.sort((a, b) => a.off - b.off)[0]
    if (!nearest) throw Error('this world has no animals the tool can read')
    const one = () => animal(nearest.i)
    note(`the nearest is ${start.animals[nearest.i]} ${nearest.i}, ${nearest.off.toFixed(1)} m off`)
    await page.waitForTimeout(1500)
    note('comes up to it'); await go(one, 2.5, 5.6, 6); await stop(7)
    const b = await one(), u = toward(await car(), b)
    const past = (along, side) => ({ x: b.x + along * u.x + side * u.z, z: b.z + along * u.z - side * u.x })
    note('passes it'); await go(past(-1, 5.5), 5, 2.5); await go(past(8, 5.5), 7.5); await go(past(24, 4), 9)
    note('comes back past it'); await go(past(22, -8), 6); await go(past(8, -6), 7.5); await go(past(-8, -6), 7.5)
    note('circles it once'); await circle(one, toward(await one(), await car()).angle, TAU, 9, 7); await stop(4)
  },

  async camp() {
    const h = start.camp
    if (!h) throw Error('no camp in this world')
    const facing = Math.atan2(h.ax, h.az) // out through the shelter's opening
    const spot = (x, z) => ({ x: h.x + x * h.az + z * h.ax, z: h.z - x * h.ax + z * h.az }) // x to the side, z out through the opening
    const way = await openWay(h, 14) // looked for while it still stands, and used at the end
    note('drives off and passes the family at 5 to 8 m'); await go(spot(-7, 7.5), 5); await go(spot(-9.6, 1), 6.5); await go(spot(-9.6, -9), 7.5)
    note('circles the camp once'); await circle(h, facing + TAU * .625, -TAU, 12.5, 7)
    note('stops beside it'); await go(spot(12 * Math.sin(TAU * .425), 12 * Math.cos(TAU * .425)), 5); await stop(15)
    note('drives through the shelter'); await go(spot(13, -12), 6); await go(spot(11, -7.4), 5, 2.5); await go(spot(0, -7.4), 6, 1.6); await go(spot(-12, -7.4), 7)
    const now = toward(h, await car()).angle, turn = Math.atan2(Math.sin(way.angle - now), Math.cos(way.angle - now))
    if (Math.abs(turn) > .35) await circle(h, now, turn, 15, 8)
    await awayAndBack(h, way)
    const back = toward(h, await car()).angle
    await circle(h, back, Math.atan2(Math.sin(facing - back), Math.cos(facing - back)), 14, 6); await stop(3)
  },
}

let failed, seen = { frames: [], levels: [], tracks: [], built: [] }
try {
  await open()
  await ROUTES[route]()
  while (taking.length < PICTURES) { look(); await page.waitForTimeout(100) }
} catch (e) { failed = String(e).slice(0, 400); note(`FAILED ${failed}`) }
// Whatever happened, what was seen is told: a page that died takes its frames with it, but not its errors.
try {
  await keys(); await Promise.all(taking)
  if (start) seen = await page.evaluate(() => { const { frames, levels, tracks, built } = window.drive; return { frames, levels, tracks, built } })
} catch (e) { failed ??= String(e).slice(0, 400); note(`the page is gone: ${String(e).slice(0, 120)}`) }
await browser.close().catch(() => {})

// ---- What happened ----

const { frames, levels, tracks, built } = seen, after = frames.slice(1)
const least = (list, of) => list.reduce((a, b) => of(b) < of(a) ? b : a)
const long = after.filter(f => f.ms > LONG).map(f => ({ at: f.at, ms: f.ms, picture: pictures.some(p => f.at >= p.from - .5 && f.at <= p.to + .5) }))
const middle = after.map(f => f.ms).sort((a, b) => a - b)[after.length >> 1]
const driven = after.reduce((sum, f, i) => sum + apart(frames[i], f), 0)
const animals = tracks.filter(track => track.length).map((track, i) => {
  const near = least(track, s => apart({ x: s.carX, z: s.carZ }, s)), began = trip => track.filter((s, k) => s.trip === trip && track[k - 1]?.trip !== trip).map(s => s.at)
  return { who: `${start.animals[i]} ${i}`, nearest: +apart({ x: near.carX, z: near.carZ }, near).toFixed(1), nearestAt: near.at, aside: began('aside'), visits: began('visit'), walked: +track.slice(1).reduce((sum, s, k) => sum + apart(track[k], s), 0).toFixed(1) }
})
const faults = [failed, errors.length && `${errors.length} errors`, built.length && `${built.length} built in view`,
  start && start.backend !== 'webgpu' && !link.searchParams.has('webgl') && 'not WebGPU', missed.length > 3 && `${missed.length} places given up`,
  pictures.length < PICTURES && `${pictures.length} of ${PICTURES} pictures`].filter(Boolean)
writeFileSync(join(out, 'drive.json'), JSON.stringify({ link: link.href, route, start, driven, middle, long, levels, built, missed, errors, animals, pictures, notes, faults, frames, tracks }))
console.log(`DRIVE ${route} ${link.search}`)
if (start) console.log(`WORLD ${start.planet}, seed ${start.seed}, ${start.wrap ? `wraps every ${start.wrap} m` : 'does not wrap'}; began at ${start.car.x.toFixed(1)}, ${start.car.z.toFixed(1)}; ${start.backend}, graphics ${levels.map(l => `${l.level} from ${l.at} s`).join(', ')}`)
console.log(errorLine())
console.log(`BUILT in view ${built.length} ${JSON.stringify(built.slice(0, 10))}`)
if (after.length) {
  const low = least(frames, f => f.over), high = least(frames, f => -f.over), tilt = least(frames, f => f.up)
  console.log(`WAY ${driven.toFixed(0)} m in ${frames.at(-1).at} s; places given up ${missed.length} ${JSON.stringify(missed)}`)
  console.log(`HEIGHT over the ground less the rest height: ${low.over} m at ${low.at} s to ${high.over} m at ${high.at} s; most tilted ${(Math.acos(Math.min(1, tilt.up)) * 360 / TAU).toFixed(0)} degrees at ${tilt.at} s`)
  console.log(`FRAMES ${frames.length}, middle ${middle} ms, over ${LONG} ms: ${long.length} ${JSON.stringify(long.slice(0, 40))}`)
}
for (const a of animals) if (a.nearest < 25) console.log(`${a.who}: nearest ${a.nearest} m at ${a.nearestAt} s; walked aside at ${a.aside.join(', ') || 'never'}; came to look at ${a.visits.join(', ') || 'never'}; walked ${a.walked} m`)
console.log(faults.length ? `DRIVE FAULTS ${faults.join('; ')}` : `DRIVE CLEAN${missed.length ? `, ${missed.length} places given up` : ''}`)
process.exit(faults.length ? 1 : 0)
