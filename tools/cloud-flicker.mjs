/**
 * Cloud flicker captures (#709): how much thin cloud and cloud edges flash from frame to frame,
 * against hard structure in the same frames. A capture and a report, not a check.
 *
 *   tools/heavy.sh node tools/cloud-flicker.mjs /tmp/out [--takes='[...]'] [--frames=72] [--clips=tag,tag]
 *
 * A take is { size: desktop|phone, backend: webgpu|webgl, level, pose: owner|ridge, tag, params }.
 * Without --takes: --set=matrix (default) is the reproduction across levels, sizes and renderers,
 * --set=isolate changes one setting at a time at the owner's pose. Every take is drawn on the same scripted
 * camera path twice: once as set, once with weather.cloudDensity 0 (the reference, no cloud).
 * For the canyon, drift is a signed x lookup offset per second, anchored at the owner's
 * pose on the first kept frame. The same path runs through preroll on both graphs.
 * Paths: `still` (camera fixed; only wind and the march's own noise move anything), `move`
 * (sideways at 9.4 m/s and turning at 5 degrees a second, one step per drawn frame, whatever the
 * headless frame rate), and pose `drive`: the Omega in a Zorb driven across the sea under the chase
 * camera, recorded once per page, then replayed tilted up to the owner's 17.7 degrees; pose `zorb`:
 * the same in the Zorb over open sea west of the owner's spot, steering a steady turn. Path `turn`
 * (a take's `kinds`): sideways at 9.4 m/s and turning at 45 degrees a second; `spin`: the same turn
 * standing still, where the rotation is the whole motion and land is compensated exactly. A take's
 * `turnRate` (degrees a second) changes the rate of both. A drive take's `look`
 * adds a steady turn of the view (degrees a second) to the replay, as a player looking round.
 *
 * The page's clock advances 1/60 s per drawn frame (`maxDt` in the report is the real time).
 * The camera pose is written into the post chain's render call each frame, so both passes see
 * exactly the same view per frame index. Frames are read back from the canvas in the same task.
 *
 * Classes, per pixel and frame:
 *   cloud thin/edge  reference is smooth open sky, half a degree or more above the horizon, and the frame differs from it
 *                    by 6 to 40 (RGB distance, 0 to 255 scale)
 *   cloud body       the same, differing by 40 or more
 *   open sky         the same open sky with no cloud on it (difference under 2): the renderer's own floor
 *   hard structure   reference luma gradient of 16 or more and the frame equal to it within 3
 *                    (terrain, vehicles, the skyline; nothing a cloud or its shadow changed)
 * Flicker at a pixel is |L(t) - 2 L(t-1) + L(t-2)| / 2 on luma (0 to 255), the earlier frames
 * sampled where the camera's rotation carried the pixel, so steady motion cancels and a flash
 * does not. `step` is |L(t) - L(t-1)| on the same tracks. Reported: mean, p95, p99 and the share
 * of samples over 8 ("flashes").
 */
import { mkdir, writeFile } from 'node:fs/promises'
import { execFileSync } from 'node:child_process'
import { chromium } from 'playwright-core'

const [out = '/tmp/mira709-flicker', ...flags] = process.argv.slice(2)
const flag = (name) => flags.find(f => f.startsWith(`--${name}=`))?.slice(name.length + 3)
// The owner's second report was on the reduced graph. Keep the same viewport and native
// buffer, and compare with the full graph and the history change in isolation.
const canyon = flag('set') === 'canyon'
const FRAMES = Number(flag('frames') ?? (canyon ? 12 : 72))
const clips = new Set((flag('clips') ?? '').split(',').filter(Boolean))
const VIEW = { desktop: { width: 1280, height: 720 }, phone: { width: 390, height: 844 } }
if (canyon) VIEW.desktop = { width: 1835, height: 1059 }
const CANYON = [
  { tag: 'shed', budget: 0 },
  { tag: 'shed-adaptive', budget: 0, params: { 'post.cloudAdaptive': true } },
  { tag: 'shed-history', budget: 0, params: { 'post.cloudReducedHistory': true } },
  { tag: 'shed-counted', budget: 0, params: { 'post.cloudReducedHistory': true, 'post.cloudSampleCount': true } },
  { tag: 'shed-packed', budget: 0, params: { 'post.cloudReducedHistory': true, 'post.cloudCheckerboard': true } },
  { tag: 'shed-motion', budget: 0, params: { 'post.cloudReducedHistory': true, 'post.cloudCheckerboard': true, 'post.cloudMotion': true } },
  { tag: 'shed-chroma', budget: 0, params: { 'post.cloudReducedHistory': true, 'post.cloudCheckerboard': true, 'post.cloudMotion': true, 'post.cloudChromaClamp': true } },
  { tag: 'shed-chroma-adaptive', budget: 0, params: { 'post.cloudReducedHistory': true, 'post.cloudCheckerboard': true, 'post.cloudMotion': true, 'post.cloudChromaClamp': true, 'post.cloudAdaptive': true } },
  { tag: 'full', budget: 1 },
  { tag: 'full-adaptive', budget: 1, params: { 'post.cloudAdaptive': true } },
  { tag: 'full-counted', budget: 1, params: { 'post.cloudSampleCount': true } },
  { tag: 'full-packed', budget: 1, params: { 'post.cloudCheckerboard': true } },
  { tag: 'full-motion', budget: 1, params: { 'post.cloudCheckerboard': true, 'post.cloudMotion': true } },
  { tag: 'full-chroma', budget: 1, params: { 'post.cloudCheckerboard': true, 'post.cloudMotion': true, 'post.cloudChromaClamp': true } },
  { tag: 'full-chroma-adaptive', budget: 1, params: { 'post.cloudCheckerboard': true, 'post.cloudMotion': true, 'post.cloudChromaClamp': true, 'post.cloudAdaptive': true } },
  { tag: 'long-history', budget: 1, params: { 'post.cloudTemporalBlend': 0.95 } },
].map(take => ({
  size: flag('size') ?? 'desktop', backend: flag('backend') ?? 'webgpu', level: Number(flag('level') ?? 4), pose: 'canyon',
  kinds: [flag('path') ?? 'still'], turnRate: 90, drift: Number(flag('drift') ?? 0), ...take,
}))
// The owner's scene on #709 (beta v26.12.1409): the weather and sky he had, Archipelago seed 8526.
const OWNER_PARAMS = {
  'weather.cloudCoverage': 0.3, 'weather.fogDensity': 0.00016, 'weather.fogBanks': 0.2, 'weather.fogBankHeight': 30,
  'weather.fogValley': 0.5, 'weather.hazeDensity': 0.0024, 'weather.hazeHeight': 26, 'weather.hazeTintR': 0.8,
  'weather.hazeTintG': 0.9, 'weather.hazeTintB': 0.95, 'weather.hazeTintAmount': 0.25,
  'sky.rayleighR': 5.8045, 'sky.rayleighG': 13.5629, 'sky.rayleighB': 30.2659, 'sky.turbidity': 2,
  'sky.mieCoefficient': 0.005, 'sky.mieDirectionalG': 0.8,
}
const iso = (tag, params) => ({ size: 'desktop', backend: 'webgpu', level: 4, pose: tag === 'base' ? 'owner' : 'drive', tag, params })
/** Which stage makes the flashing: one setting changed at a time at the owner's pose (`--set=isolate`). */
const ISOLATE = [
  iso('drive-base'),
  iso('shells-in-volume', { 'post.cloudHighRes': false }),
  iso('no-history', { 'post.cloudTemporalBlend': 0 }),
  iso('clamp-2', { 'post.cloudClamp': 2 }),
  iso('clamp-4', { 'post.cloudClamp': 4 }),
  iso('phase-held', { 'post.cloudJitterTurn': 0 }),
  iso('no-detail', { 'post.cloudDetail': 0 }),
  iso('no-shells', { 'post.cloudMid': 0, 'post.cloudCirrus': 0 }),
  iso('full-res', { 'capture.cloudScale': 1 }),
  // The first take again, last: how far the run drifts on its own as the wind moves the cloud.
  iso('drive-base-again'),
]
/** The reproduction across levels, sizes and renderers (`--set=matrix`, the default). */
const MATRIX = [
  { size: 'desktop', backend: 'webgpu', level: 4, pose: 'owner', tag: 'base' },
  { size: 'desktop', backend: 'webgpu', level: 4, pose: 'ridge', tag: 'base' },
  { size: 'desktop', backend: 'webgpu', level: 3, pose: 'owner', tag: 'base' },
  { size: 'phone', backend: 'webgpu', level: 4, pose: 'owner', tag: 'base' },
  { size: 'phone', backend: 'webgpu', level: 3, pose: 'owner', tag: 'base' },
  { size: 'desktop', backend: 'webgl', level: 4, pose: 'owner', tag: 'base' },
]
const DEFAULT_TAKES = canyon ? CANYON.filter(t => !flag('tag') || t.tag === flag('tag')) : flag('set') === 'isolate' ? ISOLATE : MATRIX
const takes = JSON.parse(flag('takes') ?? 'null') ?? DEFAULT_TAKES
// A hung page must not hold a heavy slot.
setTimeout(() => { console.log('cloud-flicker: deadline reached, giving up'); process.exit(2) }, 50 * 60 * 1000).unref()
await mkdir(out, { recursive: true })

const { createServer } = await import('vite')
const server = await createServer({ server: { port: 0, host: '127.0.0.1', strictPort: false, allowedHosts: ['beta.localhost'] }, logLevel: 'warn' })
await server.listen()
const port = server.httpServer.address().port
const base = `http://beta.localhost:${port}/`

/** Runs in the page before its scripts: a hook after each animation frame callback that drew a frame. */
const initHook = () => {
  window.__drawn = 0
  let seen = 0
  // A clock that moves 1/60 s per animation frame: headless frames with a readback take 100 to 400 ms,
  // and the post chain takes a frame over 250 ms for a camera jump and drops every history. Everything
  // that reads performance.now or a frame's timestamp sees steady 60 fps play instead.
  const realNow = performance.now.bind(performance)
  let virtual = realNow(), lastReal = -1
  performance.now = () => virtual
  window.__realNow = realNow
  const raf = window.requestAnimationFrame.bind(window)
  window.requestAnimationFrame = cb => raf(t => {
    if (t !== lastReal) { lastReal = t; virtual += 1000 / 60 }
    cb(virtual)
    if (window.__drawn !== seen) { seen = window.__drawn; window.__afterFrame?.() }
  })
}

/** Installed once the game runs: the scripted camera, the frame grab and the metrics. */
const install = () => {
  const s = window.mira, game = s.game, cam = game.camera, V = cam.position.constructor
  const pc = game.postChain
  const render = pc.render.bind(pc)
  window.__path = null
  const Q = cam.quaternion.constructor
  pc.render = (...args) => {
    const p = window.__path
    // Recording a drive: the chase camera's own pose, untouched.
    if (!p && window.__record) window.__record.push({ p: cam.position.toArray(), q: cam.quaternion.toArray(), fov: cam.fov })
    if (p?.track) {
      // Replaying a recorded drive, tilted up by a fixed angle as the owner was looking up.
      const k = p.track[Math.min(p.index, p.track.length - 1)]
      // A look round (degrees a second about the vertical), as a player turning the view while driving.
      const look = new Q().setFromAxisAngle(new V(0, 1, 0), (p.look ?? 0) * Math.PI / 180 / 60 * p.index)
      cam.position.fromArray(k.p); cam.quaternion.copy(look.multiply(new Q().fromArray(k.q))).multiply(new Q().setFromAxisAngle(new V(1, 0, 0), p.tilt))
      cam.fov = k.fov; cam.updateProjectionMatrix(); cam.updateMatrixWorld()
      const fwd = new V(0, 0, -1).applyQuaternion(cam.quaternion)
      s.camera.setCinematicPose(cam.position.clone(), cam.position.clone().add(fwd.multiplyScalar(12)), k.fov)
      p.mats.push({ rot: cam.matrixWorld.elements.slice(), tanV: Math.tan(k.fov * Math.PI / 360), aspect: cam.aspect })
    } else if (p) {
      const i = p.index
      if (p.drift) window.__cloudOffset.set(i * p.drift / 60, 0)
      const heading = p.heading + p.turn * i
      const eye = new V(p.eye.x + p.right.x * p.slide * i, p.eye.y, p.eye.z + p.right.z * p.slide * i)
      const fwd = new V(Math.cos(p.elev) * Math.cos(heading), Math.sin(p.elev), Math.cos(p.elev) * Math.sin(heading))
      cam.position.copy(eye); cam.up.set(0, 1, 0); cam.lookAt(eye.clone().add(fwd))
      cam.fov = p.fov; cam.updateProjectionMatrix(); cam.updateMatrixWorld()
      s.camera.setCinematicPose(eye, eye.clone().add(fwd.clone().multiplyScalar(12)), p.fov)
      p.mats.push({ rot: cam.matrixWorld.elements.slice(), tanV: Math.tan(p.fov * Math.PI / 360), aspect: cam.aspect })
    }
    window.__drawn++
    return render(...args)
  }
  window.hideUi = () => {
    const canvas = game.renderer.domElement
    for (const el of document.body.querySelectorAll('*')) if (!el.contains(canvas) && el !== canvas) el.style.visibility = 'hidden'
  }
  window.sunBearing = () => {
    let sky = null
    game.scene.traverse(o => { if (o.sunDirection?.value && o.cloudCoverage) sky = o })
    const d = sky.sunDirection.value, l = Math.hypot(d.x, d.z) || 1
    return [d.x / l, d.z / l, d.y]
  }
  /** The start of a pose: eye, heading (radians from +x toward +z), elevation, and the sideways unit vector. */
  window.poseStart = (pose) => {
    const t = s.terrain
    if (pose === 'canyon') {
      // Shell records the camera's Euler components, not a compass bearing and elevation.
      const eye = { x: -471.6, y: 31, z: -463.1 }
      const angles = cam.rotation.clone().set(1.11, 0.71, 0)
      const dir = new V(0, 0, -1).applyEuler(angles)
      return { eye, heading: Math.atan2(dir.z, dir.x), elev: Math.asin(dir.y), fov: 80, speed: 22.8 }
    }
    if (pose === 'owner') {
      // Diagnostics on #709: XYZ 185.0, 6.3, 990.1; camera.rotation x 1.69, y -1.26 (forward 0.952, 0.304, 0.036).
      const eye = { x: 185.0, y: 6.3, z: 990.1 }
      return { eye, heading: Math.atan2(0.036, 0.952), elev: Math.asin(0.304), ground: t.heightAt(eye.x, eye.z) }
    }
    // A ridge: from beside spawn pad 0, the bearing whose skyline stands 3 to 12 degrees up, land in front.
    const pad = t.spawnPoint(0).position
    const eye = { x: pad.x + 25, y: 0, z: pad.z + 25 }
    eye.y = t.heightAt(eye.x, eye.z) + 4
    let best = null
    for (let b = 0; b < 32; b++) {
      const h = b / 32 * Math.PI * 2
      let top = -1, land = 0
      for (let d = 60; d <= 2400; d += 30) {
        const y = t.heightAt(eye.x + Math.cos(h) * d, eye.z + Math.sin(h) * d)
        top = Math.max(top, Math.atan2(y - eye.y, d))
        if (d < 400 && y > 0.5) land++
      }
      const score = (top > 0.05 && top < 0.21 ? 1 : 0) * 10 + land
      if (!best || score > best.score) best = { score, heading: h, top }
    }
    return { eye, heading: best.heading, elev: best.top + 0.17, ground: eye.y - 4, skyline: best.top }
  }

  /** Drive the Omega in a Zorb across the sea near the owner's spot, throttle held, and record the chase camera. */
  window.recordDrive = (frames) => new Promise(done => {
    window.__record = []
    const check = () => {
      if (window.__record.length >= frames) { const track = window.__record; window.__record = null; window.__track = track; done(track.length) } else setTimeout(check, 50)
    }
    check()
  })
  /** Make a pose's recorded track the current one (false if that pose has none yet), and keep a fresh recording under its pose. */
  window.useTrack = (pose) => { window.__track = window.__tracks?.[pose] ?? null; return !!window.__track }
  window.keepTrack = (pose) => { (window.__tracks ??= {})[pose] = window.__track }
  /** Put the player where a drive starts. A teleport in the first seconds of play is undone (the start pad holds the vehicle); after the Zorb key it holds. */
  window.startDrive = (where) => {
    s.camera.clearCinematicPose()
    if (where === 'sea') s.player.teleport(new V(60, 5, 990), 0)
    game.input.external.brakes = false
    const p = s.player.body.translation()
    return { player: [p.x, p.y, p.z], ground: s.terrain.heightAt(p.x, p.z) }
  }
  window.throttle = (on, steer = 0) => { game.input.external.y = on ? 1 : 0; game.input.external.x = on ? steer : 0; game.input.external.brakes = !on }
  /** Mean speed (m/s at 60 frames a second) and mean view elevation (radians) of the recorded drive. */
  window.trackStats = () => {
    const t = window.__track, a = t[0].p, b = t.at(-1).p
    let elev = 0
    for (const k of t) { const f = new V(0, 0, -1).applyQuaternion(new Q().fromArray(k.q)); elev += Math.asin(Math.max(-1, Math.min(1, f.y))) }
    return { frames: t.length, speed: Math.hypot(b[0] - a[0], b[2] - a[2]) / (t.length / 60), elev: elev / t.length, start: a, end: b }
  }

  const luma = (d, i) => 0.2126 * d[i] + 0.7152 * d[i + 1] + 0.0722 * d[i + 2]
  let grab = null
  window.__afterFrame = () => { grab?.() }

  /** Draw `frames` frames on a path and keep them. Returns when done. */
  window.runPath = ({ start, kind, frames, preroll }) => new Promise((done, fail) => {
    const canvas = game.renderer.domElement
    // Keep long clips within browser memory. This only resizes the readback,
    // after the renderer drew the full buffer. The stills stay native.
    const divisor = window.__solar && frames > 24 ? 2 : 1
    const w = Math.floor(canvas.width / divisor), h = Math.floor(canvas.height / divisor)
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h
    const ctx = c2.getContext('2d', { willReadFrequently: true })
    const right = { x: -Math.sin(start.heading), z: Math.cos(start.heading) }
    const path = kind === 'drive'
      ? { index: 0, track: window.__track, tilt: start.tilt, look: start.look, mats: [] }
      : { index: start.speed ? -preroll : 0, eye: start.eye, heading: start.heading, elev: start.elev, right,
          fov: start.fov ?? 60, drift: start.drift, slide: kind === 'still' || kind === 'spin' ? 0 : (start.speed ?? 9.4) / 60,
          turn: (kind === 'move' ? 5 : kind === 'turn' || kind === 'spin' ? start.turnRate ?? 45 : 0) * Math.PI / 10800, mats: [] }
    window.__path = path
    const kept = [], mats = [], dts = []
    let scene
    const resets0 = pc.historyResets
    let last = window.__realNow(), n = 0
    grab = () => {
      const now = window.__realNow(); const dt = (now - last) / 1000; last = now
      const mat = path.mats.at(-1)
      path.index++
      n++
      if (n <= preroll) return
      if (n === preroll + 1 && window.__solar) {
        const { x, y } = pc.sun.clouds.offset
        if (s.params.get('weather.cloudSpeed').value === 0 && (x !== 0 || y !== 0)) {
          grab = null
          window.__path = null
          fail(Error('Canyon cloud drift was not reset'))
          return
        }
        scene = { eye: cam.position.toArray(), rotation: cam.rotation.toArray(), fov: cam.fov,
          hour: window.__solar.value, sunY: window.sunBearing()[2], graph: pc.built.key, offset: [x, y] }
      }
      const grid = pc.built.cloudHistory?.options.checker
      if (scene && grid && pc.built.clouds) {
        const { width, height } = pc.built.cloudPasses[0].renderTarget
        scene.march ??= { logical: grid.size.value.toArray(), packed: [width, height], phases: [] }
        const { x, y } = grid.phase.value
        scene.march.phases.push(x + 2 * y)
      }
      ctx.drawImage(canvas, 0, 0, w, h)
      const img = ctx.getImageData(0, 0, w, h).data
      kept.push(img)
      mats.push(mat); dts.push(dt)
      if (kept.length >= frames) {
        if (scene && path.drift) scene.finalOffset = window.__cloudOffset.toArray()
        grab = null
        window.__path = null
        window.__kept = { kept, mats, dts, w, h, resets: pc.historyResets - resets0 }
        done({ w, h, frames: kept.length, scene, maxDt: Math.max(...dts), meanDt: dts.reduce((a, b) => a + b, 0) / dts.length, resets: pc.historyResets - resets0, meanLuma: (() => { let s2 = 0; for (let i = 0; i < img.length; i += 4 * 97) s2 += luma(img, i); return s2 / (img.length / (4 * 97)) })() })
      }
    }
  })
  /** Move the kept frames aside as the reference (no cloud) for the next run on the same path. */
  window.keepAsReference = () => { window.__ref = window.__kept; window.__kept = null }

  /** The flicker report for the last run against the reference. */
  window.measure = ({ heatmap }) => {
    const run = window.__kept, ref = window.__ref
    const { w, h, kept, mats } = run
    const N = kept.length
    const toLuma = d => { const o = new Float32Array(w * h); for (let p = 0, i = 0; p < w * h; p++, i += 4) o[p] = luma(d, i); return o }
    // Three frames of luma at a time, not the whole run: a phone run is over a million pixels a frame.
    const L = [toLuma(kept[0]), toLuma(kept[1])]
    // Where a pixel of frame t was in frame u: through the rotation only (sky and far land).
    const warp = (t, u, x, y) => {
      const a = mats[t], b = mats[u]
      const tanV = a.tanV, tanH = tanV * a.aspect
      const vx = ((x + 0.5) / w * 2 - 1) * tanH, vy = (1 - (y + 0.5) / h * 2) * tanV, vz = -1
      const r = a.rot, q = b.rot
      // World direction from frame t's camera, then into frame u's camera (inverse rotation = transpose).
      const dx = r[0] * vx + r[4] * vy + r[8] * vz, dy = r[1] * vx + r[5] * vy + r[9] * vz, dz = r[2] * vx + r[6] * vy + r[10] * vz
      const ux = q[0] * dx + q[1] * dy + q[2] * dz, uy = q[4] * dx + q[5] * dy + q[6] * dz, uz = q[8] * dx + q[9] * dy + q[10] * dz
      if (uz >= 0) return null
      const sx = ((ux / -uz) / tanH + 1) * 0.5 * w - 0.5, sy = (1 - (uy / -uz) / tanV) * 0.5 * h - 0.5
      return sx >= 0 && sy >= 0 && sx < w - 1 && sy < h - 1 ? [sx, sy] : null
    }
    const bilinear = (img, sx, sy) => {
      const x0 = Math.floor(sx), y0 = Math.floor(sy), fx = sx - x0, fy = sy - y0, i = y0 * w + x0
      return (img[i] * (1 - fx) + img[i + 1] * fx) * (1 - fy) + (img[i + w] * (1 - fx) + img[i + w + 1] * fx) * fy
    }
    const classes = { thin: [], body: [], hard: [], sky: [] }
    const steps = { thin: [], body: [], hard: [], sky: [] }
    const heat = heatmap ? new Float32Array(w * h) : null, heatN = heatmap ? new Uint16Array(w * h) : null
    const stride = w * h > 1.2e6 ? 2 : 1
    for (let t = 2; t < N; t++) {
      const F = kept[t], R = ref.kept[t]
      L[t] = toLuma(F); if (t >= 3) L[t - 3] = null
      for (let y = 1; y < h - 1; y += stride) for (let x = 1; x < w - 1; x += stride) {
        const p = y * w + x, i = p * 4
        const dr = F[i] - R[i], dg = F[i + 1] - R[i + 1], db = F[i + 2] - R[i + 2]
        const C = Math.sqrt(dr * dr + dg * dg + db * db)
        const rl = luma(R, i)
        const gx = luma(R, i + 4) - luma(R, i - 4), gy = luma(R, i + 4 * w) - luma(R, i - 4 * w)
        const grad = Math.abs(gx) + Math.abs(gy)
        const blue = (R[i + 2] - R[i]) / Math.max(R[i + 2], 1)
        let cls = null
        // Open sky only above the horizon: the sight line through this pixel climbs at least half a degree.
        const m = mats[t], tanV = m.tanV, tanH = tanV * m.aspect
        const up = m.rot[1] * ((x + 0.5) / w * 2 - 1) * tanH + m.rot[5] * (1 - (y + 0.5) / h * 2) * tanV - m.rot[9]
        const len = Math.hypot(((x + 0.5) / w * 2 - 1) * tanH, (1 - (y + 0.5) / h * 2) * tanV, 1)
        if (up / len > 0.0087 && blue > 0.12 && grad < 6 && rl > 40) cls = C >= 40 ? 'body' : C >= 6 ? 'thin' : C < 2 ? 'sky' : null
        else if (grad >= 16 && C < 3) cls = 'hard'
        if (!cls) continue
        const a = warp(t, t - 1, x, y), b = warp(t, t - 2, x, y)
        if (!a || !b) continue
        const l0 = L[t][p], l1 = bilinear(L[t - 1], a[0], a[1]), l2 = bilinear(L[t - 2], b[0], b[1])
        const f = Math.abs(l0 - 2 * l1 + l2) / 2
        classes[cls].push(f); steps[cls].push(Math.abs(l0 - l1))
        if (heat && (cls === 'thin' || cls === 'body')) { heat[p] += f; heatN[p]++ }
      }
    }
    const summary = (arr) => {
      if (!arr.length) return null
      const s3 = Float32Array.from(arr).sort()
      let sum = 0, over = 0
      for (const v of s3) { sum += v; if (v > 8) over++ }
      const q = k => +s3[Math.min(s3.length - 1, Math.floor(k * s3.length))].toFixed(2)
      return { samples: s3.length, mean: +(sum / s3.length).toFixed(3), p95: q(0.95), p99: q(0.99), max: +s3[s3.length - 1].toFixed(1), flashes: +(over / s3.length).toFixed(5) }
    }
    const result = {}
    for (const k of Object.keys(classes)) result[k] = { flicker: summary(classes[k]), step: summary(steps[k]) }
    if (heat) {
      // Mean flicker per pixel over the run, 0 black to 16 or more white, written over the last frame dimmed.
      const c2 = document.createElement('canvas'); c2.width = w; c2.height = h
      const ctx = c2.getContext('2d'); const im = ctx.createImageData(w, h); const last = kept[N - 1]
      for (let p = 0, i = 0; p < w * h; p++, i += 4) {
        const v = heatN[p] ? Math.min(1, heat[p] / heatN[p] / 16) : 0
        im.data[i] = last[i] * 0.35 + 255 * v; im.data[i + 1] = last[i + 1] * 0.35 + 140 * v; im.data[i + 2] = last[i + 2] * 0.35; im.data[i + 3] = 255
      }
      ctx.putImageData(im, 0, 0)
      result.heatmap = c2.toDataURL('image/png')
    }
    return result
  }
  /** Frames of the last run as PNG data URLs, `from` to `to`. */
  window.framesPng = (from, to) => {
    const { kept, w, h } = window.__kept
    const c2 = document.createElement('canvas'); c2.width = w; c2.height = h
    const ctx = c2.getContext('2d')
    const outUrls = []
    for (let k = from; k < Math.min(to, kept.length); k++) { ctx.putImageData(new ImageData(kept[k], w, h), 0, 0); outUrls.push(c2.toDataURL('image/png')) }
    return outUrls
  }
  window.dropFrames = () => { window.__kept = null; window.__ref = null }
}

const ticks = async (page, n) => {
  const from = await page.evaluate(() => window.__drawn)
  await page.waitForFunction(({ from, n }) => window.__drawn >= from + n, { from, n }, { timeout: 120000 })
}
const veil = (page) => page.waitForFunction(() => !document.querySelector('.quality-change-veil'), null, { timeout: 120000 })
const writeDataUrl = (file, url) => writeFile(file, Buffer.from(url.slice(url.indexOf(',') + 1), 'base64'))

// Compare the same open-sky patch at the first recorded canyon pose. Average
// four by four buffer pixels to suppress display dither, then measure the bend
// across adjacent blocks along the less steep axis. A straight ramp gives zero.
async function canyonGrid(path) {
  const sharp = (await import('sharp')).default
  const { data, info: { width, height } } = await sharp(path).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  if (width !== 2936 || height !== 1694) return null
  // The right wall entered the old 352 px patch. Keep only the central 272 px.
  const n = 68, rows = 140
  const grid = new Float32Array(n * rows)
  for (let y = 0; y < rows * 4; y++) for (let x = 0; x < n * 4; x++) {
    const i = ((480 + y) * width + 1260 + x) * 4
    grid[(y >> 2) * n + (x >> 2)] += (0.2126 * data[i] + 0.7152 * data[i+1] + 0.0722 * data[i+2]) / 16
  }
  let sum = 0, count = 0, gradient = 0
  for (let y = 1; y < rows - 1; y++) for (let x = 1; x < n - 1; x++) {
    const i = y*n + x
    const dx = grid[i+1] - grid[i-1], dy = grid[i+n] - grid[i-n]
    const step = Math.abs(dx) > Math.abs(dy) ? n : 1
    sum += (grid[i] - (grid[i-step] + grid[i+step]) * 0.5) ** 2
    gradient += dx*dx + dy*dy
    count++
  }
  return { bendRms: Math.sqrt(sum / count), gradientRms: Math.sqrt(gradient / count) }
}

const report = []
const browser = await chromium.launch({ channel: 'chrome', headless: true, args: ['--enable-unsafe-webgpu', '--use-angle=metal', '--ignore-gpu-blocklist'] })
try {
  const groups = Map.groupBy(takes, t => `${t.backend}|${t.size}`)
  for (const [key, list] of groups) {
    const [backend, size] = key.split('|')
    const page = await browser.newPage({ viewport: VIEW[size], deviceScaleFactor: canyon || size === 'phone' ? 2 : 1, isMobile: size === 'phone', hasTouch: size === 'phone' })
    const errors = []
    page.on('pageerror', e => errors.push(e.message))
    page.on('console', m => { if (m.type() === 'error' && !/WebSocket connection to .* failed/.test(m.text())) errors.push(m.text()) })
    await page.addInitScript(initHook)
    if (canyon) await page.addInitScript(() => {
      const epoch = Date.parse('2026-12-15T17:30:18.222Z')
      Date.now = () => epoch
    })
    const world = canyon ? 'planet=alpine&seed=373048&vehicle=hovercraft' : 'planet=archipelago&seed=8526&vehicle=omega'
    await page.goto(`${base}?${world}&autoplay=1&daydream=0&room=flicker-${backend}-${size}-${Date.now().toString(36)}${backend === 'webgl' ? '&webgl=1' : ''}`)
    await page.waitForFunction(() => window.mira?.shell.playing && !window.mira.shell.transitioning && window.mira.game.postChain, null, { timeout: 180000 })
    const actual = await page.evaluate(() => window.mira.game.backend)
    await page.evaluate(install)
    if (canyon) await page.evaluate(async size => {
      const { game } = window.mira
      if (size === 'desktop') game.quality.setResolution(0.8)
      Object.defineProperty(game.quality, 'postBudget', { configurable: true, get: () => window.__budget ?? 1 })
      window.__solar = (await import('/src/world/sky/localHour.ts')).localSolarHour
    }, size)
    if (size === 'phone') {
      // Browser emulation reads as a desktop device: take the mobile preset table (gfx.profile 1), applied
      // on the next level change, so the phone runs its own levels (Cinematic at 0.25 scale and 12 steps).
      await page.evaluate(() => { const { game, params } = window.mira; params.set('gfx.profile', 1); game.quality.setAuto(false); game.quality.setLevel(0) })
      await page.waitForFunction(() => window.mira.game.quality.governor.level === 0, null, { timeout: 120000 })
      await veil(page)
    }
    for (const take of list) {
      const name = `${take.pose}-${size}-${actual}-L${take.level}-${take.tag}`
      await page.evaluate(level => { const { game } = window.mira; game.quality.setAuto(false); game.quality.setLevel(level) }, take.level)
      await page.waitForFunction(level => window.mira.game.quality.governor.level === level, take.level, { timeout: 120000 })
      await veil(page)
      // Every setting any take changes goes back to this level's own value first: one take's
      // settings must not ride into the next (they did, before this).
      const varied = [...new Set(takes.flatMap(t => Object.keys(t.params ?? {})))]
      await page.evaluate(async ({ varied, level }) => {
        const { params } = window.mira
        const { presetFor } = await import('/src/core/quality.ts')
        const preset = presetFor(level)
        for (const id of varied) { const p = params.get(id); if (p) params.set(id, id in preset ? preset[id] : p.def.default) }
      }, { varied, level: take.level })
      await ticks(page, 10); await veil(page)
      const settings = { ...(canyon ? { 'weather.cloudCoverage': 0.45, 'weather.cloudSpeed': 0 } : OWNER_PARAMS), ...(take.params ?? {}) }
      await page.evaluate(({ settings, budget, canyon }) => {
        const { params } = window.mira
        window.__budget = budget
        params.set('sun.dayLength', 0)
        if (!canyon) params.set('sun.spatialScale', 0)
        params.set('sun.timeOfDay', canyon ? 21.39 : 11.42)
        params.set('bots.keepCount', true); params.set('bots.count', 0)
        window.mira.game.input.external.brakes = true
        for (const [id, value] of Object.entries(settings)) params.set(id, value)
        // Zero speed stops future drift but preserves the offset accumulated during entry.
        if (canyon) {
          const sky = window.mira.game.scene.children.find(o => o.cloudOffset)
          if (!sky) throw Error('Missing canyon sky')
          window.__cloudOffset = sky.cloudOffset.value.set(0, 0)
        }
        window.hideUi()
      }, { settings, budget: take.budget, canyon })
      await ticks(page, 10); await veil(page)
      let start
      if (take.pose === 'drive' || take.pose === 'zorb') {
        // One recorded drive per pose and page, reused by every take on it, so takes differ only in their settings.
        // `zorb`: the owner's situation on #709, the Omega in its Zorb over open sea west of his spot, turning.
        if (!(await page.evaluate(pose => window.useTrack(pose), take.pose))) {
          let placed = null
          if (take.pose === 'zorb') {
            await ticks(page, 180)
            await page.keyboard.press('KeyZ')
            await ticks(page, 90)
            placed = await page.evaluate(() => window.startDrive('sea'))
            await ticks(page, 90)
            placed.after = await page.evaluate(() => { const p = window.mira.player.body.translation(); return [p.x, p.y, p.z] })
          } else {
            await page.evaluate(() => window.startDrive('pad'))
            await ticks(page, 60)
            await page.keyboard.press('KeyZ')
            await ticks(page, 90)
          }
          await page.evaluate(steer => window.throttle(true, steer), take.pose === 'zorb' ? 0.35 : 0)
          await ticks(page, 300)
          await page.evaluate(n => window.recordDrive(n), 120 + FRAMES)
          await page.evaluate(() => window.throttle(false))
          await page.evaluate(pose => window.keepTrack(pose), take.pose)
          if (placed) console.log(JSON.stringify({ placed }))
        }
        const stats = await page.evaluate(() => window.trackStats())
        start = { tilt: Math.asin(0.304) - stats.elev, look: take.look ?? 0, stats }
      } else start = { ...(await page.evaluate(pose => window.poseStart(pose), take.pose)), turnRate: take.turnRate, drift: canyon ? take.drift : 0 }
      await page.evaluate(varied => { window.__varied = varied }, [...new Set(takes.flatMap(t => Object.keys(t.params ?? {})))])
      const info = await page.evaluate(() => {
        const { params } = window.mira
        const v = id => params.get(id)?.value ?? null
        return { varied: Object.fromEntries(window.__varied.map(id => [id, v(id)])), profile: v('gfx.profile'), level: window.mira.game.quality.governor.level, scale: v('post.cloudScale'), steps: v('post.cloudSteps'), look: v('post.cloudLook'), temporal: v('post.cloudTemporal'), blend: v('post.cloudTemporalBlend'), taau: v('post.taauScale'), clouds: v('post.clouds'), density: v('weather.cloudDensity') }
      })
      const row = { name, take, backend: actual, size, start, info, runs: {}, errors: [] }
      if (canyon) {
        const drawn = await page.evaluate(() => {
          const { game } = window.mira, g = game.postChain.built
          const counts = g.cloudHistory?.targets.map(t => t.textures[1] ? [t.width, t.height] : null) ?? []
          const distance = !!g.cloudPasses[0]?.renderTarget.textures[1]
          const chroma = !!g.cloudHistory?.options.chromaClamp
          return { tier: game.drawnPostTier, active: g.clouds, history: !!g.cloudHistory, counts, distance, chroma, key: g.key, buffer: [game.canvas.width, game.canvas.height] }
        })
        console.log(name, drawn)
        const expectHistory = info.temporal && (!!take.budget || !!take.params?.['post.cloudReducedHistory'])
        const expectCounts = expectHistory && !!(take.params?.['post.cloudSampleCount'] || take.params?.['post.cloudCheckerboard'])
        if (drawn.counts.some(size => !!size !== expectCounts)) throw Error('Unexpected count attachments')
        if (drawn.distance !== (expectHistory && !!take.params?.['post.cloudMotion'])) throw Error('Unexpected distance attachment')
        if (drawn.chroma !== (expectHistory && !!take.params?.['post.cloudChromaClamp'])) throw Error('Unexpected history clamp')
        if (!drawn.active || drawn.history !== expectHistory || (drawn.tier === 'base') !== !take.budget ||
            actual !== backend || size === 'desktop' && drawn.buffer.join() !== '2936,1694') throw Error('Unexpected canyon graph or buffer')
        info.drawn = drawn
      }
      for (const kind of take.kinds ?? (take.pose === 'drive' || take.pose === 'zorb' ? ['drive'] : ['still', 'move'])) {
        // The reference: the same path without cloud. Then the take itself, the settle drawn on the path.
        const density = await page.evaluate(() => { const p = window.mira.params; const v = p.get('weather.cloudDensity').value; p.set('weather.cloudDensity', 0); return v })
        await ticks(page, 20)
        const refRun = await page.evaluate(a => window.runPath(a), { start, kind, frames: FRAMES, preroll: 120 })
        await page.evaluate(() => window.keepAsReference())
        await page.evaluate(v => window.mira.params.set('weather.cloudDensity', v), density)
        await ticks(page, 20)
        const run = await page.evaluate(a => window.runPath(a), { start, kind, frames: FRAMES, preroll: 120 })
        if (start.drift && run.scene.finalOffset[0] !== (FRAMES - 1) * start.drift / 60) throw Error('Unexpected cloud drift')
        if (canyon && info.drawn.history && take.params?.['post.cloudCheckerboard']) {
          const { logical, packed, phases } = run.scene.march
          if (info.drawn.counts.some(size => size.join() !== logical.join()) ||
              logical.some((n, i) => Math.ceil(n / 2) !== packed[i])) throw Error('Unexpected cloud grid dimensions')
          if (phases.length !== FRAMES || phases.some((phase, i) => phase !== (phases[0] + i) % 4)) {
            throw Error('Missing or repeated cloud phase')
          }
        }
        const wantClip = clips.has(take.tag) || clips.has(name) || clips.has('all')
        const m = await page.evaluate(o => window.measure(o), { heatmap: true })
        await writeDataUrl(`${out}/${name}-${kind}-heat.png`, m.heatmap); delete m.heatmap
        if (wantClip) {
          const dir = `${out}/${name}-${kind}`
          await mkdir(dir, { recursive: true })
          for (let k = 0; k < FRAMES; k += 12) {
            const urls = await page.evaluate(([a, b]) => window.framesPng(a, b), [k, k + 12])
            for (let j = 0; j < urls.length; j++) await writeDataUrl(`${dir}/f${String(k + j).padStart(3, '0')}.png`, urls[j])
          }
          try {
            execFileSync('ffmpeg', ['-y', '-loglevel', 'error', '-framerate', '30', '-i', `${dir}/f%03d.png`, '-vf', 'scale=trunc(iw/2)*2:trunc(ih/2)*2', '-c:v', 'libx264', '-crf', '14', '-pix_fmt', 'yuv420p', `${out}/${name}-${kind}.mp4`])
          } catch (e) { row.errors.push(`ffmpeg: ${e.message}`) }
        } else {
          const urls = await page.evaluate(() => window.framesPng(0, 1))
          await writeDataUrl(`${out}/${name}-${kind}-first.png`, urls[0])
        }
        if (canyon && kind === 'still' && size === 'desktop') {
          m.edge = await canyonGrid(wantClip ? `${out}/${name}-${kind}/f000.png` : `${out}/${name}-${kind}-first.png`)
        }
        await page.evaluate(() => window.dropFrames())
        row.runs[kind] = { ref: refRun, run, ...m }
        console.log(JSON.stringify({ name, kind, run, edge: m.edge, thin: m.thin.flicker, body: m.body.flicker, sky: m.sky.flicker, hard: m.hard.flicker }))
      }
      row.errors.push(...errors.splice(0))
      report.push(row)
      await writeFile(`${out}/report.json`, JSON.stringify(report, null, 1))
    }
    await page.close()
  }
} finally {
  await browser.close()
  await server.close()
}
console.log(`cloud-flicker: ${report.length} takes written to ${out}/report.json`)
process.exit(0)
