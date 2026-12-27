/**
 * A real drive past the animals of one planet: opens a link the way a visitor does and drives the car with real keys (#1065).
 *
 *   node tools/real-drive.mjs LINK OUT [X,Z]
 *   node tools/real-drive.mjs 'https://beta.mira.cc/?planet=ice&meet=polar-bear' /tmp/drive
 *
 * LINK is a served build or a published address. Nothing in the game is moved or set: the tool reads where things are and
 * presses W, A, S, D and Shift, as a hand would. It drives up to the nearest animals it can see, a kind at a time, parks in
 * the way of each, waits, drives once round it, and last straight at it at an ordinary speed, as a careless hand would:
 * its shield or its own steps have to keep it out of the car. A link with `meet=` decides who comes first. For animals no link can name,
 * X,Z is where the drive begins: the car comes back there as after a reload, as if a visitor had parked it.
 *
 * It reports what a player would call a fault, and nothing else:
 *   an animal's body inside the car by more than a brush, an animal or the car that jumps over half a metre in one frame,
 *   the car moved while it is parked, an error of the page, and a drive that met nobody.
 * Writes drive.json and four pictures of each animal into OUT, the last as the car meets it, one more as the first of its
 * bones enters the car, and one as it is first in deeper than a brush.
 * Open the pictures: a clean line says nothing about how it looked. Ends in DRIVE CLEAN (exit 0) or DRIVE FAULTS (exit 1).
 * A review tool, not a blocking check. On a shared machine run it as one job of its queue.
 */
import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from 'playwright-core'

/** How many kinds one drive visits, how far off the next may be, metres, and when no new one is begun, seconds. */
const KINDS = 5, REACH = 140, ENOUGH = 240
/** The run-up to an animal, metres, and how fast it is driven at, metres a second. */
const RUN = 26, ORDINARY = 12
/** A jump, metres in one frame, and how far a parked car may settle on its springs. */
const JUMP = .5, SETTLES = .15
/** How far a leg or a nose may reach into the car, metres, and still pass for a brush: the limit of #1065 for every animal. */
const BRUSH = .25

const [address, out, place] = process.argv.slice(2), begin = place?.split(',').map(Number)
if (!address || !out || (begin && !(begin.length === 2 && begin.every(Number.isFinite)))) { console.error('Usage: node tools/real-drive.mjs LINK OUT [X,Z]'); process.exit(1) }
const link = new URL(address)
link.searchParams.set('autoplay', '1')
mkdirSync(out, { recursive: true })

const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
const page = await browser.newPage({ viewport: { width: 1440, height: 900 } })
const errors = [], notes = [], pictures = []
let zero = 0
const at = () => zero ? +((Date.now() - zero) / 1000).toFixed(1) : 0
const note = text => { notes.push({ at: at(), text }); console.log(`${String(at()).padStart(6)} s  ${text}`) }
page.on('pageerror', e => errors.push({ at: at(), text: String(e).slice(0, 300) }))
page.on('console', m => { if (m.type() === 'error') errors.push({ at: at(), text: m.text().slice(0, 300) }) })
setTimeout(() => { console.log('DRIVE FAULTS the eight minutes are up'); process.exit(2) }, 480_000).unref()

/** In the page, as play begins. On every frame it looks at whoever is near the car, by the bones they are drawn over. */
function watch([JUMP, BRUSH]) {
  const m = window.mira, t = m.terrain, scene = m.game.scene, V = m.game.camera.position.constructor
  const size = t.wrapSize ?? 0, short = v => size ? v - size * Math.round(v / size) : v
  const drive = window.drive = { faults: [], bodies: new Map(), nearest: {}, frames: 0, slowest: 0, parked: null, news: [], aim: null }
  /** How deep the water or lava is here. `heightAt` counts sea ice as ground, as a car does. */
  const depth = (x, z) => (t.liquidHeightAt?.(x, z) ?? -Infinity) - t.heightAt(x, z)
  const begun = performance.now(), told = new Map()
  /**
   * One fault of a kind and an animal is told once, with how many frames it lasted and the worst of them. A body in the car
   * also brings `where`: each time it went in stands in `times`, with the frame on which its deepest joint was deepest.
   */
  const fault = (what, who, much, where, how) => {
    const key = what + who, now = +((performance.now() - begun) / 1000).toFixed(2)
    let one = told.get(key)
    if (!one) { told.set(key, one = { what, who, at: now, until: now, frames: 0, worst: much }); drive.faults.push(one) }
    if (where) {
      let time = one.times?.at(-1)
      if (!time || now - time.until > .25) (one.times ??= []).push(time = { at: now, until: now, frames: 0, bones: 0, enters: where.speed, frame: where.frame, deep: -1 })
      time.until = now; time.frames++; time.bones = Math.max(time.bones, much)
      if (where.deep > time.deep) Object.assign(time, { deep: where.deep, joint: where.joint, aside: where.aside, up: where.up, ahead: where.ahead, speed: where.speed, second: now })
    }
    if (how && (one.frames === 0 || much > one.worst)) one.how = how
    one.frames++; one.until = now; one.worst = Math.max(one.worst, much)
  }
  const css = document.createElement('style')
  css.textContent = 'body *{visibility:hidden!important}canvas[data-drive]{visibility:visible!important}'
  document.head.append(css)
  m.game.renderer.domElement.dataset.drive = '1'

  drive.car = () => {
    const p = m.player.body.translation(), q = m.player.body.rotation(), v = m.player.body.linvel(), nose = new V(0, 0, -1).applyQuaternion(q), flat = Math.hypot(nose.x, nose.z) || 1
    return { x: p.x, y: p.y, z: p.z, fx: nose.x / flat, fz: nose.z / flat, speed: v.x * nose.x + v.y * nose.y + v.z * nose.z }
  }
  const shown = node => { for (let up = node; up; up = up.parent) if (!up.visible) return false; return true }
  const vehicles = () => new Set([m.player.object, ...(m.bots?.vehicles ?? []).map(v => v.object)])
  /** Whatever is drawn over bones and is no vehicle: every animal, whichever family it comes from. */
  const gather = () => {
    const cars = vehicles()
    scene.traverse(node => {
      if (!node.isSkinnedMesh || node.name === 'Wildlife warm-up') return
      for (let up = node; up; up = up.parent) if (cars.has(up)) return
      for (const bone of new Set(node.skeleton.bones)) {
        let root = bone
        while (root.parent && root.parent !== node.parent && root.parent !== scene) root = root.parent
        if (!root.parent || cars.has(root)) continue
        let body = drive.bodies.get(root)
        if (!body) drive.bodies.set(root, body = { who: root.name || node.name || 'somebody', bones: new Set(), at: null, step: null })
        body.bones.add(bone)
      }
    })
  }
  /** Whom the car could drive up to: on the ground, dry, and drawn. */
  drive.company = () => {
    const c = drive.car(), list = []
    for (const [root, body] of drive.bodies) {
      if (body.bones.size < 3 || !shown(root)) continue
      const e = root.matrixWorld.elements, x = c.x + short(e[12] - c.x), z = c.z + short(e[14] - c.z)
      list.push({ who: body.who, x, z, off: Math.hypot(x - c.x, z - c.z), ashore: e[13] - t.heightAt(x, z) < 1.6 && depth(x, z) < .3 })
    }
    return list.sort((a, b) => a.off - b.off)
  }
  drive.where = who => drive.company().find(one => one.who === who)
  /**
   * The way to turn for a goal: the smallest turn off the straight line after which the next metres are dry, gentle and free
   * of anything solid, animals too unless one of them is the goal. A hand on the wheel looks no further either.
   */
  const open = (x, z, ax, az, far, free) => {
    for (let d = 3; d <= far; d += 2) {
      const px = x + ax * d, pz = z + az * d
      if (depth(px, pz) > .3 || Math.abs(t.heightAt(px, pz) - t.heightAt(px - 2 * ax, pz - 2 * az)) > 1) return false
      if (t.meetClear?.(px, pz, 1.7) === false) return false
      if (free.some(one => Math.hypot(one.x - px, one.z - pz) < 3.2)) return false
    }
    return true
  }
  drive.turn = (goal, last) => {
    const c = drive.car(), dx = short(goal.x - c.x), dz = short(goal.z - c.z), off = Math.hypot(dx, dz), straight = Math.atan2(dx, dz)
    const free = drive.company().filter(one => one.off < 18 && one.who !== goal.who)
    let best = straight
    for (let k = 0; k < 13; k++) {
      // The side it went round last is tried first, or it would waver in front of a wall.
      const a = straight + (k % 2 ? 1 : -1) * (last < 0 ? -1 : 1) * Math.ceil(k / 2) * Math.PI / 12
      if (open(c.x, c.z, Math.sin(a), Math.cos(a), Math.min(off, 13), free)) { best = a; break }
    }
    const ax = Math.sin(best), az = Math.cos(best)
    const news = drive.news.splice(0)
    const { aim } = drive, past = !!aim && aim.near < 6 && off > aim.near + 4
    return { ...c, off, news, past, aside: Math.sin(best - straight), angle: Math.atan2(ax * c.fz - az * c.fx, ax * c.fx + az * c.fz) }
  }

  /**
   * How much further a body went in this frame than its own speed explains, metres. `frames` are the lengths of this frame
   * and the two before it, seconds. The game skips a browser frame now and then to keep its pace: nothing moves in that one,
   * and the next carries the time of both. So a body may go as far as it would in all three at the fastest of its last three
   * moves, and half as much again, which is the most a clock that catches up adds. One seen for the first time has no speed.
   */
  const leap = (body, went, frames) => {
    const time = frames.reduce((a, b) => a + b, 0), speed = body.step && Math.max(...body.step)
    body.still = (body.still ?? 0) + frames[0]
    if (went > 1e-4) { body.step = [went / Math.max(1e-3, Math.min(body.still, time)), ...(body.step ?? []).slice(0, 2)]; body.still = 0 }
    return { jump: speed === null ? 0 : went - speed * 1.5 * time, how: `went ${went.toFixed(2)} m, at ${(speed ?? 0).toFixed(1)} m/s before, frames of ${frames.map(one => (1000 * one).toFixed(0)).join(', ')} ms, the last first` }
  }

  const p = new V(), nearTo = new V()
  /** The shortest way out of the car to one of its sides, metres, or -1 outside. Up and down do not count: the solid shapes are flat, and a joint on the cabin floor would pass for a brush. */
  const inTheCar = (p, solids, q) => {
    const round = solids.filter(one => one.containsPoint(p))
    let least = round.length ? Infinity : -1
    if (round.length) for (let k = 0; k < 16; k++) {
      const dir = new V(Math.cos(k * Math.PI / 8), 0, Math.sin(k * Math.PI / 8)).applyQuaternion(q)
      least = Math.min(least, Math.max(...round.map(one => one.castRay({ origin: p, dir }, 20, false))))
    }
    return least
  }
  let last = begun, was = null, before = 0, frames = [0, 0, 0]
  const frame = () => {
    // What is drawn now was moved by this frame or by the one before it, whichever way round the two are called.
    const now = performance.now(), dt = (now - last) / 1000, span = Math.max(dt, before), c = drive.car()
    last = now; before = dt
    frames = [dt, frames[0], frames[1]]
    if (drive.frames++ % 60 === 0) gather()
    if (dt > drive.slowest) drive.slowest = dt
    const v = m.player.body.linvel()
    if (was) {
      const jump = Math.hypot(short(c.x - was.x), c.y - was.y, short(c.z - was.z)) - Math.hypot(v.x, v.y, v.z) * span
      if (jump > JUMP) fault('jumps in one frame, metres', 'the car', jump)
    }
    was = c
    if (drive.parked) {
      const moved = Math.hypot(short(c.x - drive.parked.x), short(c.z - drive.parked.z))
      drive.parked.moved = Math.max(drive.parked.moved, moved)
    }
    const solids = []
    for (let i = 0; i < m.player.body.numColliders(); i++) { const one = m.player.body.collider(i); if (!one.isSensor()) solids.push(one) }
    for (const [root, body] of drive.bodies) {
      if (body.bones.size < 3 || !shown(root)) { body.at = body.step = null; body.still = 0; continue }
      const e = root.matrixWorld.elements, here = [e[12], e[13], e[14]]
      if (body.at) {
        const went = Math.hypot(...here.map((x, i) => i === 1 ? x - body.at[i] : short(x - body.at[i]))), { jump, how } = leap(body, went, frames)
        if (jump > JUMP) fault('jumps in one frame, metres', body.who, jump, null, how)
      }
      body.at = here
      const off = Math.hypot(short(here[0] - c.x), here[1] - c.y, short(here[2] - c.z))
      if (!(drive.nearest[body.who] < off)) drive.nearest[body.who] = +off.toFixed(2)
      const aim = drive.aim?.who === body.who ? drive.aim : null
      if (aim) {
        // Asked for a moment early: the car is a metre or two further by the time the picture is taken.
        if (!aim.seen && off < 3 + .12 * Math.abs(c.speed)) { aim.seen = true; drive.news.push({ who: body.who, meets: true }) }
        if (off < aim.near) { aim.near = off; aim.speed = Math.abs(c.speed) }
      }
      if (off > 9) continue
      // The solid shapes of the car are what counts, by the joints of the animal: no skin round them, and no edge of a tyre.
      // They are convex, so on a car with open wheels they also fill the gap between a front wheel and a rear one.
      let inside = 0, where = null
      for (const bone of body.bones) {
        nearTo.setFromMatrixPosition(bone.matrixWorld)
        p.set(c.x + short(nearTo.x - c.x), nearTo.y, c.z + short(nearTo.z - c.z))
        const deep = inTheCar(p, solids, m.player.body.rotation())
        if (deep < 0) continue
        inside++
        if (where && deep <= where.deep) continue
        const dx = p.x - c.x, dz = p.z - c.z, cm = v => +v.toFixed(2)
        // The animals' joints have no names. Where one sits on the animal, whose nose points along its own x, says as much.
        const on = nearTo.clone().applyMatrix4(root.matrixWorld.clone().invert()).multiplyScalar(root.scale.x)
        where = { deep: cm(deep), joint: `${bone.name || 'joint'} ${cm(on.x)} m along and ${cm(on.y)} m up its body`, aside: cm(dz * c.fx - dx * c.fz), up: cm(p.y - c.y), ahead: cm(dx * c.fx + dz * c.fz), speed: +Math.hypot(v.x, v.y, v.z).toFixed(1), frame: Math.round(dt * 1000) }
      }
      if (inside) {
        // One picture as it first goes in, and one as it is first more than a brush.
        const known = told.get('is inside the car, bones' + body.who), deep = where.deep > BRUSH
        if (!known || (deep && !known.times.some(one => one.deep > BRUSH))) drive.news.push({ who: body.who, deep })
        if (aim) aim.inside++
        fault('is inside the car, bones', body.who, inside, where)
      }
    }
    requestAnimationFrame(frame)
  }
  gather()
  requestAnimationFrame(frame)
  return { planet: m.planets.currentPlanet().id, seed: m.params.get('world.seed').value, vehicle: m.player.kind, webgpu: !!m.game.renderer.backend.device }
}

// ---- The hand on the keys ----

const held = new Set()
async function keys(...want) {
  for (const k of [...held]) if (!want.includes(k)) { await page.keyboard.up(k); held.delete(k) }
  for (const k of want) if (!held.has(k)) { await page.keyboard.down(k); held.add(k) }
}
const picture = async name => { const file = `${String(pictures.length + 1).padStart(2, '0')}-${name}.jpg`; await page.screenshot({ path: join(out, file), type: 'jpeg', quality: 88 }); pictures.push({ file, at: at() }) }
let taps = 0, aside = 0
/** Steers to within `reach` metres of a place or of an animal, given as a function. False when it did not get there in time. */
async function go(place, speed, reach, limit, steady = false) {
  const until = Date.now() + limit * 1000
  let before = 0
  for (let still = 0; Date.now() < until;) {
    const goal = await place()
    if (!goal) return false
    const c = await page.evaluate(([goal, last]) => window.drive.turn(goal, last), [goal, aside])
    for (const one of c.news) await show(one)
    if (c.off < reach || (steady && c.past)) return true
    if (Math.abs(c.aside) > .1) aside = c.aside
    const ahead = c.angle + (c.angle - before) * 2 // where the nose will point by the time a key is felt
    before = c.angle
    still = Math.abs(c.speed) < .4 ? still + 1 : 0
    if (still > 45) { note('stood still for 3 s and backs out'); await keys('KeyS', c.angle > 0 ? 'KeyD' : 'KeyA'); await page.waitForTimeout(1500); still = 0; continue }
    const pace = Math.abs(c.angle) > .9 ? Math.min(speed, 4) : steady ? speed : Math.min(speed, 2.5 + c.off * .7), want = []
    if (c.speed < pace) want.push('KeyW'); else if (c.speed > pace + 2) want.push('KeyS')
    if (Math.abs(ahead) > .22 || (Math.abs(ahead) > .05 && ++taps % 3 === 0)) want.push(ahead > 0 ? 'KeyA' : 'KeyD') // small angles are tapped
    await keys(...want)
    await page.waitForTimeout(50)
  }
  return false
}
const show = ({ who, meets, deep }) => picture(`${meets ? 'meets' : deep ? 'deep-in-the-car' : 'in-the-car'}-${who.toLowerCase().replace(/[^a-z]+$/, '').replace(/[^a-z]+/g, '-')}`)
/** Waits, and still takes the picture the moment an animal is in the car: braking is when it happens. */
async function wait(ms) {
  for (const end = Date.now() + ms; Date.now() < end; await page.waitForTimeout(50)) {
    for (const one of await page.evaluate(() => window.drive.news.splice(0))) await show(one)
  }
}
/** Brakes, lets go of everything as a player who looks on would, and says how far the car was moved after that. */
async function park(seconds, who) {
  await keys('ShiftLeft'); await wait(2500); await keys(); await wait(500)
  await page.evaluate(() => { const { x, z } = window.drive.car(); window.drive.parked = { x, z, moved: 0 } })
  await wait(seconds * 1000)
  const moved = await page.evaluate(() => { const { moved } = window.drive.parked; window.drive.parked = null; return moved })
  note(`parked for ${seconds} s beside ${who}; the car moved ${moved.toFixed(2)} m`)
  if (moved > SETTLES) faults.push(`the parked car was moved ${moved.toFixed(2)} m beside ${who}`)
}

const faults = [], visited = []
const kindOf = who => who.replace(/( \d+(\.\d+)?| second| third| mate)$/, '')
let start, seen = { faults: [], nearest: {}, slowest: 0 }
try {
  const plays = () => page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && document.documentElement.dataset.boot === 'done' && window.mira.terrain.fauna, null, { timeout: 240_000, polling: 'raf' })
  await page.goto(link.href, { timeout: 120_000 })
  await plays()
  if (begin) {
    // The game saves where the car stands as the page goes, on both of these (src/core/resume.ts). These come after its own.
    await page.evaluate(([x, z]) => {
      const stands = () => {
        const key = 'mira.resume.v1', { ice, ...saved } = JSON.parse(sessionStorage.getItem(key))
        sessionStorage.setItem(key, JSON.stringify({ ...saved, p: [x, window.mira.terrain.heightAt(x, z) + 1, z], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }))
      }
      addEventListener('pagehide', stands); document.addEventListener('visibilitychange', stands)
    }, begin)
    await page.reload({ timeout: 120_000 })
    await plays()
    const off = await page.evaluate(([x, z]) => { const t = window.mira.terrain.wrapSize, p = window.mira.player.body.translation(), d = v => t ? v - t * Math.round(v / t) : v; return Math.hypot(d(p.x - x), d(p.z - z)) }, begin)
    if (off > 20) throw new Error(`the car began ${off.toFixed(0)} m from ${place}`)
  }
  start = await page.evaluate(watch, [JUMP, BRUSH])
  zero = Date.now()
  note(`${start.planet}, seed ${start.seed}, ${start.vehicle}, ${start.webgpu ? 'WebGPU' : 'WebGL'}`)
  await page.waitForTimeout(2500)
  while (visited.length < KINDS && at() < ENOUGH) {
    const next = (await page.evaluate(() => window.drive.company())).find(one => one.ashore && one.off < REACH && !visited.includes(kindOf(one.who)))
    if (!next) break
    const { who } = next, kind = kindOf(who), name = kind.toLowerCase().replace(/[^a-z]+/g, '-'), him = () => page.evaluate(who => window.drive.where(who), who)
    visited.push(kind)
    note(`drives up to ${who}, ${next.off.toFixed(0)} m off`)
    const there = await go(him, 11, 6.5, 12 + next.off / 4)
    await picture(`${name}-arrives`)
    if (!there) { note(`did not reach ${who}`); continue }
    // In its way: four metres on along the way it walks, or where the car is when it stands still.
    const a = await him(); await page.waitForTimeout(700); const b = await him(), walks = a && b ? Math.hypot(b.x - a.x, b.z - a.z) : 0
    if (walks > .15) { note('it walks: parks in its way'); await go(async () => ({ x: b.x + (b.x - a.x) / walks * 6, z: b.z + (b.z - a.z) / walks * 6 }), 7, 2.5, 6) }
    await park(8, who)
    await picture(`${name}-parked`)
    note('drives once round it')
    const c = await page.evaluate(() => window.drive.car()), centre = await him()
    if (!centre) continue
    const first = Math.atan2(c.x - centre.x, c.z - centre.z)
    for (let k = 1; k <= 8; k++) {
      await go(async () => { const p = await him() ?? centre, angle = first + k * Math.PI / 4; return { x: p.x + 8 * Math.sin(angle), z: p.z + 8 * Math.cos(angle) } }, 7, 3, 7)
      if (k === 4) await picture(`${name}-round`)
    }
    // Straight at it. The run-up starts where the car is, further out.
    const from = await page.evaluate(() => window.drive.car()), it = await him()
    if (!it) continue
    const way = Math.atan2(from.x - it.x, from.z - it.z)
    await go(async () => ({ x: it.x + RUN * Math.sin(way), z: it.z + RUN * Math.cos(way) }), ORDINARY, 5, 8)
    await page.evaluate(who => { window.drive.aim = { who, near: Infinity, speed: 0, inside: 0, seen: false } }, who)
    await go(him, ORDINARY, .5, 9, true)
    await wait(400)
    const met = await page.evaluate(() => { const { aim } = window.drive; window.drive.aim = null; return aim })
    note(met.near < 6 ? `drove at ${who}: ${met.speed.toFixed(1)} m/s at the nearest, ${met.near.toFixed(2)} m from middle to middle, in the car for ${met.inside} frames` : `drove at ${who} and did not get to it`)
  }
} catch (e) { faults.push(String(e).slice(0, 300)) }
try { await keys(); if (start) seen = await page.evaluate(() => { const { faults, nearest, slowest, frames } = window.drive; return { faults, nearest, slowest, frames } }) } catch (e) { faults.push(`the page is gone: ${String(e).slice(0, 120)}`) }
await browser.close().catch(() => {})

if (!visited.length) faults.push('no animal to drive up to')
const contacts = [], brushes = []
for (const { what, who, at, until, frames, worst, times, how } of seen.faults) {
  const line = `${who} ${what}: ${worst.toFixed(1)}, second ${at} to ${until}, ${frames} frames${how ? `; the worst ${how}` : ''}`
  ;(times && !times.some(one => one.deep > BRUSH) ? brushes : faults).push(line)
  for (const t of times ?? []) contacts.push(`${who} second ${t.at} to ${t.until}, ${t.frames} frames, ${t.bones} bones: deepest ${t.joint}, ${t.deep} m in the car at second ${t.second}, ${Math.abs(t.aside)} m ${t.aside < 0 ? 'left' : 'right'} of the middle, ${Math.abs(t.ahead)} m ${t.ahead < 0 ? 'behind' : 'ahead of'} it, ${t.up} m up; car ${t.enters} m/s as it went in after a frame of ${t.frame} ms, ${t.speed} m/s then`)
}
if (errors.length) faults.push(`${errors.length} errors: ${JSON.stringify(errors.slice(0, 4))}`)
writeFileSync(join(out, 'drive.json'), JSON.stringify({ link: link.href, start, visited, faults, brushes, contacts, errors, pictures, notes, seen }, null, 1))
console.log(`DRIVE ${link.search}: met ${visited.join(', ') || 'nobody'} in ${at()} s; slowest frame ${(1000 * seen.slowest).toFixed(0)} ms`)
for (const [who, off] of Object.entries(seen.nearest)) if (off < 12) console.log(`NEAREST ${who} ${off} m`)
// The pass line of an animal: none deeper. Each time its body goes in counts once, by its deepest joint.
for (const [who, off] of Object.entries(seen.nearest)) if (off < 12) {
  const times = seen.faults.filter(one => one.who === who).flatMap(one => one.times ?? []), deeper = times.filter(one => one.deep > BRUSH).length
  console.log(`CONTACTS ${who}: ${deeper} deeper than ${100 * BRUSH} cm, ${times.length - deeper} shallower`)
}
for (const contact of contacts) console.log(`CONTACT ${contact}`)
for (const brush of brushes) console.log(`BRUSH ${brush}`)
for (const fault of faults) console.log(`FAULT ${fault}`)
console.log(faults.length ? `DRIVE FAULTS ${faults.length}` : 'DRIVE CLEAN')
process.exit(faults.length ? 1 : 0)
