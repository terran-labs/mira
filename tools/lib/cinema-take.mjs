/**
 * Takes for tools/cinema.mjs (issue 619): every capture records its vehicles step by step to a take
 * file beside the film (src/core/captureTake.ts), and a scene that names a take replays it, so the
 * same moment can be filmed again with another camera, lens, frame rate or time ramp.
 *
 * A replay scene is the recording's own scene with the replay's fields laid over it:
 *
 *   {
 *     "name": "ramp-jump-low",
 *     "replay": "w50-17-ramp-jump-20261211-120000-draft.take.json.gz",   // beside this scene file, or absolute
 *     "camera": { ... },                    // any camera path
 *     "timeScale": [{ "at": 2, "scale": 1 }, { "at": 3, "scale": 0.25 }],
 *     "resolution": "3840x2160", "fps": 60, "motionBlur": true, "duration": 6
 *   }
 *
 * What the take needs is always the recording's, whatever the replay says (TAKE_FIELDS): the world,
 * the fleet and its cues, the player's vehicle and placement, the epoch and random seed. The
 * recording's keys and analogue controls are dropped: the take carries the controls. Everything else
 * (camera, lens, time of day, look, size, rate, ramp, preroll and lead) is the replay's when it
 * gives one. The replay plays the step that stands as far from the timeline's start as its own, so a
 * replay with another preroll or lead still lines up; past the take's end the physics carries on.
 */
import { readFile, writeFile } from 'node:fs/promises'
import { gunzipSync, gzipSync } from 'node:zlib'

/** Scene fields a replay always takes from the recording. */
export const TAKE_FIELDS = ['world', 'planet', 'seed', 'vehicle', 'weather', 'epoch', 'random', 'start', 'playerChoice', 'channel', 'bots', 'query']
/** Scene fields a replay drops: the take carries the controls. */
export const DROPPED_FIELDS = ['input', 'axes']

/**
 * The scene a replay films: the recording's raw scene (`recorded`, as kept in the take) with the
 * replay's own fields over it, except TAKE_FIELDS and DROPPED_FIELDS. `params` are merged, the
 * replay's winning. Returns { scene, ignored } with the replay fields that were not used.
 */
export function replayScene(replay, recorded) {
  if (!recorded || typeof recorded !== 'object') throw new Error('The take does not hold the scene it was recorded from')
  const scene = { ...recorded }
  for (const f of DROPPED_FIELDS) delete scene[f]
  // The time ramp is one choice made two ways (timeScale, or clocks with their own world clock):
  // a replay that gives either replaces both, so the recording's ramp never clashes with the replay's.
  if (replay.timeScale !== undefined || replay.clocks !== undefined) { delete scene.timeScale; delete scene.clocks }
  const ignored = []
  for (const [k, v] of Object.entries(replay)) {
    if (k === 'replay') continue
    if (TAKE_FIELDS.includes(k) || DROPPED_FIELDS.includes(k)) { if (JSON.stringify(v) !== JSON.stringify(recorded[k])) ignored.push(k); continue }
    if (k === 'params') scene.params = { ...(recorded.params ?? {}), ...v }
    else scene[k] = v
  }
  if (replay.name === undefined) scene.name = `${recorded.name ?? 'scene'}-replay`
  // The recording's motion blur, open gate and film look are kept only if the replay says nothing.
  return { scene, ignored }
}

/** Read a take file (gzip JSON). */
export async function readTake(path) {
  const take = JSON.parse(gunzipSync(await readFile(path)).toString('utf8'))
  if (take?.version !== 1) throw new Error(`${path} is not a version 1 take`)
  return take
}

/** Write a take file (gzip JSON); returns its size in bytes. */
export async function writeTake(path, take) {
  const bytes = gzipSync(Buffer.from(JSON.stringify(take)), { level: 9 })
  await writeFile(path, bytes)
  return bytes.length
}

/**
 * Where two runs drew their vehicles, frame by frame (the clip records' `drawn`): the largest
 * distance between them in metres, the frame it was in and the subject, over the frames and keys
 * both have. Returns null when they share none.
 */
export function drawnDifference(a, b) {
  if (!a?.positions || !b?.positions) return null
  const keys = a.keys.filter((k) => b.keys.includes(k))
  const frames = Math.min(a.positions.length, b.positions.length)
  if (!keys.length || !frames) return null
  let max = 0, at = { frame: 0, key: keys[0] }, compared = 0
  for (let f = 0; f < frames; f++) {
    for (const key of keys) {
      const i = a.keys.indexOf(key) * 3, j = b.keys.indexOf(key) * 3
      const p = a.positions[f], q = b.positions[f]
      if (![p[i], q[j]].every((n) => n !== null && Number.isFinite(n))) continue
      const d = Math.hypot(p[i] - q[j], p[i + 1] - q[j + 1], p[i + 2] - q[j + 2])
      compared++
      if (d > max) { max = d; at = { frame: f, key } }
    }
  }
  return { frames, keys, compared, max, ...at }
}
