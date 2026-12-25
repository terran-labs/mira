/**
 * World arch (#993): the pictures and lines the arch's follow-up still owes, on the built game.
 *
 *   node tools/dev/world-arch/own-after.mjs <out-dir> sky <alpine|volcanic> <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> wet <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> drive <volcanic|archipelago> <held|on>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> film <volcanic|archipelago> <held|on> <desktop|phone>
 *   node tools/dev/world-arch/own-after.mjs <out-dir> entry <before> <after> [alpine|volcanic] [level] [--loads 3] [--rest 5]
 *
 * All but `entry` need a server at $NEXUS_URL and start none: own-after-job.sh builds, serves, runs these and stops it.
 *
 * sky: may a planet be seen as a plain disc? Pictures at once and 0.25, 0.5, 1 and 2 s after the cover is gone, the eye
 *   on a planet over the horizon at night, and after each set a sheet of the discs alone, enlarged.
 *   - change-<world>-desktop: Medium to High in play, in a page that has never been on High. `-before` is Medium,
 *     where every planet is plain: what a plain one looks like. This page also finds the hour for the others.
 *   - first-<world>-<size>: a first entry with that hour in its link, and what its cover waited for the maps.
 *   A phone's sky has maps from Cinematic up (AlienSkyMesh.syncCelestialMeta), so its first entry is judged there.
 *   Fire is also taken on a phone at High, where they are plain on purpose: a picture, not a check.
 *   Alpine's sky holds one body, its moon. Fire's holds four planets, and is the harder case.
 * wet: a ring that stands in water, the islands of seed 2 without bases and the sea raised to 25 m. The water is a mountain
 *   tarn 58 m over that sea, there whatever the sea does, and the land its back causeway comes to is the tarn's far rim.
 *   By day and after dark, wet-<size>-<day|dark>-: `front`, `back`, `causeway-to-ring` (an eye 1.6 m over the back causeway),
 *   and by day `back-near` and `shore`. Then a drive off each end by the game's own stick, seen by its own camera, until the
 *   car stands past the causeway's foot: `off-front-way` and `off-front-stands`, the same for the back, and `-land`, the
 *   car where it stopped with the land round it. A DRIVE line says how low its wheels came, over the sea and over the tarn,
 *   where it stopped, and how the ground goes on from there. It fails if the wheels touch water or the car does not stand.
 *   Last through-<size>-: the same ring through Alpine's, by day. The far view gives every world the sea it opens with, so
 *   there the sea lies at 0 m, and the ring's place is handed in: by itself that world's arch stands somewhere dry.
 * drive: first-drive.mjs from Alpine as it is, `held` as in the game or let go behind the picture (`on`), with what the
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
import { installShots, readPicture } from './drive-on.mjs'

const RECORD = process.env.OWN_AFTER_RECORD
const MARKS = [0, 0.25, 0.5, 1, 2]
const ENTER_LIMIT_MS = 240000, VEIL_LIMIT_MS = 180000, PICTURE_LIMIT_MS = 90000, DRIVE_LIMIT_MS = 560000
const SIZES = {
  desktop: { viewport: { width: 1440, height: 900 } },
  phone: { viewport: { width: 412, height: 915 }, deviceScaleFactor: 2, isMobile: true, hasTouch: true, userAgent: 'Mozilla/5.0 (Linux; Android 10; K) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/143.0.0.0 Mobile Safari/537.36' },
}
const sleep = ms => new Promise(r => setTimeout(r, ms))
/** The processes started here: a run ended from outside takes them with it. */
const started = new Set()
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
    if (!mira?.terrain || !mira.camera || !mira.worldArch || !mira.player) { requestAnimationFrame(start); return }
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
    /**
     * The car from where it stands off one end of the ring (`sign` 1 the front, -1 the back) by the game's own stick, down the
     * middle, until it is `stop` metres out, and then until it stands. How low its wheels came, and where it stood.
     */
    stage.driveOff = ({ sign, stop, half, speed, limit, name }) => new Promise(resolve => {
      const car = mira.player, input = game.input.external, { p, n } = mira.worldArch.standing.pose, size = terrain.wrapSize ?? 0, begun = performance.now()
      const near = d => (size > 0 ? d - Math.round(d / size) * size : d), level = mira.params.get('world.lavaAltitude').value, way = out => [p[0] + n[0] * out * sign, p[2] + n[2] * out * sign]
      const told = { low: { wheels: Infinity }, wet: 0, deck: p[1] - half, sea: level }
      let still = null, halfway = false
      const tick = () => {
        const at = car.object.position, v = car.body.linvel(), q = car.body.rotation(), now = performance.now(), dx = near(at.x - p[0]), dz = near(at.z - p[2])
        const out = (dx * n[0] + dz * n[2]) * sign, side = dx * n[2] - dz * n[0], wheels = at.y - car.restHeight(), fast = Math.hypot(v.x, v.y, v.z)
        const water = terrain.liquidKindAt(at.x, at.z) ? terrain.liquidHeightAt(at.x, at.z) : null
        if (water !== null) told.wet = Math.max(told.wet, water - wheels)
        if (wheels < told.low.wheels) told.low = { wheels, out, water }
        if (!halfway && out >= stop * 0.55) { halfway = true; shots.take(`${name}-way`, about()) }
        // A point 14 m on along the middle, against where the nose points (0 faces -z), as first-drive.mjs steers.
        const tx = n[0] * sign * 14 - n[2] * side, tz = n[2] * sign * 14 + n[0] * side
        const nose = Math.atan2(2 * (q.w * q.y + q.x * q.z), 1 - 2 * (q.x * q.x + q.y * q.y)), turn = Math.atan2(-tx, -tz) - nose
        const there = out >= stop, late = now - begun > limit
        input.x = there ? 0 : Math.max(-1, Math.min(1, -1.6 * Math.atan2(Math.sin(turn), Math.cos(turn))))
        input.y = there ? 0 : Math.max(0, Math.min(1, 0.25 + (speed - fast) * 0.5))
        input.brakes = there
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
  if (!dir || !['sky', 'wet', 'drive', 'film', 'entry'].includes(kind) || (kind !== 'entry' && !base)) { console.error('name a folder and a run: sky, wet, drive, film or entry; and set NEXUS_URL for all but entry'); return 2 }
  for (const signal of ['SIGTERM', 'SIGINT', 'SIGALRM']) process.once(signal, () => { console.log(`FAIL ended by ${signal}, past its limit`); for (const child of started) if (child.exitCode === null) child.kill(); process.exit(124) })
  const out = path.resolve(dir), checks = [], errors = new Set()
  await mkdir(out, { recursive: true })
  const check = (ok, what) => { console.log(`${ok ? 'PASS' : 'FAIL'} ${what}`); checks.push(!!ok) }
  if (!['sky', 'wet'].includes(kind)) {
    if (kind === 'entry') await entry(out, rest, check).catch(error => check(false, `entry: ${error?.message ?? error}`))
    else await drive(base, out, rest, kind === 'film', check)
    return checks.every(Boolean) && checks.length ? 0 : 1
  }
  const browser = await openBrowser()

  /** A page of its own in `world`, a world link's code, at quality `level`, once its player has control. `first`: the eye's planet from under the cover on. */
  const enter = async (name, world, size, level, first = null) => {
    const page = await (await browser.newContext(SIZES[size])).newPage()
    page.on('pageerror', e => errors.add(`${name}: ${e.message}`))
    page.on('console', m => { if (m.type() === 'error') errors.add(`${name}: ${m.text().slice(0, 300)}`) })
    await page.addInitScript({ content: `(${installStage})(${installShots}, ${skyPlanets}, ${JSON.stringify(MARKS)}, ${JSON.stringify(first && { body: first, name })})` })
    const room = `own${Date.now().toString(36)}`
    await page.goto(`${base}/?${new URLSearchParams({ world, room, gfx: level, vehicle: 'buggy', autoplay: 1, daydream: 0 })}`, { timeout: 60000 })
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
    return { page, at }
  }
  /** Writes down every picture of a page, with a line for each, then closes it. What was seen in each. */
  const save = async (page, told) => {
    const frames = [], failed = await page.evaluate(() => window.__archShots.error)
    for (let i = 0, n = await page.evaluate(() => window.__archShots.pictures.length); i < n; i++) {
      const { png, ...picture } = await page.evaluate(readPicture, i)
      if (png) await writeFile(path.join(out, `${picture.name}.png`), Buffer.from(png, 'base64'))
      frames.push(picture)
      console.log(`FRAME ${picture.name}: ${png ? told(picture.about) : `NOT SAVED, ${picture.error}`}`)
    }
    check(frames.length > 0 && frames.every(f => !f.error) && !failed, `${frames.length} pictures saved${failed ? `: ${failed}` : ''}`)
    await page.context().close()
    return frames
  }

  try {
    if (kind === 'sky') await sky(...rest)
    else await wet(rest[0])
  } catch (error) { check(false, String(error?.message ?? error)) } finally {
    for (const line of [...errors].slice(0, 12)) console.log(`PAGE ERROR ${line}`)
    await browser.close().catch(() => {})
  }
  return checks.length && checks.every(Boolean) ? 0 : 1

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
    const sheet = async (page, name, names) => {
      const made = await page.evaluate(n => window.__stage.sheet(n), names)
      if (made) { await writeFile(path.join(out, `${name}-discs.png`), Buffer.from(made.png, 'base64')); console.log(`SHEET ${name}-discs: columns ${names.join(', ')}; rows ${made.ids.join(', ')}`) }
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

  async function wet(size) {
    if (!SIZES[size]) throw new Error(`no such size: ${size}`)
    const phone = size === 'phone', DAY = { hours: [15, 9.5, 14, 10.5, 13, 16, 8, 17, 7], from: 25, to: 60 }, DARK = { hours: [0, 23, 1, 22, 2, 21, 3], from: -90, to: -20 }, SEA = 25
    // Half the opening's height (contract.ts ARCH_OPENING_HEIGHT): the deck lies that far under the pose's own point.
    const HALF = 12.5
    /** Hold the eye at a place: metres out from the opening (behind it negative), to the right, and over the deck or, if that is higher, the ground. */
    const stand = (page, { eye, look, fov, over = 2 }) => page.evaluate(({ eye, look, fov, over, half }) => {
      const { mira, __stage: stage } = window, { p, n } = mira.worldArch.standing.pose, V = mira.game.camera.position.constructor, deck = p[1] - half
      const at = ([out, side, up], lift) => { const x = p[0] + n[0] * out + n[2] * side, z = p[2] + n[2] * out - n[0] * side; return new V(x, lift ? Math.max(deck + up, mira.terrain.heightAt(x, z) + over) : deck + up, z) }
      const pose = { eye: at(eye, true), target: at(look, false), fov }
      stage.pose = () => pose
      return { over: pose.eye.y - deck }
    }, { eye, look, fov, over, half: HALF })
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
    /** The sun held between two heights, the same wherever on the world the eye is. */
    const light = (page, sky) => page.evaluate(async ({ hours, from, to }) => {
      const { mira, __stage: stage } = window
      mira.params.set('sun.spatialScale', 0); mira.params.set('sun.dayLength', 0)
      for (const hour of hours) { mira.params.set('sun.timeOfDay', hour); await stage.frames(6); if (stage.sunUp() >= from && stage.sunUp() <= to) return { hour, up: stage.sunUp() } }
      return { hour: hours.at(-1), up: stage.sunUp() }
    }, sky)
    const ringUp = page => page.waitForFunction(() => {
      const { mira } = window, now = performance.now()
      if (window.ownGround !== mira.terrain.data || mira.terrain.ready === false || !mira.worldArch.standing) { window.ownGround = mira.terrain.data; window.ownSince = now }
      return now - window.ownSince > 3000 && !!mira.worldArch.view
    }, null, { timeout: PICTURE_LIMIT_MS, polling: 200 })
    /** One picture, once what shows in the opening is whole and the eye has stood for a while. */
    const take = async (page, name, where, opening = true) => {
      const { over } = await stand(page, where)
      const whole = !opening || await page.waitForFunction(() => { const { view } = window.mira.worldArch; return view.ready && view.settled && view.apertureMesh.visible && window.mira.terrain.ready !== false && !window.mira.game.quality.isLoading }, null, { timeout: PICTURE_LIMIT_MS, polling: 250 }).then(() => true, () => false)
      await sleep(3000)
      await page.evaluate(async name => { window.__stage.wanted.push(name); await window.__stage.frames(4) }, name)
      if (opening) check(whole, `${name}: the picture in the opening is whole, from ${over.toFixed(1)} m over the deck`)
    }
    const told = a => `level ${a.level}, sun ${a.sun?.toFixed(0)} deg up, eye at ${a.eye.map(v => v.toFixed(0)).join(', ')}`, wide = phone ? 78 : 58

    const name = `wet-${size}`, { page, at } = await enter(name, `archipelago.2~world.lavaAltitude=${SEA},world.spaceBases=0,world.arch=1`, size, 3)
    check(at.sea === SEA && at.bases === 0 && at.arch === true, `${name}: the sea is at ${SEA} m, there are no bases and the arch is on`)
    await ringUp(page)
    const site = await page.evaluate(() => window.mira.terrain.worldArchSite())
    console.log(`SITE ${name}: wet ${site.wet}, causeways ${JSON.stringify(site.causeways ?? null)}, at ${site.pose.p.map(v => v.toFixed(0)).join(', ')}, looking ${site.pose.n.map(v => v.toFixed(2)).join(', ')}`)
    check(site.wet === true && site.causeways?.front > 0 && site.causeways?.back > 0, `${name}: the site is wet, with a causeway at both ends`)
    if (!site.wet) throw new Error(`${name}: a dry ring proves nothing here`)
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
    for (const [when, sky] of [['day', DAY], ['dark', DARK]]) {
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
    const far = `through-${size}`, near = await enter(far, 'alpine.373048~v=1,terrain.alpineRevision=2,world.arch=1', size, 3)
    await ringUp(near.page)
    const sun = await light(near.page, DAY)
    check(sun.up > 15, `${far}: by day, ${sun.hour} h with the sun ${sun.up.toFixed(0)} deg up`)
    await park(near.page, 45, 0)
    const first = { eye: [25, 0, 3], look: [0, 0, 8], fov: wide }
    await stand(near.page, first)
    const shown = await near.page.evaluate(async ({ site, hours, limit }) => {
      const arch = window.mira.worldArch, { view } = arch, end = performance.now() + limit
      for (let i = 0; i < 12 && arch.destination()?.recipe !== 'archipelago'; i++) { arch.step(1); await window.__stage.frames(2) }
      view.setDestination({ recipe: 'archipelago', seed: 2, spaceBases: 0 }, site)
      view.prepare()
      const up = () => Math.asin(Math.max(-1, Math.min(1, view.uSun.value.y))) * 180 / Math.PI
      let hour = null
      while (performance.now() < end) {
        if (view.ready && view.settled) {
          if (hour !== null && up() > 25 && up() < 60) break
          if (!hours.length) break
          // The far sky, its light and its haze follow some frames after a sun is handed in: settled turns false with it and true again.
          hour = hours.shift(); const was = view.sun
          arch.options.hour = () => hour; arch.farSun = null; arch.sunLook = 0
          while (view.sun === was && performance.now() < end) await window.__stage.frames(1)
          await window.__stage.frames(4)
        } else await window.__stage.frames(4)
      }
      const at = view.farSite
      return { wet: at?.wet ?? null, uniform: view.uWetSite.value, p: at?.pose.p ?? null, causeways: at?.causeways ?? null, tier: view.tier, ready: view.ready, hour, up: up() }
    }, { site, hours: DAY.hours, limit: PICTURE_LIMIT_MS })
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
async function drive(base, out, [to, how, size = 'desktop'], film, check) {
  if (!['volcanic', 'archipelago'].includes(to) || !['held', 'on'].includes(how) || !SIZES[size] || (size === 'phone' && !film)) { check(false, `no such ${film ? 'film' : 'drive'}: ${to} ${how} ${size}`); return }
  const name = film ? `film-${to}-${how}-${size}` : `drive-${to}-${how}`, dir = path.join(out, name), record = path.join(dir, 'work.json'), here = path.dirname(fileURLToPath(import.meta.url))
  await mkdir(dir, { recursive: true })
  const before = load()
  console.log(`LOAD ${name}: ${before.toFixed(1)}`)
  const child = spawn(process.execPath, ['--import', import.meta.url, path.join(here, 'first-drive.mjs'), dir, ...(film ? ['--clip'] : []), ...(how === 'on' ? ['--drive-on'] : [])], {
    env: { ...process.env, NEXUS_URL: base, ARCH_FROM: 'alpine', ARCH_TO: to, ARCH_WITNESS: '0', ARCH_ENTER_LIMIT_S: '240', ARCH_TRACE: '1', OWN_AFTER_RECORD: record, OWN_AFTER_SIZE: size }, stdio: ['ignore', 'pipe', 'pipe'],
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

/** One ordinary entry from the lobby, no arch, in two builds by turns: from the choice to play to play, and what the cover waited at its end. */
async function entry(out, args, check) {
  const option = (name, usual) => { const i = args.indexOf(name); return i < 0 ? usual : Number(args.splice(i, 2)[1]) }
  const loads = option('--loads', 3), rest = option('--rest', 5), [before, after, world = 'alpine', given = '3'] = args, level = Number(given)
  const seed = { alpine: 373048, volcanic: 982014 }[world]
  if (!before || !after || !seed || !(level >= 1 && level <= 6) || !(loads >= 1) || !(rest >= 0)) throw new Error('entry wants two addresses or commits, then alpine or volcanic and a level')
  const runs = [], errors = new Set()
  let browser = null, phone = false
  const median = list => { const l = [...list].sort((a, b) => a - b), m = l.length >> 1; return l.length ? (l.length % 2 ? l[m] : (l[m - 1] + l[m]) / 2) : null }
  /** A commit built and served, as entry-cost.mjs does it; an address as it is. */
  const serve = async (name, what) => {
    if (/^https?:/.test(what)) return { name, url: what.replace(/\/$/, '') }
    console.log(`BUILD ${name} ${what}`)
    const made = spawnSync('bash', [path.join(os.homedir(), 'mira-runner/nexus-build.sh'), what], { encoding: 'utf8', timeout: 1200000, env: { ...process.env, NEXUS_NESTED: '1' } })
    if (made.status !== 0) throw new Error(`the ${name} build failed: ${(made.stderr || made.stdout || String(made.error)).slice(-1500)}`)
    const dir = made.stdout.trim().split('\n').at(-1), port = await new Promise((ok, fail) => { const s = createServer(); s.once('error', fail); s.listen(0, '127.0.0.1', () => { const { port } = s.address(); s.close(() => ok(port)) }) })
    let log = ''
    const child = spawn(process.execPath, ['tools/dry-run-server.mjs', '--dir', dir, '--port', String(port), '--ip', '127.0.0.1'], { stdio: ['ignore', 'pipe', 'pipe'], env: { ...process.env, CI: '1', WRANGLER_SEND_METRICS: 'false' } })
    for (const from of [child.stdout, child.stderr]) from.on('data', d => { log += d })
    started.add(child)
    const url = `http://127.0.0.1:${port}`
    for (const by = Date.now() + 90000; ;) {
      try { if ((await fetch(`${url}/status`, { signal: AbortSignal.timeout(5000) })).ok) break } catch { /* not up yet */ }
      if (child.exitCode !== null || Date.now() > by) throw new Error(`the ${name} server did not answer: ${log.slice(-1500)}`)
      await sleep(500)
    }
    console.log(`SERVED ${name} from ${dir}, pid ${child.pid}`)
    return { name, url }
  }
  const visit = async (build, called) => {
    await sleep(rest * 1000)
    // A browser of its own for each load. One that is there already, as a phone's, is used as it is, in a new tab.
    if (!process.env.NEXUS_CDP) { await browser?.close().catch(() => {}); browser = null }
    if (!browser) {
      browser = await openBrowser()
      const { userAgent } = await (await browser.newBrowserCDPSession()).send('Browser.getVersion')
      phone = /Android/.test(userAgent)
      if (!runs.length) console.log(`BROWSER ${browser.version()}, ${phone ? "a phone's own" : 'desktop'}`)
    }
    const context = phone ? browser.contexts()[0] : await browser.newContext(SIZES.desktop), page = await context.newPage()
    page.on('pageerror', e => errors.add(`${build.name}: ${e.message}`))
    try {
      await page.goto(`${build.url}/?${new URLSearchParams({ planet: world, seed, room: `ownentry${Date.now().toString(36)}`, vehicle: 'buggy', daydream: 0, gfx: level })}`, { timeout: 120000 })
      if (phone) await page.bringToFront()
      // The lobby as a player finds it: drawn, its world built, nothing still loading (gl-error-probe.mjs waits for the same), then five seconds more.
      await page.waitForFunction(() => { const { mira } = window; return mira?.game?.renderer?.backend && mira.game.startupFrames >= 3 && !mira.game.startupWarm && !mira.game.quality.isLoading && mira.terrain?.ready !== false && !!document.querySelector('.shell-play') }, null, { timeout: ENTER_LIMIT_MS, polling: 200 })
        .catch(() => { throw new Error(`the ${build.name} lobby was not ready in ${ENTER_LIMIT_MS / 1000} s`) })
      await sleep(5000)
      const busy = load()
      // The form's own button, as biome-sweep.mjs presses it: the dive when there is a galaxy to dive from.
      const dive = await page.evaluate(() => { document.querySelector('.shell-play').click(); return window.mira.shell.dropping === true })
      await page.waitForFunction(() => typeof window.miraStartup?.firstPlayableFrameMs === 'number' && window.mira.shell.playing && !window.mira.shell.transitioning, null, { timeout: ENTER_LIMIT_MS, polling: 100 })
        .catch(() => { throw new Error(`${build.name}: not in play ${ENTER_LIMIT_MS / 1000} s after the press`) })
      const told = await page.evaluate(entryTimes), at = await page.evaluate(() => { const { mira } = window, { governor } = mira.game.quality; return { phone: governor.mobile, level: governor.level, recipe: mira.planets.currentPlanet().id, arch: mira.params.get('world.arch')?.value ?? null } })
      const run = { build: build.name, called, dive, load: busy, loadAfter: load(), ...at, ...told, wait: told.steps.find(s => s.name === 'covered work wait')?.ms ?? null }
      runs.push(run)
      console.log(`ENTRY ${world} level ${level} ${build.name} ${called}: ${ms(run.playable)} from the choice to play to the first frame to drive in, ${ms(run.reveal)} to the world on show, covered work wait ${run.wait === null ? 'not a step of this build' : ms(run.wait)}, ${dive ? 'by the dive' : 'WITHOUT THE DIVE'}; load ${busy.toFixed(1)} before and ${run.loadAfter.toFixed(1)} after`)
    } finally {
      if (phone) await page.close().catch(() => {}); else await context.close().catch(() => {})
    }
  }
  try {
    const builds = [await serve('before', before), await serve('after', after)]
    for (const build of builds) await visit(build, 'first, not counted')
    // Before and after, then the other way about, so that a machine growing warmer or busier falls on both.
    for (let i = 0; i < loads; i++) for (const build of i % 2 ? [...builds].reverse() : builds) await visit(build, `load ${i + 1}`)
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
    await writeFile(path.join(out, `entry-${world}-${level}.json`), JSON.stringify(runs, null, 2))
  }
}
