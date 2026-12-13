/**
 * Scene files for tools/cinema.mjs (issue 535): reading and checking one, the page address it
 * opens, the shutter's sub-frame schedule and the ffmpeg arguments for the ProRes master. Pure
 * functions, no browser and no files, so they are tested on their own (tests/tools/cinema-scene).
 *
 * A scene file is JSON:
 *
 *   {
 *     "name": "ridge-run",                 // made into a file name (spaces become -)
 *     "world": "https://mira.cc/?planet=terra&seed=7",   // optional: a world link; its query is used,
 *              // or { "planet", "seed", "vehicle", "params", "query" } (tools/scenes/cinema)
 *     "planet": "terra", "seed": 7,        // optional: override the link's
 *     "vehicle": "buggy",                  // optional
 *     "timeOfDay": 17.25,                  // hours, 0 to 24 (sun.timeOfDay)
 *     "dayLength": 0,                      // seconds per day; 0 (default) holds the sun still
 *     "weather": 0.3,                      // storminess 0..1, or { "storminess", "aurora", "comet" }
 *     "quality": 5,                        // 0 Minimal .. 5 Ultra (default)
 *     "resolution": "3840x2160",           // or "2160x3840" (vertical); smaller for drafts
 *     "openGate": true,                    // optional: film 4:3 (3840x2880, or 2880x3840 for a
 *              // vertical scene) with the scene's own frame as the exact centre crop: its
 *              // horizontal field of view held, more picture above and below. Or an aspect
 *              // ("16x9") the shot was composed for, with `resolution` the master's size
 *              // (tools/cinema.mjs --open-gate; Game.beginCapture openGate)
 *     "fps": 60,                           // 60, 30 or 24
 *     "duration": 10,                      // seconds recorded
 *     "preroll": 1,                        // seconds stepped before the first recorded frame
 *     "lead": 3,                           // optional: the timeline (camera, cues, input, axes) starts
 *              // this many seconds before the first recorded frame, inside the preroll, so
 *              // vehicles are already moving on frame 0; times stay timeline times
 *     "epoch": "2026-12-09T00:00:00Z",     // the capture's Date.now at its first frame
 *     "random": "ridge-run",               // Math.random seed during the capture
 *     "motionBlur": { "subframes": 16, "shutter": 180 },   // or false for one draw a frame; 2 to MAX_SUBFRAMES
 *     "clocks": { "world": [[0, 1], [2, 0.05], [3.5, 0.05], [4.5, 1]], "camera": 1 },
 *              // camera path and rig keys are read on the CAMERA clock, not in recorded seconds:
 *              // key time = lead + the camera rate integrated over the film so far (cameraTimeAt);
 *              // with a ramped camera clock, key the move at those times (cameraKeyWarnings checks)
 *              // optional (issue 619): two clocks, each a rate per recorded second, a number or
 *              // keys [[t, rate], ...] eased between keys (clockRateAt). The world (physics,
 *              // vehicles, cues, effects) runs at `world`, 0 frozen to 8; the camera path runs on
 *              // its own clock at `camera` (default 1), so it can orbit a frozen or slowed moment
 *     "timeScale": 0.25,                   // slow motion: simulated seconds per recorded second,
 *              // or keys [{ "at": 0, "scale": 1 }, { "at": 2, "scale": 0.25 }, { "at": 4, "scale": 1 }]
 *              // with `at` in recorded seconds, eased linearly between keys (timeScaleAt)
 *     "start": { "x": 0, "z": 0, "heading": 0, "clearance": 1.2 },   // optional player placement
 *     "input": [{ "at": 0, "code": "KeyW", "down": true }],   // optional keys, in shot seconds
 *     "axes": [{ "at": 0, "z": 0.5 }, { "at": 3, "z": 1, "x": 0.4 }],   // optional analogue controls
 *              // for the player, in shot seconds: x roll or steer, y pitch or drive, z throttle,
 *              // w yaw, each -1 to 1, eased between keys (axesAt) and released when the shot ends
 *     "playerChoice": { "vehicleKind": "omega", "bodyColor": "#c0392b", "accentColor": "#222222",
 *                       "vehicleConfigs": { "omega": 1 } },   // optional: the player's saved vehicle
 *              // choice (localStorage mira.vehicle, src/ui/VehicleChoice.ts), written before the game
 *              // loads, exactly as a player's own saved choice would be; the game sanitises it
 *     "allowStart": "the shot is the launch",   // optional: the shot is about a vehicle starting, so the
 *              // start-state check (cinema-start.mjs) reports but does not fail it; true, a reason,
 *              // or { "bot0": "reason" } per vehicle
 *     "channel": "beta",                   // optional: production (default) or beta, whose defaults
 *              // the game runs with (tools/cinema.mjs --channel overrides it)
 *     "film": true,                        // optional: the film look (FILM_PARAMS), Ultra with its
 *              // ranges and steps raised to their registry maxima; the scene's params win
 *     "params": { "bots.count": 0 },       // optional registry values, set before the capture
 *     "query": { "weather": "0.4" },       // optional extra address parameters
 *     "camera": { ... },                   // opaque: window.mira.camera.playPath(camera), if present
 *     "bots": { ... }                      // opaque: window.mira.bots.choreo.play(bots), if present
 *     "lens": { "fStop": 1.4, "focus": { "subject": 0 } },   // optional depth of field (issue 619,
 *              // tools/lib/cinema-lens.mjs); needs motion blur's sub-frames, 16 or more
 *     "matte": true                        // optional subject matte clip and boxes (issue 619)
 *   }
 *
 * Unknown fields (such as "about") are ignored. The scene files of tools/scenes/cinema (their
 * README) are read as written: `world.params` join `params`, and a scene there sets
 * `sun.dayLength` 0 itself.
 */

import { readLens, readMatte } from './cinema-lens.mjs' // issue 619

/**
 * The master shape an open gate films (owner, 10 December 2026): 4:3 holds every delivery as a
 * crop, the 16:9 wide frame whole, 4:5 for feeds, 9:16, and 4:3 as wide foldables show it.
 */
export const OPEN_GATE_ASPECT = 4 / 3

/**
 * The film look (tools/cinema.mjs --film, a scene's "film": true): Ultra with the ranges and step
 * counts that the registry lets go higher raised to their maxima. The real game: the same assets
 * and shaders, only further and finer. Measured 10 December 2026 against Ultra's own values
 * (src/core/quality.ts PRESET_TABLE): full plant shapes 40 to 60 m (cover.detail), other vehicles'
 * full detail and shadows 110 to 250 m, cloud steps 24 to 32, volumetric fog steps 16 to 24.
 * The larger caps (far objects at 1.8 km, sun shadows at 1 km, grass at about 67 m, half-resolution
 * clouds and ambient occlusion) are fixed in the game's code and are not raised here.
 */
export const FILM_PARAMS = { 'cover.detail': 60, 'vehicle.detailNear': 250, 'vehicle.shadowFar': 250, 'post.cloudSteps': 32, 'post.volumetricFogSteps': 24 }
/** A draft's long side: 1920 x 1080 or 1080 x 1920, whatever the scene's own size. */
export const DRAFT_LONG_SIDE = 1920

// --- issue 619: sub-frames a frame may average. 256 lets a wide aperture at 4K melt its blur
// (f/1.4 focused at 2 m on a 30 degree Super 35 shot at 4K needs about 124; tools/lib/cinema-lens.mjs).
export const MAX_SUBFRAMES = 256
// --- end issue 619 ---
export const FRAME_RATES = [60, 30, 24]
/** 9 December 2026, 00:00 UTC: the epoch when a scene names none (Game.ts CAPTURE_EPOCH_MS). */
export const DEFAULT_EPOCH_MS = Date.UTC(2026, 11, 9)

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Check and fill in a scene. Throws with every problem found, one per line. */
export function readScene(raw) {
  const problems = []
  const need = (ok, text) => { if (!ok) problems.push(text) }
  if (!isObject(raw)) throw new Error('A scene is a JSON object')
  const name = String(raw.name ?? 'scene').trim().toLowerCase().replace(/[^a-z0-9_-]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 64) || 'scene'
  const res = /^(\d{2,4})x(\d{2,4})$/.exec(String(raw.resolution ?? '3840x2160'))
  need(!!res, 'resolution: WIDTHxHEIGHT, e.g. 3840x2160 or 2160x3840')
  let width = res ? Number(res[1]) : 0, height = res ? Number(res[2]) : 0
  need(!res || (width % 2 === 0 && height % 2 === 0 && Math.max(width, height) <= 4096 && Math.min(width, height) >= 128), 'resolution: even sides, 128 to 4096')
  // Open gate: the composed frame's width over height, and the master's size.
  let openGate = null
  if (raw.openGate !== undefined && raw.openGate !== false && res) {
    if (raw.openGate === true) {
      openGate = width / height
      const even = (n) => Math.round(n / 2) * 2
      if (width >= height) height = even(width / OPEN_GATE_ASPECT)
      else width = even(height / OPEN_GATE_ASPECT)
      need(Math.max(width, height) <= 4096, 'openGate: the 4:3 master would be over 4096 pixels on a side')
    } else {
      const a = /^(\d{1,2})x(\d{1,2})$/.exec(String(raw.openGate))
      need(!!a && Number(a[1]) > 0 && Number(a[2]) > 0, 'openGate: true, or the aspect the shot was composed for, e.g. "16x9"')
      if (a) openGate = Number(a[1]) / Number(a[2])
    }
  }
  const fps = Number(raw.fps ?? 60)
  need(FRAME_RATES.includes(fps), `fps: one of ${FRAME_RATES.join(', ')}`)
  const duration = Number(raw.duration ?? 10)
  need(duration > 0 && duration <= 600, 'duration: seconds, more than 0 and at most 600')
  const preroll = Number(raw.preroll ?? 1)
  need(preroll >= 0 && preroll <= 60, 'preroll: 0 to 60 seconds')
  const lead = Number(raw.lead ?? 0)
  need(lead >= 0 && lead <= preroll, 'lead: seconds, 0 to the preroll')
  const quality = Number(raw.quality ?? 5)
  need(Number.isInteger(quality) && quality >= 0 && quality <= 5, 'quality: 0 to 5')
  const timeOfDay = raw.timeOfDay === undefined ? null : Number(raw.timeOfDay)
  need(timeOfDay === null || (timeOfDay >= 0 && timeOfDay <= 24), 'timeOfDay: hours, 0 to 24')
  const dayLength = Number(raw.dayLength ?? 0)
  need(dayLength >= 0 && dayLength <= 3600, 'dayLength: seconds, 0 (held) to 3600')
  const weather = typeof raw.weather === 'number' ? { storminess: raw.weather } : raw.weather ?? null
  need(weather === null || isObject(weather), 'weather: a number (storminess) or { storminess, aurora, comet }')
  const epochMs = raw.epoch === undefined ? DEFAULT_EPOCH_MS : typeof raw.epoch === 'number' ? raw.epoch : Date.parse(String(raw.epoch))
  need(Number.isFinite(epochMs), 'epoch: Unix milliseconds or an ISO date')
  let blur = null
  if (raw.motionBlur !== false && raw.motionBlur !== undefined) {
    const mb = raw.motionBlur === true ? {} : raw.motionBlur
    need(isObject(mb), 'motionBlur: false, true or { subframes, shutter }')
    const subframes = Number(mb?.subframes ?? 16), shutter = Number(mb?.shutter ?? 180)
    need(Number.isInteger(subframes) && subframes >= 2 && subframes <= MAX_SUBFRAMES, `motionBlur.subframes: 2 to ${MAX_SUBFRAMES}`) // issue 619: cap
    need(shutter > 0 && shutter <= 360, 'motionBlur.shutter: degrees, more than 0 and at most 360')
    blur = { subframes, shutter }
  }
  const timeScale = readTimeScale(raw.timeScale, need)
  const clocks = readClocks(raw.clocks, timeScale, need)
  const input = raw.input ?? []
  need(Array.isArray(input) && input.every((e) => isObject(e) && Number(e.at) >= 0 && typeof e.code === 'string' && typeof e.down === 'boolean'), 'input: [{ at, code, down }]')
  const axes = readAxes(raw.axes, need)
  need(raw.channel === undefined || raw.channel === 'production' || raw.channel === 'beta', 'channel: production or beta')
  need(raw.allowStart === undefined || raw.allowStart === true || raw.allowStart === false || typeof raw.allowStart === 'string'
    || (isObject(raw.allowStart) && Object.values(raw.allowStart).every((r) => r === true || typeof r === 'string')), 'allowStart: true, a reason, or { "<vehicle>": "reason" }')
  need(raw.playerChoice === undefined || (isObject(raw.playerChoice) && typeof raw.playerChoice.vehicleKind === 'string'), 'playerChoice: { vehicleKind, bodyColor?, accentColor?, vehicleConfigs? }')
  need(raw.start === undefined || (isObject(raw.start) && Number.isFinite(raw.start.x) && Number.isFinite(raw.start.z)), 'start: { x, z, heading?, clearance? }')
  need(raw.film === undefined || typeof raw.film === 'boolean', 'film: true or false')
  need(raw.params === undefined || isObject(raw.params), 'params: an object of registry ids and values')
  need(raw.query === undefined || isObject(raw.query), 'query: an object of address parameters')
  const world = raw.world === undefined || raw.world === null ? null : isObject(raw.world) ? raw.world : String(raw.world)
  if (typeof world === 'string') { try { new URL(world) } catch { problems.push('world: a full link, e.g. https://mira.cc/?planet=terra&seed=7, or { planet, seed, params }') } }
  if (isObject(world)) {
    need(world.params === undefined || isObject(world.params), 'world.params: an object of registry ids and values')
    need(world.query === undefined || isObject(world.query), 'world.query: an object of address parameters')
  }
  const worldObject = isObject(world) ? world : {}
  // --- issue 619: lens (depth of field) and subject mattes, tools/lib/cinema-lens.mjs ---
  const lens = readLens(raw.lens, need)
  const matte = readMatte(raw.matte, need)
  // --- end issue 619 ---
  if (problems.length) throw new Error(`Scene problems:\n  ${problems.join('\n  ')}`)
  return {
    name, width, height, openGate, crops: res ? crops(width, height, openGate) : null, fps, duration, preroll, quality, timeOfDay, dayLength, weather, epochMs, blur,
    world: typeof world === 'string' ? world : null,
    planet: raw.planet ?? worldObject.planet ?? null, seed: raw.seed ?? worldObject.seed ?? null, vehicle: raw.vehicle ?? worldObject.vehicle ?? null,
    random: raw.random ?? name, start: raw.start ?? null, input: [...input].sort((a, b) => a.at - b.at), axes, channel: raw.channel ?? null, playerChoice: raw.playerChoice ?? null, allowStart: raw.allowStart ?? null,
    film: raw.film === true,
    params: { ...(raw.film === true ? FILM_PARAMS : {}), ...(worldObject.params ?? {}), ...(raw.params ?? {}) }, query: { ...(worldObject.query ?? {}), ...(raw.query ?? {}) },
    camera: raw.camera ?? null, bots: raw.bots ?? null,
    lens, matte, // issue 619
    frames: Math.round(duration * fps), prerollFrames: Math.round(preroll * fps), lead, leadFrames: Math.round(lead * fps), timeScale, clocks,
  }
}

/** Slowest and fastest time scale a scene may ask for: a tenth of real time to four times it. */
export const TIME_SCALE_RANGE = [0.05, 4]

/** `timeScale` as keys [{ at, scale }] in recorded seconds, sorted; [{ at: 0, scale: 1 }] when absent. */
function readTimeScale(raw, need) {
  const ok = (n) => Number.isFinite(n) && n >= TIME_SCALE_RANGE[0] && n <= TIME_SCALE_RANGE[1]
  if (raw === undefined) return [{ at: 0, scale: 1 }]
  if (typeof raw === 'number') { need(ok(raw), `timeScale: ${TIME_SCALE_RANGE[0]} to ${TIME_SCALE_RANGE[1]}`); return [{ at: 0, scale: raw }] }
  const keys = Array.isArray(raw) ? raw.map((k) => ({ at: Number(k?.at), scale: Number(k?.scale) })) : []
  need(keys.length > 0 && keys.every((k) => Number.isFinite(k.at) && k.at >= 0 && ok(k.scale)),
    `timeScale: a number, or keys [{ at, scale }] with at in recorded seconds and scale ${TIME_SCALE_RANGE[0]} to ${TIME_SCALE_RANGE[1]}`)
  return keys.sort((a, b) => a.at - b.at)
}

/** The rates a clock may run at, per recorded second: frozen to eight times real time. */
export const CLOCK_RANGE = [0, 8]

/**
 * A clock as the page samples it: key times and rates, with the slopes of a monotone cubic
 * (Fritsch and Carlson: continuous in rate and its change, never overshooting a key, easing out of
 * the first key and into the last), or `linear` for the older `timeScale` keys.
 */
function clockOf(keys, linear) {
  const t = keys.map((k) => k[0]), v = keys.map((k) => k[1]), n = t.length, m = new Array(n).fill(0)
  if (!linear && n > 1) {
    const h = [], d = []
    for (let k = 0; k < n - 1; k++) { h.push(t[k + 1] - t[k]); d.push((v[k + 1] - v[k]) / h[k]) }
    for (let k = 1; k < n - 1; k++) {
      if (d[k - 1] * d[k] <= 0) continue
      const w1 = 2 * h[k] + h[k - 1], w2 = h[k] + 2 * h[k - 1]
      m[k] = (w1 + w2) / (w1 / d[k - 1] + w2 / d[k])
    }
  }
  return { linear: Boolean(linear), t, v, m }
}

/**
 * `clocks` as { world, camera }: the world clock from `clocks.world`, or else the older
 * `timeScale` keys (linear, as before); the camera clock from `clocks.camera` (rate 1 when `clocks`
 * is given without it), or null when the scene gives no `clocks`: the camera then runs on world
 * time as it always has.
 */
function readClocks(raw, timeScale, need) {
  const legacy = clockOf(timeScale.map((k) => [k.at, k.scale]), true)
  if (raw === undefined) return { world: legacy, camera: null }
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) { need(false, 'clocks: { world?, camera? }'); return { world: legacy, camera: null } }
  const read = (spec, name) => {
    const ok = (r) => Number.isFinite(r) && r >= CLOCK_RANGE[0] && r <= CLOCK_RANGE[1]
    if (spec === undefined) return null
    if (typeof spec === 'number') { need(ok(spec), `clocks.${name}: a rate ${CLOCK_RANGE[0]} to ${CLOCK_RANGE[1]}`); return clockOf([[0, spec]]) }
    const keys = Array.isArray(spec) ? spec : []
    const valid = keys.length > 0 && keys.every((k) => Array.isArray(k) && k.length === 2 && Number.isFinite(k[0]) && k[0] >= 0 && ok(k[1]))
    need(valid, `clocks.${name}: a rate, or keys [[t, rate], ...] with t in recorded seconds and rate ${CLOCK_RANGE[0]} to ${CLOCK_RANGE[1]}`)
    if (!valid) return null
    const sorted = [...keys].sort((a, b) => a[0] - b[0])
    need(sorted.every((k, i) => i === 0 || k[0] > sorted[i - 1][0]), `clocks.${name}: two keys at the same time`)
    return clockOf(sorted)
  }
  need(raw.world === undefined || raw.world !== null, 'clocks.world')
  if (raw.world !== undefined && timeScale.length > 1) need(false, 'give clocks.world or timeScale, not both')
  return { world: read(raw.world, 'world') ?? legacy, camera: read(raw.camera, 'camera') ?? clockOf([[0, 1]]) }
}

/**
 * A clock's rate at recorded time `t` (seconds): held before the first key and after the last.
 * Self-contained (no outside names): tools/cinema.mjs installs this same function in the page.
 */
export function clockRateAt(clock, t) {
  const { t: ts, v, m } = clock, n = ts.length
  if (n === 1 || t <= ts[0]) return v[0]
  if (t >= ts[n - 1]) return v[n - 1]
  let i = 0
  while (i < n - 2 && t >= ts[i + 1]) i++
  const h = ts[i + 1] - ts[i], s = (t - ts[i]) / h
  if (clock.linear) return v[i] + (v[i + 1] - v[i]) * s
  const s2 = s * s, s3 = s2 * s
  const r = (2 * s3 - 3 * s2 + 1) * v[i] + (s3 - 2 * s2 + s) * h * m[i] + (-2 * s3 + 3 * s2) * v[i + 1] + (s3 - s2) * h * m[i + 1]
  return Math.max(0, r)
}

/**
 * The camera path's time at recorded second `t`: where tools/cinema.mjs samples camera path and rig
 * keys. The lead, plus the camera clock's rate (or, with no camera clock, the world clock's: the
 * camera then runs on world time) integrated over the film so far, a frame at a time at each
 * frame's middle, as recordShot advances it.
 */
export function cameraTimeAt(scene, t) {
  const clock = scene.clocks?.camera ?? scene.clocks?.world
  const dt = 1 / scene.fps
  let at = scene.lead ?? 0
  for (let f = 0; (f + 1) * dt <= t + 1e-9; f++) at += dt * (clock ? clockRateAt(clock, (f + 0.5) * dt) : 1)
  return at
}

/** Rig fields whose values are curves keyed in camera seconds (src/core/cameraRig.ts). */
const RIG_CURVES = ['along', 'crane', 'dolly', 'fov', 'focal', 'roll', 'orbit.radius', 'orbit.height', 'orbit.angle', 'follow.offset', 'look.aim', 'look.along']

/** Every key time a camera spec gives, in camera seconds from the path's start: [{ t, where }]. */
export function cameraKeyTimes(camera) {
  if (!camera || typeof camera !== 'object') return []
  const out = []
  const shots = Array.isArray(camera.shots) ? camera.shots : [camera]
  shots.forEach((shot, i) => {
    const at = Number(shot?.at ?? 0) || 0, name = Array.isArray(camera.shots) ? `shots[${i}]` : 'camera'
    if (Array.isArray(shot?.keys)) for (const k of shot.keys) if (Number.isFinite(k?.t)) out.push({ t: at + k.t, where: `${name}.keys` })
    for (const field of RIG_CURVES) {
      let v = shot
      for (const part of field.split('.')) v = v?.[part]
      const keys = Array.isArray(v) ? v : Array.isArray(v?.keys) ? v.keys : null
      if (keys) for (const k of keys) if (Array.isArray(k) && Number.isFinite(k[0])) out.push({ t: at + k[0], where: `${name}.${field}` })
    }
  })
  return out
}

/**
 * Camera keys the shot can never reach, or a camera that runs out of keys early: warnings for
 * tools/cinema.mjs to print. Keys lie on the camera clock (cameraTimeAt), so a ramped or slowed
 * camera clock ends short of lead + duration; keys keyed in recorded seconds past that end are
 * never played (12 December 2026, cold-open scenes 18U, 18X and 18Y lost their dives this way).
 */
export function cameraKeyWarnings(scene) {
  const keys = cameraKeyTimes(scene.camera)
  if (!keys.length) return []
  const end = cameraTimeAt(scene, scene.frames / scene.fps), lead = scene.lead ?? 0
  const r = (n) => Math.round(n * 1000) / 1000
  const warnings = []
  const past = keys.filter((k) => k.t > end + 1e-6).sort((a, b) => a.t - b.t)
  if (past.length) {
    warnings.push(`CAMERA KEYS NEVER REACHED: ${past.length} camera key${past.length === 1 ? '' : 's'} lie past the camera clock's last frame at ${r(end)} s, from ${r(past[0].t)} s (${past[0].where}) to ${r(past.at(-1).t)} s. `
      + `Camera keys run on the camera clock: the lead (${r(lead)} s) plus the camera rate over the film, not recorded seconds`)
  }
  const last = Math.max(...keys.map((k) => k.t))
  if (!past.length && last < end - Math.max(1, 0.15 * (end - lead))) warnings.push(`camera keys end at ${r(last)} s, ${r(end - last)} s before the camera clock's last frame at ${r(end)} s: the camera holds its last pose for the rest of the shot`)
  return warnings
}

/** The analogue controls a scene may drive: the same four as a gamepad or the touch sticks (src/core/Input.ts). */
export const AXES = ['x', 'y', 'z', 'w']
/** How a key eases into the next: in, out, inOut (smoothstep, the default: a pilot's hands) or linear. */
export const AXIS_EASES = ['linear', 'in', 'out', 'inOut']

/**
 * `axes` as keys [{ at, x?, y?, z?, w?, ease? }] in shot seconds (the clock `input` keys use),
 * sorted; [] when absent. Each key names the axes it sets; an axis runs between the keys that
 * name it, shaped by the earlier key's `ease`.
 */
function readAxes(raw, need) {
  if (raw === undefined) return []
  const ok = Array.isArray(raw) && raw.every((k) => isObject(k) && Number.isFinite(k.at) && k.at >= 0 &&
    AXES.some((a) => k[a] !== undefined) && AXES.every((a) => k[a] === undefined || (Number.isFinite(k[a]) && k[a] >= -1 && k[a] <= 1)) &&
    (k.ease === undefined || AXIS_EASES.includes(k.ease)))
  need(ok, `axes: keys [{ at, x?, y?, z?, w?, ease? }], at in shot seconds, each axis -1 to 1, ease one of ${AXIS_EASES.join(', ')}`)
  if (!ok) return []
  return raw.map((k) => { const o = { at: k.at, ease: k.ease ?? 'inOut' }; for (const a of AXES) if (k[a] !== undefined) o[a] = k[a]; return o }).sort((a, b) => a.at - b.at)
}

/**
 * The analogue controls at shot time `t` (seconds), for Input.external: each axis eased between
 * the keys that name it, held after its last, absent before its first. Self-contained (no outside
 * names): tools/cinema.mjs installs this same function in the page by its source.
 */
export function axesAt(keys, t) {
  const out = {}
  for (const axis of ['x', 'y', 'z', 'w']) {
    let a = null, b = null
    for (const k of keys) {
      if (k[axis] === undefined) continue
      if (k.at <= t) a = k
      else { b = k; break }
    }
    if (!a) continue
    if (!b || b.at <= a.at) { out[axis] = a[axis]; continue }
    const u = Math.min(1, Math.max(0, (t - a.at) / (b.at - a.at)))
    const e = a.ease === 'linear' ? u : a.ease === 'in' ? u * u : a.ease === 'out' ? u * (2 - u) : u * u * (3 - 2 * u)
    out[axis] = a[axis] + (b[axis] - a[axis]) * e
  }
  return out
}

/**
 * Write `values` (from axesAt) into an Input's `external` controls: the axes named are set, the
 * others let go, and nothing else (fire, brakes) is touched. `applyAxes(external, {})` hands every
 * axis back to the player; the capture does that when the shot ends. Self-contained, like axesAt.
 */
export function applyAxes(external, values) {
  for (const axis of ['x', 'y', 'z', 'w']) {
    const v = values[axis]
    if (Number.isFinite(v)) external[axis] = Math.max(-1, Math.min(1, v))
    else delete external[axis]
  }
}

/** Simulated seconds per recorded second at recorded time `t`: linear between keys, held past the ends. */
export function timeScaleAt(keys, t) {
  if (t <= keys[0].at) return keys[0].scale
  for (let i = 1; i < keys.length; i++) {
    const a = keys[i - 1], b = keys[i]
    if (t <= b.at) return b.at > a.at ? a.scale + (b.scale - a.scale) * (t - a.at) / (b.at - a.at) : b.scale
  }
  return keys[keys.length - 1].scale
}

/**
 * The page a scene opens: the world link's own query, then the scene's choices, then capture mode,
 * a frozen governor, the quality for the visit and an autoplay into a room of its own.
 */
export function sceneAddress(base, scene, runTag) {
  const url = new URL(base)
  if (scene.world) for (const [k, v] of new URL(scene.world).searchParams) url.searchParams.set(k, v)
  for (const [k, v] of Object.entries(scene.query)) url.searchParams.set(k, String(v))
  if (scene.planet !== null) url.searchParams.set('planet', String(scene.planet))
  if (scene.seed !== null) url.searchParams.set('seed', String(scene.seed))
  if (scene.vehicle !== null) url.searchParams.set('vehicle', String(scene.vehicle))
  if (scene.weather) {
    const keys = { storminess: 'weather', aurora: 'aurora', comet: 'comet' }
    for (const [k, q] of Object.entries(keys)) if (scene.weather[k] !== undefined) url.searchParams.set(q, String(scene.weather[k]))
  }
  // A fresh room each run (the server keeps a room's state), within the server's 32 characters.
  const tag = String(runTag).toLowerCase().replace(/[^a-z0-9]+/g, '').slice(0, 10)
  url.searchParams.set('room', `cinema-${tag}-${scene.name.toLowerCase()}`.slice(0, 32))
  url.searchParams.set('capture', '1')
  url.searchParams.set('freeze', '1')
  url.searchParams.set('gfx', String(scene.quality))
  url.searchParams.set('autoplay', '1')
  url.searchParams.set('name', 'Cinema')
  return url.href
}

/** The radical inverse of i in `base`: the Halton sequence, for sub-pixel jitter. */
function halton(i, base) {
  let f = 1, r = 0
  for (let n = i; n > 0; n = Math.floor(n / base)) { f /= base; r += f * (n % base) }
  return r
}

/**
 * The steps of one recorded frame: how far to move the clock before each draw (ms) and the
 * sub-pixel jitter for that draw. One draw a frame without motion blur. With it, `subframes`
 * draws spread evenly across the open shutter, `shutter` degrees of the frame (180 is half): the
 * first step also covers the time the shutter was closed since the previous frame, so the steps
 * of a frame always add up to exactly one frame. Jitter is a Halton (2, 3) pattern within a pixel,
 * so the sub-frames also anti-alias each other.
 */
export function frameSteps(fps, blur) {
  const frameMs = 1000 / fps
  if (!blur) return [{ dtMs: frameMs, jitter: null }]
  const open = frameMs * blur.shutter / 360, each = open / blur.subframes
  const steps = []
  for (let k = 0; k < blur.subframes; k++) {
    steps.push({ dtMs: k === 0 ? frameMs - open + each : each, jitter: [halton(k + 1, 2) - 0.5, halton(k + 1, 3) - 0.5] })
  }
  return steps
}

/** Registry values for an accumulated capture: the game's own motion blur and temporal smoothing off. */
export const ACCUMULATION_PARAMS = { 'post.motionBlur': 0, 'post.temporal': false, 'post.aaMode': 0, 'post.taauPreset': false }

/**
 * The encoders: a ProRes 422 HQ master in software (prores_ks) or on the Mac's media engine
 * (prores_videotoolbox), or a draft in HEVC or H.264 on the media engine. Each takes 10-bit 4:2:2
 * (ProRes) or 4:2:0 (drafts) converted from the frames' RGB by ffmpeg.
 */
export const ENCODERS = {
  prores_ks: { ext: 'mov', pixFmt: 'yuv422p10le', args: ['-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0'] },
  prores_videotoolbox: { ext: 'mov', pixFmt: 'p210le', args: ['-c:v', 'prores_videotoolbox', '-profile:v', 'hq'] },
  hevc_videotoolbox: { ext: 'mp4', pixFmt: 'p010le', args: ['-c:v', 'hevc_videotoolbox', '-profile:v', 'main10', '-b:v', '40M', '-tag:v', 'hvc1'] },
  h264_videotoolbox: { ext: 'mp4', pixFmt: 'nv12', args: ['-c:v', 'h264_videotoolbox', '-b:v', '30M'] },
}

/** ffmpeg arguments: raw frames on stdin (`input` rgb24 or rgba) to `encoder`, BT.709 limited range, tagged. */
export function encoderArgs({ width, height, fps, output, encoder = 'prores_ks', input = 'rgba' }) {
  const e = ENCODERS[encoder]
  if (!e) throw new Error(`Unknown encoder ${encoder}; one of ${Object.keys(ENCODERS).join(', ')}`)
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'rawvideo', '-pix_fmt', input, '-s', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
    // The frames carry their own colour description, which this ffmpeg prefers to the options below:
    // setparams writes it, and the options write the same into the stream.
    '-vf', `scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=${e.pixFmt},`
      + 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    ...e.args,
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-movflags', '+write_colr', output,
  ]
}

/** The ProRes master's arguments (encoderArgs with prores_ks). */
export const proresArgs = (o) => encoderArgs({ ...o, encoder: 'prores_ks' })

/** A scene made a draft: the long side DRAFT_LONG_SIDE in the scene's own orientation, no sub-frames. */
export function draftOf(scene) {
  // The master's shape at 1920 on its long side (1920 x 1080, 1920 x 1440 for an open gate).
  const k = DRAFT_LONG_SIDE / Math.max(scene.width, scene.height)
  const width = Math.round(scene.width * k / 2) * 2, height = Math.round(scene.height * k / 2) * 2
  return { ...scene, width, height, crops: crops(width, height, scene.openGate), blur: null }
}

/** The deliveries a master is cut to, as centred crops: [x, y, width, height] in its pixels. */
export const DELIVERIES = { '16x9': 16 / 9, '4x5': 4 / 5, '9x16': 9 / 16 }

/**
 * The centred crop of each delivery shape from a master of this size, the largest that fits, with
 * even sides; and `composed`, the frame the shot was composed for, when it was filmed open gate.
 */
export function crops(width, height, openGate = null) {
  const rect = (aspect) => {
    let w = width, h = Math.round(width / aspect / 2) * 2
    if (h > height) { h = height; w = Math.round(height * aspect / 2) * 2 }
    return [(width - w) / 2, (height - h) / 2, w, h]
  }
  const out = Object.fromEntries(Object.entries(DELIVERIES).map(([k, a]) => [k, rect(a)]))
  if (openGate) out.composed = rect(openGate)
  return out
}

/** Recorded frames whose pixels are hashed for the run's record: first, a few between, last. */
export function hashedFrames(total) {
  if (total <= 0) return []
  return [...new Set([0, Math.floor(total / 4), Math.floor(total / 2), Math.floor(3 * total / 4), total - 1])]
}

/** A software adapter is not the GPU: the picture would be wrong and hours slow. */
export function softwareAdapter(info) {
  if (!info) return 'no WebGPU adapter'
  if (info.isFallbackAdapter) return 'the fallback (software) adapter'
  const text = [info.vendor, info.architecture, info.device, info.description].filter(Boolean).join(' ')
  return /swiftshader|llvmpipe|lavapipe|software|basic render/i.test(text) ? `a software adapter (${text})` : null
}
