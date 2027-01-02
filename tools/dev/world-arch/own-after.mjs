/**
 * World arch (#993): the pictures and lines the arch's follow-up still owes, on the built game.
 *
 *   node tools/dev/world-arch/own-after.mjs <out-dir> sky <alpine|volcanic> <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> pair <desktop|phone> [night] [dusk] [day]
 *   node tools/dev/world-arch/own-after.mjs <out-dir> ground <volcanic|ice> <desktop|phone> [day] [low] [night]
 *   node tools/dev/world-arch/own-after.mjs <out-dir> wet <desktop|phone> [--day]
 *   node tools/dev/world-arch/own-after.mjs <out-dir> <ways|circle|faces|approach> <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> strip <desktop|phone> [worlds, by commas]
 *   node tools/dev/world-arch/own-after.mjs <out-dir> drive <volcanic|archipelago> <held|on>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> film <volcanic|archipelago> <held|on> <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> entry <before> <after> [alpine|volcanic] [level] [--loads 3] [--rest 5]
 *   node tools/dev/world-arch/own-after.mjs <out-dir> shaders <before> <after>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> worlds <before> [webgl]
 *
 * All but `entry` and `shaders` need a server at $NEXUS_URL and start none: own-after-job.sh builds, serves, runs these and stops it.
 *
 * sky: may a planet be seen as a plain disc? Pictures at once and 0.25, 0.5, 1 and 2 s after the cover is gone, the eye
 *   on a planet over the horizon at night, and after each set a sheet of the discs alone, enlarged.
 *   - change-<world>-desktop: Medium to High in play, in a page that has never been on High. `-before` is Medium,
 *     where every planet is plain: what a plain one looks like. This page also finds the hour for the others.
 *   - first-<world>-<size>: a first entry with that hour in its link, and what its cover waited for the maps.
 *   A phone's sky has maps from Cinematic up (AlienSkyMesh.syncCelestialMeta), so its first entry is judged there.
 *   Fire is also taken on a phone at High, where they are plain on purpose: a picture, not a check.
 *   Alpine's sky holds one body, its moon. Fire's holds four planets, and is the harder case.
 * pair: does anything in the sky jump, or change its face, as the picture of the next world gives way to that world? From Alpine to the
 *   Moon, held as in the game, at night, at dusk and by day there and here, the eye held still by whichever ring stands, 3.5 to 9 m before it.
 *   pair-<size>-<when>-: `before`, the last frame that is all picture; `mid`, half way over, where a planet that jumps is seen twice; and
 *   `after`, the first with nothing left of the picture. `-both` has the first and the last side by side, `-discs` every planet of the three enlarged.
 *   The hour there and where the eye stands and looks are the ones with the most planets in the frame, clear of the ring's stone, and the sun at dusk.
 *   SKY lines: where each planet, the sun's disc and three bright stars stand in both frames, in pixels. Twice: by the numbers each sky is
 *   drawn from, and as drawn, by laying a piece of the one frame on the other. A sky turns by itself while the picture gives way, by night
 *   up to four pixels, so that turn is said and taken off; it fails if more than JUMP is left. Then how much lighter each is than the sky beside it, and SEEN if that is enough to see.
 *   pair-desktop-sun, taken before the desktop's dusk: a low sun in the ring from near it, and `-off` from 12 m, where its disc stands further from the middle of its glow. A GLOW line says how far.
 * ground: does the land change as the picture gives way to it? Into Fire from Glacial or into Glacial from the Moon, held as in the game, the eye
 *   3.5 m before the ring and turned a little down. ground-<recipe>-<size>-<when>-`before`, `mid` and `after` as in `pair`, `-settled` 2.5 s on, and `-both`.
 *   GROUND lines: the mean colour, 0 to 255, and how much it varies, of the same pixels in both, by how far off the land in them is. What the car
 *   and the deck cover is left out. `when` is that world's own sun: day 40 degrees up or as near as it comes, low 6, night 35 under.
 * wet: a ring over a mountain tarn on Tropic without bases, with the sea raised. The back causeway reaches the
 *   far rim of the tarn. Pass --day to skip the second pair of drives after dark.
 *   By day and after dark, wet-<size>-<day|dark>-: `front`, `back`, `causeway-to-ring` (an eye 1.6 m over the back causeway),
 *   and by day `back-near` and `shore`. Then a drive off each end by the game's own stick, seen by its own camera, until the
 *   car stands past the causeway's foot: `off-front-way` and `off-front-stands`, the same for the back, and `-land`, the
 *   car where it stopped with the land round it. A DRIVE line says how low its wheels came, over the sea and over the tarn,
 *   where it stopped, and how the ground goes on from there. It fails if the wheels touch water or the car does not stand.
 *   Last through-<size>-: the same ring through Alpine's, by day. The far view gives every world the sea it opens with, so
 *   there the sea lies at 0 m, and the ring's place is handed in: by itself that world's arch stands somewhere dry.
 * drive: first-drive.mjs from Glacial to Fire, Mire to Tropic or Tropic to Alpine (`drive alpine held desktop <commit>` drives that build instead), `held` as in the game or let go behind the picture (`on`), with what the
 *   game's trace noted in its page: whether a planet's map was painted in a frame, how often the map colours were baked,
 *   the slow pieces, and every frame over 50 ms.
 *   It also asks, at every frame drawn from control on, which planets of the sky have no map yet: the first crossing after a fresh
 *   load. PLAIN says how many frames had one, and for how long: in the frame, over the horizon, or anywhere in that sky. MAPS
 *   says how soon after control every planet there is had its map. A crossing begun later than that cannot meet a plain one.
 * film: the same crossing by the game's film capture, clip.mp4, with the same count. A phone's is taken upright in a phone's page.
 * entry: what the last wait under the cover costs an ordinary entry, no arch: from the press on Enter World in the lobby to the
 *   world on show and to the first frame a player can drive in, and the wait by itself. `before` and `after` are each an address
 *   that is up already, or a commit, which is then built with the runner's nexus-build.sh and served from here. One load of each
 *   is not counted, for the graphics driver keeps what it compiled; then `--loads` of each by turns, `--rest` seconds before each.
 *   On a phone, with NEXUS_CDP at its Chrome and two addresses it can reach, the same arguments work: it opens tabs of its own there.
 *   A phone at level 3 has no maps, so there the wait is near nothing on purpose; at 4 it has them.
 * shaders <before> <after> [worlds] [backends] [pairs]: one ordinary press per build, world, size and backend, by commas: alpine,volcanic,ice,ares and
 *   webgpu,webgl; Alpine and Fire on WebGPU when none is named. Pairs leaves out all others, as alpine-desktop-webgl. WebGL 2 on a desktop
 *   asks for level 3 and plays at 2, in every build. A recording ends once no shader has come for eight seconds. The shaders folder keeps device texts by hash, calls by build,
 *   counts and differences by pair. Each diff uses the nearest text in the other set, with the before build on the left.
 * worlds: a change of world with no arch anywhere: Alpine to Fire, Fire to Ice and back to Fire, picked in the lobby by the room's
 *   host, never a reload. First the build that is served here, then `before`, a commit or an address, for something to compare with. Desktop.
 *   In Fire every ash plate stands in the scene, its solids are awake and inside the shape that is drawn, and the physics world holds
 *   no other plate solids. In Ice there are none. There the leads are open water with a hole in the solid ice, the
 *   ice between them is whole, and every bear stands on ice or land, by the water's own answer, and meets no water on its round.
 *   <build>-<1 to 3>-<world>.png: a row of plates; open water with a bear, or one of each where no bear is near any. How much of a thing
 *   can be seen is measured and not worked out: the pixels that change when it is taken out of the scene and change back with it.
 *   A plate's slab is turned as the face that is drawn, and every bear has a round to be asked about.
 *   It fails on an uncaught error, on a graphics warning about something deleted, on any console line with `failed` in it (a rebuild whose step
 *   throws goes on and says only that), and on a console error that `before` does not have. `webgl` runs both on WebGL 2, where that warning is Chrome's own.
 *
 * Only the game's canvas is copied, behind a draw, so no frame shows the interface. One PASS or FAIL line for each check,
 * and a non-zero exit when one failed. Every wait has a limit.
 */
import { spawn, spawnSync } from 'node:child_process'
import { mkdir, readFile, writeFile } from 'node:fs/promises'
import { createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { benchLobby, entryWarmth } from '../../hitch-bench.mjs'
import { installShots, readPicture } from './drive-on.mjs'

const RECORD = process.env.OWN_AFTER_RECORD
const MARKS = [0, 0.25, 0.5, 1, 2]
/** What the browser says when something is drawn with what has been thrown away, on either graphics interface. */
const GONE = /deleted object|destroyed (buffer|texture)|used in a? ?submit|INVALID_OPERATION/i
/** The most a thing in the sky may be out of its place as the picture gives way, pixels; and the least it must differ from the sky beside it to be called seen, of 255. */
const JUMP = 3, SEEN = 6
/** The eye of `pair`: the places it may stand, metres before the ring and to the right of its middle, and how high over its deck; and how tall a view, degrees. */
const EYE = { places: [[9, 0], [6, 0], [6, 7], [6, -7], [3.5, 0], [3.5, 7], [3.5, -7]], over: 4.5, fov: { desktop: 58, phone: 78 } }
/** Half the opening's height (contract.ts ARCH_OPENING_HEIGHT): the deck lies that far under the pose's own point. The ring's stone from its middle, and half how deep it is, as contract.ts has them. */
const HALF = 12.5, RING = { inner: 14, outer: 18.2, centre: 11, deep: 2 }
/** Hours to try for a sun as high as asked for, degrees. */
const DAY = { hours: [15, 9.5, 14, 10.5, 13, 16, 8, 17, 7], from: 25, to: 60 }, DUSK = { hours: [18, 18.25, 17.75, 18.5, 17.5, 6, 5.75, 6.25, 19, 5], from: -6, to: 4 }, DARK = { hours: [0, 23, 1, 22, 2, 21, 3], from: -90, to: -20 }
const ENTER_LIMIT_MS = 240000, VEIL_LIMIT_MS = 180000, PICTURE_LIMIT_MS = 90000, DRIVE_LIMIT_MS = 560000
/** A second build and its server's start, and the three changes of world of `worlds` in one build: own-after-job.sh adds these up. */
const BUILD_LIMIT_MS = 540000, SERVE_LIMIT_MS = 90000, VISIT_LIMIT_MS = 600000
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' },
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
/** The processes started here: a run ended from outside takes them with it. */
const started = new Set()
/** Ends one of them and all that it started, by their ids, and waits for it: a build puts its checkout away as it goes. */
async function end(child) {
  if (child.exitCode !== null || child.signalCode !== null) return
  const gone = new Promise(done => child.once('exit', done)), of = new Map()
  for (const line of spawnSync('ps', ['-axo', 'pid=,ppid='], { encoding: 'utf8' }).stdout.trim().split('\n')) {
    const [pid, parent] = line.trim().split(/\s+/).map(Number)
    of.set(parent, [...of.get(parent) ?? [], pid])
  }
  const tree = pid => [...(of.get(pid) ?? []).flatMap(tree), pid]
  for (const pid of tree(child.pid)) try { process.kill(pid) } catch { /* already gone */ }
  await Promise.race([gone, sleep(20000)])
}
const load = () => os.loadavg()[0]
const ms = v => (typeof v === 'number' ? `${Math.round(v)} ms` : 'unknown')
const openBrowser = () => {
  const chromePath = process.env.NEXUS_CHROME ?? process.env.CHROME_PATH
  return process.env.NEXUS_CDP ? chromium.connectOverCDP(process.env.NEXUS_CDP) : chromium.launch({ ...(chromePath ? { executablePath: chromePath } : { channel: 'chrome' }), headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding'] })
}

// ---- In the page ----

/**
 * In the page: this sky's planets and large moons, up or not. Degrees up, where in the frame (-1 to 1), how wide in pixels, and
 * whether each is drawn with its map. A small moon has none and is left out.
 */
function skyPlanets({ game }) {
  const env = game.systems.find(s => s.celestialBodies), dome = game.scene.children.find(o => o.skyPlanetAtlas), lens = game.camera, V = lens.position.constructor, deg = 180 / Math.PI
  if (!env || !dome) throw new Error('the sky and its planets were not found')
  const planets = () => {
    const ahead = lens.getWorldDirection(new V())
    return dome.bodies.flatMap((slot, i) => {
      const b = env.celestialBodies[i]
      if (!b || !(slot.disk.value.w > 0) || b.id.includes(':')) return []
      const way = new V(...b.direction), at = way.clone().multiplyScalar(1e5).add(lens.position).project(lens)
      const wide = 2 * Math.tan(b.radius) / Math.tan(lens.fov / 2 / deg) * game.renderer.domElement.height / 2
      return [{ id: b.id, up: Math.asin(b.direction[1]) * deg, size: b.radius * 2 * deg, wide, x: at.x, y: at.y, seen: way.dot(ahead) > 0 && b.direction[1] > 0 && Math.abs(at.x) < 0.95 && Math.abs(at.y) < 0.95, map: slot.meta.value.y >= 0, lit: slot.phase.value }]
    })
  }
  return { env, dome, planets }
}

/**
 * In the page before anything of the game: an eye held where `stage.pose` says, what the sky's planets are at, and
 * pictures from the first frame drawn once a cover is gone. `install` is installShots, which copies the canvas behind a draw.
 */
function installStage(install, readSky, marks, first) {
  const stage = (window.__stage = { pose: null, run: null, wanted: [], error: null, up: false })
  const start = () => {
    const { mira } = window
    // A build from before the arch has no `worldArch` at all.
    if (!mira?.terrain || !mira.camera || ('worldArch' in mira && !mira.worldArch) || !mira.player) { requestAnimationFrame(start); return }
    try { ready(mira); stage.up = true } catch (error) { stage.error = String(error?.stack ?? error) }
  }
  const ready = mira => {
    const { game, terrain, camera, shell } = mira, lens = game.camera, V = lens.position.constructor, deg = 180 / Math.PI
    const { env, dome, planets } = readSky(mira)
    install()
    const shots = window.__archShots
    /** The sky keeps a planet's map from the first time it draws it with one (SkyPlanetAtlas): none kept, and this page has never been on a level with maps. */
    stage.mapsKept = () => dome.skyPlanetAtlas.slotIds.filter(id => id !== null)
    stage.sunUp = () => { const y = window.__miraTerminator?.sun?.[1]; return typeof y === 'number' ? Math.asin(Math.max(-1, Math.min(1, y))) * deg : null }
    stage.planets = planets
    /** No ground between an eye and the sky that way. */
    const clear = (eye, d) => { for (let far = 10; far < 1800; far *= 1.08) if (terrain.heightAt(eye.x + d[0] * far, eye.z + d[2] * far) > eye.y + d[1] * far) return false; return true }
    /** From beside the car, over the trees, toward a planet: it stands in the upper half with the land under it. */
    const toward = b => {
      const [x, y, z] = b.direction, flat = Math.hypot(x, z) || 1, car = mira.player.object.position, pitch = Math.asin(y) - 8 / deg
      const eye = new V(car.x + x / flat * 14, 0, car.z + z / flat * 14)
      eye.y = Math.max(terrain.heightAt(eye.x, eye.z), car.y) + 22
      return { eye, target: eye.clone().add(new V(x / flat * Math.cos(pitch), Math.sin(pitch), z / flat * Math.cos(pitch)).multiplyScalar(50)), fov: 34 }
    }
    const bodyOf = id => env.celestialBodies.find(b => b?.id === id)
    stage.lookUp = id => { stage.pose = () => { const b = bodyOf(id); return b ? toward(b) : null } }
    stage.clearTo = id => { const b = bodyOf(id); return !!b && clear(toward(b).eye, b.direction) }
    // The posed view eases toward its pose (ChaseCamera.follow), and an arrival takes it away: put it whole before every update.
    const update = camera.update
    camera.update = function (...args) {
      const pose = stage.pose?.()
      if (pose) {
        camera.setCinematicPose(pose.eye, pose.target, pose.fov)
        camera.cinematic.look.copy(camera.cinematic.target)
        lens.position.copy(camera.cinematic.position); lens.fov = pose.fov
      }
      return update.apply(this, args)
    }
    const about = () => ({ level: game.quality.governor.level, sun: stage.sunUp(), planets: stage.planets(), eye: lens.position.toArray(), playing: shell.playing && !shell.transitioning, veil: !!shell.qualityVeil })
    /** Pictures at each mark from the first draw at which `gone` says the cover is gone. */
    stage.watch = (name, gone) => { stage.run = { name, gone, at: null, left: [...marks], done: false } }
    shots.after.push(() => {
      for (const name of stage.wanted.splice(0)) shots.take(name, about())
      const run = stage.run, now = performance.now()
      if (!run || run.done) return
      if (run.at === null) { if (!run.gone()) return; run.at = now }
      const mark = shots.due(run.left, now - run.at)
      if (mark !== null) shots.take(`${run.name}-${mark}s`, { after: now - run.at, mark, ...about() })
      run.done = run.left.length === 0
    })
    /** One tick of the game's own stick: along the middle of a ring at `pose`, out of it by the front (`sign` 1) or the back (-1). Where the car is, how fast, and how it is turned. */
    stage.steer = ({ p, n }, sign, speed) => {
      const car = mira.player, input = game.input.external, size = terrain.wrapSize ?? 0, near = d => (size > 0 ? d - Math.round(d / size) * size : d)
      const at = car.object.position, v = car.body.linvel(), q = car.body.rotation(), dx = near(at.x - p[0]), dz = near(at.z - p[2])
      const out = (dx * n[0] + dz * n[2]) * sign, side = dx * n[2] - dz * n[0], fast = Math.hypot(v.x, v.y, v.z)
      // A point 14 m on along the middle, against where the nose points (0 faces -z), as first-drive.mjs steers.
      const tx = n[0] * sign * 14 - n[2] * side, tz = n[2] * sign * 14 + n[0] * side
      const nose = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y)), turn = Math.atan2(-tx, -tz) - nose
      input.x = Math.max(-1, Math.min(1, -1.6 * Math.atan2(Math.sin(turn), Math.cos(turn))))
      input.y = Math.max(0, Math.min(1, 0.25 + (speed - fast) * 0.5))
      input.brakes = false
      return { at, q, out, side, fast }
    }
    /**
     * The car from where it stands off one end of the ring (`sign` 1 the front, -1 the back) by the game's own stick, down the
     * middle, until it is `stop` metres out, and then until it stands. How low its wheels came, and where it stood.
     */
    stage.driveOff = ({ sign, stop, half, speed, limit, name }) => new Promise(resolve => {
      const car = mira.player, input = game.input.external, { p, n } = mira.worldArch.standing.pose, begun = performance.now()
      const level = mira.params.get('world.lavaAltitude').value, way = out => [p[0] + n[0] * out * sign, p[2] + n[2] * out * sign]
      const told = { low: { wheels: Infinity }, wet: 0, deck: p[1] - half, sea: level }
      let still = null, halfway = false
      const tick = () => {
        const { at, q, out, side, fast } = stage.steer({ p, n }, sign, speed), now = performance.now(), wheels = at.y - car.restHeight()
        const water = terrain.liquidKindAt(at.x, at.z) ? terrain.liquidHeightAt(at.x, at.z) : null
        if (water !== null) told.wet = Math.max(told.wet, water - wheels)
        if (wheels < told.low.wheels) told.low = { wheels, out, water }
        if (!halfway && out >= stop * 0.55) { halfway = true; shots.take(`${name}-way`, about()) }
        const there = out >= stop, late = now - begun > limit
        if (there) { input.x = 0; input.y = 0; input.brakes = true }
        still = there && fast < 0.1 ? still ?? now : null
        if (!late && !(still !== null && now - still > 1500)) return
        shots.after.splice(shots.after.indexOf(tick), 1)
        input.x = 0; input.y = 0; input.brakes = false
        shots.take(`${name}-stands`, about())
        const ahead = [5, 10, 20, 40].map(on => { const [x, z] = way(out + on), h = terrain.heightAt(x, z), l = terrain.liquidKindAt(x, z) ? terrain.liquidHeightAt(x, z) : -Infinity; return { on, by: h - wheels, water: l > h } })
        resolve({ ...told, late, out, side, wheels, fast, upright: 1 - 2 * (q.x * q.x + q.z * q.z), water, ahead, took: now - begun })
      }
      shots.after.push(tick)
    })
    stage.frames = n => new Promise(r => { const next = () => (n-- > 0 ? requestAnimationFrame(next) : r()); next() })
    /** The discs alone, a column for each picture and a row for each planet seen in one of them. */
    stage.sheet = async names => {
      const pictures = names.map(n => shots.pictures.find(p => p.name === n)).filter(Boolean), side = 260
      await Promise.all(pictures.map(p => p.ready))
      const ids = [...new Set(pictures.flatMap(p => p.about.planets.filter(b => b.seen).map(b => b.id)))]
      if (!ids.length) return null
      const canvas = new OffscreenCanvas(side * pictures.length, side * ids.length), ink = canvas.getContext('2d')
      ink.imageSmoothingEnabled = false
      pictures.forEach((p, i) => ids.forEach((id, j) => {
        const b = p.about.planets.find(q => q.id === id && q.seen), { bitmap } = p
        if (!b || !bitmap) return
        const cut = Math.max(16, b.wide * 1.5)
        ink.drawImage(bitmap, (b.x + 1) / 2 * bitmap.width - cut / 2, (1 - b.y) / 2 * bitmap.height - cut / 2, cut, cut, i * side, j * side, side - 4, side - 4)
      }))
      const bytes = new Uint8Array(await (await canvas.convertToBlob({ type: 'image/png' })).arrayBuffer())
      let text = ''
      for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
      return { ids, png: btoa(text) }
    }
    if (first) { stage.lookUp(first.body); stage.watch(first.name, () => shell.playing && !shell.transitioning) }
  }
  requestAnimationFrame(start)
}

/**
 * True where the ring's stone is not before what stands that way: seen from `out` m before the ring, `across` m to the right of its middle and `over` its
 * deck, by the way in, to the right and up. With `r`, radians, all of a disc that wide.
 */
function pastStone(ring, [out, across, over], [into, right, up], r = 0) {
  const face = (far, x, y) => { const d = Math.hypot(across + x * far, over + y * far - ring.centre); return d < ring.inner - 0.4 ? 1 : d > ring.outer + 0.4 ? 2 : 0 }
  for (let k = 0; k < (r > 0 ? 9 : 1); k++) {
    const a = k / 8 * 2 * Math.PI, flat = Math.hypot(into, right), e = k ? r * Math.cos(a) : 0, f = k ? r * Math.sin(a) : 0
    // To the side and up from the middle of the disc, square to the way there.
    const i = into - right / flat * e - into / flat * up * f, x = right + into / flat * e - right / flat * up * f, y = up + flat * f
    if (i < 1e-3) { if (into < 1e-3) continue; return false }
    const near = face((out - ring.deep) / i, x, y)
    if (!near || near !== face((out + ring.deep) / i, x, y)) return false
  }
  return true
}

/** What can be read off a picture, `{ w, h, light }` with a light for each pixel, 0 to 255. No page is needed for it. */
function pictureTools() {
  const lightOf = bitmap => {
    const { width: w, height: h } = bitmap, ink = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })
    ink.drawImage(bitmap, 0, 0)
    const { data } = ink.getImageData(0, 0, w, h), light = new Float32Array(w * h)
    for (let i = 0; i < light.length; i++) light[i] = data[i * 4] * 0.2126 + data[i * 4 + 1] * 0.7152 + data[i * 4 + 2] * 0.0722
    return { w, h, light }
  }
  const mean = list => list.reduce((n, v) => n + v, 0) / list.length
  /** The light of a disc `r` wide about x, y and that of its lit part, and of the sky round it. Null at the frame's edge. */
  const beside = ({ w, h, light }, x, y, r) => {
    const disc = [], sky = [], inner = r * 1.15 + 3, reach = Math.ceil(inner + Math.min(12, r * 0.5 + 2)), step = Math.max(1, Math.floor(reach / 40))
    if (x < reach || y < reach || x > w - 1 - reach || y > h - 1 - reach) return null
    for (let j = -reach; j <= reach; j += step) for (let i = -reach; i <= reach; i += step) {
      const d = Math.hypot(i, j), v = light[Math.round(y + j) * w + Math.round(x + i)]
      if (d <= Math.max(r * 0.9, 1.5)) disc.push(v)
      else if (d >= inner && d <= reach) sky.push(v)
    }
    disc.sort((a, b) => b - a); sky.sort((a, b) => a - b)
    // The middle of the sky's lights, so that a star or a hill in the ring says nothing.
    return { disc: mean(disc), lit: mean(disc.slice(0, Math.max(1, Math.ceil(disc.length / 10)))), sky: sky[sky.length >> 1] }
  }
  /** How far what stands about x, y in `a` stands from there in `b`, pixels, and how alike the two are, to 1. Null where there is nothing to go by or nothing like it within `far`. */
  const moved = (a, b, x, y, half, far = 14) => {
    const step = Math.max(1, Math.round(half / 20)), cx = Math.round(x), cy = Math.round(y), edge = half + far + 1, places = []
    if (cx < edge || cy < edge || cx > a.w - 1 - edge || cy > a.h - 1 - edge || a.w !== b.w || a.h !== b.h) return null
    for (let j = -half; j <= half; j += step) for (let i = -half; i <= half; i += step) places.push((cy + j) * a.w + cx + i)
    const own = places.map(k => a.light[k]), middle = mean(own), spread = Math.sqrt(own.reduce((n, v) => n + (v - middle) ** 2, 0))
    if (spread / Math.sqrt(own.length) < 1) return null
    const alike = (dx, dy) => {
      let sum = 0, square = 0, cross = 0
      for (let k = 0; k < places.length; k++) { const v = b.light[places[k] + dy * a.w + dx]; sum += v; square += v * v; cross += v * (own[k] - middle) }
      const other = Math.sqrt(Math.max(0, square - sum * sum / places.length))
      return other > 1e-3 ? cross / (spread * other) : 0
    }
    let best = { like: -1, dx: 0, dy: 0 }
    for (let dy = -far; dy <= far; dy++) for (let dx = -far; dx <= far; dx++) { const like = alike(dx, dy); if (like > best.like) best = { like, dx, dy } }
    if (best.like < 0.7 || Math.abs(best.dx) === far || Math.abs(best.dy) === far) return null
    // Between pixels: the top of a parabola through the best place and its neighbours.
    const top = (l, m, r) => (l + r - 2 * m < -1e-9 ? (l - r) / (2 * (l + r - 2 * m)) : 0), { dx, dy, like } = best
    return { dx: dx + top(alike(dx - 1, dy), like, alike(dx + 1, dy)), dy: dy + top(alike(dx, dy - 1), like, alike(dx, dy + 1)), like }
  }
  /** The brightest single points, each a pixel or two in open sky, the brightest first. `open` says whether a place counts. */
  const points = ({ w, h, light }, open, count, rim = 24) => {
    const found = []
    for (let y = rim; y < h - rim; y++) for (let x = rim; x < w - rim; x++) {
      const v = light[y * w + x]
      if (v < 20 || v < light[y * w + x - 1] || v <= light[y * w + x + 1] || v < light[(y - 1) * w + x] || v <= light[(y + 1) * w + x]) continue
      const ring = []
      for (let k = 0; k < 24; k++) ring.push(light[Math.round(y + 5 * Math.sin(k / 24 * 2 * Math.PI)) * w + Math.round(x + 5 * Math.cos(k / 24 * 2 * Math.PI))])
      const over = v - mean(ring)
      if (over > 12 && Math.max(...ring) - Math.min(...ring) < over * 0.6) found.push({ x, y, over })
    }
    found.sort((a, b) => b.over - a.over)
    const kept = []
    for (const p of found.slice(0, 4000)) { if (kept.length >= count) break; if (kept.every(q => Math.hypot(p.x - q.x, p.y - q.y) > 40) && open(p.x, p.y)) kept.push(p) }
    return kept
  }
  /** No other light near what stands at x, y that could be taken for it: a fifth as bright, within 20 pixels. */
  const alone = ({ w, h, light }, x, y) => {
    const cx = Math.round(x), cy = Math.round(y), own = [], near = []
    if (cx < 21 || cy < 21 || cx > w - 22 || cy > h - 22) return false
    for (let j = -20; j <= 20; j++) for (let i = -20; i <= 20; i++) { const d = Math.hypot(i, j); if (d <= 20) (d < 4 ? own : near).push(light[(cy + j) * w + cx + i]) }
    near.sort((a, b) => a - b)
    const sky = near[near.length >> 1]
    return near.at(-1) - sky < (Math.max(...own) - sky) / 5
  }
  /** The same of a star with none beside it (`alone`), which is a pixel or two and has no shape to go by: the middle of the brightest light within `far`, and how alike the two are in all of it. */
  const starMoved = (a, b, x, y, far = 14) => {
    const middle = ({ w, h, light }, x, y, far) => {
      let top = -1, cx = 0, cy = 0, sum = 0, sx = 0, sy = 0
      for (let j = Math.max(3, y - far); j <= Math.min(h - 4, y + far); j++) for (let i = Math.max(3, x - far); i <= Math.min(w - 4, x + far); i++) if (light[j * w + i] > top) { top = light[j * w + i]; cx = i; cy = j }
      const round = []
      for (let j = -3; j <= 3; j++) for (let i = -3; i <= 3; i++) round.push(light[(cy + j) * w + cx + i])
      const sky = [...round].sort((p, q) => p - q)[round.length >> 1]
      round.forEach((v, k) => { const own = Math.max(0, v - sky); sum += own; sx += own * (k % 7 - 3); sy += own * (Math.floor(k / 7) - 3) })
      return top - sky >= 6 ? { x: cx + sx / sum, y: cy + sy / sum, sum } : null
    }
    const p = middle(a, Math.round(x), Math.round(y), 2), q = middle(b, Math.round(x), Math.round(y), far)
    return p && q ? { dx: q.x - p.x, dy: q.y - p.y, like: Math.min(p.sum, q.sum) / Math.max(p.sum, q.sum) } : null
  }
  return { lightOf, beside, moved, starMoved, points, alone }
}

/**
 * In a page of the stage's, once it is in play: the sky of the picture and this world's own as the camera sees them, an eye held by
 * whichever ring stands, the next world's hour, and a drive through with a picture on either side of the change.
 */
function installPair(readSky, makeTools, pastStone, { HALF, SEEN, RING }) {
  const { mira, __stage: stage, __archShots: shots } = window, { game } = mira, lens = game.camera, V = lens.position.constructor, Q = lens.quaternion.constructor, deg = 180 / Math.PI
  const { env, dome } = readSky(mira), tools = makeTools(), arch = mira.worldArch, own = arch.options.hour, M = arch.view.turn.constructor, SUN = 'the sun', SUN_WIDE = Math.acos(dome.sunDisc.value.x)
  const canvas = () => game.renderer.domElement, list = m => Array.from(m.elements ?? m)

  /**
   * Every planet and moon and the sun, by the camera's own axes (x right, y up, -z ahead), and the turn from those axes to the stars': of the
   * picture (`far`), as the opening's shader sets them, or of this world's sky.
   */
  const skyOf = far => {
    const { view } = arch, turn = lens.getWorldQuaternion(new Q()), in_ = turn.clone().invert(), back = far ? view.turn.clone().transpose() : null
    const seen = d => { const a = new V(d[0], d[1], d[2]); if (back) a.applyMatrix3(back); return a.applyQuaternion(in_).toArray() }
    const sun = (far ? view.uOpenSun : dome.sunDirection).value.toArray()
    const bodies = (far ? view.planets.bodies : env.celestialBodies).map(b => ({ id: b.id, up: Math.asin(b.direction[1]) * deg, radius: b.radius, at: seen(b.direction) }))
    bodies.push({ id: SUN, up: Math.asin(Math.max(-1, Math.min(1, sun[1]))) * deg, radius: SUN_WIDE, at: seen(sun) })
    const x = new V(1, 0, 0).applyQuaternion(turn), y = new V(0, 1, 0).applyQuaternion(turn), z = new V(0, 0, 1).applyQuaternion(turn)
    const stars = far ? view.uStarTurn.value.clone() : new M().set(...window.__miraTerminator.starFrame)
    return { bodies, stars: list(stars.multiply(new M().set(x.x, y.x, z.x, x.y, y.y, z.y, x.z, y.z, z.z))) }
  }
  /** What the frame just drawn is made of. The eye by the ring's own axes: out, to the right, up, and which way it looks. */
  const look = far => {
    const { p, n } = arch.standing.pose, size = mira.terrain.wrapSize ?? 0, near = d => (size > 0 ? d - Math.round(d / size) * size : d), at = lens.getWorldPosition(new V()), to = lens.getWorldDirection(new V())
    const dx = near(at.x - p[0]), dz = near(at.z - p[2]), P = lens.projectionMatrix.elements
    return {
      time: performance.now(), recipe: mira.planets.currentPlanet().id, far: far ? skyOf(true) : null, real: skyOf(false), P: [P[0], P[5]], at: at.toArray(), turn: lens.getWorldQuaternion(new Q()).toArray(),
      eye: [dx * n[0] + dz * n[2], dx * n[2] - dz * n[0], at.y - p[1] + HALF], way: [to.x * n[0] + to.z * n[2], to.x * n[2] - to.z * n[0], to.y],
    }
  }
  /** Whether the stone of the ring that stands is clear of that way, seen from where a picture was taken. */
  const pastRing = ({ eye }, d, r) => { const { n } = arch.standing.pose, side = Math.sign(eye[0]); return pastStone(RING, [Math.abs(eye[0]), eye[1], eye[2]], [-(d.x * n[0] + d.z * n[2]) * side, d.x * n[2] - d.z * n[0], d.y], r) }
  /** Where on the screen, pixels, something stands that way from the camera; null behind it. */
  const spot = ([x, y, z], { P }, w, h) => (z < -1e-3 ? [w / 2 * (1 - x / z * P[0]), h / 2 * (1 + y / z * P[1])] : null)
  /** What stage.sheet and the FRAME lines read of a picture. */
  const about = ({ far, real, P, recipe }) => {
    const { width: w, height: h } = canvas(), { bodies } = far ?? real
    return { level: game.quality.governor.level, recipe, sun: bodies.find(b => b.id === SUN).up, planets: bodies.filter(b => b.id !== SUN && !b.id.includes(':')).map(b => { const at = spot(b.at, { P }, w, h), x = at ? at[0] / w * 2 - 1 : 9, y = at ? 1 - at[1] / h * 2 : 9; return { id: b.id, up: b.up, x, y, wide: Math.tan(b.radius) * P[1] * h, seen: b.up > 0 && Math.abs(x) < 0.95 && Math.abs(y) < 0.95 } }) }
  }

  /** The eye held by whichever ring stands: metres before it on one side (1 the front) and to the right of its middle, over its deck, `round` degrees to the right of straight in and `up`. */
  stage.byRing = ({ side, out, across, over, fov, round = 0, up = 0 }) => {
    stage.pose = () => {
      const pose = arch.standing?.pose
      if (!pose) return null
      const { p, n } = pose, ix = -n[0] * side, iz = -n[2] * side, c = Math.cos(up / deg), a = Math.cos(round / deg) * c, b = Math.sin(round / deg) * c
      const eye = new V(p[0] - ix * out - iz * across, p[1] - HALF + over, p[2] - iz * out + ix * across)
      // Looked at from no further than two metres: what is far off is drawn lower the higher the ground, and the eye is to be the same on both worlds.
      return { eye, target: eye.clone().add(new V(ix * a - iz * b, Math.sin(up / deg), iz * a + ix * b).multiplyScalar(2)), fov }
    }
  }
  /** The next world's hour: from now on it goes on from `hour` as the game has it go, or with `still` it stands. */
  stage.farHour = async (hour, still = false) => {
    const by = hour - own(arch.selection())
    arch.options.hour = still ? () => hour : d => (((own(d) + by) % 24) + 24) % 24
    arch.light.sun = null; arch.light.next = 0
    // That sky goes on between two looks as fast as it last went, and hours apart is no pace: once it has the new hour, it is as if it had none before.
    await stage.frames(2)
    arch.view.planets.told.hour = NaN
  }
  /** Nothing of the next world's land, as coarse as its hills' shade has it, before the sky that way. */
  const openFar = d => {
    const { shadeLand: land, farEye: eye, farRadius: round } = arch.view
    if (!land) return true
    const n = Math.round(Math.sqrt(land.heights.length)), cell = v => (((Math.floor((v / land.size + 0.5) * n) % n) + n) % n)
    for (let far = 20; far < 900; far *= 1.06) if (land.heights[cell(eye.z + d[2] * far) * n + cell(eye.x + d[0] * far)] - far * far / 2 / round > eye.y + d[1] * far) return false
    return true
  }
  /** That sky at each of these hours, by the ring's own axes: degrees to the right of straight in, and up. */
  stage.skies = async (hours, side) => {
    const told = [], { n } = arch.standing.pose, ix = -n[0] * side, iz = -n[2] * side
    for (const hour of hours) {
      await stage.farHour(hour, true)
      await stage.frames(2)
      const { view } = arch, back = view.turn.clone().transpose()
      const by = d => { const a = new V(d[0], d[1], d[2]).applyMatrix3(back); return { round: Math.atan2(a.z * ix - a.x * iz, a.x * ix + a.z * iz) * deg, up: Math.asin(Math.max(-1, Math.min(1, a.y))) * deg, open: openFar(d) } }
      told.push({ hour, sun: by(view.uOpenSun.value.toArray()), planets: view.planets.bodies.filter(b => !b.id.includes(':')).map(b => ({ id: b.id, wide: b.radius * 2 * deg, lit: b.phase, ...by(b.direction) })) })
    }
    return told
  }

  /**
   * Through the ring by the game's own stick, from `side` of it. The last frame that is all picture is kept, then one half way over and
   * the first with nothing left of the picture, and what each was made of.
   */
  stage.cross = ({ name, side, speed, limit }) => new Promise(resolve => {
    const begun = performance.now(), told = { before: null, after: null, held: null, late: false }, input = game.input.external, transit = mira.archTransit
    let phase = 'in', looked = 0, half = false
    const tick = () => {
      const now = performance.now()
      if (arch.standing) stage.steer(arch.standing.pose, -side, speed)
      if (phase === 'in' && transit.arriving) phase = 'held'
      if (phase === 'held' && transit.arriving) {
        // Every frame once the ground there stands, for any of them may be the last; before that the camera is still on this world.
        const ground = transit.crossing?.groundAt > 0
        if (arch.standing && (ground || now - looked > 250)) { looked = now; told.before = { ...look(true), ground }; shots.keep(`${name}-before`, about(told.before)) }
      } else if (phase === 'held') { phase = 'giving'; told.held = transit.lastHold }
      const { view } = arch
      if (phase === 'giving' && view?.isReleasing && !half && view.uDissolve.value >= 0.5) { half = true; shots.take(`${name}-mid`, about(look(true))) }
      const done = phase === 'giving' && !view?.isReleasing && !!arch.standing
      told.late = !done && now - begun > limit
      if (!done && !told.late) return
      if (done) { told.after = look(false); shots.take(`${name}-after`, about(told.after)) }
      shots.after.splice(shots.after.indexOf(tick), 1)
      input.x = 0; input.y = 0; input.brakes = true
      resolve(told)
    }
    shots.after.push(tick)
  })

  /** Both pictures of a crossing against each other, thing by thing. */
  stage.compare = async (name, { before, after }, round) => {
    const [a, b] = await Promise.all(['before', 'after'].map(async n => { const p = shots.pictures.find(q => q.name === `${name}-${n}`); await p.ready; if (!p.bitmap) throw new Error(`no picture ${name}-${n}: ${p.error}`); return tools.lightOf(p.bitmap) }))
    const { w, h } = a, scale = before.P[1] * h / 2, inFrame = at => !!at && at[0] > 0 && at[1] > 0 && at[0] < w && at[1] < h
    /** Pixels from one way to another: on the screen where both are on it, and by the angle where they are not. */
    const apart = (p, q) => { const s = spot(p, before, w, h), t = spot(q, before, w, h); return inFrame(s) && inFrame(t) ? Math.hypot(s[0] - t[0], s[1] - t[1]) : new V(...p).angleTo(new V(...q)) * scale }
    const turn = new Q(...after.turn), eye = after.at, { terrain } = mira
    /** Open sky that way in the world now on show: higher than four degrees, clear of the ring's stone and over all its land, which is drawn round the planet. */
    const open = (at, r = 0) => {
      const d = new V(...at).normalize().applyQuaternion(turn)
      if (d.y < 0.07 || !pastRing(after, d, r)) return false
      for (let far = 15; far < 900; far *= 1.06) if (terrain.heightAt(eye[0] + d.x * far, eye[2] + d.z * far) - far * far / 2 / round > eye[1] + d.y * far) return false
      return true
    }
    const same = before.real && before.ground && before.recipe === after.recipe
    const row = (id, up, radius, was, there, is, half) => {
      const at = spot(was, before, w, h), to = is && spot(is, after, w, h), r = Math.tan(radius) * scale, shown = inFrame(at) && open(was, radius), drawn = !shown ? null : half ? tools.moved(a, b, at[0], at[1], half) : tools.starMoved(a, b, at[0], at[1])
      // The sky's own turn from the one frame to the other, where that world's sky was already worked out in the first.
      const own = there && is ? apart(there, is) : 0, from = there && spot(there, before, w, h), left = drawn && from && to ? Math.hypot(drawn.dx - (to[0] - from[0]), drawn.dy - (to[1] - from[1])) : drawn ? Math.hypot(drawn.dx, drawn.dy) : null
      return { id, up, r, at, to, shown, moved: is ? apart(was, is) : null, own, jump: there ? apart(was, there) : is ? apart(was, is) : null, drawn: drawn && { by: Math.hypot(drawn.dx, drawn.dy), left, like: drawn.like }, light: shown ? [tools.beside(a, ...at, r), to && tools.beside(b, ...to, r)] : null }
    }
    const find = (sky, id) => sky?.bodies.find(q => q.id === id)?.at ?? null
    const rows = before.far.bodies.filter(q => q.up + q.radius * deg > 0).map(q => row(q.id, q.up, q.radius, q.at, same ? find(before.real, q.id) : null, find(after.real, q.id), Math.round(Math.min(160, Math.max(8, Math.tan(q.radius) * scale * 1.15 + 4)))))
    const gone = after.real.bodies.filter(q => q.up > 0 && !find(before.far, q.id)).map(q => q.id)
    // Three bright stars with none beside them, found in the first picture: by the stars' own axes there, and from them back to where the world's sky has the same three.
    const m = v => new M().fromArray(v), ray = (x, y) => new V((x / w * 2 - 1) / before.P[0], (1 - y / h * 2) / before.P[1], -1).normalize()
    const clearOf = (x, y) => rows.every(q => !q.at || Math.hypot(x - q.at[0], y - q.at[1]) > q.r * 1.5 + 30)
    const later = was => { const star = was.clone().applyMatrix3(m(before.far.stars)); return sky => star.clone().applyMatrix3(m(sky.stars).transpose()).toArray() }
    const lone = (x, y) => { const to = spot(later(ray(x, y))(after.real), after, w, h); return tools.alone(a, x, y) && !!to && tools.alone(b, ...to) }
    const stars = tools.points(a, (x, y) => clearOf(x, y) && open(ray(x, y).toArray()) && lone(x, y), 3).map((s, i) => {
      const was = ray(s.x, s.y), at = later(was)
      return { ...row(`star ${i + 1}`, Math.asin(was.clone().applyQuaternion(turn).y) * deg, 0.0005, was.toArray(), same ? at(before.real) : null, at(after.real), 0), over: s.over }
    })
    return { w, h, rows: [...rows, ...stars], gone, same, seen: rows.filter(q => q.id !== SUN && q.light?.every(l => l && Math.max(Math.abs(l.disc - l.sky), Math.abs(l.lit - l.sky)) >= SEEN)).map(q => q.id) }
  }
  /** Pictures side by side in one, as a PNG. */
  stage.both = async names => {
    const pictures = names.map(n => shots.pictures.find(p => p.name === n)).filter(Boolean)
    await Promise.all(pictures.map(p => p.ready))
    const { width: w, height: h } = pictures[0].bitmap, sheet = new OffscreenCanvas(w * pictures.length + 8 * (pictures.length - 1), h), ink = sheet.getContext('2d')
    pictures.forEach((p, i) => ink.drawImage(p.bitmap, i * (w + 8), 0))
    const bytes = new Uint8Array(await (await sheet.convertToBlob({ type: 'image/png' })).arrayBuffer())
    let text = ''
    for (let i = 0; i < bytes.length; i += 0x8000) text += String.fromCharCode(...bytes.subarray(i, i + 0x8000))
    return btoa(text)
  }
  /** The low sun in the opening: where its disc is, how far that is from the sun its glow was made for, and whether it is clear of the stone and of land. */
  stage.lowSun = async name => {
    const { view } = arch, to = look(true), { width: w, height: h } = canvas(), sun = to.far.bodies.find(b => b.id === SUN), at = spot(sun.at, to, w, h), disc = view.uOpenSun.value, glow = new V(...view.dayNow.at.sun)
    const p = shots.pictures.find(q => q.name === name); await p.ready
    return { at, w, h, up: sun.up, off: disc.angleTo(glow) * deg, px: disc.angleTo(glow) * to.P[1] * h / 2, clear: pastRing(to, disc.clone().applyMatrix3(view.turn.clone().transpose()), SUN_WIDE) && openFar(disc.toArray()), light: at && p.bitmap ? tools.beside(tools.lightOf(p.bitmap), ...at, Math.tan(SUN_WIDE) * to.P[1] * h / 2) : null }
  }
}

/** In the page, after installPair: `stage.ground`, the same pixels of two pictures against each other, by how far off the land in them lies. */
function installGround() {
  const { mira, __stage: stage, __archShots: shots } = window, { terrain, worldArch: arch } = mira, V = mira.game.camera.position.constructor, Q = mira.game.camera.quaternion.constructor
  const BINS = [8, 15, 30, 60, 100, 150, 300, 900]
  stage.ground = async (name, { before, after }, round) => {
    const pixels = async n => {
      const p = shots.pictures.find(q => q.name === `${name}-${n}`); await p.ready
      if (!p.bitmap) throw new Error(`no picture ${name}-${n}: ${p.error}`)
      const { width: w, height: h } = p.bitmap, ink = new OffscreenCanvas(w, h).getContext('2d', { willReadFrequently: true })
      ink.drawImage(p.bitmap, 0, 0)
      return { w, h, data: ink.getImageData(0, 0, w, h).data }
    }
    const [a, b] = [await pixels('before'), await pixels('after')], { w, h } = a, turn = new Q(...after.turn), back = turn.clone().invert(), eye = after.at
    const { p, n } = arch.standing.pose, size = terrain.wrapSize ?? 0, near = d => (size > 0 ? d - Math.round(d / size) * size : d)
    const car = mira.player.object.position, c = new V(near(car.x - eye[0]), car.y - eye[1], near(car.z - eye[2])).applyQuaternion(back), carAt = [-c.x / c.z * after.P[0], -c.y / c.z * after.P[1]], carWide = c.z < 0 ? 4 / -c.z * after.P[1] : 0
    const rows = new Map()
    for (let j = 4; j < h; j += 4) for (let i = 4; i < w; i += 4) {
      const x = i / w * 2 - 1, y = 1 - j / h * 2
      if (Math.hypot((x - carAt[0]) * after.P[1] / after.P[0], y - carAt[1]) < carWide) continue
      const d = new V(x / after.P[0], y / after.P[1], -1).normalize().applyQuaternion(turn), flat = Math.hypot(d.x, d.z), rise = d.y / flat
      let far = 2, last = 2
      const over = s => eye[1] + rise * s + (Number.isFinite(round) ? s * s / 2 / round : 0) - terrain.heightAt(eye[0] + d.x / flat * s, eye[2] + d.z / flat * s)
      while (far < 900 && over(far) > 0) { last = far; far *= 1.03 }
      let called = 'the sky'
      if (far < 900) {
        for (let k = 0; k < 6; k++) { const half = (last + far) / 2; if (over(half) > 0) last = half; else far = half }
        const px = eye[0] + d.x / flat * far, pz = eye[2] + d.z / flat * far, dx = near(px - p[0]), dz = near(pz - p[2]), out = dx * n[0] + dz * n[2], side = dx * n[2] - dz * n[0]
        // The deck and its ramps, in this world's own stone.
        if (Math.abs(out) < 24 && Math.abs(side) < 15) continue
        const k = BINS.findIndex(v => far < v)
        called = `${k > 0 ? BINS[k - 1] : 0} to ${BINS[k]} m${terrain.liquidKindAt(px, pz) ? ', liquid' : ''}`
      } else if (d.y < 0.01) continue
      const r = rows.get(called) ?? { called, n: 0, a: [0, 0, 0], b: [0, 0, 0], la: 0, lb: 0, ka: 0, kb: 0 }, at = (j * w + i) * 4, light = q => q.data[at] * 0.2126 + q.data[at + 1] * 0.7152 + q.data[at + 2] * 0.0722, [l, m] = [light(a), light(b)]
      for (let k = 0; k < 3; k++) { r.a[k] += a.data[at + k]; r.b[k] += b.data[at + k] }
      r.n++; r.la += l; r.ka += l * l; r.lb += m; r.kb += m * m
      rows.set(called, r)
    }
    const wide = (sum, squares, n) => Math.sqrt(Math.max(0, squares / n - (sum / n) ** 2))
    return {
      seed: mira.params.get('world.seed').value, exposure: mira.game.renderer.toneMappingExposure,
      rows: [...rows.values()].filter(r => r.n >= 60).sort((q, r) => parseFloat(q.called) - parseFloat(r.called) || 0).map(r => ({ called: r.called, n: r.n, a: r.a.map(v => v / r.n), b: r.b.map(v => v / r.n), sa: wide(r.la, r.ka, r.n), sb: wide(r.lb, r.kb, r.n) })),
    }
  }
}

/**
 * Of a sky hour by hour (`stage.skies`), the hour, where before the ring to stand and the way to look, degrees to the right of straight in and up, with
 * the most in the frame: planets over the land and clear of the stone, large and lit before small, and with `sunny` the sun as well. Whatever it counts is there
 * for the next `ahead` of those hours too, for that world's clock runs on while the car drives in. Null when no hour with the sun between `from` and `to` has one.
 */
function pickFrame(skies, { from, to, sunny = false, planets = true, places = EYE.places }, fov, aspect, ahead = 0) {
  const rad = Math.PI / 180, tall = Math.tan(fov / 2 * rad) * 0.86, wide = tall * aspect
  const way = b => { const c = Math.cos(b.up * rad); return [c * Math.cos(b.round * rad), c * Math.sin(b.round * rad), Math.sin(b.up * rad)] }
  let best = null
  for (const [i, { hour, sun, planets: all }] of skies.entries()) {
    /** Where the same thing stands in this hour and those after it. */
    const through = b => Array.from({ length: ahead + 1 }, (_, k) => { const s = skies[(i + k) % skies.length]; return b === sun ? s.sun : s.planets.find(q => q.id === b.id) })
    if (sun.up < from || sun.up > to || (sunny && !planets && !sun.open)) continue
    for (const [out, across] of places) {
      const clear = b => !!b && b.open && pastStone(RING, [out, across, EYE.over], way(b), (b.wide ?? 1) / 2 * rad), there = planets ? all.filter(b => through(b).every(q => clear(q) && q.up > 4.5)) : [], light = sunny && through(sun).every(clear)
      if (planets ? !there.length : !light) continue
      // The opening stays in the picture's side at least: out of view the arch no longer follows the next world's sun, and a driver has it before them.
      const most = Math.min(90, Math.floor((Math.atan(Math.tan(fov / 2 * rad) * aspect) + Math.atan(RING.inner / (out + RING.deep))) / rad / 5 - 3) * 5)
      for (let round = -most; round <= most; round += 5) for (let up = 0; up <= 24; up += 4) {
        /** How far out it stands, 0 in the middle and 1 where its rim comes to the frame's margin. */
        const at = b => {
          const a = (b.round - round) * rad, y = Math.sin(b.up * rad), c = Math.cos(b.up * rad), z = c * Math.cos(a), ahead = z * Math.cos(up * rad) + y * Math.sin(up * rad), rim = Math.tan((b.wide ?? 1) / 2 * rad)
          return ahead > 0.1 ? Math.max((Math.abs(c * Math.sin(a) / ahead) + rim) / wide, (Math.abs((y * Math.cos(up * rad) - z * Math.sin(up * rad)) / ahead) + rim) / tall) : 9
        }
        const held = there.filter(b => through(b).every(q => at(q) < 1)), sunIn = light && through(sun).every(q => at(q) < 1)
        if (planets ? !held.length : !sunIn) continue
        const score = held.reduce((n, b) => n + 3 + Math.min(4, b.wide) * (0.3 + b.lit) - at(b), 0) + (sunIn ? 4 - at(sun) : 0) - Math.abs(round) / 25 - up / 40 + out / 10 - Math.abs(across) / 20
        if (!best || score > best.score) best = { score, hour, out, across, round, up, sun, sunIn, planets: held.map(b => b.id) }
      }
    }
  }
  return best
}

/**
 * In the driver's page of first-drive.mjs, before anything of the game: when the map colours were baked, and every frame over
 * 33 ms with its spans, read out while nobody crosses. A bake may hide in a shorter frame, so it is counted where it is kept.
 * And at every frame drawn, which planets have no map. `work.sky.draws` holds for each: the time, what it showed (0 this world,
 * 1 a cover over all, 2 the picture of the next, 3 the next itself), and how many planets had none anywhere, over the horizon
 * and in the frame, then how many were over the horizon and in the frame at all.
 */
function countWork(readSky) {
  // The film capture steps the page's clock. This one stays the wall's.
  const clock = performance.now.bind(performance)
  const work = (window.__ownWork = { bakes: [], frames: [], lost: 0, cursor: 0, error: null, read: () => {}, sky: { draws: [], plain: {}, painted: null, before: [], shown: null, deepest: null, phone: null, level: null, levels: [] } })
  const watchSky = mira => {
    const { game, shell, archTransit: transit, terrain } = mira, { dome, planets } = readSky(mira), { sky } = work, draw = game.drawPresentedWorld
    let crossed = false
    const note = () => {
      if (!shell.playing || shell.transitioning) return
      const at = clock(), list = planets(), picture = transit.arriving || transit.drivingOn, { governor } = game.quality
      crossed ||= picture
      const shows = shell.qualityVeil ? 1 : picture ? 2 : crossed ? 3 : 0, bare = list.filter(b => !b.map), up = list.filter(b => b.up > 0), seen = up.filter(b => b.seen)
      sky.phone = governor.mobile; sky.level = governor.level
      if (!sky.levels.includes(governor.level)) sky.levels.push(governor.level)
      sky.draws.push([at, shows, bare.length, bare.filter(b => b.up > 0).length, bare.filter(b => b.seen).length, up.length, seen.length])
      for (const b of bare) { const was = (sky.plain[b.id] ??= { frames: 0, from: at, to: at }); was.frames++; was.to = at }
      if (!bare.length && dome.skyPlanetAtlas.toCome?.length === 0) sky.painted ??= at
      if (shows === 0) sky.before = seen
      if (shows !== 3) return
      sky.shown ??= seen
      const car = mira.player, { x, y, z } = car.object.position
      sky.deepest = Math.max(sky.deepest ?? -Infinity, terrain.heightAt(x, z) - (y - car.restHeight()))
    }
    game.drawPresentedWorld = function (...args) {
      const out = draw.apply(this, args)
      try { note() } catch (error) { work.error ??= String(error?.stack ?? error) }
      return out
    }
  }
  const start = () => {
    const { mira } = window
    if (!mira?.terrain || !mira.game?.readLongFrames || !mira.archTransit || !mira.player || !mira.shell) { requestAnimationFrame(start); return }
    try { watchSky(mira) } catch (error) { work.error = String(error?.stack ?? error) }
    if ('mapGrid' in mira.terrain) {
      let grid = mira.terrain.mapGrid
      Object.defineProperty(mira.terrain, 'mapGrid', { configurable: true, enumerable: true, get: () => grid, set: made => { grid = made; if (made) work.bakes.push(performance.now()) } })
    } else work.error = 'the terrain keeps no map colours where this looks for them'
    work.read = () => {
      const got = mira.game.readLongFrames(work.cursor)
      work.cursor = got.cursor; work.lost += got.lost
      for (const f of got.frames) work.frames.push({ at: f.startMs, ms: f.intervalMs, loop: f.callbackMs, spans: f.spans, scripts: f.browserEntries.flatMap(e => e.scripts ?? []) })
    }
    setInterval(() => {
      const since = mira.archTransit.lastHold?.startedAt
      if (!mira.archTransit.arriving && !(since !== undefined && performance.now() < since + 12000)) work.read()
    }, 4000)
  }
  requestAnimationFrame(start)
}

/**
 * In the page, for `worlds`: what stands of Fire's ash plates and of Ice's leads, ice and bears, read off the running game, and pictures of them.
 */
function installWorlds() {
  const { __stage: stage, __archShots: shots, mira } = window, { game, terrain } = mira, lens = game.camera, V = lens.position.constructor
  const near = (d, size = terrain.data.size) => d - Math.round(d / size) * size, round = v => Math.round(v * 100) / 100
  const inScene = o => { for (; o; o = o.parent) if (o === game.scene) return true; return false }
  const chime = () => game.systems.find(s => s.root?.name === 'chime-plates')

  /** The shape a plate is drawn with near by, as a box in the world. */
  const boxOf = ({ plate: { near: mesh } }) => {
    if (!mesh.geometry.boundingBox) mesh.geometry.computeBoundingBox()
    mesh.updateWorldMatrix(true, false)
    return mesh.geometry.boundingBox.clone().applyMatrix4(mesh.matrixWorld)
  }
  /**
   * The middle of a plate's ash face as it is drawn, and its own right and ahead, in the world. There the texture coordinate is the place on
   * the plate (chime/look.ts), the same each way from the middle, so each one's weight over the places gives its axis.
   */
  const faceOf = ({ plate: { near: mesh } }) => {
    const { position, uv } = mesh.geometry.attributes, middle = new V(), right = new V(), ahead = new V(), at = new V()
    let count = 0
    for (let i = 0; i < uv.count; i++) {
      const a = uv.getX(i), b = uv.getY(i)
      if (Math.max(Math.abs(a), Math.abs(b)) > 0.8) continue
      at.fromBufferAttribute(position, i)
      middle.add(at); right.addScaledVector(at, a); ahead.addScaledVector(at, b); count++
    }
    mesh.updateWorldMatrix(true, false)
    return { middle: middle.divideScalar(count).applyMatrix4(mesh.matrixWorld), right: right.transformDirection(mesh.matrixWorld), ahead: ahead.transformDirection(mesh.matrixWorld) }
  }
  /** Degrees between two directions. */
  const apartBy = (a, b) => Math.acos(Math.max(-1, Math.min(1, a.dot(b)))) * 180 / Math.PI
  // Older comparison builds have a single collider for both sheet and slopes.
  const iceSolids = () => Array.isArray(terrain.ice) ? terrain.ice : terrain.ice ? [terrain.ice] : []
  const plates = () => {
    const { standing, root, solids, court } = chime(), is = (a, b) => typeof a === 'number' && Math.abs(a - b) < 1e-3
    // Current plates stand on a single cylinder. Older comparison builds have a slab and a foot.
    const drums = Array.isArray(solids)
    let slabs = 0, feet = 0
    // A slab and a foot have a size of their own (chime/ChimePlates.ts), so one that another world left behind is counted too.
    game.world.forEachCollider(c => {
      if (drums) {
        // Half of the table and skirt together, with the radii of the row and court drums (chime/sites.ts).
        if (is(c.halfHeight(), (0.77 + 2) / 2) && [1.2, 1.4, 1.45, 2.42].some(r => is(c.radius(), r))) slabs++
        return
      }
      const half = c.halfExtents()
      if (half) slabs += is(half.x, 1.14) && is(half.y, 0.06) && is(half.z, 1.14)
      else feet += is(c.halfHeight(), 0.21) && is(c.radius(), 0.5)
    })
    const list = standing.map(s => {
      const box = boxOf(s), middle = box.getCenter(new V()), half = box.getSize(new V()).multiplyScalar(0.5)
      const colliders = drums ? [solids[s.site]?.[s.index]] : s.colliders
      const live = colliders.filter(c => c?.isValid()), slab = drums ? live[0] : live.find(c => c.halfExtents()), foot = live.find(c => c !== slab), face = faceOf(s)
      const way = (c, x, y, z) => new V(x, y, z).applyQuaternion(c.rotation())
      // How far the top of the slab's middle lies from the drawn face's, and how far the slab is turned from it; the foot is round and stands upright.
      const up = slab && way(slab, 0, drums ? slab.halfHeight() : slab.halfExtents().y, 0), at = slab?.translation()
      const beside = slab ? Math.hypot(near(at.x + up.x - face.middle.x), at.y + up.y - face.middle.y, near(at.z + up.z - face.middle.z)) : Infinity
      // A cylinder is symmetric about its vertical axis.
      const turned = drums && slab ? apartBy(way(slab, 0, 1, 0), new V(0, 1, 0)) : slab && foot ? Math.max(apartBy(way(slab, 1, 0, 0), face.right), apartBy(way(slab, 0, 0, 1), face.ahead), apartBy(way(foot, 0, 1, 0), new V(0, 1, 0))) : Infinity
      // How far the middle of a solid lies outside the shape.
      const off = live.map(c => { const t = c.translation(); return Math.max(Math.abs(near(t.x - middle.x)) - half.x, Math.abs(t.y - middle.y) - half.y, Math.abs(near(t.z - middle.z)) - half.z) })
      return { at: [s.x, s.y, s.z].map(round), site: s.site, there: inScene(s.plate.near), solid: live.length === (drums ? 1 : 2) && live.every(c => c.isEnabled()), off: live.length ? Math.max(...off) : Infinity, beside, turned }
    })
    return { list, kept: root.children.filter(child => child !== court?.group).length, drums, slabs, feet, ice: iceSolids().length > 0, leads: terrain.leads.plan.count }
  }

  const sea = () => terrain.iceSurfaceLevel
  /** The leads' pieces, `[x, z, x, z, r]`, the second end in the image of the world nearest the first. */
  const pieces = () => { const { caps, count } = terrain.leads.plan; return Array.from({ length: count }, (_, i) => { const [ax, az, bx, bz, r] = caps.subarray(i * 5, i * 5 + 5); return [ax, az, ax + near(bx - ax), az + near(bz - az), r] }) }
  /** Metres from a place to the nearest edge of a lead, less than none inside one; and the nearest place on its middle, in the image nearest the place. */
  const leadBy = (x, z, all) => {
    let best = { edge: Infinity }
    for (const [ax, az, bx, bz, r] of all) {
      const px = near(x - ax), pz = near(z - az), vx = bx - ax, vz = bz - az, t = Math.max(0, Math.min(1, (px * vx + pz * vz) / (vx * vx + vz * vz || 1)))
      const dx = vx * t - px, dz = vz * t - pz, edge = Math.hypot(dx, dz) - r
      if (edge < best.edge) best = { edge, x: x + dx, z: z + dz, r }
    }
    return best
  }
  /** How high over the sea the solid ice is at a place, asked of the physics' own ice; far under it where there is none. */
  const iceAt = (x, z) => {
    const by = 20, cx = terrain.colliderX, cz = terrain.colliderZ
    // A vertical ray on a four metre grid line can slip between two solid cells.
    // Leads and bear tracks can land exactly on those lines too.
    const inside = (d, offset) => Math.abs(d - Math.round(d / 4) * 4) < 0.01 ? d + offset : d
    const ray = { origin: { x: cx + inside(near(x - cx), 0.37), y: sea() + by, z: cz + inside(near(z - cz), 0.63) }, dir: { x: 0, y: -1, z: 0 } }
    let top = -400
    for (const solid of iceSolids()) {
      const far = solid.castRay(ray, 400, true)
      if (far >= 0) top = Math.max(top, by - far)
    }
    return top
  }
  const ice = () => {
    const all = pieces(), { size } = terrain.data, open = { asked: 0, water: 0, holes: 0 }, whole = { asked: 0, dry: 0, solid: 0, worst: 0 }
    for (const [ax, az, bx, bz] of all) for (const t of [0, 0.5, 1]) {
      const x = near(ax + (bx - ax) * t), z = near(az + (bz - az) * t)
      open.asked++; open.water += terrain.liquidKindAt(x, z) === 'water'; open.holes += iceAt(x, z) < -0.3
    }
    // Over the sea and well away from every lead, their ragged edges and the ice's own four metre grid.
    for (let i = 0; i < 40; i++) for (let j = 0; j < 40; j++) {
      const x = (i + 0.5) / 40 * size - size / 2, z = (j + 0.5) / 40 * size - size / 2
      if (terrain.sampler.heightAt(x, z) > sea() - 2 || leadBy(x, z, all).edge < 14) continue
      const off = Math.abs(iceAt(x, z))
      whole.asked++; whole.dry += terrain.liquidKindAt(x, z) === null; whole.solid += off < 0.05; whole.worst = Math.max(whole.worst, off)
    }
    const solids = iceSolids()
    return { awake: solids.length > 0 && solids.every(s => s.isEnabled()), pieces: all.length, sum: round(all.flat().reduce((a, b) => a + b, 0)), open, whole }
  }

  const residents = () => terrain.fauna?.glacial ?? null
  /** The eye goes to each group's home first: a bear is only put in its place with somebody near. */
  const bears = async () => {
    const life = residents(), all = pieces(), told = []
    for (const [group, home] of (life?.plans.bears ?? []).entries()) {
      if (!home) continue
      const y = Math.max(terrain.heightAt(home.x, home.z), sea())
      stage.pose = () => ({ eye: new V(home.x + 25, y + 35, home.z + 25), target: new V(home.x, y, home.z), fov: 50 })
      await stage.frames(40)
      for (const one of life.residents.bears.filter(b => b.group === group)) {
        const { pose: { x, y, z }, member: { legs } } = one, on = terrain.sampler.heightAt(x, z) > sea() ? 'land' : 'ice'
        let asked = 0, wet = 0
        for (const { path } of legs) for (let i = 0; i < path.n; i += 2) { asked++; wet += terrain.liquidKindAt(path.x[i], path.z[i]) === 'water' }
        told.push({ bear: `${group + 1}.${one.index + 1}`, home: [home.x, home.z].map(round), on, over: round(y - terrain.heightAt(x, z)), water: terrain.liquidKindAt(x, z), ice: on === 'ice' ? round(iceAt(x, z)) : null, lead: round(leadBy(x, z, all).edge), asked, wet })
      }
    }
    return told
  }

  // ---- Pictures ----

  const grab = async name => {
    let found
    stage.wanted.push(name)
    for (let i = 0; i < 300 && !(found = shots.pictures.find(p => p.name === name)); i++) await stage.frames(1)
    await found?.ready
    if (!found?.bitmap) throw new Error(`no picture for ${name}: ${found?.error ?? 'nothing was drawn'}`)
    return found
  }
  const drop = picture => { shots.pictures.splice(shots.pictures.indexOf(picture), 1); picture.bitmap.close() }
  const colours = ({ bitmap: b }) => { const ink = new OffscreenCanvas(b.width, b.height).getContext('2d', { willReadFrequently: true }); ink.drawImage(b, 0, 0); return ink.getImageData(0, 0, b.width, b.height).data }
  /** No ground and nothing solid between an eye and a place but what stands there. */
  const sight = (eye, to) => {
    const NO_SENSORS = 8, way = new V(to.x - eye.x, to.y - eye.y, to.z - eye.z), far = way.length()
    way.divideScalar(far)
    for (let at = 1; at < far - 1; at += 0.5) if (terrain.heightAt(eye.x + way.x * at, eye.z + way.z * at) > eye.y + way.y * at) return false
    return !game.world.castRay({ origin: eye, dir: way }, Math.max(0.1, far - 3), true, NO_SENSORS)
  }
  /**
   * A picture, and how many pixels of it each of `things` is. Its `root` (or just the children matching `only`) is taken out of the scene and
   * put back, and a pixel is the thing's when it changes both ways and is then as it was. `places()`: a box for each one of them; without, all of it.
   */
  const picture = async (name, view) => {
    const life = residents(), update = life?.update
    // Keep the same clock reading for every twin. The animals still react to the camera.
    let held
    if (life) life.update = seconds => update.call(life, held ??= seconds)
    try { return await twins(name, view) } finally { if (life) life.update = update }
  }
  const twins = async (name, { eye, target, things }) => {
    stage.pose = () => ({ eye, target, fov: 50 })
    await stage.frames(45)
    const first = await grab(name), { width: w, height: h } = first.bitmap, without = []
    const rects = things.map(({ places }) => places?.().map(({ min, max }) => {
      const corners = [0, 1, 2, 3, 4, 5, 6, 7].map(i => new V(i & 1 ? max.x : min.x, i & 2 ? max.y : min.y, i & 4 ? max.z : min.z).project(lens)), xs = corners.map(c => (c.x + 1) / 2 * w), ys = corners.map(c => (1 - c.y) / 2 * h)
      const within = (v, most) => Math.round(Math.max(0, Math.min(most, v)))
      return corners.some(c => c.z > 1) ? [0, 0, 0, 0] : [within(Math.min(...xs), w), within(Math.min(...ys), h), within(Math.max(...xs), w), within(Math.max(...ys), h)]
    }) ?? [[0, 0, w, h]])
    for (const [i, { root, only }] of things.entries()) {
      const hidden = only ? root.children.filter(only) : [root], parent = only ? root : root.parent
      if (!hidden.length) rects[i] = rects[i].map(() => [0, 0, 0, 0])
      for (const part of hidden) part.removeFromParent()
      try { await stage.frames(16); without.push(await grab(`${name}-without-${i}`)) } finally { for (const part of hidden) parent.add(part) }
    }
    await stage.frames(16)
    const again = await grab(`${name}-again`), a = colours(first), c = colours(again)
    const apart = (p, q, i) => Math.max(Math.abs(p[i] - q[i]), Math.abs(p[i + 1] - q[i + 1]), Math.abs(p[i + 2] - q[i + 2]))
    const seen = things.map((_, k) => {
      const b = colours(without[k])
      return rects[k].map(([x0, y0, x1, y1]) => {
        let count = 0
        for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const i = (y * w + x) * 4, by = Math.min(apart(a, b, i), apart(c, b, i)); if (by > 12 && apart(a, c, i) * 2 < by) count++ }
        return count
      })
    })
    for (const p of [...without, again]) drop(p)
    first.about.said = things.map(({ what, least }, k) => `${what} ${seen[k].join(', ')} pixels (at least ${least} wanted)`).join('; ')
    const right = things.map(({ least, all }, k) => (all ? seen[k].every(n => n >= least) : seen[k].some(n => n >= least)))
    return { first, right, score: seen.flat().filter((n, i) => n > 0).length + right.filter(Boolean).length * 100 }
  }
  /** The first of `views` with all in it that is wanted, or else the best of them, under `name`. Each is made when its turn comes, for a bear walks. */
  const show = async (name, views) => {
    let best = null, tried = 0
    for (const view of views) {
      const seen = view()
      if (!seen) continue
      const got = await picture(`${name}-try-${++tried}`, seen)
      if (best && best.score >= got.score) { drop(got.first); continue }
      if (best) drop(best.first)
      best = got
      if (got.right.every(Boolean) || tried >= 8) break
    }
    stage.pose = null
    if (!best) return { ok: false, said: 'no place to stand with a clear sight of it' }
    best.first.name = name
    return { ok: best.right.every(Boolean), said: best.first.about.said }
  }

  const platesPicture = name => {
    const { standing, root } = chime(), sites = Map.groupBy(standing, s => s.site), views = []
    for (const four of sites.values()) {
      const mean = key => four.reduce((n, s) => n + s[key], 0) / four.length, yaw = four[0].plate.group.rotation.y, top = Math.max(...four.map(s => s.y))
      const made = []
      for (const [out, up] of [[12, 3.5], [9, 3], [15, 6]]) for (const turn of [0, 0.5, -0.5, 1, -1, Math.PI]) {
        const x = mean('x') + Math.sin(yaw + turn) * out, z = mean('z') + Math.cos(yaw + turn) * out, eye = new V(x, Math.max(terrain.heightAt(x, z), top) + up, z)
        if (four.every(s => sight(eye, { x: s.x, y: s.y + 0.8, z: s.z }))) made.push(() => ({ eye, target: new V(mean('x'), mean('y') + 0.7, mean('z')), things: [{ what: 'plates', root, least: 120, all: true, places: () => four.map(boxOf) }] }))
      }
      views.push(...made.slice(0, 3))
    }
    return show(name, views)
  }

  const waterThing = () => { const root = terrain.volcanics.leadClip?.group; return root?.parent ? { what: 'open water', root, least: 1500 } : null }
  const icePictures = async name => {
    const life = residents(), all = pieces(), water = waterThing(), told = [], lone = []
    const rank = life ? life.residents.bears.filter(b => b.index === 0).map(b => ({ b, lead: leadBy(b.pose.x, b.pose.z, all) })).sort((p, q) => p.lead.edge - q.lead.edge) : []
    if (!rank.length) return [{ name, ok: false, said: 'no bear to photograph' }]
    /** From behind a bear, with the nearest open water beyond it. */
    const behind = ({ b }, out, up, turn, things) => () => {
      const { x, y, z } = b.pose, lead = leadBy(x, z, all), far = Math.hypot(lead.x - x, lead.z - z) || 1, way = Math.atan2(lead.x - x, lead.z - z) + turn
      const ex = x - Math.sin(way) * out, ez = z - Math.cos(way) * out, eye = new V(ex, Math.max(terrain.heightAt(ex, ez), y) + up, ez), on = things.length === 1 ? 0 : Math.min(far * 0.4, 25)
      if (!sight(eye, { x, y: y + 1, z }) || (things.length > 1 && !sight(eye, { x: lead.x, y: sea() + 0.3, z: lead.z }))) return null
      return { eye, target: new V(x + (lead.x - x) / far * on, y + 0.6, z + (lead.z - z) / far * on), things }
    }
    const group = ({ b }) => life.residents.bears.filter(o => o.group === b.group)
    const bearThing = one => ({
      what: 'bears', root: life.group, least: 80,
      // Leave the shade and fishing hole in both pictures. Neither proves the bear was drawn.
      only: mesh => mesh.visible && mesh.isSkinnedMesh && /polar bear.* coat$/i.test(mesh.name),
      places: () => {
        // Glacial residents draw the whole family on the copy of its home nearest the camera.
        const home = life.plans.bears[one.b.group], eye = lens.position
        const dx = near(home.x - eye.x) - (home.x - eye.x), dz = near(home.z - eye.z) - (home.z - eye.z)
        return group(one).map(({ pose: { x, y, z } }) => ({
          min: { x: x + dx - 1.4, y, z: z + dz - 1.4 }, max: { x: x + dx + 1.4, y: y + 1.9, z: z + dz + 1.4 },
        }))
      },
    })
    const angles = [[9, 5, 0.3], [9, 5, -0.3], [12, 9, 0.3], [12, 9, -0.3], [16, 14, 0.4], [16, 14, -0.4], [12, 9, 0], [20, 20, 0]]
    for (const one of rank) lone.push(...angles.slice(0, 4).map(a => behind(one, ...a, [bearThing(one)])))
    if (water && rank[0]?.lead.edge < 140) {
      told.push({ name, ...await show(name, angles.map(a => behind(rank[0], ...a, [bearThing(rank[0]), water]))) })
      if (told[0].ok) return told
    }
    // Not in one picture: one of each.
    const wide = [...all].sort((p, q) => q[4] - p[4]).slice(0, 4), shores = !water ? [] : wide.flatMap(([ax, az, bx, bz, r]) => [1, -1].map(side => () => {
      const x = (ax + bx) / 2, z = (az + bz) / 2, along = Math.hypot(bx - ax, bz - az) || 1, out = (r + 12) * side, ex = x - (bz - az) / along * out, ez = z + (bx - ax) / along * out, eye = new V(ex, Math.max(terrain.heightAt(ex, ez), sea()) + 9, ez)
      return sight(eye, { x, y: sea() + 0.3, z }) ? { eye, target: new V(x, sea(), z), things: [water] } : null
    }))
    told.push({ name: `${name}-water`, ...await show(`${name}-water`, shores) })
    stage.pose = () => ({ eye: new V(rank[0].b.pose.x + 20, rank[0].b.pose.y + 20, rank[0].b.pose.z), target: new V(rank[0].b.pose.x, rank[0].b.pose.y, rank[0].b.pose.z), fov: 50 })
    await stage.frames(30)
    told.push({ name: `${name}-bear`, ...await show(`${name}-bear`, lone) })
    return told
  }
  window.__own = { plates, ice, bears, platesPicture, icePictures }
}

// ---- Beside first-drive.mjs ----

/** Loaded before first-drive.mjs (`--import`): its first page is of the size asked for and at High, counts its work, and says so as the browser is closed. */
function recordDrive() {
  const phone = process.env.OWN_AFTER_SIZE === 'phone'
  for (const name of ['launch', 'connectOverCDP']) {
    const open = chromium[name].bind(chromium)
    chromium[name] = async (...args) => {
      const browser = await open(...args), context = browser.newContext.bind(browser), close = browser.close.bind(browser)
      let driver = null
      browser.newContext = async (options, ...more) => {
        const made = await context(phone ? { ...options, ...SIZES.phone } : options, ...more)
        if (driver) return made
        driver = made
        await made.addInitScript({ content: `(${countWork})(${skyPlanets})` })
        const page = made.newPage.bind(made)
        made.newPage = async () => {
          const opened = await page(), go = opened.goto.bind(opened)
          opened.goto = (url, ...how) => go(`${url}&gfx=3&daydream=0`, ...how)
          return opened
        }
        return made
      }
      browser.close = async (...options) => {
        const page = driver?.pages()[0], limit = sleep(20000).then(() => ({ error: 'the page did not answer in 20 s' }))
        const told = page ? page.evaluate(() => { const w = window.__ownWork; w.read(); return { bakes: w.bakes, frames: w.frames, lost: w.lost, error: w.error, sky: w.sky } }) : Promise.resolve({ error: 'no page was opened' })
        const work = await Promise.race([told.catch(error => ({ error: String(error) })), limit])
        await writeFile(RECORD, JSON.stringify(work))
        return close(...options)
      }
      return browser
    }
  }
}

if (RECORD) recordDrive()
else process.exit(await main())

// ---- The runs ----

async function main() {
  const base = (process.env.NEXUS_URL ?? '').replace(/\/$/, ''), [dir, kind, ...rest] = process.argv.slice(2)
  const ownBuilds = kind === 'entry' || kind === 'shaders'
  if (!dir || !['sky', 'pair', 'ground', 'wet', 'ways', 'circle', 'faces', 'strip', 'approach', 'drive', 'film', 'entry', 'shaders', 'worlds'].includes(kind) || (!ownBuilds && !base)) { console.error('name a folder and a run: sky, pair, ground, wet, ways, circle, faces, approach, drive, film, entry, shaders or worlds; and set NEXUS_URL for all but entry and shaders'); return 2 }
  let ending = false
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGALRM']) process.on(signal, async () => {
    // A stop may come twice, from the clock round this and from the job's own shell.
    if (ending) return
    ending = true
    console.log(`FAIL ended by ${signal}`)
    await Promise.all([...started].map(end))
    process.exit(124)
  })
  /** `heard`: every line the pages' consoles had, `{ name, type, text }`, and the errors nobody caught. */
  const out = path.resolve(dir), checks = [], errors = new Set(), heard = []
  await mkdir(out, { recursive: true })
  const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); checks.push(!!ok) }
  if (!['sky', 'pair', 'ground', 'wet', 'ways', 'circle', 'faces', 'strip', 'approach', 'worlds'].includes(kind)) {
    if (ownBuilds) await entry(out, rest, check, kind === 'shaders').catch(error => check(false, `${kind}: ${error?.message ?? error}`))
    else await drive(base, out, rest, kind === 'film', check).finally(() => { for (const child of started) if (child.exitCode === null) child.kill() })
    return checks.every(Boolean) && checks.length ? 0 : 1
  }
  const browser = await openBrowser()

  /** A page of its own in `world`, a world link's code, at quality `level`, once its player has control. `first`: the eye's planet from under the cover on. `at` another server, with `more` in the link. */
  const enter = async (name, world, size, level, first = null, { at: from = base, more = {}, gate = false } = {}) => {
    const page = await (await browser.newContext(SIZES[size])).newPage()
    page.on('pageerror', e => { errors.add(`${name}: ${e.message}`); heard.push({ name, type: 'uncaught', text: e.message }) })
    page.on('console', m => { if (m.type() === 'error') errors.add(`${name}: ${m.text().slice(0, 300)}`); heard.push({ name, type: m.type(), text: m.text() }) })
    if (gate) await page.addInitScript(gatePictures)
    await page.addInitScript({ content: `(${installStage})(${installShots}, ${skyPlanets}, ${JSON.stringify(MARKS)}, ${JSON.stringify(first && { body: first, name })})` })
    const room = `own${Date.now().toString(36)}`
    await page.goto(`${from}/?${new URLSearchParams({ world, room, gfx: level, vehicle: 'buggy', autoplay: 1, daydream: 0, ...more })}`, { timeout: 60000 })
    await page.waitForFunction(() => window.mira?.shell?.playing === true && !window.mira.shell.transitioning && (window.__stage.up || window.__stage.error), null, { timeout: ENTER_LIMIT_MS, polling: 100 })
      .catch(() => { throw new Error(`NOT IN PLAY ${ENTER_LIMIT_MS / 1000} s after ${name} opened`) })
    const at = await page.evaluate(() => {
      const { mira } = window, read = id => mira.params.get(id)?.value ?? null
      return { error: window.__stage.error, phone: mira.game.quality.governor.mobile, level: mira.game.quality.governor.level, backend: mira.game.backend, recipe: mira.planets.currentPlanet().id, seed: read('world.seed'), revision: read('terrain.alpineRevision'), sea: read('world.lavaAltitude'), bases: read('world.spaceBases'), arch: read('world.arch') }
    })
    if (at.error) throw new Error(at.error)
    console.log(`WORLD ${name}: ${JSON.stringify(at)}`)
    const [recipe, seed] = world.split('~')[0].split('.')
    check(at.phone === (size === 'phone') && at.level === level && at.recipe === recipe && at.seed === Number(seed), `${name}: a ${size} page at level ${level} in the world asked for`)
    return { page, at, room }
  }
  const ringUp = page => page.waitForFunction(() => {
    const { mira } = window, now = performance.now()
    if (window.ownGround !== mira.terrain.data || mira.terrain.ready === false || !mira.worldArch.standing) { window.ownGround = mira.terrain.data; window.ownSince = now }
    return now - window.ownSince > 3000 && !!mira.worldArch.view
  }, null, { timeout: PICTURE_LIMIT_MS, polling: 200 })
  const openingWhole = page => page.waitForFunction(() => { const { view } = window.mira.worldArch; return view.ready && view.settled && view.apertureMesh.visible && window.mira.terrain.ready !== false && !window.mira.game.quality.isLoading }, null, { timeout: PICTURE_LIMIT_MS, polling: 250 }).then(() => true, () => false)
  /** The sun held between two heights, the same wherever on the world the eye is. */
  const light = (page, sky) => page.evaluate(async ({ hours, from, to }) => {
    const { mira, __stage: stage } = window
    mira.params.set('sun.spatialScale', 0); mira.params.set('sun.dayLength', 0)
    for (const hour of hours) { mira.params.set('sun.timeOfDay', hour); await stage.frames(6); if (stage.sunUp() >= from && stage.sunUp() <= to) return { hour, up: stage.sunUp() } }
    return { hour: hours.at(-1), up: stage.sunUp() }
  }, sky)
  /** The car at rest `out` metres off and `side` to the right, facing the opening, or away from it. How high it then stands over the deck on its wheels, and over what water. */
  const park = async (page, out, side, away = false) => {
    await page.evaluate(({ out, side, half, away }) => {
      const { mira } = window, { p, n } = mira.worldArch.standing.pose, x = p[0] + n[0] * out + n[2] * side, z = p[2] + n[2] * out - n[0] * side, face = (out < 0 ? -1 : 1) * (away ? -1 : 1)
      mira.player.teleport({ x, y: Math.max(p[1] - half, mira.terrain.heightAt(x, z)) + 1.5, z, clone() { return { ...this } } }, Math.atan2(n[0] * face, n[2] * face))
    }, { out, side, half: HALF, away })
    for (let still = 0, end = Date.now() + 15000; still < 8 && Date.now() < end;) {
      await sleep(250)
      still = await page.evaluate(() => { const v = window.mira.player.body.linvel(); return Math.hypot(v.x, v.y, v.z) }) < 0.05 ? still + 1 : 0
    }
    return page.evaluate(({ out, half }) => {
      const { mira } = window, { p, n } = mira.worldArch.standing.pose, car = mira.player, at = car.object.position, v = car.body.linvel(), ground = mira.terrain.heightAt(at.x, at.z), water = mira.terrain.liquidKindAt(at.x, at.z) ? mira.terrain.liquidHeightAt(at.x, at.z) : null
      const size = mira.terrain.wrapSize ?? 0, near = d => (size > 0 ? d - Math.round(d / size) * size : d)
      return { over: at.y - car.restHeight() - (p[1] - half), speed: Math.hypot(v.x, v.y, v.z), off: Math.abs(near(at.x - p[0]) * n[0] + near(at.z - p[2]) * n[2] - out), water: water === null ? null : water - (p[1] - half), deep: water === null ? 0 : water - ground }
    }, { out, half: HALF })
  }
  const sheet = async (page, name, names) => {
    const made = await page.evaluate(n => window.__stage.sheet(n), names)
    if (made) { await writeFile(path.join(out, `${name}-discs.png`), Buffer.from(made.png, 'base64')); console.log(`SHEET ${name}-discs: columns ${names.join(', ')}; rows ${made.ids.join(', ')}`) }
  }
  // Save each leg of a long drive before starting the next one, even if the page dies later.
  const saveOne = async (page, i, told) => {
    const { png, ...picture } = await page.evaluate(readPicture, i)
    if (png) await writeFile(path.join(out, `${picture.name}.png`), Buffer.from(png, 'base64'))
    console.log(`FRAME ${picture.name}: ${png ? told(picture.about) : `NOT SAVED, ${picture.error}`}`)
    return picture
  }
  /** Writes down every picture of a page, with a line for each, then closes it. What was seen in each. */
  const save = async (page, told) => {
    const frames = [], failed = await page.evaluate(() => window.__archShots.error)
    for (let i = 0, n = await page.evaluate(() => window.__archShots.pictures.length); i < n; i++) {
      frames.push(await saveOne(page, i, told))
    }
    check(frames.length > 0 && frames.every(f => !f.error) && !failed, `${frames.length} pictures saved${failed ? `: ${failed}` : ''}`)
    await page.context().close()
    return frames
  }

  const alpine = 'alpine.373048~v=1,terrain.alpineRevision=2,world.arch=1'
  /** Hold the eye at a place: metres out from the opening (behind it negative), to the right, and over the deck or, if that is higher, the ground. */
  const stand = (page, { eye, look, fov, over = 2 }) => page.evaluate(({ eye, look, fov, over, half }) => {
    const { mira, __stage: stage } = window, { p, n } = mira.worldArch.standing.pose, V = mira.game.camera.position.constructor, deck = p[1] - half
    const at = ([out, side, up], lift) => { const x = p[0] + n[0] * out + n[2] * side, z = p[2] + n[2] * out - n[0] * side; return new V(x, lift ? Math.max(deck + up, mira.terrain.heightAt(x, z) + over) : deck + up, z) }
    const pose = { eye: at(eye, true), target: at(look, false), fov }
    stage.pose = () => pose
    return { over: pose.eye.y - deck }
  }, { eye, look, fov, over, half: HALF })

  try {
    if (kind === 'ways' || kind === 'circle') await ways(rest[0], kind === 'circle')
    else if (kind === 'faces') await faces(...rest)
    else if (kind === 'strip') await strip(...rest)
    else if (kind === 'approach') await approach(...rest)
    else if (kind === 'sky') await sky(...rest)
    else if (kind === 'pair') await pair(...rest)
    else if (kind === 'ground') await ground(...rest)
    else if (kind === 'worlds') await worlds(...rest)
    else await wet(rest[0], rest.includes('--day'))
  } catch (error) { check(false, String(error?.message ?? error)) } finally {
    for (const line of [...errors].slice(0, 12)) console.log(`PAGE ERROR ${line}`)
    await browser.close().catch(() => {})
  }
  return checks.length && checks.every(Boolean) ? 0 : 1

  /** Only the initial line-up is placed. All turns and crossings use the buggy's stick. */
  async function ways(size, circle) {
    if (size !== 'desktop' && size !== 'phone') throw Error('Choose desktop or phone')
    const verifyStep = (ok, what) => {
      if (circle && !ok) throw Error(what)
      check(ok, what)
    }
    const { tsImport } = await import('tsx/esm/api')
    const { buildArchShape, MARK_LETTER } = await tsImport('../../../src/world/arch/archShapes.ts', import.meta.url)
    const { WORLD_NAMES } = await tsImport('../../../shared/recipes.ts', import.meta.url)
    // Compare the actual lettering cut in the two shoes with the named planets, independently of the seat.
    const lap = ['alpine', 'moon', 'ice', 'volcanic', 'desert', 'ares', 'swamp', 'archipelago']
    const neighbours = Object.fromEntries(lap.map((id, i) => [id, [lap[(i + 1) % lap.length], lap.at(i - 1)]]))
    const seeds = { alpine: 373048, archipelago: 8526, ice: 526290, moon: 594610, swamp: 562949, volcanic: 982014, desert: 558900, ares: 102488 }
    const letters = (position, mark, sign) => {
      const xy = []
      for (let i = 0; i < mark.length; i++) if (mark[i] === MARK_LETTER && position[i * 3 + 2] * sign > 0) xy.push(position[i * 3], position[i * 3 + 1])
      return JSON.stringify(xy)
    }
    for (const around of circle ? [true] : [false, true]) {
      const name = circle ? `circle-${size}` : `ways-${size}-${around ? 'around' : 'return'}`
      const { page, room } = await enter(name, alpine, size, 3)
      const rooms = { alpine: room, archipelago: room + '__23', ice: room + '__24',
        moon: room + '__27', swamp: room + '__28', volcanic: room + '__20', desert: room + '__21', ares: room + '__29' }
      let saved = 0
      const verify = async world => {
        await ringUp(page)
        await page.waitForFunction(() => (window.miraNet ?? window.miraChat?.net)?.connected, null, { timeout: 30000 })
        const at = await page.evaluate(mark => {
          const { mira } = window, arch = mira.worldArch, { position, mark: marks } = arch.arch.lods[0].geometry.attributes
          const signs = [[], []]
          for (let i = 0; i < marks.count; i++) if (marks.getX(i) === mark) signs[position.getZ(i) > 0 ? 0 : 1].push(position.getX(i), position.getY(i))
          return { world: mira.planets.currentPlanet().id, seed: mira.params.get('world.seed').value, room: (window.miraNet ?? window.miraChat.net).room,
            look: mira.params.get('arch.look').value, exits: [arch.destination(true), arch.destination(false)], signs }
        }, MARK_LETTER)
        verifyStep(at.world === world && at.seed === seeds[world] && at.room === rooms[world], `${name} on ${at.world}.${at.seed} in ${at.room}, expected ${world}.${seeds[world]} in ${rooms[world]}`)
        const { position, mark } = buildArchShape(at.look, { look: 2, designation: '', destinations: neighbours[world] }).lods[0]
        for (const [i, recipe] of neighbours[world].entries()) {
          const sign = at.signs[i]
          verifyStep(at.exits[i].recipe === recipe && sign.length && JSON.stringify(sign) === letters(position, mark, i ? -1 : 1),
            `${name} ${world} ${i ? 'back' : 'front'} sign and destination read ${WORLD_NAMES[recipe]}`)
        }
      }
      const pictures = async (world, sign) => {
        const side = sign > 0 ? 'front' : 'back', recipe = neighbours[world][sign > 0 ? 0 : 1]
        for (const distance of circle ? [25] : [25, 9]) {
          const frame = `${name}-${world}-${side}-${WORLD_NAMES[recipe]}-${distance}m`
          await stand(page, { eye: [distance * sign, 0, 3], look: [0, 0, distance === 25 ? 8 : 4], fov: size === 'phone' ? 78 : 58 })
          await page.evaluate(() => window.__stage.frames(6))
          const whole = await openingWhole(page)
          const correct = await page.evaluate(async ({ frame, sign, recipe }) => {
            const { worldArch: arch } = window.mira, stage = window.__stage
            stage.wanted.push(frame)
            await stage.frames(4)
            return arch.front === (sign > 0) && arch.view.pictured?.recipe === recipe && arch.view.pictured.seed === arch.destination(sign > 0).seed
          }, { frame, sign, recipe })
          if (circle) {
            const shot = await saveOne(page, saved++, JSON.stringify)
            if (shot.name !== frame || shot.error) throw Error(`Could not save ${frame}: ${shot.error ?? shot.name}`)
          }
          verifyStep(whole && correct, `${frame} shows the world on the sign`)
        }
        const x = circle ? NaN : await page.evaluate(({ side, letter }) => {
          const { position, mark } = window.mira.worldArch.arch.lods[0].geometry.attributes
          let lo = Infinity, hi = -Infinity
          for (let i = 0; i < mark.count; i++) if (mark.getX(i) === letter && position.getZ(i) * side > 0) {
            lo = Math.min(lo, position.getX(i))
            hi = Math.max(hi, position.getX(i))
          }
          return (lo + hi) / 2
        }, { side: sign, letter: MARK_LETTER })
        if (Number.isFinite(x)) {
          await stand(page, { eye: [sign * 7, x, 1.4], look: [sign * 3.4, x, 0.59], fov: size === 'phone' ? 68 : 40, over: 0.5 })
          await page.evaluate(async name => {
            const stage = window.__stage
            await stage.frames(8)
            stage.wanted.push(name)
            await stage.frames(4)
          }, `${name}-${world}-${side}-sign-${WORLD_NAMES[recipe]}`)
        }
        await page.evaluate(() => { window.__stage.pose = null; window.mira.camera.clearCinematicPose(); window.mira.camera.snapBehind() })
      }
      const wayRound = async () => {
        const { world, seed, p, n } = await page.evaluate(() => {
          const { planets, params, worldArch } = window.mira
          return { world: planets.currentPlanet().id, seed: params.get('world.seed').value, ...worldArch.standing.pose }
        })
        const job = spawnSync(process.execPath, ['--import', 'tsx', 'tools/dev/world-arch/way-round.ts', world, String(seed)],
          { encoding: 'utf8', timeout: 60000 })
        const row = job.stdout?.split('\n').find(s => s.startsWith('WAY '))
        if (job.status || job.error || !row) throw Error(`Route survey failed: ${job.error ?? job.stderr ?? job.stdout}`)
        console.log(row)
        const { pose, buggy, large } = JSON.parse(row.slice(4))
        if (p.some((v, i) => Math.abs(v - pose.p[i]) > .01 || Math.abs(n[i] - pose.n[i]) > .001))
          throw Error(`Survey and game disagree about the ring on ${world}.${seed}`)
        if (!buggy.path.length) throw Error(`No way round on ${world}.${seed}: ${buggy.blocked}`)
        // The nose points out of the back. Give the turning circle room and aim
        // for the first bend, skipping the approach point where we just parked.
        return (large.path.length ? large : buggy).path.slice(1)
      }
      const drive = async (points, enterFront = null, following = false) => page.evaluate(async ({ points, enterFront, following }) => {
        const { mira, __stage: stage } = window
        const { worldArch: arch, archTransit: transit, game } = mira, input = game.input.external
        const brake = () => { input.x = input.y = 0; input.brakes = true }
        const last = transit.lastHold, start = performance.now(), { p, n } = arch.standing.pose
        let out, side, entry, stopping = false, movedAt = start, from
        const stall = line => {
          const { x, z } = line.at, t = mira.terrain, near = []
          const obstacle = what => (a, b, r) => {
            const gap = Math.hypot(x - a, z - b) - r
            if (gap < 6) near.push(what + ' ' + gap.toFixed(2) + ' m')
          }
          t.forEachSolidObstacleNear(x, z, 6, obstacle('solid'))
          t.tropicFlora?.physics?.forEachSolidTrunkNear(x, z, 6, obstacle('trunk/root'), true)
          const grade = Math.hypot(t.heightAt(x + .5, z) - t.heightAt(x - .5, z), t.heightAt(x, z + .5) - t.heightAt(x, z - .5))
          const depth = Math.max(0, t.liquidLevelAt(x, z) - t.heightAt(x, z))
          return Error(`Less than 1 m in 5 s at ${out.toFixed(2)},${side.toFixed(2)} aiming for ${points[0] ?? 'the opening'}; ` +
            `speed ${line.fast.toFixed(2)}, grade ${grade.toFixed(2)}, liquid ${depth.toFixed(2)} m, ${near.join(', ') || 'no nearby tree or structure'}`)
        }
        try {
          while (performance.now() - start < 75000) {
            await stage.frames(1)
            if (transit.arriving) {
              entry ??= transit.crossing.front
              brake()
              continue
            }
            if (transit.lastHold !== last) {
              if (enterFront === null) throw new Error('Crossed during the turn')
              brake()
              if (!mira.terrain.ready || arch.handingBack || !arch.standing) continue
              const { how, swaps, released, destination } = transit.lastHold
              const { p, n } = arch.standing.pose, car = mira.player.body.translation()
              const exit = (car.x - p[0]) * n[0] + (car.z - p[2]) * n[2]
              return { entry, exit, destination, how, swaps, released }
            }
            const line = stage.steer({ p, n }, 1, 6)
            out = line.out
            side = line.side
            if (!from || Math.hypot(out - from[0], side - from[1]) >= 1) {
              movedAt = performance.now()
              from = [out, side]
            } else if (!stopping && performance.now() - movedAt >= 5000) throw stall(line)
            // The buggy can roll past a mark while we check the signs on the Moon.
            // Only the straight exit runs towards decreasing out. Keep every bend on the way round.
            const leaving = enterFront === null && !following
            while (points.length && ((leaving && out <= points[0][0]) ||
              Math.hypot(points[0][0] - out, points[0][1] - side) < (following ? 3 : 4))) points.shift()
            if (!points.length) {
              if (enterFront !== null) stage.steer({ p, n }, enterFront ? -1 : 1, 9)
              else {
                brake()
                if (stopping && line.fast < 0.2) return { out, side }
                stopping = true
              }
              continue
            }
            const [d, x] = points[0], along = d - out, across = x - side, distance = Math.hypot(along, across)
            const dx = (n[0] * along + n[2] * across) / distance, dz = (n[2] * along - n[0] * across) / distance
            stage.steer({ p: [line.at.x, 0, line.at.z], n: [dx, 0, dz] }, 1, following ? 4.5 : 6)
          }
          throw new Error(`Drive stopped at ${out}, ${side} aiming for ${points[0] ?? 'the opening'}`)
        } finally { brake() }
      }, { points, enterFront, following })
      const cross = async (world, front, points = []) => {
        const leg = await drive(points, front)
        console.log(`DRIVE ${name} ${JSON.stringify(leg)}`)
        verifyStep(leg.entry === front && leg.exit * (front ? -1 : 1) > 0 && leg.how === 'arch' && leg.swaps === 1 &&
          leg.destination.recipe === world && leg.destination.seed === seeds[world],
          `${name} entered at the ${front ? 'front' : 'back'} and drove out at the ${front ? 'back' : 'front'} on ${world}`)
        await verify(world)
      }
      try {
        await verify('alpine')
        if (circle) {
          if (checks.includes(false)) throw Error('Wrong starting page')
          // Start behind Alpine facing away, just as we emerge at each of the next seven rings.
          await park(page, -30, 0, true)
          for (const world of lap) {
            console.log(`LEG ${name} ${world} to ${neighbours[world][0]}`)
            if (world !== 'alpine') await drive([[-18, 0], [-34, 0]])
            await drive(await wayRound(), null, true)
            await pictures(world, 1)
            await cross(neighbours[world][0], true)
          }
          const error = await page.evaluate(() => window.__archShots.error)
          verifyStep(saved === lap.length && !error, `${name} returned to Alpine in ${room}, ${saved} pictures saved${error ? ': ' + error : ''}`)
          return
        }
        await park(page, -40, 0)
        await pictures('alpine', -1)
        await park(page, 40, 0)
        await pictures('alpine', 1)
        await cross('moon', true)
        await drive([[-18, 0], [-34, 0]])
        await pictures('moon', -1)
        if (around) {
          await drive(await wayRound(), null, true)
          await pictures('moon', 1)
          await cross('ice', true)
        } else await cross('alpine', false, [[-39, -6], [-35, -15], [-24, -16], [-16, -10], [-10, -3]])
      } catch (error) { check(false, `${name}: ${error.message}`) }
      finally {
        if (circle) await page.context().close()
        else await save(page, a => JSON.stringify(a))
      }
    }
  }

  // Median row of the blue edge at the summit, foreground knoll and right hill in
  // these two locked phone views. Several columns keep a single noisy texel out.
  async function hillRows(build, distance) {
    const { default: sharp } = await import('sharp')
    const file = path.join(out, `faces-phone-${build}-front-${distance}m-still.png`)
    const { data, info: { width, height } } = await sharp(file).removeAlpha().raw().toBuffer({ resolveWithObject: true })
    const edge = (x, low, high) => {
      const rows = []
      for (let i = -5; i <= 5; i++) {
        const col = Math.round(x * width / 515) + i
        const blue = y => data[3 * (y * width + col) + 2]
        let best = 0, row = NaN
        for (let y = Math.round(low * height / 1143); y <= high * height / 1143; y++) {
          const drop = blue(y - 2) - blue(y + 2)
          if (drop > best) { best = drop; row = y }
        }
        if (best >= 8) rows.push(row)
      }
      if (rows.length < 6) throw Error(`No clear hill edge near column ${x} in ${file}`)
      return rows.sort((a, b) => a - b)[Math.floor(rows.length / 2)]
    }
    return distance === 25 ? [edge(238, 465, 545), edge(272, 642, 699), edge(500, 565, 646)]
      : [edge(238, 375, 465), edge(272, 580, 639), edge(500, 490, 575)]
  }

  /** Front on Alpine, with the same eye, planet, hour and quality in both builds. */
  async function faces(size) {
    const phone = size === 'phone'
    const shoot = async (server, old) => {
      const name = `faces-${size}-${old ? 'before' : 'now'}`
      const { page } = await enter(name, alpine, size, 3, null, { at: server })
      await ringUp(page)
      await page.evaluate(old => {
        const { params, worldArch: arch } = window.mira
        params.set('sun.dayLength', 0)
        params.set('sun.timeOfDay', 13)
        arch.options.hour = () => 13
        if (old) {
          // Only the comparison build has floor plates.
          for (let i = 0; i < 12 && arch.selection()?.recipe !== 'moon'; i++) arch.step(1)
          arch.farSun = null
          arch.sunLook = 0
        } else for (const light of [arch.light, arch.otherLight]) { light.sun = null; light.next = 0 }
      }, old)
      for (const sign of old ? [1] : [1, -1]) {
        await park(page, sign * 40, 0)
        for (const distance of [25, 9]) {
          const frame = `${name}-${sign > 0 ? 'front' : 'back'}-${distance}m`
          await stand(page, { eye: [distance * sign, 0, 3], look: [0, 0, distance === 25 ? 8 : 4], fov: phone ? 78 : 58 })
          await page.evaluate(() => window.__stage.frames(6))
          const whole = await openingWhole(page)
          const seen = await page.evaluate(async name => {
            const { mira, __stage: stage } = window
            stage.wanted.push(name)
            await stage.frames(4)
            const { view } = mira.worldArch
            return { ...view.pictured, width: view.layers?.width, height: view.layers?.height, tier: view.tier, sun: view.uSun.value.toArray(), eye: mira.game.camera.position.toArray() }
          }, frame)
          console.log(`FACE ${frame} ${JSON.stringify(seen)}`)
          check(whole && seen.recipe === (sign > 0 ? 'moon' : 'archipelago') && seen.seed === (sign > 0 ? 594610 : 8526), `${frame} shows the expected planet`)
          if (phone) check(seen.width === (old ? 1024 : 704) && seen.height === (old ? 1292 : 888), `${frame} uses the requested painting size`)
          if (phone && sign > 0) await page.evaluate(async name => {
            const { params } = window.mira, stage = window.__stage
            const id = 'arch.shimmer', saved = params.get(id).value
            try {
              params.set(id, 0)
              await stage.frames(6)
              const pool = window.mira.worldArch.view.pool
              if (params.get(id).value !== 0 || pool.lean !== 0 || pool.mirror !== 0) throw Error('Shimmer did not turn off')
              stage.wanted.push(name)
              await stage.frames(4)
            } finally { params.set(id, saved) }
          }, frame + '-still')
        }
      }
      await save(page, a => JSON.stringify(a))
    }
    await shoot(base, false)
    if (phone) {
      try { await shoot((await serveBuild('before', process.env.OWN_BEFORE ?? 'a2dd59f3b254ddd0f292fb403fb794c22411f296')).url, true) }
      finally { for (const child of [...started]) await end(child) }
      for (const d of [25, 9]) {
        const before = await hillRows('before', d), now = await hillRows('now', d)
        check(before.every((y, i) => Math.abs(y - now[i]) <= 2),
          `Still phone at ${d} m, summit, knoll and right hill within 2 px. Rows before ${before}, now ${now}`)
      }
    }
  }

  /** The land close behind the ring, painted, from 1 to 25 m: this build, the same opening drawn live as the truth, and OWN_BEFORE. */
  async function strip(size, asked = 'moon,volcanic,ice,desert,ares,swamp,archipelago,alpine') {
    const seeds = { moon: 594610, volcanic: 982014, ice: 526290, desert: 558900, ares: 102488, swamp: 562949, archipelago: 8526, alpine: 373048 }
    const worlds = asked.split(','), eyes = [[1, 2.2], [2, 2.2], [3, 2.2], [3.5, 4.5], [9, 3], [9, 4.5], [25, 3]]
    if (!SIZES[size] || !worlds.every(w => seeds[w])) throw new Error(`no such strip: ${size} ${asked}`)
    const shoot = async (server, called, tiers) => {
      const { page } = await enter(`strip-${size}-${called}`, alpine, size, 3, null, { at: server })
      await ringUp(page)
      await park(page, 40, 0)
      await page.evaluate(() => {
        const { params, worldArch: arch } = window.mira
        params.set('sun.dayLength', 0); params.set('sun.timeOfDay', 13); params.set('arch.shimmer', 0)
        arch.options.hour = () => 13
      })
      let saved = 0
      for (const [tier, kind] of tiers) {
        for (const recipe of worlds) {
          await stand(page, { eye: [9, 0, 3], look: [0, 0, 4], fov: EYE.fov[size] })
          await page.evaluate(({ tier, recipe, seed }) => {
            const { params, worldArch: arch } = window.mira
            params.set('arch.farView', tier)
            arch.destinations[0] = { recipe, seed }
            arch.viewFor(true).setDestination({ recipe, seed })
          }, { tier, recipe, seed: seeds[recipe] })
          await sleep(1000)
          const whole = await openingWhole(page)
          const seen = await page.evaluate(() => { const { view } = window.mira.worldArch; return { ...view.pictured, tier: view.tier, width: view.layers?.width ?? null } })
          check(whole && seen.recipe === recipe && seen.seed === seeds[recipe] && seen.tier === tier, `strip ${recipe} ${kind}: whole, the world asked for, drawn as asked (${JSON.stringify(seen)})`)
          for (const [away, over] of eyes) {
            const frame = `strip-${recipe}-${away}m-${over}-${kind}`
            await stand(page, { eye: [away, 0, over], look: away < 9 ? [-25, 0, 0] : [0, 0, away === 25 ? 8 : 4], fov: EYE.fov[size] })
            await page.evaluate(() => window.__stage.frames(6))
            await openingWhole(page)
            await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(3) }, frame)
            const shot = await saveOne(page, saved++, a => `level ${a.level}`)
            check(shot.name === frame && !shot.error, `${frame} saved`)
          }
        }
      }
      await page.context().close()
    }
    await shoot(base, 'now', [[0, 'now'], [2, 'live']])
    try { await shoot((await serveBuild('before', process.env.OWN_BEFORE ?? 'db11eb29424cf71d7b2e269a08fb4ed835ecd208')).url, 'before', [[0, 'before']]) }
    finally { for (const child of [...started]) await end(child) }
  }

  /** Keep the ground jobs at the starting line until the same car is in place. */
  function gatePictures() {
    const post = Worker.prototype.postMessage, stop = Worker.prototype.terminate, held = new Map()
    Worker.prototype.postMessage = function (...args) {
      if (args[0]?.kind === 'farWorld') held.set(this, args)
      else return post.apply(this, args)
    }
    Worker.prototype.terminate = function () { held.delete(this); return stop.call(this) }
    window.releasePictures = () => {
      Worker.prototype.postMessage = post
      Worker.prototype.terminate = stop
      for (const [worker, args] of held) post.apply(worker, args)
      held.clear()
    }
  }

  /** Same build and track, first with only the front asked for and then with both. No readbacks during the drive. */
  async function approach(size) {
    for (const both of [false, true]) {
      const name = `approach-${size}-${both ? 'two' : 'one'}`
      const { page } = await enter(name, alpine, size, 3, null, { gate: true })
      await ringUp(page)
      await park(page, 55, 0)
      const result = await page.evaluate(async both => {
        const { mira, __stage: stage } = window
        const { worldArch: arch, game, params } = mira, input = game.input.external
        params.set('sun.dayLength', 0)
        params.set('sun.timeOfDay', 13)
        game.quality.setAuto(false)
        const { view, other } = arch
        if (!arch.front || view.ready || other.ready) throw new Error('Expected the empty front view at the start of the drive')
        other.giveUp()
        view.prepare()
        if (!both) other.update = () => {}
        const times = [], ready = {}, at = performance.now()
        let last = at, out = -55, stopped = false
        const drawn = () => {
          const now = performance.now()
          times.push(now - last)
          last = now
          if (view.ready) ready.front ??= now - at
          if (other.ready) ready.back ??= now - at
        }
        const { after } = window.__archShots
        after.push(drawn)
        window.releasePictures()
        do {
          await stage.frames(1)
          out = stage.steer(arch.standing.pose, -1, 5).out
          if (out >= -14 || stopped) { stopped = true; input.y = input.x = 0; input.brakes = true }
        } while (performance.now() - at < 12000)
        after.splice(after.indexOf(drawn), 1)
        const generation = [view, other].map(v => v.stats.generationMs)
        return { frames: times.length, elapsed: last - at, longest: Math.max(...times), over25: times.filter(ms => ms > 25).length, ready, generation, out, front: arch.front, level: game.quality.governor.level }
      }, both)
      console.log(`APPROACH ${name} ${JSON.stringify(result)}`)
      check(result.front && result.out > -30 && result.out < 0 && result.ready.front && !!result.ready.back === both && result.level === 3, `${name} made the approach with the requested ground in 12 s`)
      await page.context().close()
    }
  }

  async function sky(world, size) {
    // The public worlds' own seeds; Alpine as it is made today (landing-view.mjs, archGround.ts).
    const links = { alpine: 'alpine.373048~v=1,terrain.alpineRevision=2', volcanic: 'volcanic.982014~' }, own = links[world], note = path.join(out, `sky-${world}.json`)
    if (!own || !SIZES[size]) throw new Error(`no such sky: ${world} ${size}`)
    // Nothing before a planet but air: no clouds, no curtains of light, no base's tower. And one hour all over the world.
    const link = `${own}${own.endsWith('~') ? '' : ','}weather.cloudCoverage=0,weather.auroraFrequency=0,world.spaceBases=0,sun.spatialScale=0,sun.dayLength=0`
    const deg = v => (typeof v === 'number' ? `${v.toFixed(0)} deg` : 'unknown')
    const said = a => `${a.after === undefined ? 'before the change' : `${ms(a.after)} after the cover was gone`}, level ${a.level}, sun ${deg(a.sun)} up; ${a.planets.filter(b => b.up > 0).map(b => `${b.id} ${deg(b.up)} up, ${b.map ? 'WITH ITS MAP' : 'plain'}${b.seen ? `, ${b.wide.toFixed(0)} px wide at ${((b.x + 1) * 50).toFixed(0)}%, ${((1 - b.y) * 50).toFixed(0)}%` : ', out of view'}`).join('; ') || 'no planet up'}`
    /** What a set of pictures must show. `mapped` false: this level draws them plain on purpose. */
    const judge = (name, frames, body, level, mapped = true) => {
      const run = frames.filter(f => f.about.after !== undefined), plain = run.flatMap(f => f.about.planets.filter(b => b.up > 0 && !b.map).map(b => `${b.id} at ${f.about.mark} s`))
      const missed = MARKS.filter(m => !run.some(f => f.about.mark === m))
      if (missed.length) console.log(`NOTE ${name}: no picture at ${missed.join(' and ')} s, for one long frame passed over it`)
      check(run.some(f => f.about.mark === 0) && run.some(f => f.about.mark === 2), `${name}: pictures from the first frame to 2 s`)
      check(run.length > 0 && run.every(f => f.about.level === level && f.about.planets.some(b => b.id === body && b.seen)), `${name}: ${body} is in view at level ${level} in every one`)
      if (mapped) check(run.length > 0 && !plain.length, `${name}: no planet over the horizon is a plain disc${plain.length ? `: ${plain.join(', ')}` : ''}`)
      else console.log(`NOTE ${name}: plain on purpose at this level on a phone: ${plain.length ? plain.join(', ') : 'none was'}`)
    }
    const names = name => MARKS.map(m => `${name}-${m}s`), finished = page => page.waitForFunction(() => window.__stage.run?.done || window.__archShots.error, null, { timeout: VEIL_LIMIT_MS, polling: 100 })

    if (size === 'desktop') {
      const name = `change-${world}-desktop`, { page } = await enter(name, link, size, 2)
      // The hour with a planet well placed over dark land. The moon goes round on the room's own clock, so it is looked for now and used soon.
      const seen = await page.evaluate(async () => {
        const { mira, __stage: stage } = window, list = []
        for (let hour = 0; hour < 24; hour += 0.5) {
          mira.params.set('sun.timeOfDay', hour)
          await stage.frames(3)
          for (const b of stage.planets()) list.push({ hour, sun: stage.sunUp(), id: b.id, up: b.up, size: b.size, lit: b.lit, clear: b.up > 5 && stage.clearTo(b.id) })
        }
        return list
      })
      const worth = b => b.size * b.lit - Math.abs(b.up - 20) / 20
      const best = (sun, low, high) => seen.filter(b => b.clear && b.sun < sun && b.up > low && b.up < high).sort((a, b) => worth(b) - worth(a))[0]
      const pick = best(-6, 12, 32) ?? best(0, 7, 50)
      if (!pick) throw new Error(`no hour has a planet in sight after sunset: ${JSON.stringify(seen.filter(b => b.up > 5).slice(0, 12))}`)
      console.log(`HOUR ${world}: ${pick.hour} h, sun ${deg(pick.sun)} up, ${pick.id} ${deg(pick.up)} up, ${pick.size.toFixed(1)} deg wide, ${(pick.lit * 100).toFixed(0)}% lit; in this sky ${[...new Set(seen.map(b => b.id))].join(', ')}`)
      await writeFile(note, JSON.stringify(pick))
      await page.evaluate(({ hour, id }) => { window.mira.params.set('sun.timeOfDay', hour); window.__stage.lookUp(id) }, pick)
      await sleep(4000)
      const before = await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4); return window.__stage.mapsKept() }, `${name}-before`)
      check(before.length === 0, `${name}: this page has not been on High before${before.length ? `, or it would not have the maps of ${before.join(', ')}` : ''}`)
      console.log(`LOAD ${name}: ${load().toFixed(1)}`)
      // The player's own way: behind the veil. No veil at all is a fault of its own.
      await page.evaluate(name => {
        const { shell, game } = window.mira, asked = performance.now(), stage = window.__stage
        stage.veiled = false
        stage.watch(name, () => { if (shell.qualityVeil) { stage.veiled = true; return false } return game.quality.governor.level === 3 && (stage.veiled || performance.now() - asked > 5000) })
        game.quality.setLevel(3)
        stage.veiled ||= !!shell.qualityVeil
      }, name)
      await finished(page)
      check(await page.evaluate(() => window.__stage.veiled), `${name}: the change was made behind the veil`)
      await sheet(page, name, [`${name}-before`, ...names(name)])
      judge(name, await save(page, said), pick.id, 3)
    }

    const pick = JSON.parse(await readFile(note, 'utf8').catch(() => { throw new Error(`the desktop run for ${world} found no hour`) }))
    const levels = size === 'desktop' ? [[3, 'high']] : world === 'volcanic' ? [[4, 'cinematic'], [3, 'high']] : [[4, 'cinematic']]
    for (const [level, called] of levels) {
      const name = `first-${world}-${size}${size === 'phone' ? `-${called}` : ''}`, before = load()
      const { page } = await enter(name, `${link},sun.timeOfDay=${pick.hour}`, size, level, pick.id)
      await finished(page)
      const told = await page.evaluate(entryTimes), wait = told.steps.find(s => s.name === 'covered work wait')?.ms ?? null
      console.log(`ENTRY ${name}: covered work wait ${wait === null ? 'NOT IN THE RECORD' : ms(wait)}, play to the world on show ${ms(told.reveal)}, load ${before.toFixed(1)} before and ${load().toFixed(1)} after`)
      check(wait !== null, `${name}: the entry's record names the wait for the sky's maps`)
      await sheet(page, name, names(name))
      judge(name, await save(page, said), pick.id, level, !(size === 'phone' && level === 3))
    }
  }

  async function worlds(before, how) {
    // An empty public world draws a new planet for every lobby, so both builds are given the same two.
    const SEEDS = { volcanic: 982014, ice: 526290 }, told = {}
    if (!before || (how && how !== 'webgl')) throw new Error('worlds wants the build before, a commit or an address, and then webgl or nothing')
    /** As the host picks another world: the lobby, a tap on its globe, the flight down. Then until the ground has stood for three seconds with no veil. */
    const changeTo = async (page, called, recipe) => {
      await page.evaluate(() => { window.__stage.pose = null; window.mira.shell.openMenu() })
      await page.evaluate(({ id, seed }) => {
        // What a tap lands on is what the globe holds (Shell.applyGalaxyWorld).
        const { shell } = window.mira, globe = shell.galaxyWorlds.find(w => w.id === id)
        globe.nameSeed = 1
        shell.galaxy?.setSeed(id, seed)
        globe.seed = seed
      }, { id: recipe, seed: SEEDS[recipe] })
      await sleep(3000)
      const begun = Date.now(), dive = await page.evaluate(id => { const { shell } = window.mira; return shell.tapWorld(id) && shell.dropping === true }, recipe)
      await page.waitForFunction(id => { const { shell, planets, terrain } = window.mira; return planets.currentPlanet().id === id && shell.playing && !shell.transitioning && terrain.ready !== false }, recipe, { timeout: ENTER_LIMIT_MS, polling: 200 })
        .catch(() => { throw new Error(`${called}: not in play there ${ENTER_LIMIT_MS / 1000} s after the tap`) })
      console.log(`CHANGE ${called}: in play ${((Date.now() - begun) / 1000).toFixed(1)} s after the tap${dive ? '' : ', without the flight'}; load ${load().toFixed(1)}`)
      await page.waitForFunction(() => {
        const { terrain, shell } = window.mira, now = performance.now()
        if (window.ownGround !== terrain.data || terrain.ready === false || shell.qualityVeil) { window.ownGround = terrain.data; window.ownSince = now }
        return now - window.ownSince > 3000
      }, null, { timeout: PICTURE_LIMIT_MS, polling: 200 }).catch(() => { throw new Error(`${called}: the ground did not come to rest in ${PICTURE_LIMIT_MS / 1000} s`) })
      const seed = await page.evaluate(() => window.mira.params.get('world.seed').value)
      check(seed === SEEDS[recipe], `${called}: the planet it was given, ${SEEDS[recipe]}${seed === SEEDS[recipe] ? '' : `, and not ${seed}`}`)
      await light(page, DAY)
    }
    const fire = async (page, called) => {
      const p = await page.evaluate(() => window.__own.plates())
      judgePlates(check, called, p)
      const seen = await page.evaluate(name => window.__own.platesPicture(name), called)
      check(seen.ok, `${called}: a row of plates can be seen: ${seen.said}`)
      return p.list.map(s => s.at)
    }
    const frozen = async (page, called) => {
      const p = await page.evaluate(() => window.__own.plates()), i = await page.evaluate(() => window.__own.ice()), bears = await page.evaluate(() => window.__own.bears()), { open, whole } = i
      check(!p.list.length && !p.kept && !p.slabs && !p.feet, `${called}: nothing of the plates is left (${p.kept} drawn, ${p.slabs} slabs and ${p.feet} feet solid)`)
      check(i.awake && i.pieces > 0, `${called}: the ice is solid, and has leads (${i.pieces} pieces)`)
      check(open.asked > 0 && open.water === open.asked && open.holes === open.asked, `${called}: down the middle of the leads ${open.water} of ${open.asked} places are open water, and the solid ice has its hole at ${open.holes}`)
      check(whole.asked > 0 && whole.dry === whole.asked && whole.solid === whole.asked, `${called}: away from them the ice is whole at ${whole.solid} of ${whole.asked} places, with no water at ${whole.dry} (at most ${whole.worst.toFixed(2)} m off the sea's level)`)
      judgeBears(check, called, bears)
      const pictures = await page.evaluate(name => window.__own.icePictures(name), called)
      if (pictures.length > 1) console.log(`NOTE ${called}: open water and a bear are not in one picture, so there is one of each`)
      const [both] = pictures
      check(both.ok || (pictures.length > 1 && pictures.filter(s => s.name !== called).every(s => s.ok)), `${called}: open water and a bear can be seen: ${pictures.map(s => `${s.name}: ${s.said}`).join(' | ')}`)
      return { pieces: i.pieces, sum: i.sum, bears: bears.map(b => b.home) }
    }
    const visit = async build => {
      const { page } = await enter(build.name, 'alpine.373048~v=1,terrain.alpineRevision=2', 'desktop', 3, null, { at: build.url, more: how ? { webgl: 1 } : {} })
      try {
        await page.evaluate(installWorlds)
        const start = await page.evaluate(() => ({ ...window.__own.plates(), gl: window.mira.game.renderer.backend.isWebGLBackend === true, arch: window.mira.params.get('world.arch')?.value === true || !!window.mira.worldArch?.standing }))
        console.log(`START ${build.name}: ${start.gl ? 'WebGL 2' : 'WebGPU'}`)
        check(!start.arch && start.gl === !!how, `${build.name}: no world arch, and the graphics asked for`)
        told[build.name] = []
        for (const [i, recipe] of ['volcanic', 'ice', 'volcanic'].entries()) {
          const called = `${build.name}-${i + 1}-${recipe}`
          await changeTo(page, called, recipe)
          told[build.name].push(await (recipe === 'ice' ? frozen : fire)(page, called))
        }
      } finally { await save(page, about => about.said) }
    }
    try {
      for (const make of [() => ({ name: 'after', url: base }), () => serveBuild('before', before)]) {
        // One build that fails, or takes the other's time, does not keep the other from its turn.
        let timer
        try {
          const build = await make(), seen = visit(build)
          seen.catch(() => {})
          await Promise.race([seen, new Promise((_, late) => { timer = setTimeout(() => late(new Error(`${build.name}: the three changes of world were not over in ${VISIT_LIMIT_MS / 1000} s`)), VISIT_LIMIT_MS) })])
        } catch (error) { check(false, String(error?.message ?? error)) } finally { clearTimeout(timer) }
        for (const context of browser.contexts()) await context.close().catch(() => {})
      }
      for (const name of new Set(heard.map(h => h.name))) {
        const own = consoleFaults(heard, name, 'before')
        check(!own.length, `${name}: nothing failed, no error left uncaught or new, and no warning about anything deleted${own.length ? `: ${own.slice(0, 6).join(' | ')}` : ''}`)
      }
      const [a, b] = [told.before, told.after]
      check(a?.length === 3 && JSON.stringify(a) === JSON.stringify(b), 'the same plates, the same leads and the same homes of the bears in both builds')
      if (JSON.stringify(a) !== JSON.stringify(b)) console.log(`APART before ${JSON.stringify(a)}\nAPART after ${JSON.stringify(b)}`)
    } finally { for (const child of started) if (child.exitCode === null) child.kill() }
  }

  async function pair(size, ...asked) {
    // What the sun does here, and there; and at dusk the sun is wanted in the frame.
    const WHEN = { night: { near: DARK, from: -90, to: -12 }, dusk: { near: DUSK, from: 1, to: 9, sunny: true }, day: { near: DAY, from: 20, to: 90 } }, parts = asked.length ? asked : Object.keys(WHEN)
    if (!SIZES[size] || parts.some(p => !WHEN[p])) throw new Error(`no such pair: ${size} ${parts.join(' ')}`)
    const { width, height } = SIZES[size].viewport, aspect = width / height, fov = EYE.fov[size], HOURS = Array.from({ length: 96 }, (_, i) => i / 4)
    const deg = v => `${v.toFixed(0)} deg`, px = v => `${v.toFixed(1)} px`, place = at => (at ? `${at[0].toFixed(1)}, ${at[1].toFixed(1)}` : 'behind the eye')
    const byRing = (page, { side, out = 9, across = 0, round, up }) => page.evaluate(how => window.__stage.byRing(how), { side, out, across, over: EYE.over, fov, round, up })
    /** The picture whole at that hour, seen straight on; then the eye where it was chosen to be. */
    const turnTo = async (page, { hour, side, ...best }, still) => {
      await page.evaluate(([hour, still]) => window.__stage.farHour(hour, still), [hour, still])
      await byRing(page, { side })
      await sleep(500)
      const whole = await openingWhole(page)
      await byRing(page, { side, ...best })
      await sleep(1500)
      return whole
    }
    /** From the side leading there, that sky at each hour, until one has what is wanted in the frame. The car waits out of the picture, behind the eye. */
    const choose = async (page, wanted, hours) => {
      const side = wanted.low ? -1 : 1
      await park(page, side * 40, 0)
      await byRing(page, { side })
      await page.evaluate(() => window.__stage.frames(5))
      if (!await openingWhole(page)) return null
      const skies = hours => page.evaluate(([hours, side]) => window.__stage.skies(hours, side), [hours, side])
      let there = await skies(hours)
      // A low sun is between two of them, and where it is so shifts with the place on that world.
      if (wanted.low) there = await skies(there.flatMap((a, i) => { const b = there[(i + 1) % there.length].sun.up, up = a.sun.up; return [3, 4.5, 6].filter(v => (v - up) * (v - b) < 0).map(v => (a.hour + (v - up) / (b - up) * (24 / there.length)) % 24) }))
      const best = pickFrame(there, wanted, fov, aspect, wanted.low ? 0 : 2)
      if (best) return { side, ...best }
      return null
    }
    /** The back of Alpine looks into Tropic. */
    const lowSun = async (page, name) => {
      const world = 'archipelago'
      const best = await choose(page, { from: 2, to: 8, low: true, sunny: true, planets: false, places: EYE.places.slice(4) }, HOURS.filter(h => h % 1 === 0))
      if (!best) throw new Error(`no low sun over open land in ${world}`)
      const whole = await turnTo(page, best, true)
      await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4) }, name)
      const r = await page.evaluate(name => window.__stage.lowSun(name), name)
      // From further off the disc has moved further from the arch's own sun, which the glow is made for: a second picture where the stone lets it be seen.
      await byRing(page, { ...best, out: 12, across: 0 })
      await sleep(1500)
      await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4) }, `${name}-off`)
      const off = await page.evaluate(name => window.__stage.lowSun(name), `${name}-off`)
      console.log(`GLOW ${name}-off: the same from 12 m, ${off.off.toFixed(2)} deg or ${px(off.px)} from the middle of its glow${off.clear ? '' : '; the stone or land is before it'}`)
      console.log(`GLOW ${name}: ${world} at ${best.hour.toFixed(1)} h from ${best.out} m before the ring's ${best.side > 0 ? 'front' : 'back'} and ${best.across} m to the right, its sun ${r.up.toFixed(1)} deg up, the disc at ${place(r.at)} of ${r.w} x ${r.h}, ${r.off.toFixed(2)} deg or ${px(r.px)} from the middle of its glow; ${r.light ? `the disc ${r.light.disc.toFixed(0)} of 255 by a sky of ${r.light.sky.toFixed(0)}` : 'at the edge of the frame'}`)
      check(whole && r.clear && !!r.light, `${name}: a low sun stands in the ring, the picture round it whole`)
    }
    const said = a => `level ${a.level}${a.recipe ? `, ${a.recipe}'s ground under the eye` : ''}, sun ${typeof a.sun === 'number' ? deg(a.sun) : 'unknown'} up; ${a.planets.filter(b => b.seen).map(b => `${b.id} ${b.wide.toFixed(0)} px wide at ${((b.x + 1) * 50).toFixed(0)}%, ${((1 - b.y) * 50).toFixed(0)}%`).join('; ') || 'no planet in the frame'}`

    for (const part of parts) {
      const name = `pair-${size}-${part}`, when = WHEN[part]
      try {
        const { page } = await enter(name, alpine, size, 3)
        // The governor's `mobile` is resolvedQualityProfile() === 'mobile' and nothing else (quality.ts).
        const profile = await page.evaluate(() => (window.mira.game.quality.governor.mobile ? 'mobile' : 'desktop'))
        check(profile === (size === 'phone' ? 'mobile' : 'desktop'), `${name}: resolvedQualityProfile() is '${profile}'`)
        await ringUp(page)
        await page.evaluate(`(${installPair})(${skyPlanets}, ${pictureTools}, ${pastStone}, ${JSON.stringify({ HALF, SEEN, RING })})`)
        const here = await light(page, when.near)
        if (part === 'dusk' && size === 'desktop') await lowSun(page, `pair-${size}-sun`).catch(error => check(false, `pair-${size}-sun: ${error?.message ?? error}`))
        const best = await choose(page, when, HOURS)
        if (!best) throw new Error(`no hour with the Moon's sun between ${when.from} and ${when.to} deg up has a planet before the ring over open land`)
        const whole = await turnTo(page, best, false)
        console.log(`HOUR ${name}: Alpine's sun ${deg(here.up)} up; the Moon at ${best.hour} h, its sun ${deg(best.sun.up)} up${best.sunIn ? ' and in the frame' : ''}, with ${best.planets.join(', ')}; in by the ${best.side > 0 ? 'front' : 'back'}, the eye ${best.out} m before the ring, ${best.across} m to the right of its middle and turned ${best.round} deg and ${best.up} up`)
        console.log(`LOAD ${name}: ${load().toFixed(1)}`)
        const round = await page.evaluate(() => window.mira.worldArch.view.farRadius), { before, after, held, late } = await page.evaluate(how => window.__stage.cross(how), { name, side: best.side, speed: 12, limit: 60000 })
        if (late || !before || !after) throw new Error(`the car did not get through in 60 s: ${JSON.stringify({ late, before: !!before, held })}`)
        check(whole && held?.how === 'arch' && after.recipe === 'moon', `${name}: the picture was whole and the car came out on the Moon (${after.recipe}, ${held?.how ?? 'no record'}), held for ${ms(held?.released)}`)
        const shift = Math.hypot(...before.eye.map((v, i) => v - after.eye[i])), turned = Math.acos(Math.min(1, before.way.reduce((n, v, i) => n + v * after.way[i], 0) / Math.hypot(...before.way) / Math.hypot(...after.way))) * 180 / Math.PI
        check(before.ground && shift < 0.1 && turned < 0.05, `${name}: the eye stands the same in both, ${(shift * 100).toFixed(1)} cm and ${turned.toFixed(3)} deg apart`)

        const r = await page.evaluate(([name, told, round]) => window.__stage.compare(name, told, round), [name, { before, after }, round])
        console.log(`SKY ${name}: ${((after.time - before.time) / 1000).toFixed(2)} s from the last frame of the picture to the first without it, ${r.w} x ${r.h}${r.same ? '' : "; the Moon's own sky was NOT YET THERE in the first, so its turn is not taken off"}`)
        for (const q of r.rows) {
          const light = l => (l ? `${l.disc.toFixed(0)} of 255${l.lit - l.disc > 3 ? ` (its lit side ${l.lit.toFixed(0)})` : ''} by a sky of ${l.sky.toFixed(0)}` : 'at the edge'), enough = q.light?.every(l => l && Math.max(Math.abs(l.disc - l.sky), Math.abs(l.lit - l.sky)) >= SEEN)
          console.log(`SKY ${name}: ${q.id}, ${deg(q.up)} up${q.r > 1 ? `, ${(q.r * 2).toFixed(0)} px wide` : ''}: ${place(q.at)} before, ${q.moved === null ? 'GONE after' : `${place(q.to)} after, ${px(q.moved)} on, the sky's own turn ${px(q.own)}, out of its place by ${px(q.jump)}`}; ${q.drawn ? `as drawn ${px(q.drawn.by)} on, ${px(q.drawn.left)} of it no turn, alike ${q.drawn.like.toFixed(2)}` : q.shown ? 'not to be followed as drawn' : 'out of the frame or behind land'}${q.light ? `; ${light(q.light[0])} before, ${light(q.light[1])} after: ${enough ? 'SEEN' : 'NOT SEEN'}` : ''}`)
        }
        const wrong = r.rows.filter(q => q.moved === null || q.jump > JUMP || (q.drawn?.left ?? 0) > JUMP), stars = r.rows.filter(q => q.id.startsWith('star ')).length
        check(!wrong.length && !r.gone.length, `${name}: nothing in the sky is more than ${JUMP} px out of its place as the picture gives way${wrong.length ? `: ${wrong.map(q => `${q.id} ${q.moved === null ? 'is gone' : px(Math.max(q.jump, q.drawn?.left ?? 0))}`).join(', ')}` : ''}${r.gone.length ? `; only after it: ${r.gone.join(', ')}` : ''}`)
        check(r.seen.length > 0, `${name}: a planet is seen against the sky in both (${r.seen.join(', ') || 'none'})`)
        if (part === 'night') check(stars === 3, `${name}: three bright stars were followed (${stars})`)
        else if (stars < 3) console.log(`NOTE ${name}: ${stars} stars bright enough to follow by this light`)
        if (part === 'dusk' && !r.rows.some(q => q.id === 'the sun' && q.shown)) console.log(`NOTE ${name}: the sun's disc is not in this frame, or land is before it; its line is by the numbers alone`)
        await writeFile(path.join(out, `${name}-both.png`), Buffer.from(await page.evaluate(names => window.__stage.both(names), [`${name}-before`, `${name}-after`]), 'base64'))
        await sheet(page, name, ['before', 'mid', 'after'].map(n => `${name}-${n}`))
        await save(page, said)
      } catch (error) { check(false, `${name}: ${error?.message ?? error}`) }
      for (const context of browser.contexts()) await context.close().catch(() => {})
    }
  }

  async function ground(recipe, size, ...asked) {
    const WHEN = { day: 40, low: 6, night: -35 }, FROM = { volcanic: 'ice.526290~v=1,world.arch=1', ice: 'moon.594610~v=1,world.arch=1' }, parts = asked.length ? asked : Object.keys(WHEN)
    if (!FROM[recipe] || !SIZES[size] || parts.some(p => !(p in WHEN))) throw new Error(`no such ground: ${recipe} ${size} ${parts.join(' ')}`)
    const eye = { side: 1, out: 3.5, across: 0, over: EYE.over, fov: EYE.fov[size], up: -7 }
    const part = async when => {
      const name = `ground-${recipe}-${size}-${when}`, { page } = await enter(name, FROM[recipe], size, 3)
      await ringUp(page)
      await page.evaluate(`(${installPair})(${skyPlanets}, ${pictureTools}, ${pastStone}, ${JSON.stringify({ HALF, SEEN, RING })})`)
      await page.evaluate(`(${installGround})()`)
      await light(page, when === 'night' ? DARK : DAY)
      await park(page, 40, 0)
      await page.evaluate(how => window.__stage.byRing(how), { ...eye, out: 9, up: 0 })
      if (!await openingWhole(page)) throw new Error('the picture was not whole')
      // Each hour once, then between the two that stand round the height asked for.
      const skies = hours => page.evaluate(hours => window.__stage.skies(hours, 1), hours), want = WHEN[when], off = s => Math.abs(s.sun.up - want)
      const day = await skies(Array.from({ length: 24 }, (_, i) => i))
      const between = day.flatMap((a, i) => { const b = day[(i + 1) % 24], k = (want - a.sun.up) / (b.sun.up - a.sun.up); return k > 0 && k < 1 ? [a.hour + k] : [] })
      const best = [...day, ...(between.length ? await skies(between) : [])].sort((a, b) => off(a) - off(b))[0]
      await page.evaluate(hour => window.__stage.farHour(hour, false), best.hour)
      await sleep(500)
      const whole = await openingWhole(page)
      await page.evaluate(how => window.__stage.byRing(how), eye)
      await sleep(1500)
      const round = await page.evaluate(() => window.mira.worldArch.view.farRadius)
      const { before, after, held, late } = await page.evaluate(how => window.__stage.cross(how), { name, side: 1, speed: 12, limit: 60000 })
      if (late || !before || !after) throw new Error(`the car did not get through in 60 s: ${JSON.stringify({ late, before: !!before, held })}`)
      check(whole && held?.how === 'arch' && after.recipe === recipe && before.ground, `${name}: the picture was whole and the car came out there (${after.recipe}), held for ${ms(held?.released)}`)
      const told = await page.evaluate(([name, told, round]) => window.__stage.ground(name, told, round), [name, { before, after }, round])
      await sleep(2500)
      await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4) }, `${name}-settled`)
      console.log(`HOUR ${name}: seed ${told.seed}, ${best.hour.toFixed(2)} h, its sun ${best.sun.up.toFixed(1)} deg up; exposure ${told.exposure.toFixed(3)}; load ${load().toFixed(1)}`)
      for (const r of told.rows) console.log(`GROUND ${name}: ${r.called}, ${r.n} places: picture ${r.a.map(v => v.toFixed(0)).join(' ')} varies ${r.sa.toFixed(1)}; world ${r.b.map(v => v.toFixed(0)).join(' ')} varies ${r.sb.toFixed(1)}; apart ${r.a.map((v, i) => (r.b[i] - v).toFixed(0)).join(' ')}`)
      check(told.rows.length > 2, `${name}: land was measured at ${told.rows.length} distances`)
      await writeFile(path.join(out, `${name}-both.png`), Buffer.from(await page.evaluate(names => window.__stage.both(names), [`${name}-before`, `${name}-after`]), 'base64'))
      await save(page, a => `level ${a.level}, sun ${a.sun?.toFixed?.(0) ?? 'unknown'} deg up`)
    }
    // One at a time: several pages in one Chrome starve each other's frames.
    for (const when of parts) await part(when).catch(error => check(false, `ground-${recipe}-${size}-${when}: ${error?.message ?? error}`)).finally(async () => { for (const context of browser.contexts()) await context.close().catch(() => {}) })
  }

  async function wet(size, dayOnly) {
    if (!SIZES[size]) throw new Error(`no such size: ${size}`)
    const phone = size === 'phone', SEA = 30
    const destination = { recipe: 'archipelago', seed: 8526, spaceBases: 0 }
    const link = `${destination.recipe}.${destination.seed}~world.lavaAltitude=${SEA},world.spaceBases=${destination.spaceBases},world.arch=1`
    /** One picture, once what shows in the opening is whole and the eye has stood for a while. */
    const take = async (page, name, where, opening = true) => {
      const { over } = await stand(page, where)
      const whole = !opening || await openingWhole(page)
      await sleep(3000)
      await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4) }, name)
      if (opening) check(whole, `${name}: the picture in the opening is whole, from ${over.toFixed(1)} m over the deck`)
    }
    const told = a => `level ${a.level}, sun ${a.sun?.toFixed(0)} deg up, eye at ${a.eye.map(v => v.toFixed(0)).join(', ')}`, wide = phone ? 78 : 58

    const name = `wet-${size}`, { page, at } = await enter(name, link, size, 3)
    check(at.sea === SEA && at.bases === 0 && at.arch === true, `${name}: the sea is at ${SEA} m, there are no bases and the arch is on`)
    await ringUp(page)
    const site = await page.evaluate(() => window.mira.terrain.worldArchSite())
    if (!site?.wet) throw new Error(`${name}: ${link} no longer gives a wet site. Choose a flooded site before testing the causeways. No drive ran.`)
    console.log(`SITE ${name}: wet ${site.wet}, causeways ${JSON.stringify(site.causeways ?? null)}, at ${site.pose.p.map(v => v.toFixed(0)).join(', ')}, looking ${site.pose.n.map(v => v.toFixed(2)).join(', ')}`)
    check(site.causeways?.front > 0 && site.causeways?.back > 0, `${name}: the site is wet, with a causeway at both ends`)
    const { front, back } = site.causeways
    const atRest = (what, car, wet) => {
      console.log(`CAR ${what}: ${car.over.toFixed(2)} m over the deck, ${car.speed.toFixed(3)} m/s, ${car.off.toFixed(1)} m from where it was put; water ${car.water === null ? 'none under it' : `${(-car.water).toFixed(1)} m under the deck and ${car.deep.toFixed(1)} m deep`}`)
      check(Math.abs(car.over) < 0.4 && car.speed < 0.1 && car.off < 1 && (!wet || car.deep > 1), `${what}: the car stands at rest on the deck's own level${wet ? ', over water' : ''}`)
    }
    /** Off one end until it stands, and what the DRIVE line is made of. */
    const off = async (name, end) => {
      const sign = end === 'front' ? 1 : -1, foot = end === 'front' ? front : back, called = `${name}-off-${end}`
      await page.evaluate(() => { const { camera } = window.mira; window.__stage.pose = null; camera.clearCinematicPose(); camera.snapBehind() })
      await park(page, sign * (end === 'front' ? 8 : 5), 0, true)
      const r = await page.evaluate(how => window.__stage.driveOff(how), { sign, stop: foot + 6, half: HALF, speed: 9, limit: 60000, name: called })
      const m = v => `${v.toFixed(1)} m`, against = v => (v < 0 ? `${m(-v)} UNDER` : `${m(v)} over`)
      console.log(`DRIVE ${called}: wheels at their lowest ${against(r.low.wheels - r.sea)} the sea's level${r.low.water === null ? '' : ` and ${against(r.low.wheels - r.low.water)} the water there`}, ${m(r.low.out)} out; ${r.wet > 0 ? `IN WATER by ${m(r.wet)} at the deepest` : 'never in water'}; stopped ${m(r.out)} out, ${m(Math.abs(r.out - foot))} ${r.out < foot ? 'SHORT OF' : 'past'} the causeway's foot, ${m(Math.abs(r.side))} off its middle, ${against(r.wheels - r.sea)} the sea's level${r.late ? ', AND STILL MOVING after 60 s' : `, after ${(r.took / 1000).toFixed(0)} s`}`)
      console.log(`LAND ${called}: from there the ground goes ${r.ahead.map(a => `${a.by < 0 ? 'down' : 'up'} ${m(Math.abs(a.by))}${a.water ? ' into water' : ''} in ${a.on} m`).join(', ')}`)
      check(!r.late && r.out > foot && r.fast < 0.1 && r.upright > 0.8, `${called}: the car stands on the land past the causeway's foot`)
      check(r.wet <= 0 && r.low.wheels > r.sea, `${called}: its wheels never touched water`)
      // Between it and the ring, to one side: the car, and how much land there is past it.
      await take(page, `${called}-land`, { eye: [sign * (r.out - 15), -9, 5.5], look: [sign * (r.out + 6), 0, r.wheels - r.deck], fov: wide, over: 4 }, false)
    }
    for (const [when, sky] of dayOnly ? [['day', DAY]] : [['day', DAY], ['dark', DARK]]) {
      const at = `${name}-${when}`, sun = await light(page, sky)
      check(sun.up >= sky.from && sun.up <= sky.to, `${at}: ${sun.hour} h with the sun ${sun.up.toFixed(0)} deg up`)
      atRest(`${at} in front`, await park(page, 11, 4), false)
      await take(page, `${at}-front`, { eye: phone ? [56, 8, 6] : [38, 10, 5], look: [0, 0, 9], fov: wide })
      atRest(`${at} on the back causeway`, await park(page, -32, 4), true)
      await take(page, `${at}-back`, { eye: [-(back - 4), -26, 7], look: [-18, 0, 5], fov: phone ? 66 : 46 })
      await take(page, `${at}-causeway-to-ring`, { eye: [-62, 0, 1.6], look: [0, 0, 7], fov: wide })
      if (when === 'day') {
        await take(page, `${at}-back-near`, { eye: [-52, -30, 1.5], look: [-14, 0, 4], fov: wide })
        await take(page, `${at}-shore`, { eye: [-(back + 14), -9, 4], look: [-(back - 16), 0, 0], fov: wide, over: 3 })
      }
      await off(at, 'front')
      await off(at, 'back')
    }
    await save(page, told)

    // The same ring through Alpine's: in at the front, out at the back, and so out over the longer causeway and the tarn.
    const far = `through-${size}`, near = await enter(far, 'swamp.562949~world.arch=1', size, 3)
    await ringUp(near.page)
    const sun = await light(near.page, DAY)
    check(sun.up > 15, `${far}: by day, ${sun.hour} h with the sun ${sun.up.toFixed(0)} deg up`)
    await park(near.page, 45, 0)
    const first = { eye: [25, 0, 3], look: [0, 0, 8], fov: wide }
    await stand(near.page, first)
    const shown = await near.page.evaluate(async ({ site, destination, hours, limit }) => {
      const arch = window.mira.worldArch, view = arch.viewFor(true), end = performance.now() + limit
      if (arch.destination(true)?.recipe !== destination.recipe) throw new Error('Expected Tropic at the front of Mire')
      arch.other.setDestination(destination, site)
      view.setDestination(destination, site)
      view.prepare()
      const up = () => Math.asin(Math.max(-1, Math.min(1, view.uSun.value.y))) * 180 / Math.PI
      let hour = null
      while (performance.now() < end) {
        if (view.ready && view.settled) {
          if (hour !== null && up() > 25 && up() < 60) break
          if (!hours.length) break
          // The far sky, its light and its haze follow some frames after a sun is handed in: settled turns false with it and true again.
          hour = hours.shift(); const was = view.sun
          arch.options.hour = () => hour; arch.light.sun = null; arch.light.next = 0
          while (view.sun === was && performance.now() < end) await window.__stage.frames(1)
          await window.__stage.frames(4)
        } else await window.__stage.frames(4)
      }
      const at = view.farSite
      return { wet: at?.wet ?? null, uniform: view.uWetSite.value, p: at?.pose.p ?? null, causeways: at?.causeways ?? null, tier: view.tier, ready: view.ready, hour, up: up() }
    }, { site, destination, hours: DAY.hours, limit: PICTURE_LIMIT_MS })
    console.log(`FAR ${far}: ${JSON.stringify(shown)}`)
    check(shown.ready && shown.wet === true && shown.uniform === 1 && String(shown.p) === String(site.pose.p), `${far}: the opening shows the wet ring's own place`)
    check(shown.up > 15, `${far}: by day there too, ${shown.hour} h with the sun ${shown.up.toFixed(0)} deg up`)
    await take(near.page, `${far}-front-25m`, first)
    await take(near.page, `${far}-front-9m`, { eye: [9, 0, 2.5], look: [-30, 0, 3], fov: wide })
    await park(near.page, -45, 0)
    await take(near.page, `${far}-back-9m`, { eye: [-9, 0, 2.5], look: [30, 0, 3], fov: wide })
    await save(near.page, told)
  }
}

/** first-drive.mjs from Alpine to `to`, still or as a film, `held` or let go behind the picture (`on`); then what its page noted of the crossing. */
/** `of`: a commit to drive in place of the build that is served, for the same crossing before a change. */
async function drive(base, out, [to, how, size = 'desktop', of], film, check) {
  const starts = { volcanic: 'ice', archipelago: 'swamp', alpine: 'archipelago' }
  if (!starts[to] || !['held', 'on'].includes(how) || !SIZES[size] || (size === 'phone' && !film)) { check(false, `no such ${film ? 'film' : 'drive'}: ${to} ${how} ${size}`); return }
  if (of) base = (await serveBuild('before', of)).url
  const name = film ? `film-${to}-${how}-${size}` : `drive-${to}-${how}${of ? '-before' : ''}`, dir = path.join(out, name), record = path.join(dir, 'work.json'), here = path.dirname(fileURLToPath(import.meta.url))
  await mkdir(dir, { recursive: true })
  const before = load()
  console.log(`LOAD ${name}: ${before.toFixed(1)}`)
  const child = spawn(process.execPath, ['--import', import.meta.url, path.join(here, 'first-drive.mjs'), dir, ...(film ? ['--clip'] : []), ...(how === 'on' ? ['--drive-on'] : [])], {
    env: { ...process.env, NEXUS_URL: base, ARCH_FROM: starts[to], ARCH_TO: to, ARCH_WITNESS: '0', ARCH_ENTER_LIMIT_S: '240', ARCH_TRACE: '1', OWN_AFTER_RECORD: record, OWN_AFTER_SIZE: size }, stdio: ['ignore', 'pipe', 'pipe'],
  })
  started.add(child)
  let log = ''
  for (const from of [child.stdout, child.stderr]) from.on('data', d => { log += d })
  const timer = setTimeout(() => { log += `\nended after ${DRIVE_LIMIT_MS / 1000} s\n`; child.kill('SIGTERM') }, DRIVE_LIMIT_MS)
  const code = await new Promise(r => { child.on('close', r); child.on('error', error => { log += error; r(1) }) })
  clearTimeout(timer)
  await writeFile(path.join(dir, 'drive.log'), log)
  for (const line of log.split('\n')) if (/^(PASS|FAIL|FAILED|ROOM|WORLD|SEATED|FROM|ON |HOLD |APPROACH|SPEED|QUALITY|PICTURE|LANDING|SUN|CLIP|DROVE|STUCK|NO ARCH|NOT IN PLAY)/.test(line)) console.log(line)
  check(code === 0, `${name}: first-drive.mjs drove through (exit ${code})`)
  const read = file => readFile(file, 'utf8').then(JSON.parse, () => null), told = await read(path.join(dir, 'drive.json')), work = await read(record)
  const hold = told?.lastHold
  if (work?.sky && !work.error) skyLines(name, work.sky, size, film, before, check)
  if (film) { if (!work?.sky || work.error) check(false, `${name}: nothing was noted of its sky: ${work?.error ?? 'no record was saved'}`); return }
  if (!work || work.error || !work.frames || !hold || (how === 'on' && !hold.drove)) { check(false, `${name}: no record of the crossing's work: ${work?.error ?? (work ? 'no crossing was written down' : 'none was saved')}`); return }

  // The clock of all of them is the page's own. From the plane to 2.5 s after the world is shown, as first-drive.mjs counts.
  // A held driver is let go as the world is shown.
  const shown = hold.drove?.shown ?? hold.released, plane = hold.startedAt, free = plane + hold.released, end = plane + shown + 2500, inside = work.frames.filter(f => f.at + f.ms > plane && f.at < end)
  const spans = test => inside.flatMap(f => f.spans.filter(s => test(s.name)).map(s => ({ ...s, at: f.at })))
  const sum = list => list.reduce((n, s) => n + s.ms, 0), calls = list => list.reduce((n, s) => n + s.calls, 0)
  const bakes = work.bakes.filter(at => at > plane && at < end), tiles = spans(n => n === 'sky.planetTile')
  console.log(`TRACE ${name}: let go ${ms(hold.released)} after the plane, the world shown ${ms(shown)} after it; ${inside.length} frames over 33 ms from the plane to 2.5 s past that${work.lost ? `, and ${work.lost} long ones earlier or later that were not kept` : ''}`)
  console.log(`TRACE ${name}: sky.planetTile ${calls(tiles)} times${tiles.length ? `, ${ms(sum(tiles))}` : ''}; terrain.mapColours ${bakes.length} times${bakes.length ? `, ${bakes.map(at => ms(at - free)).join(' and ')} after it was let go, ${ms(sum(spans(n => n === 'terrain.mapColours')))} in the frames below` : ''}`)
  const slow = new Map()
  for (const s of spans(n => n.startsWith('terrain.slow.') || n === 'caverns.far')) { const seen = slow.get(s.name) ?? { calls: 0, ms: 0, most: 0 }; seen.calls += s.calls; seen.ms += s.ms; seen.most = Math.max(seen.most, s.ms); slow.set(s.name, seen) }
  // Only a frame over 33 ms is kept with its parts, so a piece that fell in a shorter one is not in these.
  for (const [piece, s] of slow) console.log(`SLOW ${name}: ${piece} ${s.calls} pieces, ${ms(s.ms)}, at most ${ms(s.most)} in one frame${piece === 'caverns.far' ? ' (inside terrain.slow.caverns: do not add the two)' : ''}`)
  if (!slow.size) console.log(`SLOW ${name}: no terrain.slow piece in a frame over 33 ms`)
  const long = inside.filter(f => f.ms > 50 && f.at + f.ms > free)
  for (const f of long) {
    const parts = f.spans.filter(s => s.ms >= 3).sort((a, b) => b.ms - a.ms).slice(0, 12).map(s => `${s.name.replace(/^System: /, '')} ${ms(s.ms)}${s.calls > 1 ? ` in ${s.calls}` : ''}`)
    const scripts = f.scripts.filter(s => s.durationMs >= 20).sort((a, b) => b.durationMs - a.durationMs).slice(0, 3).map(s => `${s.name} ${ms(s.durationMs)}`)
    console.log(`LONG ${name}: ${ms(f.ms)} at ${ms(f.at - free)} after it was let go${how === 'on' && f.at > plane + shown ? ', the world on show' : ''}, ${ms(f.loop)} in the game's loop: ${parts.join(', ') || 'nothing named'}${scripts.length ? `; the browser's own list: ${scripts.join(', ')}` : ''}`)
  }
  console.log(`LONG ${name}: ${long.length} frames over 50 ms after it was let go, the longest ${ms(Math.max(0, ...long.map(f => f.ms)))}; load ${before.toFixed(1)} before, ${load().toFixed(1)} after`)
  check(!calls(tiles), `${name}: no planet's map is painted in a frame`)
  check(bakes.length <= 1, `${name}: the map colours are baked at most once (${bakes.length})`)
}

/** What the page noted of the sky from control on: in how many frames a planet had no map, and for how long. `load`: the machine's as it began. */
function skyLines(name, sky, size, film, before, check) {
  const { draws } = sky, last = draws.length - 1, busy = `load ${before.toFixed(1)} before and ${load().toFixed(1)} after`
  const plane = draws.find(d => d[1] === 2)?.[0], next = draws.find(d => d[1] === 3)?.[0]
  /** Of the frames that showed something else than a cover or a picture, those with a planet without a map in column `at`; a frame lasts until the next. */
  const plain = (at, shows) => { let frames = 0, long = 0; draws.forEach((d, i) => { if (shows.includes(d[1]) && d[at] > 0) { frames++; if (i < last) long += draws[i + 1][0] - d[0] } }); return { frames, long } }
  const count = shows => draws.filter(d => shows.includes(d[1])).length, took = p => `${p.frames}${film ? '' : ` (${ms(p.long)})`}`
  check(sky.phone === (size === 'phone') && sky.levels.join() === '3', `${name}: a ${size} page at High from end to end (levels ${sky.levels.join(', ')})`)
  check(plane !== undefined && next !== undefined, `${name}: the sky was watched before the plane, behind the picture and after it: ${count([0])}, ${count([2])} and ${count([3])} frames`)
  const meant = sky.phone && sky.level <= 3 ? '; on a phone at High every planet is plain on purpose' : ''
  for (const [what, shows] of [['this world and the next, whenever one was on show', [0, 3]], ['the next world alone, from its first frame', [3]]]) {
    console.log(`PLAIN ${name}: ${what}, ${count(shows)} frames: with a planet in the frame that has no map ${took(plain(4, shows))}, with one over the horizon ${took(plain(3, shows))}, anywhere in that sky ${took(plain(2, shows))}; ${busy}${meant}`)
  }
  if (count([0, 3]) && !draws.some(d => d[1] === 3 && d[6] > 0)) console.log(`NOTE ${name}: no planet came into the frame in the next world, so only the counts over the horizon and anywhere say something`)
  for (const [id, p] of Object.entries(sky.plain)) console.log(`PLAIN ${name}: ${id} had no map in ${p.frames} frames, from ${ms(p.from - draws[0][0])} to ${ms(p.to - draws[0][0])} after control${plane === undefined ? '' : `; the plane was at ${ms(plane - draws[0][0])}`}`)
  // A film runs slower than the world in it, so its times say nothing.
  if (!meant && !film) console.log(`MAPS ${name}: ${sky.painted === null ? 'not every planet had its map by the end' : `every planet there is had its map ${ms(sky.painted - draws[0][0])} after control${plane === undefined ? '' : sky.painted < plane ? `, ${ms(plane - sky.painted)} before the plane` : `, ${ms(sky.painted - plane)} AFTER the plane`}`}; ${busy}`)
  if (!meant) check(sky.painted !== null, `${name}: every planet there is had its map by the end`)
  // The opening's own sky has a sun, stars and cloud and no planets (FarView.ts), so one in the frame here came with the change from picture to world.
  const list = seen => (seen?.length ? seen.map(b => `${b.id} ${b.wide.toFixed(0)} px wide at ${((b.x + 1) * 50).toFixed(0)}%, ${((1 - b.y) * 50).toFixed(0)}%${b.map ? '' : ', plain'}`).join('; ') : 'none')
  console.log(`PLANETS ${name}: in the frame before the plane: ${list(sky.before)}; in the picture: none is ever drawn there; as the next world came on show: ${list(sky.shown)}`)
  check(sky.deepest !== null && sky.deepest < 1, `${name}: the car is never under the ground of the world on show (at most ${sky.deepest === null ? 'unknown' : `${Math.max(0, sky.deepest).toFixed(2)} m`} in it)`)
}

/** In the page: how long its first entry took from the choice to play, and its steps in order. */
function entryTimes() {
  const t = window.miraStartup ?? {}, since = at => (typeof at === 'number' && typeof t.playRequestMs === 'number' ? at - t.playRequestMs : null)
  return { reveal: since(t.firstRevealMs), playable: since(t.firstPlayableFrameMs), steps: (t.entrySteps ?? []).map(({ name, ms }) => ({ name, ms })) }
}

/** Fire, from what `plates` told: every plate stands, is drawn and is solid where and as it is drawn, and there is nothing else. */
function judgePlates(check, called, p) {
  const n = p.list.length, asleep = p.list.filter(s => !s.solid).length, most = key => Math.max(...p.list.map(s => s[key]))
  const off = most('off'), beside = most('beside'), turned = most('turned')
  check(n > 0 && n % 4 === 0, `${called}: ${n} plates stand, at ${new Set(p.list.map(s => s.site)).size} places`)
  check(n > 0 && p.list.every(s => s.there) && p.kept === n, `${called}: every one of them is in the scene, and nothing else is kept with them (${p.kept})`)
  check(n > 0 && !asleep && off <= 0, `${called}: the solids of every plate are awake and inside the shape that is drawn (${asleep} asleep or gone, ${off <= 0 ? 'none outside' : `one ${off.toFixed(2)} m outside`})`)
  check(n > 0 && beside <= 0.02 && turned <= 1, `${called}: each solid meets the drawn face and has the correct orientation (at most ${beside.toFixed(3)} m and ${turned.toFixed(2)} degrees apart, 0.02 and 1 allowed)`)
  check(p.slabs === n && p.feet === (p.drums ? 0 : n), `${called}: the physics world holds only the expected plate solids (${p.slabs} ${p.drums ? 'drums' : 'slabs'}, ${p.feet} feet)`)
  check(!p.ice && !p.leads, `${called}: nothing of the ice and its leads is left`)
}

/** Ice's bears, from what `bears` told: each on solid ice or land, and dry on a round it really has. */
function judgeBears(check, called, bears) {
  for (const b of bears) console.log(`BEAR ${called}: ${b.bear} on ${b.on}, ${b.over} m over the ground there${b.ice === null ? '' : `, the solid ice ${b.ice} m over the sea`}, ${b.lead} m from the nearest lead; ${b.wet} of ${b.asked} places on its round in open water`)
  const idle = bears.filter(b => !(b.asked > 0)).map(b => b.bear)
  check(bears.length > 0 && bears.every(b => b.water === null && Math.abs(b.over) < 0.35 && (b.ice === null || Math.abs(b.ice) < 0.35)), `${called}: every one of ${bears.length} bears stands on solid ice or on land`)
  check(bears.length > 0 && !idle.length && bears.every(b => b.wet === 0), `${called}: and none walks through open water on its round${idle.length ? `: NO ROUND TO ASK ABOUT for ${idle.join(', ')}` : ''}`)
}

/**
 * What the pages of the build `name` said that they may not: an error nobody caught, a warning about something thrown away, any line with
 * `failed` in it, and an error the build `known` does not have. Numbers and room names differ from one page to the next, and are no difference.
 */
function consoleFaults(heard, name, known) {
  const plain = text => text.replace(/own[0-9a-z]{6,}/g, 'own').replace(/\d+/g, '#'), old = new Set(heard.filter(h => h.name === known && h.type === 'error').map(h => plain(h.text)))
  const bad = h => h.type === 'uncaught' || GONE.test(h.text) || /failed(?!":false)/.test(h.text) || (h.type === 'error' && !old.has(plain(h.text)))
  return [...new Set(heard.filter(h => h.name === name && bad(h)).map(h => h.text.slice(0, 300)))]
}

/** A commit built and served, as entry-cost.mjs does it; an address as it is. */
async function serveBuild(name, what) {
  if (/^https?:/.test(what)) return { name, url: what.replace(/\/$/, '') }
  console.log(`BUILD ${name} ${what}`)
  // Beside this process and not in place of it, so that a stop is heard while it builds.
  const made = await new Promise(done => {
    const build = spawn('bash', [path.join(os.homedir(), 'mira-runner/nexus-build.sh'), what], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, NEXUS_NESTED: '1' } }), told = { stdout: '', stderr: '' }
    started.add(build)
    for (const from of ['stdout', 'stderr']) build[from].on('data', d => { told[from] += d })
    const timer = setTimeout(async () => { await end(build); done({ ...told, stderr: `${told.stderr}\nstopped after ${BUILD_LIMIT_MS / 1000} s` }) }, BUILD_LIMIT_MS)
    build.on('error', error => { clearTimeout(timer); done({ ...told, stderr: String(error) }) })
    build.on('close', status => { clearTimeout(timer); done({ ...told, status }) })
  })
  if (made.status !== 0) throw new Error(`the ${name} build failed: ${(made.stderr || made.stdout).slice(-1500)}`)
  const dir = made.stdout.trim().split('\n').at(-1), port = await new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
  await writeFile(path.join(dir, 'dist', '.assetsignore'), '*.map\n')
  let log = ''
  const child = spawn(process.execPath, ['tools/dry-run-server.mjs', '--dir', dir, '--port', String(port), '--ip', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
  for (const from of [child.stdout, child.stderr]) from.on('data', d => { log += d })
  started.add(child)
  const url = `http://127.0.0.1:${port}`
  for (const by = Date.now() + SERVE_LIMIT_MS; ;) {
    try { if ((await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) })).ok) break } catch { /* not up yet */ }
    if (child.exitCode !== null || Date.now() > by) throw new Error(`the ${name} server did not answer: ${log.slice(-1500)}`)
    await sleep(500)
  }
  console.log(`SERVED ${name} from ${dir}, pid ${child.pid}`)
  return { name, url }
}

/** In the page. The level is marked incomplete throughout preparation, even on a successful entry. */
function entryOutcome() {
  const { game, shell } = window.mira, timing = window.miraStartup
  if (timing?.deviceLost) return timing.deviceLost
  if (game.incompleteEntryLevel != null && game.preparingWorld === false) return 'entry preparation stopped'
  if (shell.transitioning) return false
  if (!shell.playing && timing?.playRequestMs == null) return 'back in the lobby'
  return shell.playing && typeof timing?.firstPlayableFrameMs === 'number' && 'playing'
}

/** One ordinary entry from the lobby, no arch, in two builds by turns: from the choice to play to play, and what the cover waited at its end. */
async function entry(out, args, check, shaders = false) {
  const trace = shaders ? await import('./entry-shaders.mjs') : null
  const option = (name, usual) => { const i = args.indexOf(name); return i < 0 ? usual : Number(args.splice(i, 2)[1]) }
  const loads = option('--loads', 3), rest = option('--rest', 5), [before, after, world = 'alpine', given = '3'] = trace ? args.slice(0, 2) : args, level = Number(given)
  const seeds = { alpine: 373048, volcanic: 982014, ice: 526290, ares: 102488 }
  const worlds = trace ? (args[2] ?? 'alpine,volcanic').split(',') : [world], backends = trace ? (args[3] ?? 'webgpu').split(',') : ['webgpu'], only = trace && args[4] ? args[4].split(',') : null
  if (!worlds.every(w => seeds[w]) || !backends.every(b => b === 'webgpu' || b === 'webgl')) throw new Error(`no such worlds or backends: ${worlds} ${backends}`)
  if (!before || !after || !seeds[world] || !(level >= 1 && level <= 6) || !(loads >= 1) || !(rest >= 0)) throw new Error('entry wants two addresses or commits, then alpine or volcanic and a level')
  const runs = [], errors = new Set()
  let browser = null, phone = false
  const median = list => { const l = [...list].sort((a, b) => a - b), m = l.length >> 1; return l.length ? (l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2) : null }
  const visit = async (build, called, world, level, size = 'desktop', backend = 'webgpu') => {
    const seed = seeds[world]
    await sleep(rest * 1000)
    // A browser of its own for each load. One that is there already, as a phone's, is used as it is, in a new tab.
    if (!process.env.NEXUS_CDP) { await browser?.close().catch(() => {}); browser = null }
    if (!browser) {
      browser = await openBrowser()
      const { userAgent } = await (await browser.newBrowserCDPSession()).send('Browser.getVersion')
      phone = /Android/.test(userAgent)
      if (!runs.length) console.log(`BROWSER ${browser.version()}, ${phone ? "a phone's own" : 'desktop'}`)
    }
    if (trace && phone) throw Error('Shader comparison needs desktop Chrome for both viewport sizes')
    const context = phone ? browser.contexts()[0] : await browser.newContext(SIZES[size]), page = await context.newPage()
    const said = new Set()
    let interrupted, entering = false
    const broken = new Promise(resolve => { interrupted = resolve })
    page.on('pageerror', e => { said.add(e.message); if (entering) interrupted(e.message) })
    page.on('console', m => {
      const message = m.text()
      if (m.type() === 'error' || (m.type() === 'warning' && /failed/i.test(message))) said.add(message)
      if (entering && /^(Covered entry warm-up failed|World descent failed|World preparation failed)/.test(message)) interrupted(message)
    })
    // A page that stopped answering must not hold its own failure report open.
    const diagnose = (...args) => Promise.race([page.evaluate(...args).catch(() => null), sleep(500).then(() => null)])
    try {
      if (trace) await page.addInitScript(trace.watchShaders)
      await page.goto(`${build.url}/?${new URLSearchParams({ planet: world, seed, room: `ownentry${Date.now().toString(36)}`, vehicle: 'buggy', daydream: 0, gfx: level, ...(backend === 'webgl' ? { webgl: 1 } : {}) })}`, { timeout: 120000 })
      if (phone) await page.bringToFront()
      const lobby = await page.waitForFunction(benchLobby, 'entry', { timeout: 60000, polling: 200 })
        .catch(async error => {
          if (error.name !== 'TimeoutError') throw error
          const state = await diagnose(benchLobby, 'describe')
          throw new Error(`lobby not ready in 60 s. ${state ? JSON.stringify(state, (_, v) => v ?? null) : 'Page did not answer'}`)
        })
      const mode = await lobby.jsonValue()
      await sleep(5000)
      const busy = load()
      // The form's own button, as biome-sweep.mjs presses it: the dive when there is a galaxy to dive from.
      entering = true
      const dive = await page.evaluate(() => { document.querySelector('.shell-play').click(); return window.mira.shell.dropping === true })
      const outcome = await Promise.race([broken, page.waitForFunction(entryOutcome, null, { timeout: ENTER_LIMIT_MS, polling: 100 }).then(h => h.jsonValue())])
      if (outcome !== 'playing') throw new Error(outcome)
      const told = await page.evaluate(entryTimes), at = await page.evaluate(() => { const { mira } = window, { governor } = mira.game.quality; return { phone: governor.mobile, level: governor.level, recipe: mira.planets.currentPlanet().id, arch: mira.params.get('world.arch')?.value ?? null } })
      const run = { build: build.name, called, lobby: mode, dive, load: busy, loadAfter: load(), ...at, ...told, wait: told.steps.find(s => s.name === 'covered work wait')?.ms ?? null }
      runs.push(run)
      for (const message of said) errors.add(`${build.name}: ${message}`)
      console.log(`ENTRY ${world} level ${level} ${build.name} ${called} (${mode}): ${ms(run.playable)} from the choice to play to the first frame to drive in, ${ms(run.reveal)} to the world on show, covered work wait ${run.wait === null ? 'not a step of this build' : ms(run.wait)}, ${dive ? 'by the dive' : 'WITHOUT THE DIVE'}; load ${busy.toFixed(1)} before and ${run.loadAfter.toFixed(1)} after`)
      if (trace) {
        const actual = await page.evaluate(() => ({ backend: window.mira.game.backend, seed: window.mira.params.get('world.seed').value }))
        if (actual.backend !== backend || actual.seed !== seed || at.phone !== (size === 'phone') || at.recipe !== world ||
            at.level !== (backend === 'webgl' ? Math.min(level, 2) : level) || at.arch === true || typeof told.playable !== 'number') throw Error('Unexpected entry ' + JSON.stringify({ ...actual, ...at }))
        await trace.shadersSettled(page)
        return await trace.saveShaders(page, out, { ...run, ...actual, revision: build.name === 'before' ? before : after })
      }
    } catch (error) {
      const warm = entering && await diagnose(() => {
        const { game, shell } = window.mira ?? {}
        return [game?.entryQualityLevel, game?.incompleteEntryLevel, shell?.performanceSource?.diagnosticReport?.()]
      })
      const reasons = new Set([error.message, ...said, ...(warm ? entryWarmth(...warm).warmReasons : [])])
      throw new Error(`${world} ${build.name} ${called}: ${[...reasons].join('\n')}`)
    } finally {
      if (phone) await page.close().catch(() => {}); else await context.close().catch(() => {})
    }
  }
  try {
    const builds = [await serveBuild('before', before), await serveBuild('after', after)]
    if (trace) {
      for (const backend of backends) for (const recipe of worlds) for (const [size, tier] of [['desktop', 3], ['phone', 2]]) {
        const name = [recipe, size, backend].join('-')
        if (only && !only.includes(name)) continue
        try {
          const pair = []
          for (const build of builds) pair.push(await visit(build, size, recipe, tier, size, backend))
          await trace.compareShaders(out, name, ...pair)
          check(true, name + ' shader comparison recorded')
        } catch (error) { check(false, name + ' ' + error.message) }
      }
      return
    }
    for (const build of builds) await visit(build, 'first, not counted', world, level)
    // Before and after, then the other way about, so that a machine growing warmer or busier falls on both.
    for (let i = 0; i < loads; i++) for (const build of i % 2 ? [...builds].reverse() : builds) await visit(build, `load ${i + 1}`, world, level)
    const of = name => runs.filter(r => r.build === name && r.called !== 'first, not counted'), a = of('before'), b = of('after')
    check(runs.every(r => r.recipe === world && r.level === level && r.arch !== true && r.phone === phone && typeof r.playable === 'number'), `entry ${world}: ${runs.length} entries into the world asked for at level ${level}, no arch, all timed`)
    check(runs.every(r => r.dive === runs[0].dive), `entry ${world}: all of them ${runs[0].dive ? 'by the dive' : 'without the dive'}`)
    check(b.every(r => r.wait !== null) && a.every(r => r.wait === null), `entry ${world}: only the build after has the step 'covered work wait'`)
    const line = (what, key) => { const x = median(a.map(r => r[key])), y = median(b.map(r => r[key])); console.log(`MEDIAN ${world} level ${level}, ${what}: before ${ms(x)} (${a.map(r => ms(r[key])).join(', ')}), after ${ms(y)} (${b.map(r => ms(r[key])).join(', ')}), ${y >= x ? '+' : ''}${ms(y - x)}; load ${Math.min(...runs.map(r => r.load)).toFixed(1)} to ${Math.max(...runs.map(r => r.loadAfter)).toFixed(1)}`) }
    line('choice to play to the first frame to drive in', 'playable')
    line('choice to play to the world on show', 'reveal')
    console.log(`MEDIAN ${world} level ${level}, covered work wait: after ${ms(median(b.map(r => r.wait)))} (${b.map(r => ms(r.wait)).join(', ')}), before has no such step; load ${Math.min(...b.map(r => r.load)).toFixed(1)} to ${Math.max(...b.map(r => r.loadAfter)).toFixed(1)}`)
    // Where else the two differ, a step's own name summed over an entry.
    const step = (list, name) => median(list.map(r => r.steps.filter(s => s.name === name).reduce((n, s) => n + s.ms, 0))), names = [...new Set(runs.flatMap(r => r.steps.map(s => s.name)))]
    const apart = names.map(name => ({ name, x: step(a, name), y: step(b, name) })).sort((p, q) => Math.abs(q.y - q.x) - Math.abs(p.y - p.x)).slice(0, 6)
    console.log(`STEPS ${world} level ${level}, the six that differ most, before and after: ${apart.map(p => `${p.name} ${ms(p.x)} and ${ms(p.y)}`).join('; ')}`)
    const cores = os.cpus().length, over = runs.filter(r => Math.max(r.load, r.loadAfter) > cores)
    if (over.length) console.log(`NOT A MEASUREMENT: ${over.length} of ${runs.length} entries were made at a load over this machine's ${cores} cores`)
  } finally {
    for (const line of [...errors].slice(0, 12)) console.log(`PAGE ERROR ${line}`)
    await browser?.close().catch(() => {})
    // The servers started here, by the processes kept, and nothing else.
    for (const child of started) if (child.exitCode === null) child.kill()
    await writeFile(path.join(out, trace ? 'shader-runs.json' : `entry-${world}-${level}.json`), JSON.stringify(runs, null, 2))
  }
}
