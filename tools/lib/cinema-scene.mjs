/**
 * Scene files for tools/cinema.mjs (issue 535): reading and checking one, the page address it
 * opens, the shutter's sub-frame schedule and the ffmpeg arguments for the ProRes master. Pure
 * functions, no browser and no files, so they are tested on their own (tests/tools/cinema-scene).
 *
 * A scene file is JSON:
 *
 *   {
 *     "name": "ridge-run",                 // file names; letters, digits, - and _
 *     "world": "https://mira.cc/?planet=terra&seed=7",   // optional: a world link; its query is used
 *     "planet": "terra", "seed": 7,        // optional: override the link's
 *     "vehicle": "buggy",                  // optional
 *     "timeOfDay": 17.25,                  // hours, 0 to 24 (sun.timeOfDay)
 *     "dayLength": 0,                      // seconds per day; 0 (default) holds the sun still
 *     "weather": 0.3,                      // storminess 0..1, or { "storminess", "aurora", "comet" }
 *     "quality": 5,                        // 0 Minimal .. 5 Ultra (default)
 *     "resolution": "3840x2160",           // or "2160x3840" (vertical); smaller for drafts
 *     "fps": 60,                           // 60, 30 or 24
 *     "duration": 10,                      // seconds recorded
 *     "preroll": 1,                        // seconds stepped before the first recorded frame
 *     "epoch": "2026-12-09T00:00:00Z",     // the capture's Date.now at its first frame
 *     "random": "ridge-run",               // Math.random seed during the capture
 *     "motionBlur": { "subframes": 16, "shutter": 180 },   // or false for one draw a frame
 *     "start": { "x": 0, "z": 0, "heading": 0, "clearance": 1.2 },   // optional player placement
 *     "input": [{ "at": 0, "code": "KeyW", "down": true }],   // optional keys, in shot seconds
 *     "params": { "bots.count": 0 },       // optional registry values, set before the capture
 *     "query": { "weather": "0.4" },       // optional extra address parameters
 *     "camera": { ... },                   // opaque: window.mira.camera.playPath(camera), if present
 *     "bots": { ... }                      // opaque: window.mira.bots.choreo.play(bots), if present
 *   }
 */

export const FRAME_RATES = [60, 30, 24]
/** 9 December 2026, 00:00 UTC: the epoch when a scene names none (Game.ts CAPTURE_EPOCH_MS). */
export const DEFAULT_EPOCH_MS = Date.UTC(2026, 11, 9)

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)

/** Check and fill in a scene. Throws with every problem found, one per line. */
export function readScene(raw) {
  const problems = []
  const need = (ok, text) => { if (!ok) problems.push(text) }
  if (!isObject(raw)) throw new Error('A scene is a JSON object')
  const name = raw.name ?? 'scene'
  need(typeof name === 'string' && /^[\w-]{1,64}$/.test(name), 'name: letters, digits, - and _ only, at most 64')
  const res = /^(\d{2,4})x(\d{2,4})$/.exec(String(raw.resolution ?? '3840x2160'))
  need(!!res, 'resolution: WIDTHxHEIGHT, e.g. 3840x2160 or 2160x3840')
  const width = res ? Number(res[1]) : 0, height = res ? Number(res[2]) : 0
  need(!res || (width % 2 === 0 && height % 2 === 0 && Math.max(width, height) <= 4096 && Math.min(width, height) >= 128), 'resolution: even sides, 128 to 4096')
  const fps = Number(raw.fps ?? 60)
  need(FRAME_RATES.includes(fps), `fps: one of ${FRAME_RATES.join(', ')}`)
  const duration = Number(raw.duration ?? 10)
  need(duration > 0 && duration <= 600, 'duration: seconds, more than 0 and at most 600')
  const preroll = Number(raw.preroll ?? 1)
  need(preroll >= 0 && preroll <= 60, 'preroll: 0 to 60 seconds')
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
    need(Number.isInteger(subframes) && subframes >= 2 && subframes <= 64, 'motionBlur.subframes: 2 to 64')
    need(shutter > 0 && shutter <= 360, 'motionBlur.shutter: degrees, more than 0 and at most 360')
    blur = { subframes, shutter }
  }
  const input = raw.input ?? []
  need(Array.isArray(input) && input.every((e) => isObject(e) && Number(e.at) >= 0 && typeof e.code === 'string' && typeof e.down === 'boolean'), 'input: [{ at, code, down }]')
  need(raw.start === undefined || (isObject(raw.start) && Number.isFinite(raw.start.x) && Number.isFinite(raw.start.z)), 'start: { x, z, heading?, clearance? }')
  need(raw.params === undefined || isObject(raw.params), 'params: an object of registry ids and values')
  need(raw.query === undefined || isObject(raw.query), 'query: an object of address parameters')
  if (raw.world !== undefined) { try { new URL(String(raw.world)) } catch { problems.push('world: a full link, e.g. https://mira.cc/?planet=terra&seed=7') } }
  if (problems.length) throw new Error(`Scene problems:\n  ${problems.join('\n  ')}`)
  return {
    name, width, height, fps, duration, preroll, quality, timeOfDay, dayLength, weather, epochMs, blur,
    world: raw.world ?? null, planet: raw.planet ?? null, seed: raw.seed ?? null, vehicle: raw.vehicle ?? null,
    random: raw.random ?? name, start: raw.start ?? null, input: [...input].sort((a, b) => a.at - b.at),
    params: raw.params ?? {}, query: raw.query ?? {}, camera: raw.camera ?? null, bots: raw.bots ?? null,
    frames: Math.round(duration * fps), prerollFrames: Math.round(preroll * fps),
  }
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

/** ffmpeg arguments: raw RGBA frames on stdin to ProRes 422 HQ, BT.709, limited range, tagged. */
export function proresArgs({ width, height, fps, output }) {
  return [
    '-hide_banner', '-loglevel', 'error', '-nostdin', '-y',
    '-f', 'rawvideo', '-pix_fmt', 'rgba', '-s', `${width}x${height}`, '-framerate', String(fps), '-i', 'pipe:0',
    // The frames carry their own colour description, which this ffmpeg prefers to the options below:
    // setparams writes it, and the options write the same into the stream.
    '-vf', 'scale=out_color_matrix=bt709:out_range=tv:flags=accurate_rnd+full_chroma_int,format=yuv422p10le,'
      + 'setparams=range=tv:color_primaries=bt709:color_trc=bt709:colorspace=bt709',
    '-c:v', 'prores_ks', '-profile:v', '3', '-vendor', 'apl0',
    '-color_primaries', 'bt709', '-color_trc', 'bt709', '-colorspace', 'bt709', '-color_range', 'tv',
    '-movflags', '+write_colr', output,
  ]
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
