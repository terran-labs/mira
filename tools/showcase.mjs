#!/usr/bin/env node
/**
 * Capture the release showcase at the top of what the game can draw: stills at 3840 x 2160
 * and short clips at a steady 60 frames per second, from a frozen release build, at the
 * Ultra quality level. See docs/RELEASE-SHOWCASE.md.
 *
 *   /Users/vtn/dev/Syn3h/tools/heavy.sh node tools/showcase.mjs --version v26.11.1607 --publish
 *
 * Options:
 *   --version  release version, e.g. v26.11.1607 (required). Without --dir or --url the
 *              frozen build of that release is found from release-notes/history.tsv and
 *              ../Syn3h-stable/releases.tsv.
 *   --dir      frozen build directory to serve with serve-stable instead
 *   --url      an already running server instead (not stopped)
 *   --port     port for the server this tool starts (default 5348)
 *   --out      output root (default captures/ in this checkout); files go to <out>/<version>/
 *   --only     comma separated shot ids (see tools/lib/showcase-scenes.mjs)
 *   --preview  quick look while composing: 1280 x 720, short settling, no clips encoded big
 *   --publish  after capturing, upload the files to the GitHub release <version> and rewrite
 *              the README's showcase block (the change is left uncommitted)
 *   --publish-only  publish an earlier capture in <out>/<version>/ without capturing again
 *   --repo     GitHub repository (default terran-labs/mira)
 *   --view     WIDTHxHEIGHT[@DPR], another window size, e.g. 1200x630@2 for the share card
 *              (tools/lobby-captures.mjs); not with --publish
 *   --bare     lobby shots only: hide the lobby's buttons, version line and world names with one
 *              injected style, leaving the wordmark, sun, orbits and worlds (the share card,
 *              tools/lobby-captures.mjs); not with --publish
 *   --params   JSON of parameter values set after load, e.g. '{"lobby.wordmark":1}'; local only
 *   --css      one extra style for lobby shots (the share card's logo box); recorded; local only
 *   --hud hidden  capture every in-world shot with the interface hidden (key I's Hidden);
 *              for the Welcome guide's pictures (tools/welcome-images.mjs), not for publishing
 *
 * How a frame is made. Chrome runs headed on the real GPU. The page's clock is virtual:
 * requestAnimationFrame and performance.now are driven by this tool, one frame of exactly
 * 1/60 s at a time, and each frame waits for the GPU to finish. The game, its physics and its
 * renderer run unchanged; only the pacing is the tool's, so a frame that takes 200 ms on a
 * busy machine still shows the world as a 60 fps player would see it, and clips play back
 * smoothly. Before each picture the tool waits for shaders to finish compiling and for a run
 * of quiet frames, so terrain, shadows, clouds and temporal smoothing have settled.
 */
import { spawn, execFile } from 'node:child_process'
import { access, mkdir, readFile, readdir, rm, stat, writeFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { promisify } from 'node:util'
import { fileURLToPath } from 'node:url'
import { chromium } from 'playwright-core'
import { resolveCaptureTeleport } from './capture-landmarks.mjs'
import {
  CLIP, FRAME_LIMITS, README_WIDTH, assetNames, buildManifest, frameStats, frozenIdFor, fullJpegArgs, hudModeOf,
  judgeFrame, missingFeature, mp4Args, parseArgs, readmeWebpArgs, renderReadmeSection, replaceReadmeSection,
  sceneUrl, selectShots, webpAnimArgs,
} from './lib/showcase-scenes.mjs'

const run = promisify(execFile)
const FFMPEG = process.env.FFMPEG ?? '/opt/homebrew/bin/ffmpeg'
const CJPEG = process.env.CJPEG ?? '/opt/homebrew/bin/cjpeg'
const CWEBP = process.env.CWEBP ?? '/opt/homebrew/bin/cwebp'
const IMG2WEBP = process.env.IMG2WEBP ?? '/opt/homebrew/bin/img2webp'
const GPU_ARGS = ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist', '--disable-background-timer-throttling', '--disable-renderer-backgrounding', '--disable-backgrounding-occluded-windows']
const here = fileURLToPath(new URL('.', import.meta.url))
const root = resolve(here, '..')

const options = parseArgs(process.argv.slice(2), ['version', 'dir', 'url', 'port', 'out', 'only', 'preview', 'publish', 'publish-only', 'repo', 'hud', 'view', 'bare', 'params', 'css'])
if (!options.version || !/^v[\w.-]+$/.test(options.version)) throw new Error('--version is required, like v26.11.1607')
if (options.dir && options.url) throw new Error('Give at most one of --dir or --url')
const version = options.version
const repo = typeof options.repo === 'string' ? options.repo : 'terran-labs/mira'
const preview = Boolean(options.preview)
// --view WIDTHxHEIGHT[@DPR]: another window, for a picture of another shape (the share card,
// tools/lobby-captures.mjs). The default is the README's 1920 x 1080 at device pixel ratio 2.
const VIEW = typeof options.view === 'string' ? parseView(options.view)
  : preview ? { width: 1280, height: 720, dpr: 1 } : { width: 1920, height: 1080, dpr: 2 }
if ((options.params || options.css) && options.publish) throw new Error('--params and --css are for local captures, not the release showcase')
const EXTRA_PARAMS = typeof options.params === 'string' ? JSON.parse(options.params) : {}
const EXTRA_CSS = typeof options.css === 'string' ? options.css : null
if (options.bare && options.publish) throw new Error('--bare is for the share card; the release showcase shows the lobby as it is')
// The share card's lobby: the scene without the interface over it. Recorded in the manifest.
const BARE_CSS = '.lobby-gear-dock, .lobby-version-dock, .galaxy-label { visibility: hidden !important; }'
if (options.view && options.publish) throw new Error('--view is for local captures; the release showcase is 1920 x 1080 at 2x')
function parseView(text) {
  const m = /^(\d{3,4})x(\d{3,4})(?:@([123]))?$/.exec(text)
  if (!m) throw new Error('--view takes WIDTHxHEIGHT or WIDTHxHEIGHT@DPR, e.g. 1200x630@2')
  return { width: Number(m[1]), height: Number(m[2]), dpr: Number(m[3] ?? 1) }
}
const SETTLE = preview ? { min: 30, quiet: 12, max: 240 } : { min: 120, quiet: 45, max: 900 }
const outDir = resolve(typeof options.out === 'string' ? options.out : join(root, 'captures'), version)
// --hud hidden: every in-world shot without the interface (the Welcome guide's pictures, which
// must not go stale when the HUD changes). The lobby keeps its own look.
if (options.hud !== undefined && options.hud !== 'hidden') throw new Error('--hud takes only "hidden"')
if (options.hud === 'hidden' && options.publish) throw new Error('--hud hidden is for local captures; do not publish it as the release showcase')
const shots = selectShots(typeof options.only === 'string' ? options.only.split(',') : null)
  .map(shot => options.hud === 'hidden' && shot.hud === 'driving' ? { ...shot, hud: 'hidden' } : shot)
const runTag = Date.now().toString(36)

if (options['publish-only']) { await publish(); process.exit(0) }

// --- the server -------------------------------------------------------------------------
let server = null
let base = typeof options.url === 'string' ? options.url : null
if (!base) {
  const dir = typeof options.dir === 'string' ? resolve(options.dir) : await frozenDir(version)
  const port = Number(options.port ?? 5348)
  if (!(port > 1024 && port < 65536)) throw new Error('Bad --port')
  server = spawn(process.execPath, [join(here, 'serve-stable.mjs'), '--dir', dir, '--port', String(port)], { stdio: ['ignore', 'pipe', 'inherit'] })
  console.log(`server pid ${server.pid} on port ${port}: ${dir}`)
  await new Promise((ok, fail) => {
    server.stdout.on('data', (d) => { if (String(d).includes('listening')) ok() })
    server.once('exit', (code) => fail(new Error(`serve-stable exited with ${code}`)))
  })
  base = `http://127.0.0.1:${port}/`
}
const stopServer = () => { if (server && server.exitCode === null) server.kill('SIGTERM') }
process.on('exit', stopServer)

async function frozenDir(v) {
  const history = await readFile(join(root, 'release-notes/history.tsv'), 'utf8')
  const releases = await readFile(resolve(root, '../Syn3h-stable/releases.tsv'), 'utf8')
  return resolve(root, '../Syn3h-stable', frozenIdFor(v, history, releases))
}

// --- the virtual clock, installed before any page script --------------------------------
/* eslint-disable no-undef */
function installClock() {
  const realNow = performance.now.bind(performance)
  const realRaf = window.requestAnimationFrame.bind(window)
  const realCancel = window.cancelAnimationFrame.bind(window)
  const st = { virtual: false, now: 0, queue: new Map(), next: 2 ** 30, frames: 0 }
  performance.now = () => st.virtual ? st.now : realNow()
  window.requestAnimationFrame = (cb) => { if (!st.virtual) return realRaf(cb); const id = st.next++; st.queue.set(id, cb); return id }
  window.cancelAnimationFrame = (id) => { if (!st.queue.delete(id)) realCancel(id) }
  // Readiness the game reports itself. 'entered': in play, the descent over, the world's staged
  // rebuild finished and drawing resumed. 'bots': the room's bots have arrived (they arrive one
  // at a time, paced by measured frame times, which this clock makes 60 fps ones).
  const READY = {
    entered() {
      const s = window.mira, p = s.player
      return s.shell.playing && !s.shell.dropping && s.terrain.ready !== false && !s.game.holdDraws
        && (p.kind === 'jet' || p.kind === 'hovercraft' || p.wheelsGrounded > 0)
    },
    // The lobby with its opening over: the sun lit, every world arrived, the wordmark's reveal
    // swept and its fade finished, and the camera at rest on its pose.
    lobby() {
      const g = window.mira.shell.galaxy
      const mode = window.mira.params.get('lobby.wordmark')?.value ?? 7
      return g.live && g.opening === null && g.settled && !g.returning && !g.flight && (mode <= 0 || g.markShown >= 0.999)
    },
    bots() {
      const s = window.mira, want = Math.min(4, s.params.get('bots.count')?.value ?? 4)
      return s.bots.vehicles.length >= want && !s.bots.arriving
    },
    botsSolid() {
      const list = window.mira?.bots?.vehicles ?? []
      return list.length > 0 && list.every((b) => !b.object?.userData?.materializing && !b.body?.isKinematic?.())
    },
  }
  const gpuIdle = () => window.mira?.game?.renderer?.backend?.device?.queue.onSubmittedWorkDone()
  const clock = window.__showcaseClock = {
    get frames() { return st.frames },
    start() { if (!st.virtual) { st.now = realNow(); st.virtual = true } },
    async step(n = 1) {
      for (let i = 0; i < n; i++) {
        st.now += 1000 / 60; st.frames++
        try { window.showcase?.onFrame?.(st.frames - (window.showcase.t0 ?? 0)) } catch (e) { console.error('showcase onFrame', e) }
        const due = [...st.queue.values()]; st.queue.clear()
        for (const cb of due) { try { cb(st.now) } catch (e) { console.error(e) } }
        await gpuIdle()
      }
    },
    /** Step until shaders stop compiling and `quiet` frames in a row are calm, within min..max. */
    /**
     * Step frames until a named readiness check passes, or `max` frames. Returns the frames
     * taken, or -1. The checks are plain functions here (no eval, so a page CSP cannot block them).
     */
    async until(name, max) {
      const check = READY[name]
      for (let i = 0; i < max; i++) {
        try { if (check()) return i } catch { /* not built yet */ }
        await clock.step(1)
      }
      return -1
    },
    async settle({ min, quiet, max }) {
      let calm = 0, i = 0
      for (; i < max; i++) {
        await clock.step(1)
        const g = window.mira?.game, perf = g?.performance
        const busy = !g || (perf?.pipelinesFresh ?? 0) > 0 || g.quality?.isLoading
        calm = busy ? 0 : calm + 1
        if (i + 1 >= min && calm >= quiet) break
      }
      return { frames: i + 1, calm }
    },
  }
}

// --- in-page staging helpers, installed after load ---------------------------------------
function pageHelpers() {
  const s = window.mira
  const V = s.game.camera.position.constructor
  const h = {
    V,
    onFrame: null,
    key(code, down) { window.dispatchEvent(new KeyboardEvent(down ? 'keydown' : 'keyup', { code, bubbles: true })) },
    forward(heading) { return { x: -Math.sin(heading), z: -Math.cos(heading) } },
    pos(body = s.player.body) { const t = body.translation(); return { x: t.x, y: t.y, z: t.z } },
    heading(body = s.player.body) { const q = body.rotation(); return Math.atan2(2 * (q.x * q.z + q.w * q.y), 1 - 2 * (q.x * q.x + q.y * q.y)) },
    ground(x, z) { return Math.max(s.terrain.heightAt(x, z), s.terrain.liquidHeightAt?.(x, z) ?? -Infinity) },
    wet(x, z) { return (s.terrain.liquidHeightAt?.(x, z) ?? -Infinity) > s.terrain.heightAt(x, z) },
    place(vehicle, x, z, heading, clearance = 1.2, y) {
      const at = new V(x, y ?? h.ground(x, z) + clearance, z)
      vehicle.teleport(at, heading)
    },
    /** A point `ahead` metres forward and `side` metres right of (x, z) facing heading. */
    offset(p, heading, ahead, side) { const f = h.forward(heading); return { x: p.x + f.x * ahead - f.z * side, z: p.z + f.z * ahead + f.x * side } },
    setVelocity(body, v) { body.setLinvel(v, true) },
    /** Place the bots as companions at readable distances (10 to 40 m), all facing `heading`. */
    companions(p, heading, spots) {
      s.bots.vehicles.forEach((bot, i) => {
        const spot = spots[i % spots.length], at = h.offset(p, heading, spot.ahead, spot.side)
        const air = bot.kind === 'jet' ? (spot.air ?? 14) : 0
        const botHeading = heading + (spot.turn ?? 0)
        h.place(bot, at.x, at.z, botHeading, 1.2 + air, spot.y)
        if (spot.speed || spot.vy) {
          const f = h.forward(botHeading)
          h.setVelocity(bot.body, { x: f.x * (spot.speed ?? 0), y: spot.vy ?? 0, z: f.z * (spot.speed ?? 0) })
        }
      })
    },
    setBotKinds(kinds) {
      kinds.forEach((kind, i) => {
        if (i < s.bots.vehicles.length) s.bots.setBotKind?.(i, kind)
      })
    },
    findCoast(mode = 'water') {
      const t = s.terrain, sun = h.sunHeading()
      const kindOk = (x, z) => {
        if (!h.wet(x, z)) return false
        const kind = t.liquidKindAt?.(x, z)
        return mode === 'lava' ? (!kind || kind === 'lava') : kind !== 'lava'
      }
      const best = h.search((x, z, heading) => {
        if (h.wet(x, z)) return -Infinity
        const f = h.forward(heading), at = (d, side = 0) => ({ x: x + f.x * d - f.z * side, z: z + f.z * d + f.x * side })
        if (h.wet(at(-12).x, at(-12).z)) return -Infinity
        let liqY = null
        const dists = mode === 'water' ? [14, 28, 48, 76, 110, 145] : [14, 28, 48, 76]
        for (const d of dists) {
          const q = at(d)
          if (!kindOk(q.x, q.z)) return -Infinity
          liqY ??= t.liquidHeightAt?.(q.x, q.z)
        }
        for (const side of [-14, 14]) {
          for (const d of (mode === 'water' ? [34, 80, 120] : [34])) {
            const q = at(d, side)
            if (!kindOk(q.x, q.z)) return -Infinity
          }
        }
        const shore = t.heightAt(x, z) - (liqY ?? 0)
        if (shore < 0.8 || shore > 5.5) return -Infinity
        const sideSun = Math.abs(Math.sin(heading - sun))
        if (mode === 'water') {
          const d80 = Math.max(0, (liqY ?? 0) - t.heightAt(at(80).x, at(80).z))
          const d120 = Math.max(0, (liqY ?? 0) - t.heightAt(at(120).x, at(120).z))
          return sideSun * 8 + Math.min(16, d80) * 3 + Math.min(16, d120) * 3 - Math.abs(shore - 2.4) * 2
        }
        return sideSun * 10 - Math.abs(shore - 2.4) * 2
      }, { step: 20 })
      if (best) {
        const f = h.forward(best.heading)
        return { ...best, liquidY: t.liquidHeightAt?.(best.x + f.x * 28, best.z + f.z * 28) ?? 0 }
      }
      const summit = t.summit?.() ?? { x: 0, z: 0 }
      for (let i = 0; i < 120; i++) {
        const a = i * Math.PI / 60, dx = -Math.cos(a), dz = -Math.sin(a)
        let x = summit.x + Math.cos(a) * t.size * 0.49, z = summit.z + Math.sin(a) * t.size * 0.49
        if (!kindOk(x, z)) continue
        for (let k = 0; k < 600 && h.wet(x, z); k++) { x += dx; z += dz }
        const heading = Math.atan2(-dx, -dz) + 0.25, f = h.forward(heading)
        if (kindOk(x + f.x * 25, z + f.z * 25)) {
          return { x: x - f.x * 4, z: z - f.z * 4, heading, liquidY: t.liquidHeightAt?.(x + f.x * 25, z + f.z * 25) ?? 0 }
        }
      }
      throw new Error(`no ${mode} coast found`)
    },
    /** Search a volcanic coast with open lava offshore and a gentle rising bank inland for shoreward rescue. */
    findLavaRescue() {
      const t = s.terrain, sun = h.sunHeading()
      const lavaOk = (x, z) => {
        if (!h.wet(x, z)) return false
        const kind = t.liquidKindAt?.(x, z)
        return !kind || kind === 'lava'
      }
      const best = h.search((x, z, heading) => {
        if (h.wet(x, z)) return -Infinity
        const f = h.forward(heading), at = (d, side = 0) => ({ x: x + f.x * d - f.z * side, z: z + f.z * d + f.x * side })
        let liqY = null
        for (const d of [10, 22, 36, 54]) {
          const q = at(d)
          if (!lavaOk(q.x, q.z)) return -Infinity
          liqY ??= t.liquidHeightAt?.(q.x, q.z)
        }
        for (const side of [-14, 14]) {
          const q = at(24, side)
          if (!lavaOk(q.x, q.z)) return -Infinity
        }
        const shore = t.heightAt(x, z) - (liqY ?? 0)
        if (shore < 0.8 || shore > 4.2) return -Infinity
        for (const d of [-10, -22, -38, -56, -78]) {
          for (const side of [-8, 0, 8]) {
            const q = at(d, side)
            if (h.wet(q.x, q.z)) return -Infinity
          }
        }
        const rise35 = t.heightAt(at(-35).x, at(-35).z) - (liqY ?? 0)
        const rise55 = t.heightAt(at(-55).x, at(-55).z) - (liqY ?? 0)
        if (rise35 < 3.5 || rise35 > 16 || rise55 > 24) return -Infinity
        const sideClear = (sign) => {
          const cam = at(28, sign * 18)
          return t.heightAt(cam.x, cam.z) - (liqY ?? 0)
        }
        if (Math.min(sideClear(1), sideClear(-1)) > 5) return -Infinity
        const sideSun = Math.abs(Math.sin(heading - sun))
        return sideSun * 8 + rise35 * 0.35 - Math.abs(shore - 2.2) * 1.5
      }, { step: 20 })
      if (best) {
        const f = h.forward(best.heading), at = (d, side = 0) => ({ x: best.x + f.x * d - f.z * side, z: best.z + f.z * d + f.x * side })
        const liqY = t.liquidHeightAt?.(at(24).x, at(24).z) ?? 0
        const sideSign = (t.heightAt(at(28, 18).x, at(28, 18).z) <= t.heightAt(at(28, -18).x, at(28, -18).z)) ? 1 : -1
        return { ...best, liquidY: liqY, sideSign }
      }
      const fallback = h.findCoast('lava')
      return { ...fallback, sideSign: 1 }
    },
    /** Search an open terrain patch with bounded slope and height variation over the full bounding box. */
    findOpenPlain(step = 24, maxRough = 4) {
      const t = s.terrain, sun = h.sunHeading()
      const best = h.search((x, z, heading) => {
        if (h.wet(x, z)) return -Infinity
        const f = h.forward(heading), y = t.heightAt(x, z)
        let rough = 0
        for (const d of [-22, -8, 0, 12, 26, 42]) {
          for (const side of [-20, -10, 0, 10, 20]) {
            const qx = x + f.x * d - f.z * side, qz = z + f.z * d + f.x * side
            if (h.wet(qx, qz)) return -Infinity
            rough = Math.max(rough, Math.abs(t.heightAt(qx, qz) - y))
          }
        }
        if (rough >= maxRough) return -Infinity
        const sideSun = Math.abs(Math.sin(heading - sun))
        return sideSun * 4 - rough
      }, { step })
      return best
    },
    /** Search an open dry plain framed so the side-front camera looks toward dramatic distant peaks. */
    findScenicPlain(step = 24, maxRough = 7.5) {
      const t = s.terrain, sun = h.sunHeading()
      return h.search((x, z, heading) => {
        if (h.wet(x, z)) return -Infinity
        const f = h.forward(heading), y = t.heightAt(x, z)
        let rough = 0
        for (const d of [-18, -6, 0, 12, 26, 42]) {
          for (const side of [-18, -9, 0, 9, 18]) {
            const qx = x + f.x * d - f.z * side, qz = z + f.z * d + f.x * side
            if (h.wet(qx, qz)) return -Infinity
            rough = Math.max(rough, Math.abs(t.heightAt(qx, qz) - y))
          }
        }
        if (rough >= maxRough) return -Infinity
        for (const d of [58, 86, 118]) {
          for (const side of [-12, 0, 12]) {
            const qx = x + f.x * d - f.z * side, qz = z + f.z * d + f.x * side
            if (h.wet(qx, qz) || Math.abs(t.heightAt(qx, qz) - y) > 26) return -Infinity
          }
        }
        const cam = h.offset({ x, z }, heading, 16, 20)
        if (t.heightAt(cam.x, cam.z) > y + 4.5) return -Infinity
        const lookPt = h.offset({ x, z }, heading, 9, 0)
        const rdx = lookPt.x - cam.x, rdz = lookPt.z - cam.z, rlen = Math.hypot(rdx, rdz) || 1
        const vx = rdx / rlen, vz = rdz / rlen
        for (const d of [45, 72]) {
          if (t.heightAt(lookPt.x + vx * d, lookPt.z + vz * d) > y + 22) return -Infinity
        }
        let maxSky = -Infinity, minSky = Infinity
        for (const ang of [-0.24, 0, 0.24]) {
          const ca = Math.cos(ang), sa = Math.sin(ang)
          const rx = vx * ca - vz * sa, rz = vx * sa + vz * ca
          for (const d of [140, 220, 310, 420, 560]) {
            const sh = t.heightAt(lookPt.x + rx * d, lookPt.z + rz * d)
            maxSky = Math.max(maxSky, sh); minSky = Math.min(minSky, sh)
          }
        }
        const peak = maxSky - y, relief = maxSky - minSky
        if (peak < 25) return -Infinity
        const sideSun = Math.abs(Math.sin(heading - sun))
        return peak * 0.45 + relief * 0.35 + sideSun * 18 - rough * 3
      }, { step })
    },
    /** Drive a bot vehicle toward a world point at full throttle for scripted showcase action. */
    driveBotToward(index, target, fireEvery = 0.5) {
      const brain = s.bots.brainList?.[index], v = s.bots.vehicles?.[index]
      if (!brain || !v?.body?.isValid?.()) return
      let fireClock = index * 0.2
      brain.directive = {
        kind: 'control',
        step(dt, input) {
          const hp = v.body.translation()
          const f = h.forward(h.heading(v.body))
          const dx = target.x - hp.x, dz = target.z - hp.z
          const err = Math.atan2(f.x * dz - f.z * dx, f.x * dx + f.z * dz)
          input.x = Math.max(-1, Math.min(1, err * 2.5))
          input.y = 1
          input.brakes = false
          if (fireEvery > 0) {
            fireClock += dt
            if (fireClock >= fireEvery) { input.fire = true; fireClock = 0 }
          }
          return true
        },
      }
    },
    snapCamera(from, to, fov = 55) {
      s.camera.clearCinematicPose?.(0)
      s.game.camera.position.set(from.x, from.y, from.z)
      s.game.camera.up.set(0, 1, 0)
      s.game.camera.lookAt(to.x, to.y, to.z)
      s.game.camera.fov = fov
      s.game.camera.updateProjectionMatrix()
      s.camera.setCinematicPose(new V(from.x, from.y, from.z), new V(to.x, to.y, to.z), fov)
    },
    /** Drive along a road (or straight) with a simple steering controller, on the frame clock. */
    driveRoad(kind = 'volcano', throttle = true) {
      const pts = s.terrain.roadPaths?.().find((r) => r.kind === kind)?.points ?? []
      let index = 0, best = Infinity
      const p0 = h.pos()
      pts.forEach((q, i) => { const d = Math.hypot(q.x - p0.x, q.z - p0.z); if (d < best) { best = d; index = i } })
      return () => {
        h.key('KeyW', throttle)
        if (!pts.length || best > 40) return
        const p = h.pos()
        while (index < pts.length - 6 && Math.hypot(pts[index].x - p.x, pts[index].z - p.z) < 12) index++
        const t = pts[Math.min(index + 2, pts.length - 1)]
        const want = Math.atan2(p.x - t.x, p.z - t.z), have = h.heading()
        const err = Math.atan2(Math.sin(want - have), Math.cos(want - have))
        h.key('KeyA', err > 0.06); h.key('KeyD', err < -0.06)
      }
    },
    /** Search a ring of the world for the best scoring spot. */
    search(score, { radius = s.terrain.size * 0.45, step = 24 } = {}) {
      let best = null
      for (let x = -radius; x <= radius; x += step) for (let z = -radius; z <= radius; z += step) {
        for (let a = 0; a < 8; a++) {
          const heading = a * Math.PI / 4, v = score(x, z, heading)
          if (Number.isFinite(v) && (!best || v > best.score)) best = { x, z, heading, score: v }
        }
      }
      return best
    },
    /** Heading that faces the sun on the ground plane, from the scene's directional light. */
    sunHeading() {
      let light = null
      s.game.scene.traverse((o) => { if (o.isDirectionalLight && !light) light = o })
      if (!light) return 0
      const dx = light.position.x - light.target.position.x, dz = light.position.z - light.target.position.z
      return Math.atan2(-dx, -dz)
    },
    /** Hold the cinematic camera at a pose computed from the player each frame, with `fov`. */
    // The cinematic camera eases toward its pose at about rate 2 per second, so it trails a
    // moving subject by velocity / 2: lead the pose by `lead` seconds of travel to cancel that.
    follow(fn, fov, lead = 0.5) {
      const before = h.onFrame
      h.onFrame = (i) => {
        before?.(i)
        const v = s.player.body.linvel(), speed = Math.hypot(v.x, v.z)
        const f = speed > 3 ? { x: v.x / speed, z: v.z / speed } : h.forward(h.heading())
        const res = fn(h.pos(), f, i)
        const k = res.lead ?? lead
        const at = (p) => new V(p.x + v.x * k, p.y + v.y * k, p.z + v.z * k)
        s.camera.setCinematicPose(at(res.from), at(res.to), res.fov ?? fov)
      }
    },
    upright() { const q = s.player.body.rotation(); return 1 - 2 * (q.x * q.x + q.z * q.z) },
  }
  window.showcase = h
}

// --- shot staging -----------------------------------------------------------------------
// Each stage runs in the page before settling. It places actors (disclosed in the shot's
// `staging` text), may set showcase.onFrame to steer on the frame clock, and returns
// { frames } to run before the picture plus a check run just before it.
const STAGES = {
  // Wait for the opening to finish (READY.lobby) before the frames and the settling, so a busy
  // machine cannot catch the wordmark mid-reveal.
  lobby: { page: null, ready: 'lobby', frames: 60 },

  'jet-formation': {
    frames: 64,
    preroll: 28,
    peak: true,
    prepare() { window.showcase.setBotKinds(['jet', 'jet', 'jet', 'jet']) },
    page() {
      const s = window.mira, h = window.showcase, t = s.terrain
      const summit = t.summit?.() ?? { x: 0, z: 0 }
      const x = summit.x + t.size * 0.18, z = summit.z + t.size * 0.08
      const heading = h.sunHeading() + Math.PI * 0.68
      const baseY = h.ground(x, z) + 275
      const f = h.forward(heading), v = 58, vy = 10
      h.place(s.player, x, z, heading, 0, baseY)
      h.setVelocity(s.player.body, { x: f.x * v, y: vy, z: f.z * v })
      const slots = [
        { back: 9, side: 11, dy: -1.5 },
        { back: 9, side: -11, dy: -1.5 },
        { back: 18, side: 20, dy: -3 },
        { back: 18, side: -20, dy: -3 },
      ]
      s.bots.vehicles.forEach((bot, i) => {
        const slot = slots[i % slots.length]
        const at = h.offset({ x, z }, heading, -slot.back, slot.side)
        h.place(bot, at.x, at.z, heading, 0, baseY + slot.dy)
        h.setVelocity(bot.body, { x: f.x * v, y: vy, z: f.z * v })
      })
      if (s.params.get('bots.tagBeams')) s.params.set('bots.tagBeams', true)
      if (s.params.get('bots.fireInterval')) s.params.set('bots.fireInterval', 0.45)
      if (s.params.get('bots.targetMode')) s.params.set('bots.targetMode', 0)
      h.onFrame = (i) => {
        if (i === 2) h.key('Space', true)
        if (i === 4) h.key('Space', false)
        h.key('KeyE', i > 4 && i < 380)
        h.key('KeyS', (i >= 7 && i <= 10) || (i >= 155 && i <= 157) || (i >= 275 && i <= 277))
        h.key('KeyL', (i > 12 && i % 8 < 5) || (i >= 54 && i <= 76))
        h.key('KeyD', i >= 115 && i <= 118)
        h.key('KeyA', i >= 122 && i <= 125)
      }
      h.snapCamera(
        { x: x + f.x * 16 - f.z * 5.5, y: baseY + 11.5, z: z + f.z * 16 + f.x * 5.5 },
        { x: x - f.x * 14, y: baseY - 5.5, z: z - f.z * 14 },
        58,
      )
      h.follow((p, dir) => ({
        from: { x: p.x + dir.x * 16 - dir.z * 5.5, y: p.y + 11.5, z: p.z + dir.z * 16 + dir.x * 5.5 },
        to: { x: p.x - dir.x * 14, y: p.y - 5.5, z: p.z - dir.z * 14 },
      }), 58)
      return { note: `alt ${baseY.toFixed(0)} m, bots ${s.bots.vehicles.length}` }
    },
    check() {
      const s = window.mira, h = window.showcase, p = h.pos()
      const up = p.y - h.ground(p.x, p.z)
      const near = s.bots.vehicles.filter((b) => {
        const bp = b.body.translation()
        return b.kind === 'jet' && Math.hypot(bp.x - p.x, bp.y - p.y, bp.z - p.z) < 140
      }).length
      const seen = s.player.object.visible !== false
      return { ok: up > 50 && seen && near >= 2, note: `${up.toFixed(0)} m up, ${near} jets in formation` }
    },
  },

  'canyon-convoy': {
    frames: 90,
    peak: true,
    prepare() { window.showcase.setBotKinds(['buggy', 'hovercraft', 'jet', 'buggy']) },
    page() {
      const s = window.mira, h = window.showcase, t = s.terrain
      const best = h.findOpenPlain(24, 4.5) ?? h.findOpenPlain(24, 8)
      const p = best ?? t.spawnPoint(0).position
      const heading = best ? best.heading : h.sunHeading() + Math.PI * 0.72
      const f = h.forward(heading)
      h.place(s.player, p.x, p.z, heading, 1.1)
      h.setVelocity(s.player.body, { x: f.x * 14, y: 0, z: f.z * 14 })
      h.companions(p, heading, [
        { ahead: 4, side: -9, speed: 13 },
        { ahead: 6, side: 9, speed: 12 },
        { ahead: -30, side: -6, air: 16, speed: 30 },
        { ahead: -4, side: 14, speed: 12 },
      ])
      if (s.params.get('bots.tagBeams')) s.params.set('bots.tagBeams', true)
      if (s.params.get('bots.fireInterval')) s.params.set('bots.fireInterval', 0.4)
      if (s.params.get('bots.targetMode')) s.params.set('bots.targetMode', 1)
      h.onFrame = (i) => {
        h.key('KeyW', i < 95)
        h.key('KeyL', (i > 10 && i % 12 < 4) || i >= 80)
        if (i === 30) h.key('KeyZ', true)
        if (i === 31) h.key('KeyZ', false)
      }
      const py = h.ground(p.x, p.z) + 1.2
      h.snapCamera(
        { x: p.x + f.x * 24 - f.z * 9, y: py + 4.8, z: p.z + f.z * 24 + f.x * 9 },
        { x: p.x + f.x * 2, y: py + 1.4, z: p.z + f.z * 2 },
        54,
      )
      h.follow((q, dir) => ({
        from: { x: q.x + dir.x * 24 - dir.z * 9, y: q.y + 4.8, z: q.z + dir.z * 24 + dir.x * 9 },
        to: { x: q.x + dir.x * 2, y: q.y + 1.4, z: q.z + dir.z * 2 },
      }), 54)
    },
    check() { const z = window.mira.player.zorbed; return { ok: Boolean(z), note: `zorbed ${z}` } },
  },

  'grapple-zorb': {
    frames: 72,
    preroll: 22,
    peak: true,
    prepare() { window.showcase.setBotKinds(['hovercraft', 'buggy', 'jet', 'buggy']) },
    page() {
      const s = window.mira, h = window.showcase, t = s.terrain
      const best = h.findScenicPlain(24, 7.5) ?? h.findScenicPlain(24, 11) ?? h.findOpenPlain(24, 8)
      const p = best ?? t.spawnPoint(0).position
      const heading = best ? best.heading : h.sunHeading() + Math.PI * 0.72
      const f = h.forward(heading)
      h.place(s.player, p.x, p.z, heading, 0.75)
      const py = h.pos().y
      const hoverY = Math.max(h.ground(p.x + f.x * 18, p.z + f.z * 18) + 0.9, py + 0.95 + 18 * Math.tan(0.12) - 0.5)
      h.companions(p, heading, [
        { ahead: 18, side: 0, y: hoverY },
        { ahead: -20, side: -7, speed: 28 },
        { ahead: -28, side: 6, air: 18, speed: 34 },
        { ahead: -46, side: -13, speed: 30 },
      ])
      if (s.params.get('bots.canDrive')) s.params.set('bots.canDrive', false)
      const goalHover = h.offset(p, heading, 360, 0)
      const goalLeft = h.offset(p, heading, 360, -7)
      const goalFar = h.offset(p, heading, 360, -13)
      h.onFrame = (i) => {
        if (i === 2) h.key('Digit4', true)
        if (i === 3) h.key('Digit4', false)
        // Hold KeyL briefly to attach hook, then release so the cord stays stretched ~16-24 m instead of reeling to 4 m.
        h.key('KeyL', i >= 4 && i < 16)
        h.key('KeyX', i >= 20 && i < 40 && window.miraNet.gear.current === 'bungee' && window.miraNet.bungee.attached)
        if (i === 16) {
          if (s.params.get('bots.canDrive')) s.params.set('bots.canDrive', true)
          if (s.params.get('bots.tagBeams')) s.params.set('bots.tagBeams', true)
          if (s.params.get('bots.fireInterval')) s.params.set('bots.fireInterval', 0.4)
          if (s.params.get('bots.targetMode')) s.params.set('bots.targetMode', 1)
          const b0 = s.bots.vehicles[0], b1 = s.bots.vehicles[1], b3 = s.bots.vehicles[3]
          if (b0?.body?.isValid?.()) h.setVelocity(b0.body, { x: f.x * 25, y: 0, z: f.z * 25 })
          if (b1?.body?.isValid?.()) h.setVelocity(b1.body, { x: f.x * 33, y: 0, z: f.z * 33 })
          if (b3?.body?.isValid?.()) h.setVelocity(b3.body, { x: f.x * 36, y: 0, z: f.z * 36 })
          h.driveBotToward(0, goalHover, 0.45)
          h.driveBotToward(1, goalLeft, 0.35)
          h.driveBotToward(3, goalFar, 0.35)
        }
        if (i === 24) h.key('KeyZ', true)
        if (i === 25) h.key('KeyZ', false)
      }
      h.snapCamera(
        { x: p.x + f.x * 15 - f.z * 23, y: py + 5.8, z: p.z + f.z * 15 + f.x * 23 },
        { x: p.x + f.x * 9, y: py + 1.8, z: p.z + f.z * 9 },
        56,
      )
      h.follow((q) => ({
        from: { x: q.x + f.x * 15 - f.z * 23, y: q.y + 5.8, z: q.z + f.z * 15 + f.x * 23 },
        to: { x: q.x + f.x * 9, y: q.y + 1.8, z: q.z + f.z * 9 },
      }), 56)
      return { note: `scenic ${p.x.toFixed(0)},${p.z.toFixed(0)}` }
    },
    check() {
      const s = window.mira
      const cord = /Cord\s+\d+/i.test(document.body.innerText)
      return { ok: Boolean(s.player.zorbed) && cord, note: `zorbed ${s.player.zorbed}, hudCord ${cord}` }
    },
  },

  'water-splash': {
    frames: 15,
    preroll: 8,
    peak: true,
    prepare() { window.showcase.setBotKinds(['hovercraft', 'buggy', 'jet', 'buggy']) },
    preplace() {
      const h = window.showcase
      const coast = h.findCoast('water')
      h._waterCoast = coast
      h.place(window.mira.player, coast.x, coast.z, coast.heading, 2)
      return { note: `coast ${coast.x.toFixed(0)},${coast.z.toFixed(0)}` }
    },
    page() {
      const s = window.mira, h = window.showcase, t = s.terrain
      if (s.params.get('water.underwater')) s.params.set('water.underwater', true)
      if (s.params.get('camera.clearance')) s.params.set('camera.clearance', 0.4)
      const coast = h._waterCoast ?? h.findCoast('water')
      const f = h.forward(coast.heading), liq = coast.liquidY
      let dropDist = 48, bestPair = -Infinity
      for (let d = 14; d <= 125; d += 4) {
        const p1 = h.offset(coast, coast.heading, d, 0), p2 = h.offset(coast, coast.heading, d + 12, 0)
        const minD = Math.min(liq - t.heightAt(p1.x, p1.z), liq - t.heightAt(p2.x, p2.z))
        if (minD >= 6.5) { dropDist = d; bestPair = minD; break }
        if (minD > bestPair) { bestPair = minD; dropDist = d }
      }
      const launch = h.offset(coast, coast.heading, dropDist, 0)
      h.place(s.player, launch.x, launch.z, coast.heading, 0, liq + 3.4)
      h.setVelocity(s.player.body, { x: f.x * 26, y: -12, z: f.z * 26 })
      h.companions(launch, coast.heading, [
        { ahead: 10, side: -9, y: liq + 1.4, speed: 24 },
        { ahead: 5, side: 10, y: liq + 3.6, vy: -11, speed: 24 },
        { ahead: -14, side: 7, air: 15, speed: 30 },
        { ahead: -4, side: -13, speed: 22 },
      ])
      if (s.params.get('bots.tagBeams')) s.params.set('bots.tagBeams', true)
      if (s.params.get('bots.fireInterval')) s.params.set('bots.fireInterval', 0.45)
      if (s.params.get('bots.targetMode')) s.params.set('bots.targetMode', 1)
      h.onFrame = (i) => {
        if (i === 60 && s.params.get('camera.mode')) s.params.set('camera.mode', 4)
        if (i > 60 && s.game.camera.position.y < liq - 2.0 && s.params.get('camera.mode')?.value === 4) {
          s.params.set('camera.mode', 0)
        }
        h.key('KeyW', i < 24 || (i >= 150 && i < 195))
        h.key('ShiftLeft', i >= 28 && i <= 85)
        h.key('KeyD', i >= 155 && i < 230)
        h.key('KeyL', (i >= 12 && i <= 24) || (i >= 155 && i <= 175) || (i >= 235 && i <= 255) || (i >= 300 && i <= 320))
      }
      h.snapCamera(
        { x: launch.x + f.x * 22 - f.z * 11, y: liq + 6.4, z: launch.z + f.z * 22 + f.x * 11 },
        { x: launch.x + f.x * 5, y: liq + 1.5, z: launch.z + f.z * 5 },
        56,
      )
      h.follow((q, dir, i) => {
        const tU = Math.max(0, Math.min(1, (i - 60) / 50))
        const u = tU * tU * (3 - 2 * tU)
        const aheadOff = 19 - u * 7.5
        const sideOff = -11 + u * 4.5
        const cx = q.x + dir.x * aheadOff + dir.z * sideOff
        const cz = q.z + dir.z * aheadOff - dir.x * sideOff
        const bed = t.heightAt(cx, cz)
        const aboveY = Math.max(liq + 5.8, q.y + 3.8)
        const underY = Math.min(liq - 3.4, Math.max(bed + 1.5, q.y - 2.4))
        return {
          from: { x: cx, y: aboveY * (1 - u) + underY * u, z: cz },
          to: { x: q.x + dir.x * 2, y: (liq + 1.5) * (1 - u) + Math.min(liq - 0.6, q.y) * u, z: q.z + dir.z * 2 },
          lead: 0.5 * (1 - u) + 0.08 * u,
        }
      }, 56)
      return { note: `lagoon ${coast.x.toFixed(0)},${coast.z.toFixed(0)} drop ${dropDist}m depth ${bestPair.toFixed(1)}m` }
    },
    check() {
      const s = window.mira, h = window.showcase, cam = s.game.camera.position
      const liq = h._waterCoast?.liquidY ?? 0, py = h.pos().y, bed = s.terrain.heightAt(cam.x, cam.z)
      return { ok: !s.player.zorbed && cam.y < liq - 1.5 && py < liq, note: `camY ${cam.y.toFixed(2)}, py ${py.toFixed(2)}, bed ${bed.toFixed(2)} vs liq ${liq.toFixed(2)}, zorbed ${s.player.zorbed}` }
    },
  },

  'lava-splash': {
    frames: 36,
    preroll: 8,
    peak: true,
    prepare() { window.showcase.setBotKinds(['hovercraft', 'buggy', 'jet', 'buggy']) },
    preplace() {
      const h = window.showcase
      const coast = h.findLavaRescue()
      h._lavaCoast = coast
      h.place(window.mira.player, coast.x, coast.z, coast.heading + Math.PI, 2)
      return { note: `lava ${coast.x.toFixed(0)},${coast.z.toFixed(0)}` }
    },
    page() {
      const s = window.mira, h = window.showcase
      const coast = h._lavaCoast ?? h.findLavaRescue()
      const rescueHeading = coast.heading + Math.PI
      const rf = h.forward(rescueHeading), liq = coast.liquidY, sideSign = coast.sideSign ?? 1
      const launch = h.offset(coast, coast.heading, 20, 0)
      h.place(s.player, launch.x, launch.z, rescueHeading, 0, liq + 4.2)
      h.setVelocity(s.player.body, { x: rf.x * 13, y: -11, z: rf.z * 13 })
      const shoreHover = h.offset(coast, rescueHeading, 2, 0)
      const hoverY = Math.max(h.ground(shoreHover.x, shoreHover.z) + 0.9, liq + 0.1 + 16 * Math.tan(0.12))
      h.companions(launch, rescueHeading, [
        { ahead: 22, side: 0, y: hoverY },
        { ahead: -2, side: -10 * sideSign, y: liq + 3.8, vy: -10, speed: 15 },
        { ahead: -20, side: -8 * sideSign, air: 16, speed: 30 },
        { ahead: 26, side: 14 * sideSign, speed: 20 },
      ])
      const b0 = s.bots.vehicles[0], brain0 = s.bots.brainList?.[0]
      if (brain0) brain0.directive = { kind: 'stay', until: brain0.clock + 2.5 }
      if (s.params.get('bots.tagBeams')) s.params.set('bots.tagBeams', true)
      if (s.params.get('bots.fireInterval')) s.params.set('bots.fireInterval', 0.45)
      if (s.params.get('bots.targetMode')) s.params.set('bots.targetMode', 1)
      const inlandTarget = h.offset(coast, rescueHeading, 95, 0)
      let startCoastDist = null, hookFrame = -1
      h.onFrame = (i) => {
        if (i === 1) startCoastDist = Math.hypot(h.pos().x - coast.x, h.pos().z - coast.z)
        if (i === 42) h.key('Digit4', true)
        if (i === 43) h.key('Digit4', false)
        const hooked = /Cord\s+\d+/i.test(document.body.innerText)
        if (hooked && hookFrame < 0) hookFrame = i
        const tagFire = i >= 22 && i <= 34
        // Release KeyL shortly after attaching so the glowing cord stays ~16-26 m taut while the hovercraft tows shoreward.
        const grappleFirst = i >= 48 && i < 145 && (hookFrame < 0 || i < hookFrame + 16)
        const grappleBackup = hookFrame < 0 && !hooked && i >= 185 && i < 245
        h.key('KeyL', tagFire || grappleFirst || grappleBackup)
        // Let the hovercraft pull the buggy onto shore first; gentle throttle only late once up the bank.
        h.key('KeyW', i >= 230 && i < 290)
        let steerLeft = false, steerRight = false
        if (i >= 36 && i <= 52 && !hooked && b0?.body?.isValid?.()) {
          const hp = h.pos(), bp = b0.body.translation(), fNow = h.forward(h.heading())
          const err = Math.atan2(fNow.x * (bp.z - hp.z) - fNow.z * (bp.x - hp.x), fNow.x * (bp.x - hp.x) + fNow.z * (bp.z - hp.z))
          steerRight = err > 0.05; steerLeft = err < -0.05
        }
        h.key('KeyD', steerRight); h.key('KeyA', steerLeft)
        if (i === 62 && b0?.body?.isValid?.()) {
          h.setVelocity(b0.body, { x: rf.x * 20, y: 0, z: rf.z * 20 })
          h.driveBotToward(0, inlandTarget, 0)
        }
      }
      h._startCoastDist = () => startCoastDist
      h._hookedOnce = () => hookFrame >= 0
      h.snapCamera(
        { x: launch.x - rf.x * 11 - rf.z * (18 * sideSign), y: liq + 6.5, z: launch.z - rf.z * 11 + rf.x * (18 * sideSign) },
        { x: launch.x + rf.x * 11, y: liq + 2.0, z: launch.z + rf.z * 11 },
        56,
      )
      h.follow((q) => ({
        from: { x: q.x - rf.x * 11 - rf.z * (18 * sideSign), y: Math.max(liq + 6.5, q.y + 4.2), z: q.z - rf.z * 11 + rf.x * (18 * sideSign) },
        to: { x: q.x + rf.x * 11, y: Math.max(liq + 1.8, q.y + 1.2), z: q.z + rf.z * 11 },
      }), 56)
      return { note: `lava shore rescue ${coast.x.toFixed(0)},${coast.z.toFixed(0)}` }
    },
    check() {
      const h = window.showcase, p = h.pos(), coast = h._lavaCoast
      const cord = /Cord\s+\d+/i.test(document.body.innerText) || Boolean(h._hookedOnce?.())
      const endDist = coast ? Math.hypot(p.x - coast.x, p.z - coast.z) : 0
      const startDist = h._startCoastDist?.() ?? endDist
      const wet = h.wet(p.x, p.z)
      return {
        ok: h.upright() > 0.4 && cord && !wet,
        note: `upright ${h.upright().toFixed(2)}, cord ${cord}, dist ${startDist.toFixed(0)}->${endDist.toFixed(0)} m, wet ${wet}`,
      }
    },
  },
}

// --- browser work -----------------------------------------------------------------------
async function features(page) {
  return page.evaluate(() => {
    const s = window.mira
    const paramIds = s.params.all().map((p) => p.def?.id ?? p.id)
    const vehicles = [s.player?.kind].filter(Boolean)
    if (paramIds.some((id) => id.startsWith('hover.'))) vehicles.push('hovercraft')
    if (paramIds.some((id) => id.startsWith('jet.'))) vehicles.push('jet')
    return {
      params: paramIds,
      vehicles,
      planets: (s.planets?.PLANETS ?? []).map((p) => p.id),
    }
  })
}

/** Open a shot: load, force the top quality, install the helpers. */
async function openShot(browser, shot) {
  const context = await browser.newContext({ viewport: { width: VIEW.width, height: VIEW.height }, deviceScaleFactor: VIEW.dpr })
  await context.addInitScript(installClock)
  const page = await context.newPage()
  const errors = []
  page.on('pageerror', (e) => errors.push(e.message))
  // A WebGPU validation error means some frames were rejected and the canvas may be stale
  // while the HTML interface moves on: such a picture is not the game, so the shot fails.
  errors.gpu = []
  page.on('console', (m) => { const t = m.text(); if (/GPUValidationError|pipeline creation failed|device (was )?lost/i.test(t)) errors.gpu.push(t.slice(0, 300)) })
  await page.goto(sceneUrl(base, shot, runTag), { waitUntil: 'load' })
  await page.waitForFunction(() => window.mira?.game?.tick > 30, null, { timeout: 180000 })
  // Ultra, fixed: automatic relief off, the clock of the sky stopped, no idle autopilot.
  await page.evaluate((shot) => {
    const s = window.mira
    const set = (id, v) => { if (s.params.get(id)) s.params.set(id, v) }
    set('gfx.auto', false); set('gfx.quality', 5); set('daydream.seconds', 0); set('sun.dayLength', 0)
    for (const [id, v] of Object.entries({ ...shot.params, ...shot.extraParams })) set(id, v)
    window.__showcaseShot = shot
  }, { ...shot, extraParams: EXTRA_PARAMS })
  await page.evaluate(pageHelpers)
  await page.addScriptTag({ content: `window.resolveCaptureTeleport = ${resolveCaptureTeleport.toString()}` })
  return { context, page, errors }
}

async function enterWorld(page, shot) {
  const mode = hudModeOf(shot)
  await page.evaluate((mode) => {
    const s = window.mira
    if (mode !== null && s.params.get('hud.mode')) s.params.set('hud.mode', mode)
    // From here the page runs on the frame clock, so everything the game measures in frames
    // (bot pacing, the descent, the staged world rebuild) sees a steady 60 fps.
    window.__showcaseClock.start()
    s.shell.play(); document.activeElement?.blur?.()
  }, mode)
  const entered = await page.evaluate(() => window.__showcaseClock.until('entered', 3600))
  if (entered < 0) throw new Error('the world did not finish entering within 60 s of game time')
  const bots = await page.evaluate(() => window.__showcaseClock.until('bots', 2400))
  if (bots < 0) console.log(`  bots: only ${await page.evaluate(() => window.mira.bots.vehicles.length)} arrived within 40 s of game time`)
  // The controls card shown on arrival is a passing notice; let it go as it would in play.
  await page.waitForFunction(() => { const c = document.querySelector('.spawn-help'); return !c || c.hidden || getComputedStyle(c).opacity === '0' }, null, { timeout: 15000 }).catch(() => {})
  await page.evaluate(() => document.fonts.ready)
}

async function waitLobby(page) {
  await page.waitForFunction(() => {
    const galaxy = window.mira?.shell?.galaxy
    if (!galaxy?.live || document.documentElement.dataset.boot !== 'done') return false
    return [...document.querySelectorAll('.galaxy-label')].filter((l) => { const b = l.getBoundingClientRect(); return b.width > 0 && Number(getComputedStyle(l).opacity) > 0 }).length >= 3
  }, null, { timeout: 60000 })
  await page.evaluate(() => document.fonts.ready)
}

async function rgbOf(png) {
  const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', 'pipe:0', '-vf', 'scale=320:180', '-f', 'rawvideo', '-pix_fmt', 'rgb24', 'pipe:1'])
  const chunks = []
  child.stdout.on('data', (c) => chunks.push(c))
  child.stdin.end(png)
  await new Promise((ok, fail) => child.on('close', (code) => code === 0 ? ok() : fail(new Error(`ffmpeg decode exited ${code}`))))
  return Buffer.concat(chunks)
}

async function shoot(cdp, format) {
  const { data } = await cdp.send('Page.captureScreenshot', format === 'png' ? { format: 'png' } : { format: 'jpeg', quality: 92, optimizeForSpeed: true })
  return Buffer.from(data, 'base64')
}

/** Run a shot's staging and settling on the frame clock. Returns the pose note. */
/**
 * Run a shot's staging on the frame clock. A still stages, runs the recipe's frames, then
 * settles. A clip settles first where the player arrived, then stages, so the recording
 * starts at the staged moment (the launch off the ridge, say) rather than after it.
 */
async function stage(page, shot, { clip = false } = {}) {
  const id = shot.stage ?? shot.id
  const recipe = STAGES[id]
  if (!recipe) throw new Error(`no staging for ${id}`)
  await page.evaluate(() => window.__showcaseClock.start())
  let settle = null
  if (recipe.ready && await page.evaluate((name) => window.__showcaseClock.until(name, 1800), recipe.ready) < 0) throw new Error(`${id}: not ready (${recipe.ready}) within 30 s of game time`)
  if (recipe.prepare) {
    await page.evaluate(`(function ${recipe.prepare.toString()})()`)
    if (await page.evaluate(() => window.__showcaseClock.until('botsSolid', 360)) < 0) console.log(`  ${id}: some bots still materializing`)
  }
  if (clip || recipe.peak) {
    if (recipe.preplace) await page.evaluate(`(function ${recipe.preplace.toString()})()`)
    settle = await page.evaluate((o) => window.__showcaseClock.settle(o), SETTLE)
  }
  // Staging counts its frames from here.
  await page.evaluate(() => { window.showcase.t0 = window.__showcaseClock.frames })
  const note = recipe.page ? await page.evaluate(`(function ${recipe.page.toString()})()`) : null
  if (clip) { await page.evaluate((n) => window.__showcaseClock.step(n), recipe.preroll ?? 12); return { note: note?.note ?? null, settle, check: recipe.check } }
  await page.evaluate((n) => window.__showcaseClock.step(n), recipe.frames)
  settle = await page.evaluate((o) => window.__showcaseClock.settle(o), recipe.peak ? { min: 4, quiet: 4, max: 30 } : SETTLE)
  const check = recipe.check ? await page.evaluate(`(function ${recipe.check.toString()})()`) : { ok: true }
  return { ok: check.ok, note: [note?.note, check.note].filter(Boolean).join('; ') || null, settle }
}

async function captureShot(browser, shot) {
  const started = Date.now()
  const { context, page, errors } = await openShot(browser, shot)
  try {
    const cdp = await context.newCDPSession(page)
    if (shot.hud === 'lobby') await waitLobby(page)
    if (shot.hud === 'lobby' && options.bare) await page.addStyleTag({ content: BARE_CSS })
    if (shot.hud === 'lobby' && EXTRA_CSS) await page.addStyleTag({ content: EXTRA_CSS })
    const have = await features(page)
    if (shot.vehicle && shot.hud !== 'lobby') have.vehicles.push(shot.vehicle) // checked after entry below
    const missing = missingFeature(shot, have)
    if (missing) return { skipped: missing }
    if (shot.hud !== 'lobby') {
      await enterWorld(page, shot)
      const kind = await page.evaluate(() => window.mira.player.kind)
      if (shot.vehicle && kind !== shot.vehicle) return { skipped: `build spawned ${kind}, not ${shot.vehicle}` }
    }
    const build = await page.evaluate(() => ({ backend: window.mira.game.backend ?? null, quality: window.mira.game.quality.getQualityState?.()?.name ?? null, hudMode: window.mira.params.get('hud.mode')?.value ?? null, canvas: [window.mira.game.renderer.domElement.width, window.mira.game.renderer.domElement.height] }))
    const names = assetNames(shot)
    if (shot.kind === 'still') {
      const pose = await stage(page, shot)
      if (errors.gpu.length) return { failed: `${errors.gpu.length} WebGPU errors, first: ${errors.gpu[0]}` }
      const png = await shoot(cdp, 'png')
      const stats = frameStats(await rgbOf(png))
      const verdict = judgeFrame(stats, FRAME_LIMITS)
      if (!verdict.ok) return { failed: verdict.reason, stats }
      await writeFile(join(outDir, names.png), png)
      // Where the lobby put its logo box and its sun, in CSS pixels: what a composite lines up with.
      const layout = shot.hud === 'lobby' ? await page.evaluate(() => {
        const r = document.querySelector('.shell-logo')?.getBoundingClientRect(), sun = window.mira.shell.galaxy.sunScreen
        return { logo: r ? { x: r.x, y: r.y, width: r.width, height: r.height } : null, sun: sun ?? null }
      }) : null
      return { record: { ...pick(shot), ...(options.bare && shot.hud === 'lobby' ? { bare: BARE_CSS } : {}), ...(EXTRA_CSS ? { css: EXTRA_CSS } : {}), params: { ...shot.params, ...EXTRA_PARAMS }, layout, files: names, pose: pose.note, poseOk: pose.ok, settle: pose.settle, stats, render: build, pageErrors: errors, seconds: Math.round((Date.now() - started) / 1000) } }
    }
    // A clip: the lobby dive starts from the lobby with a real key press; the others stage first.
    const frames = join(outDir, `.${shot.id}-frames`)
    await rm(frames, { recursive: true, force: true }); await mkdir(frames, { recursive: true })
    let pose = { note: null, ok: true }
    if (shot.hud === 'lobby') {
      await page.evaluate(() => { const s = window.mira; if (s.params.get('hud.mode')) s.params.set('hud.mode', 1); s.params.set('gfx.auto', false); s.params.set('gfx.quality', 5) })
      await page.evaluate(() => window.__showcaseClock.start())
      if (await page.evaluate(() => window.__showcaseClock.until('lobby', 1800)) < 0) throw new Error(`${shot.id}: lobby not ready within 30 s of game time`)
      await page.evaluate((o) => window.__showcaseClock.settle(o), SETTLE)
      await page.locator('.galaxy-label.is-current').focus()
      await page.keyboard.press('Enter')
      await page.evaluate(() => {
        const s = window.mira, h = window.showcase
        h.t0 = window.__showcaseClock.frames
        let wDown = false, dDown = false, driveFrames = 0, startPos = null
        h._diveCheck = () => {
          const p = h.pos(), v = s.player.body.linvel()
          const speed = Math.hypot(v.x, v.z)
          const dist = startPos ? Math.hypot(p.x - startPos.x, p.z - startPos.z) : 0
          return { ok: Boolean(s.shell.playing && dist > 12), note: `driveFrames ${driveFrames}, dist ${dist.toFixed(1)} m, speed ${speed.toFixed(1)} m/s` }
        }
        h.onFrame = () => {
          if (!s.shell.playing) return
          if (!wDown) { h.key('KeyW', true); wDown = true }
          if (s.shell.dropping) return
          driveFrames++
          if (!startPos) startPos = h.pos()
          if (driveFrames === 1) { h.key('KeyW', false); h.key('KeyW', true) }
          const wantD = driveFrames >= 6 && driveFrames < 105 && (driveFrames % 5) < 2
          if (wantD !== dDown) { h.key('KeyD', wantD); dDown = wantD }
        }
      })
      pose = { note: 'lobby dive with forward throttle & slight turn', ok: true, check() { return window.showcase._diveCheck() } }
    } else {
      pose = await stage(page, shot, { clip: true })
    }
    const total = Math.round(shot.seconds * CLIP.fps)
    for (let i = 0; i < total; i++) {
      await page.evaluate(() => window.__showcaseClock.step(1))
      await writeFile(join(frames, `${String(i + 1).padStart(4, '0')}.jpg`), await shoot(cdp, 'jpeg'))
      if (i % 60 === 59) console.log(`  ${shot.id}: ${i + 1}/${total} frames`)
    }
    if (errors.gpu.length) return { failed: `${errors.gpu.length} WebGPU errors, first: ${errors.gpu[0]}` }
    if (pose.check) {
      const check = await page.evaluate(`(function ${pose.check.toString()})()`)
      pose = { ok: check.ok, note: [pose.note, check.note].filter(Boolean).join('; ') || null }
    }
    const middle = await readFile(join(frames, `${String(Math.ceil(total / 2)).padStart(4, '0')}.jpg`))
    const stats = frameStats(await rgbOf(middle))
    const verdict = judgeFrame(stats, FRAME_LIMITS)
    if (!verdict.ok) return { failed: `middle frame ${verdict.reason}`, stats }
    return { record: { ...pick(shot), files: names, pose: pose.note, poseOk: pose.ok, frames: total, stats, render: build, pageErrors: errors, seconds: Math.round((Date.now() - started) / 1000) } }
  } finally {
    await context.close()
  }
}

const pick = (shot) => ({ id: shot.id, kind: shot.kind, lead: Boolean(shot.lead), hud: shot.hud, title: shot.title, staging: shot.staging, planet: shot.planet ?? null, seed: shot.seed, vehicle: shot.vehicle ?? null, params: shot.params ?? {}, reference: shot.reference, extra: Boolean(shot.extra) })

// --- encoding ---------------------------------------------------------------------------
async function encodeStill(record) {
  const png = join(outDir, record.files.png)
  // Full size: PNG decoded to PPM by ffmpeg, then libjpeg-turbo at quality 93, 4:4:4.
  const ppm = await new Promise((ok, fail) => {
    const child = spawn(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-i', png, '-f', 'image2pipe', '-vcodec', 'ppm', 'pipe:1'])
    const chunks = []; child.stdout.on('data', (c) => chunks.push(c))
    child.on('close', (code) => code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`ppm ${code}`)))
  })
  const jpeg = await new Promise((ok, fail) => {
    const child = spawn(CJPEG, fullJpegArgs())
    const chunks = []; child.stdout.on('data', (c) => chunks.push(c))
    child.on('close', (code) => code === 0 ? ok(Buffer.concat(chunks)) : fail(new Error(`cjpeg ${code}`)))
    child.stdin.end(ppm)
  })
  await writeFile(join(outDir, record.files.full), jpeg)
  await run(CWEBP, readmeWebpArgs(png, join(outDir, record.files.readme)))
}

async function encodeClip(record) {
  const frames = join(outDir, `.${record.id}-frames`)
  await run(FFMPEG, mp4Args({ pattern: join(frames, '%04d.jpg'), output: join(outDir, record.files.mp4) }))
  // The README copy: every second frame (30 fps), scaled, as an animated WebP.
  const small = join(frames, 'small')
  await mkdir(small, { recursive: true })
  const webpWidth = record.lead ? (CLIP.leadWebpWidth ?? CLIP.webpWidth) : CLIP.webpWidth
  await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-framerate', String(CLIP.fps), '-i', join(frames, '%04d.jpg'),
    '-vf', `fps=${CLIP.webpFps},scale=${webpWidth}:-2:flags=lanczos`, '-q:v', '2', join(small, '%04d.jpg')])
  const list = (await readdir(small)).filter((f) => f.endsWith('.jpg')).sort().map((f) => join(small, f))
  await run(IMG2WEBP, webpAnimArgs({ frames: list, output: join(outDir, record.files.webp) }), { maxBuffer: 1 << 26 })
  await run(FFMPEG, ['-hide_banner', '-loglevel', 'error', '-y', '-i', list[Math.floor(list.length / 2)], '-q:v', '2', join(outDir, record.files.poster)])
  await rm(frames, { recursive: true, force: true })
}

// --- publishing -------------------------------------------------------------------------
async function publish() {
  const manifest = JSON.parse(await readFile(join(outDir, 'manifest.json'), 'utf8'))
  const files = ['manifest.json']
  for (const c of manifest.captured) for (const [kind, file] of Object.entries(c.files)) if (kind !== 'png') files.push(file)
  for (const file of files) await access(join(outDir, file))
  console.log(`uploading ${files.length} files to ${repo} release ${version}`)
  await run('gh', ['release', 'upload', version, ...files.map((f) => join(outDir, f)), '--clobber', '--repo', repo], { maxBuffer: 1 << 24 })
  const readmePath = join(root, 'README.md')
  const readme = await readFile(readmePath, 'utf8')
  const date = manifest.generatedAt?.slice(0, 10)
  await writeFile(readmePath, replaceReadmeSection(readme, renderReadmeSection({ repo, version, captured: manifest.captured, date })))
  console.log('README showcase block rewritten; review and commit it: git diff README.md')
}

// --- the run ----------------------------------------------------------------------------
const t0 = Date.now()
try {
  const build = await (await fetch(new URL('build.json', base))).json()
  console.log(`build ${build.id} (${String(build.commit).slice(0, 8)}) -> ${outDir}`)
  await rm(outDir, { recursive: true, force: true })
  await mkdir(outDir, { recursive: true })
  const browser = await chromium.launch({ channel: 'chrome', headless: false, args: GPU_ARGS })
  const captured = [], skipped = []
  try {
    for (const shot of shots) {
      console.log(`shot ${shot.id}`)
      let result
      try { result = await captureShot(browser, shot) } catch (error) { result = { failed: String(error.message).split('\n')[0] } }
      if (result.record) {
        captured.push(result.record)
        console.log(`  ok in ${result.record.seconds} s${result.record.pose ? ` (${result.record.pose})` : ''}${result.record.poseOk === false ? ' POSE MISSED' : ''}`)
      } else {
        skipped.push({ id: shot.id, title: shot.title, reason: result.skipped ?? `capture failed: ${result.failed}` })
        console.log(`  skipped: ${skipped.at(-1).reason}`)
      }
    }
  } finally {
    await browser.close()
  }
  stopServer()
  for (const record of captured) {
    if (record.kind === 'still') await encodeStill(record); else await encodeClip(record)
    record.bytes = {}
    for (const [kind, file] of Object.entries(record.files)) record.bytes[kind] = (await stat(join(outDir, file))).size
  }
  const seconds = Math.round((Date.now() - t0) / 1000)
  const manifest = buildManifest({
    version, build, captured, skipped, seconds, generatedAt: new Date().toISOString(),
    browser: { channel: 'chrome', headless: false, viewport: `${VIEW.width}x${VIEW.height}`, deviceScaleFactor: VIEW.dpr, clock: 'virtual, 60 fps', readmeWidth: README_WIDTH, preview },
  })
  await writeFile(join(outDir, 'manifest.json'), JSON.stringify(manifest, null, 2) + '\n')
  console.log(`captured ${captured.length}, skipped ${skipped.length} in ${seconds} s -> ${outDir}`)
  if (skipped.length) console.log(`skipped: ${skipped.map((s) => `${s.id} (${s.reason})`).join('; ')}`)
  if (options.publish) {
    if (preview) throw new Error('Refusing to publish a --preview capture')
    if (!captured.length) throw new Error('Nothing captured; nothing published')
    await publish()
  }
} finally {
  stopServer()
}
