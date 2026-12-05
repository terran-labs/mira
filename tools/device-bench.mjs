#!/usr/bin/env node
/**
 * Controlled frame-rate benchmark: the same world, the same pose and the same inputs on every
 * run, so runs on one device can be compared, on a desktop or an Android phone.
 *
 *   node tools/device-bench.mjs --scene alpine-drive --levels 3,2 --arm beta=http://localhost:5193/ --arm branch=http://localhost:5194/
 *   node tools/device-bench.mjs --target android-chrome --scene alpine-drive --levels 3 --toggle post,audio,noUI --rounds 2
 *   node tools/device-bench.mjs --scene alpine-drive --arm chrome@android-chrome=http://localhost:5194/ --arm webview@android-webview=http://localhost:5194/
 *   node tools/device-bench.mjs --arm a=URL --arm b=URL --pre b="S.params.set('audio.sampleRate', 32000)" --undo b="S.params.set('audio.sampleRate', 0)"
 *   node tools/device-bench.mjs --target android-chrome --cool 1 --arm ...   (wait for thermal status <= 1 before each load)
 *   node tools/device-bench.mjs --target android-chrome --room-port 8797 ...   (the local room server's port, reversed too)
 *   node tools/device-bench.mjs --list
 *
 * What is held fixed, and how:
 *  - The world: each scene names a planet and seed (?planet=&seed=), and every load gets a room of
 *    its own (?room=bench-...), so this tab is the host and nobody else joins.
 *  - The cast: bots.count is the scene's (0 unless it is a crowd scene); crowd bots are parked
 *    as kinematic bodies in front of the player with their brains removed. Daydream is off.
 *  - The clock and sky: sun.dayLength 0 and the scene's time of day.
 *  - The level: the governor is off (quality.setAuto(false)) and each level is set directly.
 *  - The pose: before every block the player is teleported to the planet's first spawn pad at
 *    the scene's heading and left to settle for a second of simulation.
 *  - The motion: a driver system runs first in every physics step and writes the player's input
 *    from a fixed plan keyed on the step number (throttle and a slow weave for drive scenes,
 *    nothing for parked ones). Vehicles copy the input each step (Vehicle.fixedUpdate), so the
 *    path is the same at 20 fps and at 120 fps; only the number of frames drawn along it
 *    changes. Each block reports where the car ended up, so divergence is visible.
 *  - The game's own per-frame bookkeeping: the recorder wraps quality.frame and calls through,
 *    so post-effect budgets, late preset writes and the performance history keep running.
 *
 * Kinds of comparison:
 *  - Arms (--arm name=url, repeatable): one page load per arm per round, ordered ABBA ABBA so
 *    slow drift (heat, a battery) falls on both arms alike. Same URL twice is an A/A run: its
 *    spread is the noise floor any real difference must clear. An arm may name its own target
 *    (name@android-webview=url) to compare delivery paths.
 *    A setting that only applies at load (a sample rate, a renderer option) is an arm with --pre
 *    name=js: run after the first load, then the page reloads and is measured; --undo name=js runs
 *    before the page closes, so a saved client setting does not leak into later loads.
 *  - Toggles (--toggle a,b): inside one load, blocks base, off, base, off, base for each
 *    feature (FEATURES below), at each level.
 *
 * Every block appends a JSON line to --out (default /tmp/mira-device-bench.jsonl) and the run
 * ends with a per-arm (or per-toggle) summary: median and min..max of the blocks.
 *
 * Heat is the largest variable on a phone. Within about six minutes of play the Fold8 goes from
 * thermal status 0 to 3 and caps its prime core at 1.63 of 4.74 GHz and its GPU at 461 of 1300
 * MHz; the same build then draws half the frames. Every row records the status and the GPU cap.
 * --cool N waits before each load until the status is N or lower (up to 15 minutes), so arms are
 * compared at the same state; without it, read the status columns before comparing loads.
 *
 * Android: the phone must be on adb (--serial when more than one transport is attached). The
 * app URL's port is reversed onto the phone, so http://localhost:<port>/ is a secure context
 * there. android-chrome drives Chrome through its DevTools socket. android-webview drives a
 * WebView app with web debugging on (tools/android-webview/, package cc.mira.beta, which asks
 * the display for its highest refresh rate); Chrome on Android holds the page to 60 Hz, a WebView
 * does not.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { appendFileSync } from 'node:fs'

/**
 * The scenes. A new biome or cast is one entry. heading is radians from the spawn pad; drive
 * scenes weave with the given steering amplitude at full throttle.
 */
export const SCENES = {
  'alpine-drive': { planet: 'alpine', seed: 4, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4 from the first pad: throttle and a slow weave, no bots.' },
  'alpine-parked': { planet: 'alpine', seed: 4, motion: 'parked', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, parked on the first pad, no bots: the cost of drawing a still view.' },
  'alpine-crowd': { planet: 'alpine', seed: 4, motion: 'parked', bots: 4, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, parked, four parked bots in view.' },
  // Live bots keep their brains, so their paths vary between loads: use it for within-load
  // toggles (bots, audio) and read across-load figures as approximate.
  'alpine-bots': { planet: 'alpine', seed: 4, motion: 'drive', bots: 4, live: true, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, the drive scene with four live bots driving themselves (not deterministic).' },
  'archipelago-drive': { planet: 'archipelago', seed: 1, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Archipelago seed 1: the drive scene over a water-heavy planet.' },
  'volcanic-drive': { planet: 'volcanic', seed: 1, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Volcanic seed 1: lava, glow and particles.' },
}

/** Physics runs at 50 Hz (core/physics.ts FIXED_HZ). Settle 1 s, then measure 6 s of simulation. */
const SETTLE_STEPS = 50, MEASURE_STEPS = 300, WEAVE = 0.35, WEAVE_PERIOD_STEPS = 200

// Toggles: [turn off, turn back on]. `S` is window.mira; __base holds each param's value at the
// start of the block pair, so "on" restores whatever the level set.
const P = (id, v) => `S.params.set(${JSON.stringify(id)}, ${JSON.stringify(v)})`
const RESTORE = id => `S.params.set(${JSON.stringify(id)}, window.__base[${JSON.stringify(id)}])`
const param = (id, off) => ({ off: P(id, off), on: RESTORE(id), ids: [id] })
const multi = pairs => ({ off: pairs.map(([id, v]) => P(id, v)).join('; '), on: pairs.map(([id]) => RESTORE(id)).join('; '), ids: pairs.map(([id]) => id) })
/** A parameter promoted to its own default (the value the higher levels use), and back. */
const promote = id => ({ off: `S.params.set(${JSON.stringify(id)}, S.params.get(${JSON.stringify(id)}).def.default)`, on: RESTORE(id), ids: [id] })
export const FEATURES = {
  bots: param('bots.count', 0),
  audio: param('audio.muted', true),
  music: param('audio.musicMuted', true),
  post: param('post.on', false),
  shadows: param('gfx.shadowQuality', 0),
  bloom: param('post.bloom', 0), heat: param('post.heat', 0), temporal: param('post.temporal', false), ao: param('post.ao', 0), contact: param('post.contact', 0),
  clouds: param('post.clouds', 0), flare: param('post.flare', 0), motionBlur: param('post.motionBlur', 0), shafts: param('post.shafts', 0),
  fogBanks: param('gfx.fogBanks', 0), headlightCones: param('light.headlightCones', 0), groundPools: param('light.groundPools', 0), skyReflection: param('light.skyReflection', 0),
  waterDetail: param('water.detail', false), waterRipples: param('water.ripples', false), caustics: param('water.caustics', 0), seabedLife: param('water.seabedLife', 0),
  terrainDetailNormal: param('terrain.detailNormal', 0), groundCover: param('cover.density', 0), vehicleShading: param('gfx.vehicleShading', 0), tyreMarks: param('gfx.tyreMarks.strength', 0),
  // Promotions: a higher level's setting turned on at this level. Here "off" is the promoted state.
  '+temporal': param('post.temporal', true), '+shadows2': param('gfx.shadowQuality', 2), '+shading3': param('gfx.vehicleShading', 3),
  '+ao': promote('post.ao'), '+contact': promote('post.contact'), '+groundPools': promote('light.groundPools'), '+bloom': promote('post.bloom'),
  '+heat': promote('post.heat'), '+clouds': promote('post.clouds'), '+flare': promote('post.flare'), '+motionBlur': promote('post.motionBlur'),
  '+cover0.8': param('cover.density', 0.8), '+seabed0.75': param('water.seabedLife', 0.75),
  // Modern AA, TAAU, sharpening, and volumetric cloud presets (within-load paired A/B toggles).
  '+msaa': multi([['post.taauPreset', false], ['post.aaMode', 0], ['post.taauScale', 1], ['post.sharpen', 0], ['post.cloudScale', 0.5], ['post.cloudSteps', 24]]),
  '+taau100': multi([['post.aaMode', 3], ['post.taauScale', 1], ['post.sharpen', 0]]),
  '+taau75': multi([['post.aaMode', 3], ['post.taauScale', 0.75], ['post.sharpen', 0.45]]),
  '+taau65': multi([['post.aaMode', 3], ['post.taauScale', 0.65], ['post.sharpen', 0.5]]),
  '+taauMrt75': multi([['post.aaMode', 1], ['post.taauScale', 0.75], ['post.sharpen', 0.45]]),
  '+edgeAA': multi([['post.aaMode', 2], ['post.taauScale', 1], ['post.sharpen', 0.25]]),
  '+cloudsLite': multi([['post.cloudScale', 0.35], ['post.cloudSteps', 16]]),
  '+taau75Clouds': multi([['post.aaMode', 3], ['post.taauScale', 0.75], ['post.sharpen', 0.45], ['post.cloudScale', 0.35], ['post.cloudSteps', 16]]),
  // Pixel ratio, set straight on the renderer and put back.
  '+dpr1.25': { off: 'window.__pr = S.game.renderer.getPixelRatio(); S.game.renderer.setPixelRatio(1.25)', on: 'S.game.renderer.setPixelRatio(window.__pr)' },
  '+dpr1.5': { off: 'window.__pr = S.game.renderer.getPixelRatio(); S.game.renderer.setPixelRatio(1.5)', on: 'S.game.renderer.setPixelRatio(window.__pr)' },
  // Every CSS backdrop-filter (the frosted controls over the canvas) off.
  backdrop: { off: `if (!document.getElementById('__nobd')) { const st = document.createElement('style'); st.id = '__nobd'; st.textContent = '* { backdrop-filter: none !important; -webkit-backdrop-filter: none !important }'; document.head.append(st) }`, on: `document.getElementById('__nobd')?.remove()` },
  // CSS animations running in play paused.
  cssAnims: { off: `window.__paused = document.getAnimations().filter(a => a.playState === 'running'); for (const a of window.__paused) a.pause()`, on: `for (const a of window.__paused ?? []) a.play()` },
  // No interface at all: everything but the canvas and its ancestors display:none, and the
  // shell's and the nameplates' per-frame updates skipped. The whole cost of the interface.
  noUI: {
    off: `const keep = new Set(); for (let e = S.game.canvas; e; e = e.parentElement) keep.add(e)
      window.__hid = []; for (const e of keep) for (const c of e.children) if (!keep.has(c)) { window.__hid.push([c, c.style.getPropertyValue('display'), c.style.getPropertyPriority('display')]); c.style.setProperty('display', 'none', 'important') }
      S.shell.update = () => {}; const t = window.miraNet?.tags; if (t) t.update = () => {}`,
    on: `for (const [c, v, pr] of window.__hid ?? []) { if (v) c.style.setProperty('display', v, pr); else c.style.removeProperty('display') } window.__hid = []
      delete S.shell.update; const t = window.miraNet?.tags; if (t) delete t.update`,
  },
}

// ---------------------------------------------------------------------------------------------
// In the page. These run through page.evaluate and must not close over anything here.

/** Once per load: fixed clock, cast and level control, the recorder and the step driver. */
function rigInstall(scene) {
  const S = window.mira, g = S.game, q = g.quality, r = g.renderer
  S.params.set('daydream.seconds', 0)
  S.params.set('sun.dayLength', 0); S.params.set('sun.timeOfDay', scene.timeOfDay)
  S.params.set('bots.keepCount', true); S.params.set('bots.count', scene.bots)
  S.params.set('gfx.frameCap', 0); S.params.set('gfx.thermalGuard', false)
  q.setAuto(false)
  q.manualChange = (_level, apply) => apply()
  const rig = window.__rig = { frames: [], gpu: null, pending: false, recording: false }
  const timer = !!r.hasFeature?.('timestamp-query') && scene.gpuTimer
  r.backend.trackTimestamp = timer
  // Wrap, never replace: quality.frame also eases the post budget and writes late presets.
  const original = q.frame
  q.frame = function (m, judge) {
    if (rig.recording) rig.frames.push({ ms: m.frameMs, gpu: rig.gpu, calls: m.drawCalls, tris: m.triangles, phys: m.physicsMs })
    if (timer && !rig.pending) { rig.pending = true; r.resolveTimestampsAsync().then(v => { rig.gpu = v }).catch(() => {}).finally(() => { rig.pending = false }) }
    return original.call(this, m, judge)
  }
  // First in every physics step: the player's input from the plan, by step number.
  rig.driver = {
    step: -1, total: 0, plan: () => [0, 0],
    fixedUpdate() {
      if (this.step < 0) return
      const s = g.input.state, [x, y] = this.plan(this.step)
      s.x = x; s.y = y; s.z = 0; s.w = 0; s.brakes = false; s.fire = false
      if (++this.step >= this.total) this.step = -1
    },
  }
  g.add(rig.driver, g.systems[0])
  return { backend: g.backend, gpuTimer: timer, audioHz: S.audio?.context?.sampleRate ?? null, audioState: S.audio?.context?.state ?? 'none', dpr: devicePixelRatio, viewport: [innerWidth, innerHeight], userAgent: navigator.userAgent }
}

/** Crowd scenes: wait for the bots, take their brains away and park them in view. */
async function rigCrowd(scene) {
  const S = window.mira, g = S.game
  const t0 = performance.now()
  while (!(S.bots.vehicles.length === scene.bots && S.bots.vehicles.every(v => !S.materialize.isMaterializing(v)))) {
    if (performance.now() - t0 > 120000) throw new Error(`bots: ${S.bots.vehicles.length} of ${scene.bots} after 120 s`)
    await new Promise(r => setTimeout(r, 250))
  }
  if (scene.live) return S.bots.vehicles.length
  for (const brain of S.bots.brainList) g.remove(brain, false)
  const pad = S.terrain.spawnPoint(0).position, c = Math.cos(scene.heading), s = Math.sin(scene.heading)
  // Ahead of the player along its heading (Three's forward is -z at heading 0), spread sideways.
  S.bots.vehicles.forEach((v, i) => {
    const side = (i - (scene.bots - 1) / 2) * 6, ahead = 14 + (i % 2) * 6
    const x = pad.x + side * c - ahead * s, z = pad.z - side * s - ahead * c
    v.teleport(pad.clone().set(x, S.terrain.heightAt(x, z) + 1.5, z), scene.heading)
    v.body.setBodyType(2, true) // Rapier position-based kinematic body
  })
  return S.bots.vehicles.length
}

/** Set a level directly and wait until it is in force and the frames are steady again. */
async function rigLevel(level) {
  const S = window.mira, q = S.game.quality, rig = window.__rig
  const t0 = performance.now()
  q.setLevel(level)
  while (!(q.governor.level === level && !document.querySelector('.quality-change-veil'))) {
    if (performance.now() - t0 > 180000) throw new Error(`level ${level} not in force after 180 s`)
    await new Promise(r => setTimeout(r, 200))
  }
  // Steady: 60 frames in a row under 100 ms (a pipeline compile can stall a phone for seconds).
  rig.frames.length = 0; rig.recording = true
  for (;;) {
    const f = rig.frames; let run = 0
    for (let i = f.length - 1; i >= 0 && f[i].ms < 100; i--) run++
    if (run >= 60) break
    if (performance.now() - t0 > 240000) break
    await new Promise(r => setTimeout(r, 200))
  }
  rig.recording = false
  return { level: q.governor.level, pixelRatio: S.game.renderer.getPixelRatio(), canvas: [S.game.renderer.domElement.width, S.game.renderer.domElement.height], stallMs: Math.round(performance.now() - t0) }
}

/** One block: home, settle, then the measured stretch of steps. */
async function rigBlock(scene) {
  const S = window.mira, g = S.game, rig = window.__rig, d = rig.driver
  const { settle, steps, weave, period } = scene.steps
  const pad = S.terrain.spawnPoint(0).position
  S.player.teleport(pad.clone().setY(S.terrain.heightAt(pad.x, pad.z) + 1), scene.heading)
  d.plan = scene.motion === 'drive'
    ? k => k < settle ? [0, 0] : [weave * Math.sin(2 * Math.PI * (k - settle) / period), 1]
    : () => [0, 0]
  d.total = settle + steps; d.step = 0
  const until = async test => { const t0 = performance.now(); while (!test()) { if (performance.now() - t0 > 120000) throw new Error('block timed out'); await new Promise(r => setTimeout(r, 16)) } }
  await until(() => d.step < 0 || d.step >= settle)
  rig.frames.length = 0; rig.recording = true
  const t0 = performance.now(), tick0 = g.tick
  await until(() => d.step < 0)
  rig.recording = false
  const wallMs = performance.now() - t0, ticks = g.tick - tick0
  const p = S.player.body.translation(), q = S.player.body.rotation()
  // Upright: the body's up axis against world up (1 level, 0 on its side, -1 upside down).
  const upY = 1 - 2 * (q.x * q.x + q.z * q.z)
  return { frames: rig.frames.slice(), wallMs, ticks, end: [p.x - pad.x, p.y, p.z - pad.z].map(v => +v.toFixed(2)), upY: +upY.toFixed(2), dom: document.getElementsByTagName('*').length }
}

// ---------------------------------------------------------------------------------------------
// On this machine.

const args = process.argv.slice(2)
const flag = name => args.includes(`--${name}`)
const opt = (name, fallback) => { const i = args.indexOf(`--${name}`); return i >= 0 ? args[i + 1] : fallback }
const opts = name => args.flatMap((a, i) => a === `--${name}` ? [args[i + 1]] : [])

if (flag('list')) {
  for (const [name, s] of Object.entries(SCENES)) console.log(name.padEnd(20), s.note)
  console.log('\ntoggles:', Object.keys(FEATURES).join(' '))
  process.exit(0)
}
const sceneName = opt('scene', 'alpine-drive'), base = SCENES[sceneName]
if (!base) throw new Error(`unknown scene ${sceneName}; --list shows them`)
const scene = { ...base, gpuTimer: !flag('no-gpu-timer'), steps: { settle: SETTLE_STEPS, steps: Number(opt('steps', MEASURE_STEPS)), weave: WEAVE, period: WEAVE_PERIOD_STEPS } }
const levels = opt('levels', '3').split(',').map(Number)
const rounds = Number(opt('rounds', 2)), blocks = Number(opt('blocks', 2))
const out = opt('out', '/tmp/mira-device-bench.jsonl')
const defaultTarget = opt('target', 'desktop'), serial = opt('serial', null)
const trace = flag('trace'), headless = flag('headless')
const webviewPackage = opt('webview-package', 'cc.mira.beta')
const webviewExtras = (opt('webview-extras', '') || '').split(/\s+/).filter(Boolean)
const arms = (opts('arm').length ? opts('arm') : [`run=${opt('url', 'http://localhost:5186/')}`]).map(spec => {
  const eq = spec.indexOf('='), head = spec.slice(0, eq), [name, target = defaultTarget] = head.split('@')
  return { name, target, url: spec.slice(eq + 1) }
})
const scripts = name => Object.fromEntries(opts(name).map(spec => { const eq = spec.indexOf('='); return [spec.slice(0, eq), spec.slice(eq + 1)] }))
const pre = scripts('pre'), undo = scripts('undo')
const toggles = (opt('toggle', '') || '').split(',').filter(Boolean)
for (const t of toggles) if (!FEATURES[t]) throw new Error(`unknown toggle ${t}; --list shows them`)

const adb = (...a) => execFileSync('adb', [...(serial ? ['-s', serial] : []), ...a], { encoding: 'utf8', timeout: 30000 })
const sleep = ms => new Promise(r => setTimeout(r, ms))
/**
 * Thermal status (0 cool to 3 and up, skin thresholds about 38, 40, 42, 45 C on the Fold8) and the
 * GPU clock cap. The cap is the number that matters: past status 1 the Fold8 holds the Adreno to
 * 461 MHz, and GPU time at High doubles while nothing in the page changed.
 */
function thermal() {
  try {
    const t = adb('shell', 'dumpsys thermalservice | grep -m1 "Thermal Status"; dumpsys thermalservice | grep -m1 "mName=SKIN"; echo gpu=$(cat /sys/class/kgsl/kgsl-3d0/max_gpuclk 2>/dev/null); echo cpu=$(cat /sys/devices/system/cpu/cpu7/cpufreq/scaling_max_freq 2>/dev/null)')
    // The status is coarse: inside status 3 the GPU cap swung from 222 to 578 MHz in one run. The caps are the state.
    return { status: Number(/Status: (\d)/.exec(t)?.[1]), skin: Number(/mValue=([\d.]+)/.exec(t)?.[1]), gpuMaxMHz: Math.round(Number(/gpu=(\d+)/.exec(t)?.[1] ?? 0) / 1e6) || null, cpuMaxMHz: Math.round(Number(/cpu=(\d+)/.exec(t)?.[1] ?? 0) / 1e3) || null }
  } catch { return null }
}
const coolTo = opt('cool', null) == null ? null : Number(opt('cool'))
/** Wait, screen on and page blank, until the phone has cooled to the asked status. */
async function cool() {
  if (coolTo == null) return
  const t0 = Date.now()
  for (;;) {
    const t = thermal()
    if (!t || t.status <= coolTo) { if (Date.now() - t0 > 2000) console.log(`cooled to ${JSON.stringify(t)} in ${Math.round((Date.now() - t0) / 1000)} s`); return }
    if (Date.now() - t0 > 15 * 60000) { console.log(`still ${JSON.stringify(t)} after 15 min; going on`); return }
    await sleep(10000)
  }
}
/** The app's port onto the phone, so localhost there is this machine and a secure context. */
function reverse(url) {
  const u = new URL(url)
  if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return
  // The app's port, and the room server's: a local build reaches the room at its own port, and
  // the page waits in the lobby (never host, never playing) until that socket connects.
  for (const port of new Set([u.port || '80', opt('room-port', '8797')])) adb('reverse', `tcp:${port}`, `tcp:${port}`)
}

let desktop = null
/** A page for one load on the arm's target, and how to close it. */
async function open(arm) {
  if (arm.target === 'desktop') {
    desktop ??= await chromium.launch({ channel: 'chrome', headless, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] })
    const context = await desktop.newContext({ viewport: { width: Number(opt('width', 1280)), height: Number(opt('height', 720)) } })
    return { page: await context.newPage(), close: () => context.close() }
  }
  reverse(arm.url)
  let port
  if (arm.target === 'android-chrome') {
    adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote'); port = 9333
    adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main'); await sleep(2500)
  } else if (arm.target === 'android-webview') {
    // Intent extras (--webview-extras "--ez sustained true") only reach a fresh process, so the app
    // is stopped first when any are given; otherwise the running instance is reused.
    if (webviewExtras.length) { adb('shell', 'am', 'force-stop', webviewPackage); await sleep(1000) }
    adb('shell', 'am', 'start', '-n', `${webviewPackage}/cc.mira.app.MainActivity`, '--es', 'url', 'about:blank', '-f', '0x20000', ...webviewExtras); await sleep(3000)
    const pid = adb('shell', 'pidof', webviewPackage).trim().split(/\s+/)[0]
    if (!pid) throw new Error(`${webviewPackage} is not running; build and install tools/android-webview first`)
    adb('forward', 'tcp:9334', `localabstract:webview_devtools_remote_${pid}`); port = 9334
  } else throw new Error(`unknown target ${arm.target}`)
  const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
  const pages = browser.contexts().flatMap(c => c.pages())
  const page = arm.target === 'android-webview' ? pages[0] : (pages.find(p => /localhost|about:blank/.test(p.url())) ?? await browser.contexts()[0].newPage())
  if (arm.target === 'android-chrome') await page.bringToFront()
  return { page, close: async () => { await page.goto('about:blank').catch(() => {}); await browser.close().catch(() => {}) } }
}

/** The scene's address on this arm's build; the arm's own switches stay. */
function sceneURL(arm, round) {
  const u = new URL(arm.url)
  const set = (k, v) => { if (!u.searchParams.has(k)) u.searchParams.set(k, v) }
  set('planet', scene.planet); set('seed', scene.seed); set('autoplay', '1'); set('vehicle', 'buggy'); set('daydream', '0')
  u.searchParams.set('room', `bench-${arm.name}-${round}-${Date.now().toString(36)}`)
  return u.href
}

/** Per-thread busy time (ms per s) from a 'toplevel' trace over the block. */
async function traced(page, fn) {
  if (!trace) return { result: await fn(), threads: null }
  const cdp = await page.context().newCDPSession(page)
  const events = [], onData = e => events.push(...e.value)
  cdp.on('Tracing.dataCollected', onData)
  const done = new Promise(r => cdp.once('Tracing.tracingComplete', r))
  await cdp.send('Tracing.start', { transferMode: 'ReportEvents', traceConfig: { includedCategories: ['toplevel', '__metadata'], excludedCategories: ['*'] } })
  const result = await fn()
  await cdp.send('Tracing.end'); await done; cdp.off('Tracing.dataCollected', onData); await cdp.detach().catch(() => {})
  const names = new Map(); for (const e of events) if (e.ph === 'M' && e.name === 'thread_name') names.set(`${e.pid}:${e.tid}`, e.args.name)
  const busy = {}; for (const e of events) if (e.ph === 'X' && e.name === 'ThreadControllerImpl::RunTask' && e.dur) { const k = names.get(`${e.pid}:${e.tid}`) ?? 'other'; busy[k] = (busy[k] ?? 0) + e.dur / 1000 }
  const sec = result.wallMs / 1000, per = k => busy[k] != null ? Math.round(busy[k] / sec) : null
  return { result, threads: { main: per('CrRendererMain'), gpuMain: per('CrGpuMain'), compositorGpu: per('CompositorGpuThread'), viz: per('VizCompositorThread'), audio: per('Realtime AudioWorklet thread') ?? per('AudioOutputDevice') } }
}

const median = a => { a = a.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null }
const quantile = (a, f) => { a = a.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : null }
const r2 = v => v == null ? null : +v.toFixed(2)
/** One block's figures from its frames. fps counts frames over wall time on the measured steps. */
function summarize(b) {
  const ms = b.frames.map(f => f.ms)
  return { fps: r2(b.frames.length / (b.wallMs / 1000)), frameMs: r2(median(ms)), p95: r2(quantile(ms, 0.95)), gpuMs: r2(median(b.frames.map(f => f.gpu))), physMs: r2(median(b.frames.map(f => f.phys))),
    calls: median(b.frames.map(f => f.calls)), simLostMs: Math.round(b.wallMs - b.ticks * 20), end: b.end, upY: b.upY, dom: b.dom }
}

async function block(page, meta) {
  const { result, threads } = await traced(page, () => page.evaluate(rigBlock, scene))
  const row = { ...meta, ...summarize(result), threads, thermal: meta.target === 'desktop' ? null : thermal(), at: new Date().toISOString() }
  appendFileSync(out, JSON.stringify(row) + '\n')
  console.log([meta.arm, meta.toggle ? `${meta.toggle}:${meta.state}` : '', `L${meta.level}`, `fps ${row.fps}`, `frame ${row.frameMs}/${row.p95}`, `gpu ${row.gpuMs}`, `phys ${row.physMs}`,
    threads ? `main ${threads.main} audio ${threads.audio}` : '', row.thermal ? `therm ${row.thermal.status} gpu${row.thermal.gpuMaxMHz} cpu${row.thermal.cpuMaxMHz}` : '', `end ${row.end.join(',')} up ${row.upY}`].filter(Boolean).join('  '))
  return row
}

/**
 * Sound needs a gesture (audio/unlock.ts listens for keydown among others), and a page driven over
 * DevTools does not always get one: some loads ran with no AudioContext at all, which makes the
 * audio rows meaningless. A key the game does not bind, sent as a real input event, then the
 * audio's own unlock.
 */
async function unlockAudio(page) {
  const running = () => page.evaluate(() => window.mira?.audio?.context?.state === 'running')
  if (await running()) return
  await page.keyboard.press('Numpad5').catch(() => {})
  await page.evaluate(() => { void window.mira?.audio?.unlock?.() }).catch(() => {})
  await page.waitForFunction(() => window.mira?.audio?.context?.state === 'running', null, { timeout: 8000 }).catch(() => {})
  if (!(await running())) console.log('audio did not start on this load; its audio rows are not valid')
}

/** Load the scene on an arm, install the rig, and run `body` at each level. */
async function withLoad(arm, round, body) {
  if (arm.target !== 'desktop') await cool()
  const { page, close } = await open(arm)
  try {
    const errors = []; page.on('pageerror', e => errors.push(e.message))
    const t0 = Date.now()
    const ready = () => page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.miraNet?.isHost && window.mira.game.tick > 30, null, { timeout: 240000 })
    await page.goto(sceneURL(arm, round), { timeout: 120000 }); await ready()
    if (pre[arm.name]) { await page.evaluate(code => { new Function('S', code)(window.mira) }, pre[arm.name]); await page.reload({ timeout: 120000 }); await ready() }
    await unlockAudio(page)
    const info = { ...(await page.evaluate(rigInstall, scene)), bootMs: Date.now() - t0 }
    if (scene.bots) info.bots = await page.evaluate(rigCrowd, scene)
    for (const level of levels) {
      const lv = await page.evaluate(rigLevel, level)
      await body(page, { ...info, ...lv, level })
    }
    if (errors.length) console.log('page errors:', errors.slice(0, 3).join(' | '))
  } finally {
    if (undo[arm.name]) await page.evaluate(code => { new Function('S', code)(window.mira) }, undo[arm.name]).catch(e => console.log('undo failed:', String(e).split('\n')[0]))
    await close()
  }
}

const rows = []
const android = arms.some(a => a.target !== 'desktop')
const t0 = android ? thermal() : null
console.log(`scene ${sceneName}: ${scene.note}`)
if (toggles.length) {
  for (let round = 0; round < rounds; round++) {
    await withLoad(arms[0], round, async (page, info) => {
      for (const toggle of toggles) {
        const f = FEATURES[toggle]
        await page.evaluate(ids => { window.__base = Object.fromEntries((ids ?? []).map(id => [id, window.mira.params.get(id)?.value])) }, f.ids)
        for (const state of ['base', 'off', 'base', 'off', 'base']) {
          await page.evaluate(code => { const S = window.mira; new Function('S', code)(S) }, state === 'off' ? f.off : f.on)
          for (let i = 0; i < blocks; i++) rows.push(await block(page, { scene: sceneName, arm: arms[0].name, target: arms[0].target, round, level: info.level, toggle, state, pixelRatio: info.pixelRatio, canvas: info.canvas, audioState: info.audioState }))
        }
      }
    })
  }
} else {
  for (let round = 0; round < rounds; round++) {
    // ABBA: the order flips every round, so linear drift cancels between two arms.
    for (const arm of round % 2 ? [...arms].reverse() : arms) {
      await withLoad(arm, round, async (page, info) => {
        for (let i = 0; i < blocks; i++) rows.push(await block(page, { scene: sceneName, arm: arm.name, target: arm.target, round, level: info.level, pixelRatio: info.pixelRatio, canvas: info.canvas, stallMs: info.stallMs, bootMs: info.bootMs, audioHz: info.audioHz, audioState: info.audioState }))
      })
    }
  }
}

// Summary: per level, per arm (or toggle state): median and min..max of the block figures.
const keyOf = r => toggles.length ? `${r.toggle}:${r.state}` : r.arm
const groups = new Map()
for (const r of rows) { const k = `L${r.level} ${keyOf(r)}`; if (!groups.has(k)) groups.set(k, []); groups.get(k).push(r) }
console.log(`\nsummary (${sceneName}; median [min..max] of ${blocks} blocks x ${rounds} rounds)${android ? `; thermal ${JSON.stringify(t0)} -> ${JSON.stringify(thermal())}` : ''}`)
for (const [k, g] of groups) {
  const col = key => { const v = g.map(r => r[key]).filter(Number.isFinite); return v.length ? `${r2(median(v))} [${r2(Math.min(...v))}..${r2(Math.max(...v))}]` : '-' }
  console.log(k.padEnd(26), 'fps', col('fps').padEnd(22), 'frame', col('frameMs').padEnd(22), 'p95', col('p95').padEnd(22), 'gpu', col('gpuMs').padEnd(22), 'phys', col('physMs'))
}
await desktop?.close()
process.exit(0)
