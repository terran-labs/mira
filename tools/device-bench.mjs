#!/usr/bin/env node
/**
 * Controlled frame-rate benchmark: the same world, the same pose and the same inputs on every
 * run, so runs on one device can be compared, on a desktop or an Android phone.
 *
 *   node tools/device-bench.mjs --scene alpine-drive --levels 3,2 --dir ../Syn3h-stable/current
 *   node tools/device-bench.mjs --target android-webview --scene alpine-drive --levels 3,2 --dir ../Syn3h-stable/current
 *   node tools/device-bench.mjs --scene alpine-drive --levels 3,2 --arm beta=dir:../Syn3h-stable/beta --arm branch=dir:.
 *   node tools/device-bench.mjs --scene alpine-drive --levels 3,2 --arm beta=http://localhost:5193/ --arm branch=http://localhost:5194/
 *   node tools/device-bench.mjs --target android-chrome --scene alpine-drive --levels 3 --toggle post,audio,noUI --rounds 2
 *   node tools/device-bench.mjs --scene alpine-drive --arm chrome@android-chrome=dir:. --arm webview@android-webview=dir:.
 *   node tools/device-bench.mjs --arm a=URL --arm b=URL --expect-build a=v26.12.2008 --expect-build b=20261220-120000-1f43c39
 *   node tools/device-bench.mjs --arm a=URL --arm b=URL --pre b="S.params.set('audio.sampleRate', 32000)" --undo b="S.params.set('audio.sampleRate', 0)"
 *   node tools/device-bench.mjs --target android-chrome --cool 1 --arm ...   (wait for thermal status <= 1 before each load)
 *   node tools/device-bench.mjs --target android-chrome --cool-start --arm ...   (every load starts on a cool phone, or the run stops)
 *   node tools/device-bench.mjs --target android-chrome --room-port 8797 ...   (the local room server's port, reversed too)
 *   node tools/device-bench.mjs --list
 *
 * What is held fixed, and how:
 *  - The build: `--dir PATH` or `--arm name=dir:PATH` serves a built/frozen checkout and its
 *    matching room protocol through tools/serve-stable.mjs, reads its expected dist/build.json
 *    and hashed entry scripts up front, and verifies the loaded page's origin and exact build
 *    identity (origin, /build.json, compiled diagnostics commit/freeze ID, and entry scripts)
 *    before recording a single frame. URL arms verify origin, any `--expect-build` pin, and
 *    round-to-round build identity stability so silent build drift fails immediately.
 *  - The world: each scene names a planet and seed (?planet=&seed=), and every load gets a room of
 *    its own (?room=bench-...), so this tab is the host and nobody else joins.
 *  - The cast: bots.count is the scene's (0 unless it is a crowd scene); crowd bots are parked
 *    as kinematic bodies in front of the player with their brains removed. Daydream is off.
 *  - The clock and sky: sun.dayLength 0 and the scene's time of day.
 *  - The level: the governor is off (quality.setAuto(false)) and each level is set directly.
 *  - The pose: before every block the player is teleported to the planet's first spawn pad at
 *    the scene's heading and left to settle for a second of simulation. A scene with a `view`
 *    then holds the camera still at that eye and target.
 *  - The ground: a world with a ground pack is measured only once the pack is in place, and each
 *    row names the ground it was drawn with.
 *  - The motion: a driver system runs first in every physics step and writes the player's input
 *    from a fixed plan keyed on the step number (throttle and a slow weave for drive scenes,
 *    nothing for parked ones). Vehicles copy the input each step (Vehicle.fixedUpdate), so the
 *    path is the same at 20 fps and at 120 fps; only the number of frames drawn along it
 *    changes. Each block reports where the car ended up, so divergence is visible.
 *  - The game's own per-frame bookkeeping: the recorder wraps quality.frame and calls through,
 *    so post-effect budgets, late preset writes and the performance history keep running.
 *
 * Kinds of comparison:
 *  - Arms (--arm name=url or name=dir:path, repeatable): one page load per arm per round, ordered
 *    ABBA ABBA so slow drift (heat, a battery) falls on both arms alike. Same URL or dir twice is
 *    an A/A run: its spread is the noise floor any real difference must clear. An arm may name its
 *    own target (name@android-webview=dir:.) to compare delivery paths.
 *    A setting that only applies at load (a sample rate, a renderer option) is an arm with --pre
 *    name=js: run after the first load, then the page reloads and is measured (the setting must be one
 *    the browser keeps; most are not). A setting that works live is an arm with --set name=js: run once
 *    after the load, with no second load to warm the phone. --undo name=js runs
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
 * --cool-start is the strict form (24 December 2026): each load waits for status 0, a battery at
 * 35 C or cooler and the fastest core allowed its full speed, and a phone that has not got there
 * in 25 minutes stops the run. It never measures warm.
 *
 * Android: the phone must be on adb (--serial when more than one transport is attached). The
 * app URL's port is reversed onto the phone, so http://localhost:<port>/ is a secure context
 * there. android-chrome drives Chrome through its DevTools socket. android-webview drives a
 * debuggable Mira WebView shell (preferring cc.mira.beta.dev, then debug cc.mira.beta, then
 * cc.mira.app.dev; signed release player apps disable WebView debugging and stay pointed at their
 * fixed sites). After launch, CDP navigates the debug WebView to the requested build URL and
 * verifies the loaded origin and exact build identity before measuring. Chrome on Android holds
 * the page to 60 Hz, a WebView does not.
 */
import { chromium } from 'playwright-core'
import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { appendFileSync } from 'node:fs'
import { readFile } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { pathToFileURL } from 'node:url'
import { serveStable } from './serve-stable.mjs'

/**
 * The scenes. A new biome or cast is one entry. heading is radians from the spawn pad; drive
 * scenes weave with the given steering amplitude at full throttle. `at` is [x, z] in metres for a
 * scene that starts somewhere other than the pad.
 */
export const SCENES = {
  'alpine-drive': { planet: 'alpine', seed: 4, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4 from the first pad: throttle and a slow weave, no bots.' },
  'alpine-parked': { planet: 'alpine', seed: 4, motion: 'parked', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, parked on the first pad, no bots: the cost of drawing a still view.' },
  'alpine-crowd': { planet: 'alpine', seed: 4, motion: 'parked', bots: 4, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, parked, four parked bots in view.' },
  // Live bots keep their brains, so their paths vary between loads: use it for within-load
  // toggles (bots, audio) and read across-load figures as approximate.
  'alpine-bots': { planet: 'alpine', seed: 4, motion: 'drive', bots: 4, live: true, heading: 0, timeOfDay: 16.5, note: 'Alpine seed 4, the drive scene with four live bots driving themselves (not deterministic).' },
  // A scene may name a shared world (`world`, in place of planet and seed) and a place to park
  // (`place`: x and z in metres, and y where the ground is not what to stand on, as in a cave) in place of the first pad. #1044: the redwood crowns' cards
  // cover about twice the screen they did, so this one fills a phone's screen with the grove.
  'alpine-grove': { planet: 'alpine', seed: 894493, world: 'alpine.894493~terrain.alpineRevision=2', place: [457.5, -309.75], motion: 'parked', bots: 0, heading: 0, timeOfDay: 10.5, note: 'Alpine 894493, parked beside the hollow stump inside a redwood grove, looking up the trunks: the cost of crowns and ferns filling the screen.' },
  // The yardstick for the grove: the same world's densest fir and hemlock wood, found from the planted
  // trees (29 within 80 m ahead) and seen on a phone. Where the woods stand changes with the planting.
  'alpine-firwood': { planet: 'alpine', seed: 894493, world: 'alpine.894493~terrain.alpineRevision=2', place: [-760, -472], motion: 'parked', bots: 0, heading: 4.3197, timeOfDay: 10.5, note: 'Alpine 894493, parked in its densest fir and hemlock wood, trees across the frame: what a forest already costs. For builds from v26.12.2601 on; before that the wood stood at -540, -100, heading PI.' },
  // Cave glow worms (#1003), from the spots a chase camera sees the most of them: a dry chamber with 3,671
  // lights, and a flooded sea cave with 1,174 and their reflections. Toggle glowWorms and glowSilk.
  'glow-worm-chamber': { planet: 'alpine', seed: 4, place: [738.6, 652.7, 60.7], motion: 'parked', bots: 0, heading: 1.963, timeOfDay: 23.7, note: 'Alpine seed 4, parked under the largest glow worm colony, no water.' },
  'glow-worm-sea-cave': { planet: 'archipelago', seed: 8526, vehicle: 'hovercraft', place: [455.7, 750.6, 1], motion: 'parked', bots: 0, heading: 5.105, timeOfDay: 23.7, note: 'Archipelago seed 8526, afloat in a sea cave under glow worms and over their reflections.' },
  // A `view` holds the camera at [eye, target, field of view] while the car waits on the first pad. #926:
  // the ground shader on its own, on a cliff across the frame and on sand at a low angle.
  'tropic-wall': { planet: 'archipelago', seed: 7, world: 'archipelago.7', view: [[-82.53, 78.7, -354.14], [-90, 99.86, -378], 58], motion: 'parked', bots: 0, heading: 0, timeOfDay: 14.5, note: 'Archipelago 7, the camera under a tall cliff that runs across the frame.' },
  'tropic-beach': { planet: 'archipelago', seed: 7, world: 'archipelago.7', view: [[409.2, 2.2, -249.87], [416.74, 0.05, -255.11], 62], motion: 'parked', bots: 0, heading: 0, timeOfDay: 10.5, note: 'Archipelago 7, the camera at eye height on a beach beside the water.' },
  'archipelago-drive': { planet: 'archipelago', seed: 1, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Archipelago seed 1: the drive scene over a water-heavy planet.' },
  'volcanic-drive': { planet: 'volcanic', seed: 1, motion: 'drive', bots: 0, heading: 0, timeOfDay: 16.5, note: 'Volcanic seed 1: lava, glow and particles.' },
  // On the ice beside a basin, looking over its slabs (#1019): for --toggle floes.
  'glacial-floes': { planet: 'ice', seed: 373048, motion: 'parked', bots: 0, place: [715.6, -51.2], heading: -2.618, timeOfDay: 12, note: 'Glacial seed 373048, parked on the ice 10 m from open water, facing 14 floes, the widest 74 m across and 211 m off.' },
}

export const TARGETS = new Set(['desktop', 'android-chrome', 'android-webview'])
export const CHANNELS = new Set(['production', 'beta'])
/**
 * Default debug Android WebView package search order when --webview-package is omitted.
 * Production cc.mira.app is intentionally excluded from automatic selection so the benchmark
 * never launches the player's signed production app by accident.
 */
export const DEFAULT_DEBUG_WEBVIEW_PACKAGES = ['cc.mira.beta.dev', 'cc.mira.beta', 'cc.mira.app.dev']
const MAIN_ACTIVITY = 'cc.mira.app.MainActivity'

/** Physics runs at 50 Hz (core/physics.ts FIXED_HZ). Settle 1 s, then measure 6 s of simulation. */
const SETTLE_STEPS = 50, MEASURE_STEPS = 300, WEAVE = 0.35, WEAVE_PERIOD_STEPS = 200

// Toggles: [turn off, turn back on]. `S` is window.mira; __base holds each param's value at the
// start of the block pair, so "on" restores whatever the level set.
// `check` (optional) is read after each state's blocks and ends the run when it returns a reason. `alone` refuses other toggles.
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
  // No ice floes at all, drawn or solid: the world plans them again on the change, inside the block's settling second.
  floes: multi([['sea.floes.perBasin', 0], ['sea.floes.perLead', 0]]),
  waterDetail: param('water.detail', false), waterRipples: param('water.ripples', false), caustics: param('water.caustics', 0), seabedLife: param('water.seabedLife', 0),
  terrainDetailNormal: param('terrain.detailNormal', 0), groundCover: param('cover.density', 0), vehicleShading: param('gfx.vehicleShading', 0), tyreMarks: param('gfx.tyreMarks.strength', 0),
  glowWorms: param('caves.glowWorms', false), glowSilk: param('gfx.glowWormSilk', 0),
  // Promotions: a higher level's setting turned on at this level. Here "off" is the promoted state.
  '+temporal': param('post.temporal', true), '+shadows2': param('gfx.shadowQuality', 2), '+shading3': param('gfx.vehicleShading', 3),
  '+ao': promote('post.ao'), '+contact': promote('post.contact'), '+groundPools': promote('light.groundPools'), '+bloom': promote('post.bloom'),
  '+heat': promote('post.heat'), '+clouds': promote('post.clouds'), '+flare': promote('post.flare'), '+motionBlur': promote('post.motionBlur'),
  '+glowSilk0.4': param('gfx.glowWormSilk', 0.4), '+cover0.8': param('cover.density', 0.8), '+seabed0.75': param('water.seabedLife', 0.75),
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
  // The cloud and mist fade of a level change (post.cloudHandover, #824), held half way: "off" is the held state, with the
  // painted sky and the marched clouds both drawn, as every frame of a real fade has them. No setting can stop a fade, so
  // this writes a length far past the setting's own limit and puts both fades at their middle.
  // Give the level that marches clouds first, then the one below it: --levels 3,2 on a desktop, 4,3 on a phone. The lower
  // level then draws on the upper one's graph, as an automatic drop does. Another toggle in the same run would be
  // measured on that kept graph too, so this one runs by itself.
  cloudFade: {
    alone: true, ids: ['post.cloudHandover'],
    off: `const c = S.game.postChain; S.params.get('post.cloudHandover').value = 1e9
      c.cloudHandover.progress = 0.5; c.mistHandover.progress = 0.5`,
    on: `const c = S.game.postChain; c.isAutoDropEligible = () => true
      S.params.get('post.cloudHandover').value = window.__base['post.cloudHandover']; c.skipHandovers()`,
    // Read after every block. A held frame that drew only one of the two skies would report a fade that costs nothing.
    check: `const c = S.game.postChain, cloud = c.cloudHandover, mist = c.mistHandover, half = f => Math.abs(f.share - 0.5) < 0.001
      const marches = !!c.built?.clouds, volume = !!c.built?.froxelFog
      if (state === 'off') return !marches ? 'no marched clouds were drawn: is the level that has them listed first?'
        : !half(cloud) ? 'the clouds stand at ' + cloud.share + ', not half way' : volume && !half(mist) ? 'the mist stands at ' + mist.share + ', not half way' : ''
      return cloud.fading || mist.fading ? 'a fade is still running' : S.params.get('post.clouds').value > 0 && !marches ? 'this level asks for marched clouds and none were drawn' : ''`,
  },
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
// Pure helpers (exported for unit tests).

const BOOLEAN_FLAGS = new Set(['list', 'help', 'trace', 'headless', 'no-gpu-timer', 'cool-start'])
const VALUE_FLAGS = new Set([
  'scene', 'levels', 'rounds', 'blocks', 'steps', 'out', 'target', 'serial',
  'width', 'height', 'cool', 'room-port', 'webview-package', 'webview-extras',
  'url', 'dir', 'channel', 'arm', 'pre', 'set', 'undo', 'toggle', 'expect-build',
])
const REPEATABLE_FLAGS = new Set(['arm', 'pre', 'set', 'undo', 'expect-build'])

function parsePositiveInt(raw, name, { min = 1, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (typeof raw !== 'string' || !/^-?\d+$/.test(raw.trim())) throw new Error(`--${name} requires an integer from ${min} to ${max}`)
  const n = Number(raw.trim())
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error(`--${name} requires an integer from ${min} to ${max}`)
  return n
}

function parseHttpUrl(raw, label) {
  let u
  try { u = new URL(raw) } catch { throw new Error(`Invalid URL for ${label}: ${raw}`) }
  if (!['http:', 'https:'].includes(u.protocol)) throw new Error(`Unsupported protocol for ${label}: ${u.protocol}`)
  return u.href
}

/** Parse and validate CLI arguments without touching the filesystem or network. */
export function parseArgs(argv) {
  const flags = new Set()
  const single = new Map()
  const multi = new Map()
  for (let i = 0; i < argv.length; i++) {
    const token = argv[i]
    if (token === '-h') { flags.add('help'); continue }
    if (!token.startsWith('--')) throw new Error(`Unexpected positional argument: ${token}`)
    const eq = token.indexOf('=')
    const name = eq >= 0 ? token.slice(2, eq) : token.slice(2)
    if (BOOLEAN_FLAGS.has(name)) {
      if (eq >= 0) throw new Error(`Flag --${name} does not take a value`)
      flags.add(name)
      continue
    }
    if (!VALUE_FLAGS.has(name)) throw new Error(`Unknown option: --${name}`)
    let value
    if (eq >= 0) {
      value = token.slice(eq + 1)
    } else {
      if (i + 1 >= argv.length) throw new Error(`Missing value for --${name}`)
      value = argv[++i]
    }
    if (REPEATABLE_FLAGS.has(name)) {
      if (!multi.has(name)) multi.set(name, [])
      multi.get(name).push(value)
    } else {
      single.set(name, value)
    }
  }

  const list = flags.has('list')
  const help = flags.has('help')
  if (list || help) return { list, help }

  const sceneName = single.get('scene') ?? 'alpine-drive'
  const base = SCENES[sceneName]
  if (!base) throw new Error(`Unknown scene ${sceneName}; --list shows them`)

  const steps = parsePositiveInt(single.get('steps') ?? String(MEASURE_STEPS), 'steps', { min: 1 })
  const scene = { ...base, gpuTimer: !flags.has('no-gpu-timer'), steps: { settle: SETTLE_STEPS, steps, weave: WEAVE, period: WEAVE_PERIOD_STEPS } }
  const levels = (single.get('levels') ?? '3').split(',').map(v => parsePositiveInt(v, 'levels', { min: 0, max: 5 }))
  const rounds = parsePositiveInt(single.get('rounds') ?? '2', 'rounds', { min: 1 })
  const blocks = parsePositiveInt(single.get('blocks') ?? '2', 'blocks', { min: 1 })
  const width = parsePositiveInt(single.get('width') ?? '1280', 'width', { min: 1 })
  const height = parsePositiveInt(single.get('height') ?? '720', 'height', { min: 1 })
  const coolTo = single.has('cool') ? parsePositiveInt(single.get('cool'), 'cool', { min: 0, max: 6 }) : null
  const roomPort = single.has('room-port') ? String(parsePositiveInt(single.get('room-port'), 'room-port', { min: 1, max: 65535 })) : null
  const defaultTarget = single.get('target') ?? 'desktop'
  if (!TARGETS.has(defaultTarget)) throw new Error(`Unknown target ${defaultTarget}; expected desktop, android-chrome, or android-webview`)
  const channel = single.get('channel') ?? 'production'
  if (!CHANNELS.has(channel)) throw new Error(`Unknown channel ${channel}; expected production or beta`)

  const rawDir = single.get('dir') ?? null
  const rawArms = multi.get('arm') ?? []
  if (rawDir && rawArms.length) throw new Error('Use either --dir or --arm (for multiple controlled builds, pass --arm name=dir:/path)')

  const parseArmSpec = spec => {
    const eq = spec.indexOf('=')
    if (eq <= 0 || eq === spec.length - 1) throw new Error(`Invalid --arm "${spec}"; expected name[@target]=URL or name[@target]=dir:PATH`)
    const head = spec.slice(0, eq)
    const rhs = spec.slice(eq + 1)
    const at = head.indexOf('@')
    const name = at >= 0 ? head.slice(0, at) : head
    const target = at >= 0 ? head.slice(at + 1) : defaultTarget
    if (!name.trim()) throw new Error(`Empty arm name in --arm "${spec}"`)
    if (!TARGETS.has(target)) throw new Error(`Unknown target ${target} in --arm "${spec}"`)
    if (rhs.startsWith('dir:')) {
      const dirPath = rhs.slice(4).trim()
      if (!dirPath) throw new Error(`Empty directory path in --arm "${spec}"`)
      return { name, target, dir: resolve(dirPath), url: null }
    }
    return { name, target, dir: null, url: parseHttpUrl(rhs, `--arm ${name}`) }
  }

  let arms
  if (rawArms.length) {
    arms = rawArms.map(parseArmSpec)
  } else if (rawDir != null) {
    if (!rawDir.trim()) throw new Error('Empty directory path for --dir')
    arms = [{ name: 'build', target: defaultTarget, dir: resolve(rawDir), url: null }]
  } else {
    const url = parseHttpUrl(single.get('url') ?? 'http://localhost:5186/', '--url')
    arms = [{ name: 'run', target: defaultTarget, dir: null, url }]
  }

  const armNames = new Set(arms.map(a => a.name))
  const parseNamedScripts = flagName => {
    const map = {}
    for (const spec of multi.get(flagName) ?? []) {
      const eq = spec.indexOf('=')
      if (eq <= 0) throw new Error(`Invalid --${flagName} "${spec}"; expected armName=JS`)
      map[spec.slice(0, eq)] = spec.slice(eq + 1)
    }
    return map
  }
  const pre = parseNamedScripts('pre')
  const after = parseNamedScripts('set')
  const undo = parseNamedScripts('undo')

  const expectBuildGlobal = { value: null }
  const expectBuildByArm = {}
  for (const spec of multi.get('expect-build') ?? []) {
    const eq = spec.indexOf('=')
    if (eq >= 0) {
      const armName = spec.slice(0, eq).trim()
      const expected = spec.slice(eq + 1).trim()
      if (!armName || !expected) throw new Error(`Invalid --expect-build "${spec}"; expected BUILD_ID or armName=BUILD_ID`)
      if (!armNames.has(armName)) throw new Error(`--expect-build references unknown arm "${armName}"`)
      expectBuildByArm[armName] = expected
    } else {
      const expected = spec.trim()
      if (!expected) throw new Error('Empty value for --expect-build')
      expectBuildGlobal.value = expected
    }
  }

  const toggles = (single.get('toggle') ?? '').split(',').filter(Boolean)
  for (const t of toggles) if (!FEATURES[t]) throw new Error(`Unknown toggle ${t}; --list shows them`)
  if (toggles.length && arms.length > 1) throw new Error('--toggle runs within one arm; omit extra --arm entries')
  if (toggles.length > 1) for (const t of toggles) if (FEATURES[t].alone) throw new Error(`--toggle ${t} runs by itself; leave the others out`)

  return {
    list: false,
    help: false,
    sceneName,
    scene,
    levels,
    rounds,
    blocks,
    out: single.get('out') ?? '/tmp/mira-device-bench.jsonl',
    defaultTarget,
    serial: single.get('serial') ?? null,
    trace: flags.has('trace'),
    headless: flags.has('headless'),
    width,
    height,
    coolTo,
    coolStart: flags.has('cool-start'),
    roomPort,
    channel,
    webviewPackage: single.get('webview-package') ?? null,
    webviewExtras: (single.get('webview-extras') ?? '').split(/\s+/).filter(Boolean),
    arms: arms.map(a => ({ ...a, expectedBuild: expectBuildByArm[a.name] ?? expectBuildGlobal.value })),
    pre,
    set: after,
    undo,
    toggles,
  }
}

/** Parse `adb shell dumpsys package <pkg>` output into installation and debuggability status. */
export function parsePackageDump(output, packageName) {
  const text = String(output ?? '')
  if (!text.trim() || /Unable to find package/i.test(text)) {
    return { packageName, installed: false, debuggable: false, versionName: null, versionCode: null }
  }
  const hasPackage = text.includes(`Package [${packageName}]`) || /\bversionCode=\d+/.test(text)
  if (!hasPackage) {
    return { packageName, installed: false, debuggable: false, versionName: null, versionCode: null }
  }
  const debuggable = /(?:pkgFlags|flags)=\[[^\]]*\bDEBUGGABLE\b/.test(text)
  const versionName = /\bversionName=([^\s]+)/.exec(text)?.[1] ?? null
  const codeRaw = /\bversionCode=(\d+)/.exec(text)?.[1]
  const versionCode = codeRaw ? Number(codeRaw) : null
  return { packageName, installed: true, debuggable, versionName, versionCode }
}

const DEBUG_APK_HINT = 'Build and install a side-by-side debug APK without touching signed player apps: cd tools/android-webview && ./gradlew -PmiraVersion=26.12.2008 -PmiraVersionCode=26122008 -PmiraAppIdSuffix=.dev assembleBetaDebug && adb install -r app/build/outputs/apk/beta/debug/app-beta-debug.apk'

/**
 * Select the intended debuggable Android WebView package and reject signed release builds.
 * `inspectPackage(pkg)` must return the result of `parsePackageDump(...)`.
 */
export function resolveWebviewPackage({ requested = null, inspectPackage, candidates = DEFAULT_DEBUG_WEBVIEW_PACKAGES }) {
  if (requested) {
    const info = inspectPackage(requested)
    if (!info?.installed) {
      throw new Error(`Android WebView package ${requested} is not installed on this device. ${DEBUG_APK_HINT}`)
    }
    if (!info.debuggable) {
      throw new Error(`Android WebView package ${requested} is a non-debuggable release build (WebView.setWebContentsDebuggingEnabled is off in release APKs). ${DEBUG_APK_HINT}`)
    }
    return info
  }
  const nonDebuggable = []
  for (const pkg of candidates) {
    const info = inspectPackage(pkg)
    if (!info?.installed) continue
    if (info.debuggable) return info
    nonDebuggable.push(pkg)
  }
  if (nonDebuggable.length) {
    throw new Error(`Found only non-debuggable Android WebView package(s) (${nonDebuggable.join(', ')}); signed release player apps disable WebView debugging. ${DEBUG_APK_HINT}`)
  }
  throw new Error(`No debuggable Mira WebView package found (checked ${candidates.join(', ')}). ${DEBUG_APK_HINT}`)
}

/** Parse thermal status and GPU/CPU frequency caps from Android dumpsys/sysfs output. */
export function parseThermalOutput(output) {
  const text = String(output ?? '')
  const statusMatch = /Status:\s*(\d+)/.exec(text)
  const skinMatch = /mValue=([\d.]+)/.exec(text)
  const gpuMatch = /gpu=(\d+)/.exec(text)
  const cpuMatch = /cpu=(\d+)/.exec(text)
  const status = statusMatch ? Number(statusMatch[1]) : null
  const skin = skinMatch ? Number(skinMatch[1]) : null
  const gpuMaxMHz = gpuMatch && Number(gpuMatch[1]) > 0 ? Math.round(Number(gpuMatch[1]) / 1e6) : null
  const cpuMaxMHz = cpuMatch && Number(cpuMatch[1]) > 0 ? Math.round(Number(cpuMatch[1]) / 1e3) : null
  const batteryMatch = /temperature:\s*(\d+)/.exec(text)
  const batteryC = batteryMatch ? Number(batteryMatch[1]) / 10 : null
  // Each "core=allowed/top" line is one group of cores, in kHz. The fastest is the one with the highest top.
  const cores = [...text.matchAll(/core=(\d+)\/(\d+)/g)].map(m => [Number(m[1]), Number(m[2])]).filter(c => c[1] > 0)
  const fastest = cores.sort((a, b) => b[1] - a[1])[0]
  const fastCoreMHz = fastest ? [Math.round(fastest[0] / 1e3), Math.round(fastest[1] / 1e3)] : null
  if (status == null && skin == null && gpuMaxMHz == null && cpuMaxMHz == null && batteryC == null && !fastCoreMHz) return null
  return { status, skin, gpuMaxMHz, cpuMaxMHz, batteryC, fastCoreMHz }
}

/** The coolest battery a --cool-start load may begin at, in degrees Celsius. */
export const COOL_START_BATTERY_C = 35

/**
 * Why a phone is not at a cool start, or null when it is: thermal status 0, the battery at
 * COOL_START_BATTERY_C or cooler, and the fastest core allowed its full speed (within 3 percent,
 * since some phones round the limit). A reading that is missing counts as not cool, so a phone
 * that cannot be read is never measured as if it were.
 */
export function coolStartFault(t) {
  if (!t) return 'the phone gave no thermal reading'
  if (t.status !== 0) return `thermal status ${t.status}`
  if (t.batteryC == null || t.batteryC > COOL_START_BATTERY_C) return `battery at ${t.batteryC} C`
  if (!t.fastCoreMHz || t.fastCoreMHz[0] < t.fastCoreMHz[1] * 0.97) return `fastest core held to ${t.fastCoreMHz?.[0]} of ${t.fastCoreMHz?.[1]} MHz`
  return null
}

/** Extract same-origin entry script pathnames from dist/index.html. */
export function extractEntryScripts(html) {
  const scripts = []
  const re = /<script\b[^>]*\bsrc=["']([^"']+)["']/gi
  for (const match of html.matchAll(re)) {
    const src = match[1]
    if (!src || /^https?:\/\//i.test(src)) continue
    const path = src.startsWith('/') ? src : '/' + src.replace(/^\.\//, '')
    if (!scripts.includes(path)) scripts.push(path)
  }
  return scripts
}

/** Read a controlled local build directory's dist/index.html hash, entry scripts, and optional dist/build.json. */
export async function identifyLocalBuild(dir) {
  const root = resolve(dir)
  const dist = join(root, 'dist')
  const htmlBytes = await readFile(join(dist, 'index.html'))
  const indexSha256 = createHash('sha256').update(htmlBytes).digest('hex')
  const entryScripts = extractEntryScripts(htmlBytes.toString('utf8'))
  let release = null
  try {
    release = JSON.parse(await readFile(join(dist, 'build.json'), 'utf8'))
  } catch (err) {
    if (err?.code !== 'ENOENT') throw err
  }
  return { dir: root, indexSha256, entryScripts, release }
}

const cleanDiagField = raw => {
  const value = raw?.trim() ?? ''
  if (!value || value === 'Unavailable') return null
  return value
}

/** Parse Version, Freeze build ID, and Source commit lines from diagnosticReport() output. */
export function parseDiagnosticBuild(reportText) {
  if (typeof reportText !== 'string' || !reportText) {
    return { version: null, freezeId: null, commit: null }
  }
  const versionRaw = cleanDiagField(/^Version:\s*(.+)$/m.exec(reportText)?.[1])
  const version = versionRaw ? versionRaw.replace(/\s+\(beta\)$/, '').trim() : null
  const freezeId = cleanDiagField(/^Freeze build ID:\s*(.+)$/m.exec(reportText)?.[1])
  const commit = cleanDiagField(/^Source commit:\s*(.+)$/m.exec(reportText)?.[1])
  return { version, freezeId, commit }
}

const nonEmpty = v => typeof v === 'string' && v.trim() ? v.trim() : null
const bareVersion = v => v ? v.replace(/^v/i, '') : null

function commitMatches(expected, actual) {
  if (!expected || !actual) return false
  const e = expected.toLowerCase(), a = actual.toLowerCase()
  if (e === a) return true
  if (/^[0-9a-f]{7,64}$/.test(e) && /^[0-9a-f]{7,64}$/.test(a)) {
    return a.startsWith(e) || e.startsWith(a)
  }
  return false
}

function versionMatches(expected, actual) {
  if (!expected || !actual) return false
  return bareVersion(expected) === bareVersion(actual)
}

export function formatBuildLabel(identity) {
  if (!identity) return 'unknown'
  const parts = []
  if (identity.buildId) parts.push(`id=${identity.buildId}`)
  if (identity.version) parts.push(`version=${identity.version}`)
  if (identity.commit) parts.push(`commit=${identity.commit.slice(0, 12)}`)
  if (!parts.length && identity.entryScripts?.length) parts.push(`scripts=${identity.entryScripts.join(',')}`)
  return parts.length ? parts.join(' ') : 'unidentified'
}

/**
 * Verify that the loaded page actually reached the requested origin and exact build identity
 * before any benchmark frames are recorded. Throws on origin mismatch, build mismatch, stale
 * bundle vs /build.json mismatch, or round-to-round build drift.
 */
export function verifyLoadedBuild({ expectedOrigin, expectedBuild = null, expectedLocalBuild = null, previousBuild = null, actual }) {
  if (!actual || typeof actual !== 'object') {
    throw new Error(`Could not read loaded build metadata from page at ${expectedOrigin}`)
  }
  const actualOrigin = nonEmpty(actual.origin)
  const actualHref = nonEmpty(actual.href) ?? ''
  if (!actualOrigin || actualOrigin !== expectedOrigin) {
    throw new Error(`Loaded origin mismatch: expected ${expectedOrigin}, got ${actualOrigin ?? '(empty)'}${actualHref ? ` (${actualHref})` : ''}`)
  }

  const diagnostic = parseDiagnosticBuild(actual.diagnosticText)
  const buildJson = actual.buildJson && typeof actual.buildJson === 'object' && !Array.isArray(actual.buildJson) ? actual.buildJson : null
  const jsonId = nonEmpty(buildJson?.id)
  const jsonCommit = nonEmpty(buildJson?.commit)
  const jsonVersion = nonEmpty(buildJson?.version)

  if (jsonId && diagnostic.freezeId && jsonId !== diagnostic.freezeId) {
    throw new Error(`Loaded JS bundle freeze ID (${diagnostic.freezeId}) differs from /build.json (${jsonId}) at ${actualOrigin}`)
  }
  if (jsonCommit && diagnostic.commit && !commitMatches(jsonCommit, diagnostic.commit)) {
    throw new Error(`Loaded JS bundle commit (${diagnostic.commit}) differs from /build.json (${jsonCommit}) at ${actualOrigin}`)
  }

  const entryScripts = Array.isArray(actual.entryScripts) ? actual.entryScripts.filter(Boolean) : []
  const identity = {
    origin: actualOrigin,
    href: actualHref,
    buildId: jsonId ?? diagnostic.freezeId ?? null,
    version: jsonVersion ?? diagnostic.version ?? null,
    commit: jsonCommit ?? diagnostic.commit ?? null,
    entryScripts,
    nativeVersion: nonEmpty(actual.nativeVersion),
  }

  if (expectedLocalBuild) {
    const rel = expectedLocalBuild.release
    if (rel) {
      if (!buildJson) {
        throw new Error(`Controlled build has dist/build.json (${rel.id ?? rel.commit ?? 'present'}), but /build.json was not served at ${actualOrigin}`)
      }
      if (rel.id && identity.buildId !== rel.id) {
        throw new Error(`Build ID mismatch at ${actualOrigin}: expected ${rel.id}, got ${identity.buildId ?? 'none'}`)
      }
      if (rel.commit && !commitMatches(rel.commit, identity.commit)) {
        throw new Error(`Build commit mismatch at ${actualOrigin}: expected ${rel.commit}, got ${identity.commit ?? 'none'}`)
      }
      if (rel.version && !versionMatches(rel.version, identity.version)) {
        throw new Error(`Build version mismatch at ${actualOrigin}: expected ${rel.version}, got ${identity.version ?? 'none'}`)
      }
    }
    if (expectedLocalBuild.entryScripts?.length) {
      const missing = expectedLocalBuild.entryScripts.filter(s => !identity.entryScripts.includes(s))
      if (missing.length) {
        throw new Error(`Loaded entry scripts (${identity.entryScripts.join(', ') || 'none'}) do not match controlled build (${expectedLocalBuild.entryScripts.join(', ')}) at ${actualOrigin}`)
      }
    }
  }

  if (expectedBuild) {
    const matched =
      (identity.buildId && identity.buildId === expectedBuild) ||
      (identity.version && versionMatches(expectedBuild, identity.version)) ||
      (identity.commit && commitMatches(expectedBuild, identity.commit))
    if (!matched) {
      throw new Error(`Build identity mismatch at ${actualOrigin}: expected "${expectedBuild}", got ${formatBuildLabel(identity)}`)
    }
  }

  if (previousBuild) {
    const sameId = previousBuild.buildId === identity.buildId
    const sameVersion = previousBuild.version === identity.version
    const sameCommit = previousBuild.commit === identity.commit
    const sameScripts = (previousBuild.entryScripts ?? []).join(',') === identity.entryScripts.join(',')
    if (!sameId || !sameVersion || !sameCommit || !sameScripts) {
      throw new Error(`Build changed between rounds at ${actualOrigin}: round 0 had ${formatBuildLabel(previousBuild)}, now ${formatBuildLabel(identity)}`)
    }
  }

  return identity
}

/** The scene's address on this arm's build; the arm's own switches stay. */
export function sceneURL(arm, scene, round, now = Date.now()) {
  const u = new URL(arm.url)
  const set = (k, v) => { if (!u.searchParams.has(k)) u.searchParams.set(k, String(v)) }
  if (scene.world) set('world', scene.world)
  else { set('planet', scene.planet); set('seed', scene.seed) }
  set('autoplay', '1'); set('vehicle', scene.vehicle ?? 'buggy'); set('daydream', '0')
  u.searchParams.set('room', `bench-${arm.name}-${round}-${now.toString(36)}`)
  return u.href
}

/** ABBA ordering: even rounds run arms forward, odd rounds reverse them so linear drift cancels. */
export function armOrderForRound(arms, round) {
  return round % 2 ? [...arms].reverse() : [...arms]
}

export const median = a => { a = a.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[a.length >> 1] : null }
export const quantile = (a, f) => { a = a.filter(Number.isFinite).sort((x, y) => x - y); return a.length ? a[Math.min(a.length - 1, Math.floor(a.length * f))] : null }
const r2 = v => v == null ? null : +v.toFixed(2)

/** One block's figures from its frames. fps counts frames over wall time on the measured steps. */
export function summarize(b) {
  const ms = b.frames.map(f => f.ms)
  return {
    fps: r2(b.frames.length / (b.wallMs / 1000)),
    frameMs: r2(median(ms)),
    p95: r2(quantile(ms, 0.95)),
    gpuMs: r2(median(b.frames.map(f => f.gpu))),
    physMs: r2(median(b.frames.map(f => f.phys))),
    calls: median(b.frames.map(f => f.calls)),
    simLostMs: Math.round(b.wallMs - b.ticks * 20),
    end: b.end,
    upY: b.upY,
    dom: b.dom,
  }
}

export function groupSummary(rows, toggles = []) {
  const keyOf = r => toggles.length ? `${r.toggle}:${r.state}` : r.arm
  const groups = new Map()
  for (const r of rows) {
    const k = `L${r.level} ${keyOf(r)}`
    if (!groups.has(k)) groups.set(k, [])
    groups.get(k).push(r)
  }
  return groups
}

export function formatSummary(groups, { sceneName, blocks, rounds, android = false, thermalStart = null, thermalEnd = null }) {
  const lines = [
    `summary (${sceneName}; median [min..max] of ${blocks} blocks x ${rounds} rounds)${android ? `; thermal ${JSON.stringify(thermalStart)} -> ${JSON.stringify(thermalEnd)}` : ''}`,
  ]
  for (const [k, g] of groups) {
    const col = key => {
      const v = g.map(r => r[key]).filter(Number.isFinite)
      return v.length ? `${r2(median(v))} [${r2(Math.min(...v))}..${r2(Math.max(...v))}]` : '-'
    }
    lines.push([k.padEnd(26), 'fps', col('fps').padEnd(22), 'frame', col('frameMs').padEnd(22), 'p95', col('p95').padEnd(22), 'gpu', col('gpuMs').padEnd(22), 'phys', col('physMs')].join(' '))
  }
  return lines.join('\n')
}

// ---------------------------------------------------------------------------------------------
// In the page. These run through page.evaluate and must not close over anything here.

/** Read loaded origin, /build.json, compiled diagnostic build fields, entry scripts, and native shell version. */
async function rigBuildInfo() {
  let buildJson = null
  let buildJsonStatus = null
  try {
    const res = await fetch('/build.json', { cache: 'no-store' })
    buildJsonStatus = res.status
    if (res.ok) {
      const parsed = await res.json()
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) buildJson = parsed
    }
  } catch { buildJson = null }
  let diagnosticText = null
  try {
    diagnosticText = window.mira?.shell?.performanceSource?.diagnosticReport?.() ?? null
  } catch { diagnosticText = null }
  const entryScripts = [...document.querySelectorAll('script[src]')]
    .map(s => {
      try { return new URL(s.getAttribute('src'), location.href).pathname } catch { return s.getAttribute('src') }
    })
    .filter(Boolean)
  let nativeVersion = null
  try {
    if (typeof window.MiraNative?.version === 'function') nativeVersion = String(window.MiraNative.version())
  } catch { nativeVersion = null }
  return { href: location.href, origin: location.origin, buildJson, buildJsonStatus, diagnosticText, entryScripts, nativeVersion }
}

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
  const timer = scene.gpuTimer && g.profiler.createGpuTimer(r)
  let timing = false
  // Wrap, never replace: quality.frame also eases the post budget and writes late presets.
  const original = q.frame
  q.frame = function (m, judge) {
    if (rig.recording) rig.frames.push({ ms: m.frameMs, gpu: rig.gpu, calls: m.drawCalls, tris: m.triangles, phys: m.physicsMs })
    if (timer && !rig.pending) {
      if (!timing) { timer.begin(); timing = true }
      else {
        timing = false
        rig.pending = true
        timer.end().then(v => { rig.gpu = v?.delta ?? null }).catch(() => { rig.gpu = null }).finally(() => { rig.pending = false })
      }
    }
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
  return { backend: g.backend, gpuTimer: !!timer, audioHz: S.audio?.context?.sampleRate ?? null, audioState: S.audio?.context?.state ?? 'none', dpr: devicePixelRatio, viewport: [innerWidth, innerHeight], userAgent: navigator.userAgent }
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

/** Wait for the world's ground pack, so no arm is measured on the ground it wears while loading. Says which ground it is. */
async function rigGround() {
  const pack = () => window.__miraPbrRocksStats, t0 = performance.now()
  while (pack() && !pack().ready && !pack().failed) {
    if (performance.now() - t0 > 120000) throw new Error(`the ${pack().packId} ground pack had not arrived after 120 s`)
    await new Promise(r => setTimeout(r, 200))
  }
  const p = pack()
  if (p?.failed) throw new Error(`the ${p.packId} ground pack failed to load: ${p.error}`)
  return p ? `${p.packId} pack, ${p.width} px${p.anisotropy ? `, ${p.anisotropy}x anisotropic` : ''}` : 'generated'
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
  const pad = S.terrain.spawnPoint(0).position.clone()
  if (scene.place) pad.set(scene.place[0], 0, scene.place[1])
  S.player.teleport(pad.clone().setY(scene.place?.[2] ?? S.terrain.heightAt(pad.x, pad.z) + 1), scene.heading)
  if (scene.view) {
    const [eye, target, fov] = scene.view, V = g.camera.position.constructor
    S.camera.setCinematicPose(new V(...eye), new V(...target), fov)
    // The camera eases to a pose; start there, so every block draws the same still view.
    const shot = S.camera.cinematic
    g.camera.position.copy(shot.position); shot.look.copy(shot.target); g.camera.fov = fov
  }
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
// CLI runtime.

const USAGE = `Usage: node tools/device-bench.mjs [options]
  --list                       List scenes and feature toggles
  --scene NAME                 Scene name (default: alpine-drive)
  --levels CSV                 Graphics levels 0..5 (default: 3)
  --rounds N                   ABBA rounds (default: 2)
  --blocks N                   Measured blocks per load (default: 2)
  --steps N                    Physics steps per block at 50 Hz (default: 300)
  --dir PATH                   Serve a controlled built/frozen checkout via serve-stable.mjs
  --channel production|beta    Channel for --dir / dir: builds (default: production)
  --arm SPEC                   Repeatable: name[@target]=URL or name[@target]=dir:PATH
  --url URL                    Single URL when --arm and --dir are omitted (default: http://localhost:5186/)
  --expect-build SPEC          Repeatable: BUILD_ID or armName=BUILD_ID (matches build.json id/version/commit)
  --target TARGET              desktop | android-chrome | android-webview (default: desktop)
  --serial SERIAL              adb device serial
  --webview-package PKG        Explicit debuggable Android package (default: auto-selects ${DEFAULT_DEBUG_WEBVIEW_PACKAGES.join(', ')})
  --webview-extras ARGS        Intent extras passed to android-webview (forces fresh process)
  --room-port PORT             Local room server port to reverse onto Android
  --cool N                     Wait before each Android load until thermal status <= N
  --cool-start                 Each Android load starts at status 0, battery <= 35 C and the fastest core at full, or the run stops
  --toggle CSV                 Within-load paired feature toggles
  --pre arm=JS / --undo arm=JS Pre-reload / teardown scripts per arm
  --set arm=JS                 Run once after the arm's load, without a reload
  --trace                      Collect per-thread CDP toplevel trace busy ms/s
  --headless                   Run desktop Chrome headless
  --no-gpu-timer               Disable WebGPU timestamp queries
  --width PX / --height PX     Desktop viewport size (default: 1280x720)
  --out PATH                   JSONL output file (default: /tmp/mira-device-bench.jsonl)`

const sleep = ms => new Promise(r => setTimeout(r, ms))

async function main() {
  const config = parseArgs(process.argv.slice(2))
  if (config.help) {
    console.log(USAGE)
    return
  }
  if (config.list) {
    for (const [name, s] of Object.entries(SCENES)) console.log(name.padEnd(20), s.note)
    console.log('\ntoggles:', Object.keys(FEATURES).join(' '))
    return
  }

  const { sceneName, scene, levels, rounds, blocks, out, serial, trace, headless, width, height, coolTo, coolStart, roomPort, channel, webviewPackage, webviewExtras, pre, set: after, undo, toggles } = config
  const adb = (...a) => execFileSync('adb', [...(serial ? ['-s', serial] : []), ...a], { encoding: 'utf8', timeout: 30000 })
  const reversedPorts = new Set()
  const forwardedPorts = new Set()
  const localServers = []
  let desktop = null

  const cleanup = async () => {
    for (const port of [...forwardedPorts]) {
      forwardedPorts.delete(port)
      try { adb('forward', '--remove', `tcp:${port}`) } catch {}
    }
    for (const port of [...reversedPorts]) {
      reversedPorts.delete(port)
      try { adb('reverse', '--remove', `tcp:${port}`) } catch {}
    }
    while (localServers.length) {
      const srv = localServers.pop()
      await srv.close().catch(() => {})
    }
    if (desktop) {
      const d = desktop; desktop = null
      await d.close().catch(() => {})
    }
  }

  const onSignal = () => { void cleanup().finally(() => process.exit(130)) }
  process.once('SIGINT', onSignal)
  process.once('SIGTERM', onSignal)

  try {
    // Prepare controlled local build arms (one shared server per unique directory path).
    const servedDirs = new Map()
    const arms = []
    for (const arm of config.arms) {
      if (!arm.dir) {
        arms.push({ ...arm, localBuild: null })
        continue
      }
      let entry = servedDirs.get(arm.dir)
      if (!entry) {
        const localBuild = await identifyLocalBuild(arm.dir)
        const app = await serveStable({ dir: arm.dir, port: 0, channel })
        localServers.push(app)
        const port = app.server.address().port
        entry = { localBuild, url: `http://localhost:${port}/` }
        servedDirs.set(arm.dir, entry)
        console.log(`serving controlled build ${arm.dir} at ${entry.url} (index ${localBuild.indexSha256.slice(0, 12)}${localBuild.release?.id ? `, id ${localBuild.release.id}` : ''}${localBuild.release?.version ? `, ${localBuild.release.version}` : ''})`)
      }
      arms.push({ ...arm, url: entry.url, localBuild: entry.localBuild })
    }

    // Resolve and verify the debuggable Android WebView package once up front if any arm uses it.
    let resolvedWebview = null
    if (arms.some(a => a.target === 'android-webview')) {
      const inspectPackage = pkg => {
        try { return parsePackageDump(adb('shell', 'dumpsys', 'package', pkg), pkg) }
        catch { return { packageName: pkg, installed: false, debuggable: false, versionName: null, versionCode: null } }
      }
      resolvedWebview = resolveWebviewPackage({ requested: webviewPackage, inspectPackage })
      console.log(`android-webview package: ${resolvedWebview.packageName} (debuggable, v${resolvedWebview.versionName ?? '?'})`)
    }

    /**
     * Thermal status (0 cool to 3 and up, skin thresholds about 38, 40, 42, 45 C on the Fold8) and the
     * GPU clock cap. The cap is the number that matters: past status 1 the Fold8 holds the Adreno to
     * 461 MHz, and GPU time at High doubles while nothing in the page changed.
     */
    function thermal() {
      try {
        const t = adb('shell', 'dumpsys thermalservice | grep -m1 "Thermal Status"; dumpsys thermalservice | grep -m1 "mName=SKIN"; echo gpu=$(cat /sys/class/kgsl/kgsl-3d0/max_gpuclk 2>/dev/null); echo cpu=$(cat /sys/devices/system/cpu/cpu7/cpufreq/scaling_max_freq 2>/dev/null); dumpsys battery | grep -m1 temperature; for p in /sys/devices/system/cpu/cpufreq/policy*; do echo core=$(cat $p/scaling_max_freq 2>/dev/null)/$(cat $p/cpuinfo_max_freq 2>/dev/null); done')
        return parseThermalOutput(t)
      } catch { return null }
    }

    /** Wait, screen on and page blank, until the phone has cooled to the asked status. */
    async function cool() {
      if (coolStart) {
        // The strict rule: wait up to 25 minutes, then stop the run. A warm load is not a measurement.
        const t0 = Date.now()
        for (;;) {
          const t = thermal(), fault = coolStartFault(t)
          if (!fault) { console.log(`cool start ${JSON.stringify(t)} after ${Math.round((Date.now() - t0) / 1000)} s`); return }
          if (Date.now() - t0 > 25 * 60000) throw new Error(`the phone did not reach a cool start in 25 minutes: ${fault} (${JSON.stringify(t)})`)
          await sleep(10000)
        }
      }
      if (coolTo == null) return
      const t0 = Date.now()
      for (;;) {
        const t = thermal()
        if (!t || t.status == null || t.status <= coolTo) {
          if (Date.now() - t0 > 2000) console.log(`cooled to ${JSON.stringify(t)} in ${Math.round((Date.now() - t0) / 1000)} s`)
          return
        }
        if (Date.now() - t0 > 15 * 60000) { console.log(`still ${JSON.stringify(t)} after 15 min; going on`); return }
        await sleep(10000)
      }
    }

    /** The app's port onto the phone, so localhost there is this machine and a secure context. */
    function reverse(arm) {
      const u = new URL(arm.url)
      if (!/^(localhost|127\.0\.0\.1)$/.test(u.hostname)) return
      const ports = new Set([u.port || '80'])
      // Controlled --dir builds serve /ws on the same port; external dev URLs default room port to 8797.
      const extraRoomPort = roomPort ?? (arm.dir ? null : '8797')
      if (extraRoomPort) ports.add(extraRoomPort)
      for (const port of ports) {
        adb('reverse', `tcp:${port}`, `tcp:${port}`)
        reversedPorts.add(port)
      }
    }

    async function waitForWebviewSocket(pkg) {
      const deadline = Date.now() + 12000
      let pid = ''
      while (Date.now() < deadline) {
        pid = adb('shell', 'pidof', pkg).trim().split(/\s+/)[0]
        if (pid) {
          const sockets = adb('shell', 'cat', '/proc/net/unix')
          if (sockets.includes(`webview_devtools_remote_${pid}`)) return pid
        }
        await sleep(300)
      }
      if (!pid) throw new Error(`${pkg} is not running after launch; verify the debug APK is installed`)
      throw new Error(`WebView DevTools socket webview_devtools_remote_${pid} did not appear for ${pkg}. Confirm ${pkg} is a debug build with WebView debugging enabled.`)
    }

    /** A page for one load on the arm's target, and how to close it. */
    async function open(arm) {
      if (arm.target === 'desktop') {
        desktop ??= await chromium.launch({ channel: 'chrome', headless, args: ['--enable-unsafe-webgpu', '--ignore-gpu-blocklist'] })
        const context = await desktop.newContext({ viewport: { width, height } })
        return { page: await context.newPage(), close: () => context.close() }
      }
      reverse(arm)
      let port
      if (arm.target === 'android-chrome') {
        adb('forward', 'tcp:9333', 'localabstract:chrome_devtools_remote'); forwardedPorts.add('9333'); port = 9333
        adb('shell', 'am', 'start', '-n', 'com.android.chrome/com.google.android.apps.chrome.Main'); await sleep(2500)
      } else if (arm.target === 'android-webview') {
        const pkg = resolvedWebview.packageName
        // Intent extras (--webview-extras "--ez sustained true") only reach a fresh process, so the app
        // is stopped first when any are given; otherwise the running instance is reused.
        if (webviewExtras.length) { adb('shell', 'am', 'force-stop', pkg); await sleep(1000) }
        adb('shell', 'am', 'start', '-n', `${pkg}/${MAIN_ACTIVITY}`, '-f', '0x20000', ...webviewExtras)
        const pid = await waitForWebviewSocket(pkg)
        adb('forward', 'tcp:9334', `localabstract:webview_devtools_remote_${pid}`); forwardedPorts.add('9334'); port = 9334
      } else throw new Error(`unknown target ${arm.target}`)
      const browser = await chromium.connectOverCDP(`http://127.0.0.1:${port}`)
      const pages = browser.contexts().flatMap(c => c.pages())
      const page = arm.target === 'android-webview' ? pages[0] : (pages.find(p => /localhost|about:blank/.test(p.url())) ?? await browser.contexts()[0].newPage())
      if (!page) throw new Error(`No inspectable page found on ${arm.target} (CDP port ${port})`)
      if (arm.target === 'android-chrome') await page.bringToFront()
      return { page, close: async () => { await page.goto('about:blank').catch(() => {}); await browser.close().catch(() => {}) } }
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

    // Track each arm's verified build identity from round 0 so later rounds cannot silently drift.
    const verifiedByArm = new Map()

    /** Load the scene on an arm, verify origin and build identity, install the rig, and run `body` at each level. */
    async function withLoad(arm, round, body) {
      // A cool start waits with the bench's own tab in front and blank. Whatever tab was in front
      // before the first load may be a running game, which holds the phone warm for the whole wait.
      const early = coolStart && arm.target === 'android-chrome' ? await open(arm) : null
      if (early) await early.page.goto('about:blank').catch(() => {})
      if (arm.target !== 'desktop') {
        try { await cool() } catch (e) { await early?.close(); throw e }
      }
      const { page, close } = early ?? await open(arm)
      try {
        const errors = []; page.on('pageerror', e => errors.push(e.message))
        const t0 = Date.now()
        const targetUrl = sceneURL(arm, scene, round)
        const expectedOrigin = new URL(targetUrl).origin
        const ready = () => page.waitForFunction(() => window.mira?.shell?.playing && !window.mira.shell.transitioning && window.miraNet?.isHost && window.mira.game.tick > 30, null, { timeout: 240000 })
        try {
          await page.goto(targetUrl, { timeout: 120000 })
        } catch (err) {
          if (arm.target === 'android-webview' && /ERR_CLEARTEXT_NOT_PERMITTED/i.test(String(err))) {
            throw new Error(`Android WebView blocked cleartext HTTP to ${expectedOrigin} (ERR_CLEARTEXT_NOT_PERMITTED). Rebuild and reinstall the debug APK so tools/android-webview/app/src/debug/res/xml/network_security_config.xml is included.`)
          }
          throw err
        }
        await ready()
        if (pre[arm.name]) { await page.evaluate(code => { new Function('S', code)(window.mira) }, pre[arm.name]); await page.reload({ timeout: 120000 }); await ready() }

        const actualBuild = await page.evaluate(rigBuildInfo)
        const build = verifyLoadedBuild({
          expectedOrigin,
          expectedBuild: arm.expectedBuild,
          expectedLocalBuild: arm.localBuild,
          previousBuild: verifiedByArm.get(arm.name) ?? null,
          actual: actualBuild,
        })
        if (!verifiedByArm.has(arm.name)) {
          verifiedByArm.set(arm.name, build)
          console.log(`verified ${arm.name}@${arm.target}: origin=${build.origin} ${formatBuildLabel(build)}${build.nativeVersion ? ` native="${build.nativeVersion}"` : ''}`)
        }

        await unlockAudio(page)
        const info = {
          ...(await page.evaluate(rigInstall, scene)),
          bootMs: Date.now() - t0,
          loadedOrigin: build.origin,
          buildId: build.buildId,
          buildVersion: build.version,
          buildCommit: build.commit,
          nativeVersion: build.nativeVersion,
          webviewPackage: arm.target === 'android-webview' ? resolvedWebview?.packageName ?? null : null,
        }
        if (after[arm.name]) await page.evaluate(code => { new Function('S', code)(window.mira) }, after[arm.name])
        if (scene.bots) info.bots = await page.evaluate(rigCrowd, scene)
        for (const level of levels) {
          const lv = await page.evaluate(rigLevel, level)
          lv.ground = await page.evaluate(rigGround)
          console.log(`${arm.name} L${level} ground: ${lv.ground}`)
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
              for (let i = 0; i < blocks; i++) rows.push(await block(page, {
                scene: sceneName, arm: arms[0].name, target: arms[0].target, round, level: info.level, toggle, state,
                pixelRatio: info.pixelRatio, canvas: info.canvas, audioState: info.audioState,
                loadedOrigin: info.loadedOrigin, buildId: info.buildId, buildVersion: info.buildVersion, buildCommit: info.buildCommit,
                nativeVersion: info.nativeVersion, webviewPackage: info.webviewPackage,
              }))
              const wrong = f.check && await page.evaluate(({ code, state }) => new Function('S', 'state', code)(window.mira, state), { code: f.check, state })
              if (wrong) throw new Error(`${toggle} at level ${info.level}, ${state}: ${wrong}`)
            }
          }
        })
      }
    } else {
      for (let round = 0; round < rounds; round++) {
        for (const arm of armOrderForRound(arms, round)) {
          await withLoad(arm, round, async (page, info) => {
            for (let i = 0; i < blocks; i++) rows.push(await block(page, {
              scene: sceneName, arm: arm.name, target: arm.target, round, level: info.level,
              pixelRatio: info.pixelRatio, canvas: info.canvas, stallMs: info.stallMs, bootMs: info.bootMs,
              audioHz: info.audioHz, audioState: info.audioState,
              loadedOrigin: info.loadedOrigin, buildId: info.buildId, buildVersion: info.buildVersion, buildCommit: info.buildCommit,
              nativeVersion: info.nativeVersion, webviewPackage: info.webviewPackage,
            }))
          })
        }
      }
    }

    const groups = groupSummary(rows, toggles)
    console.log('\n' + formatSummary(groups, { sceneName, blocks, rounds, android, thermalStart: t0, thermalEnd: android ? thermal() : null }))
  } finally {
    process.off('SIGINT', onSignal)
    process.off('SIGTERM', onSignal)
    await cleanup()
  }
}

const isMain = process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href
if (isMain) {
  main().catch(err => {
    console.error(err instanceof Error ? err.message : String(err))
    process.exit(1)
  })
}
