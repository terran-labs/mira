/**
 * The one place the previs reads and moves a scene's timed keys (issue 619 item 6).
 *
 * The camera path format is being rewritten (a spline rig, branch cinema/tools-rig). Everything
 * else in tools/cinema-previs goes through `sceneKeys` and `moveKey`, so when the rig lands only
 * this file changes. Pure functions on the raw scene object as written on disk (not readScene's
 * output), so a moved key is written back in the file's own shape. Runs in node and the browser.
 *
 * Times: every key is returned on the scene's timeline (seconds from the timeline's start, the
 * clock camera keys, bot cues, `input` and `axes` share; tools/scenes/cinema/README.md). A camera
 * key's own `t` is from the start of its shot, so its timeline time is shot `at` + `t`.
 */

import { recordedOfSim, scaleKeys, simOfRecorded } from './song.mjs'

const isObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v)
const r2 = (n) => Math.round(n * 100) / 100

/** The camera's shots as written: `shots`, or one shot at the top level. Each { at, keys, ref }. */
export function cameraShots(camera) {
  if (!isObject(camera)) return []
  if (Array.isArray(camera.shots)) return camera.shots.map((shot, i) => ({ at: Number(shot.at ?? 0), type: shot.type ?? 'free', keys: Array.isArray(shot.keys) ? shot.keys : [], ref: ['camera', 'shots', i] }))
  return [{ at: 0, type: camera.type ?? 'free', keys: Array.isArray(camera.keys) ? camera.keys : [], ref: ['camera'] }]
}

/** A short label for a camera key: what it sets besides its time. */
function cameraLabel(shot, key, i) {
  const parts = Object.keys(key).filter((k) => k !== 't' && k !== 'ease')
  return `${shot.type} key ${i}: ${parts.join(', ') || 'time only'}`
}

/**
 * Every timed key in a scene, for the timeline. Each { id, row, t, label, min, max }: `row` is
 * camera, cues, input or axes; `min` and `max` are the timeline times the key may move between
 * (camera keys stay in order inside their shot, since a path's keys must ascend).
 */
export function sceneKeys(scene) {
  const out = []
  for (const [s, shot] of cameraShots(scene?.camera).entries()) {
    shot.keys.forEach((key, i) => {
      const prev = shot.keys[i - 1], next = shot.keys[i + 1]
      out.push({
        id: `camera/${s}/${i}`, row: 'camera', t: shot.at + Number(key.t ?? 0), label: cameraLabel(shot, key, i),
        min: shot.at + (prev ? Number(prev.t) + 0.01 : 0), max: next ? shot.at + Number(next.t) - 0.01 : Infinity,
      })
    })
  }
  const cues = Array.isArray(scene?.bots?.cues) ? scene.bots.cues : []
  cues.forEach((cue, i) => {
    const what = cue.do ?? (cue.place ? 'place' : cue.kind ? 'kind' : 'cue')
    out.push({ id: `cues/${i}`, row: 'cues', t: Number(cue.t ?? 0), label: `bot ${JSON.stringify(cue.bot)} ${what}${cue.until !== undefined ? ` until ${cue.until}` : ''}`, min: 0, max: Infinity })
  })
  const input = Array.isArray(scene?.input) ? scene.input : []
  input.forEach((e, i) => out.push({ id: `input/${i}`, row: 'input', t: Number(e.at), label: `${e.code} ${e.down ? 'down' : 'up'}`, min: 0, max: Infinity }))
  const axes = Array.isArray(scene?.axes) ? scene.axes : []
  axes.forEach((k, i) => {
    const set = ['x', 'y', 'z', 'w'].filter((a) => k[a] !== undefined).map((a) => `${a} ${k[a]}`)
    out.push({ id: `axes/${i}`, row: 'axes', t: Number(k.at), label: `axes ${set.join(', ')}`, min: 0, max: Infinity })
  })
  // Time scale keys are in recorded seconds; on the timeline they sit at the simulated time they fall on.
  if (Array.isArray(scene?.timeScale)) {
    const keys = scaleKeys(scene.timeScale), lead = Number(scene.lead ?? 0)
    scene.timeScale.forEach((k, i) => out.push({ id: `speed/${i}`, row: 'speed', t: lead + simOfRecorded(keys, Number(k.at)), label: `time scale ${k.scale} at recorded ${k.at} s`, scale: Number(k.scale), min: lead, max: Infinity }))
  }
  return out
}

/** The rows sceneKeys returns, in the order the timeline draws them. */
export const KEY_ROWS = ['speed', 'camera', 'cues', 'input', 'axes']

/**
 * A copy of the raw scene with key `id` moved to timeline time `t` (rounded to the hundredth,
 * clamped to the key's own range). Throws on an id the scene does not have.
 */
export function moveKey(scene, id, t) {
  const key = sceneKeys(scene).find((k) => k.id === id)
  if (!key) throw new Error(`No key ${id} in this scene`)
  const next = structuredClone(scene)
  const time = r2(Math.max(key.min, Math.min(key.max, Math.max(0, t))))
  const [row, a, b] = id.split('/')
  if (row === 'camera') {
    const shot = cameraShots(next.camera)[Number(a)]
    shot.keys[Number(b)].t = r2(time - shot.at)
  } else if (row === 'cues') next.bots.cues[Number(a)].t = time
  else if (row === 'input') next.input[Number(a)].at = time
  else if (row === 'axes') next.axes[Number(a)].at = time
  else if (row === 'speed') next.timeScale[Number(a)].at = r2(Math.max(0, recordedOfSim(scaleKeys(scene.timeScale), time - Number(scene.lead ?? 0))))
  return next
}

/** The last time anything in the scene happens: its duration plus lead, or its latest key. */
export function sceneSpan(scene) {
  const lead = Number(scene?.lead ?? 0), duration = Number(scene?.duration ?? 10)
  const keys = sceneKeys(scene).map((k) => k.t)
  return Math.max(lead + duration, ...keys.filter(Number.isFinite))
}
