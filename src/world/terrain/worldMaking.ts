/**
 * Watch your world being made (#873, an experiment, off by default): how far the terrain
 * worker has got with the world the player is diving into, for the lobby to draw.
 *
 * The worker reports each stage of a world as it finishes it (terrainWorker.ts, #840). Those
 * reports already reach the page to keep the wait alive; here they are also counted against
 * the stages that world will run, so the dive's planet can fill in as its ground, water,
 * roads, caves and forest are really made, and never ahead of them.
 *
 * Builds are kept by world (the key ProceduralTerrain.prepare asks the worker with), because two
 * can be under way at once: the world being entered and the room's own. The dive asks about the
 * one world it is flying to, so another world's build can neither fill its planet in nor finish it.
 */
import { defineParam } from '../../../shared/params'
import { terrainProgress, WORKER_LAST_STAGE } from './terrainWorkerClient'

/** 1 fills the dive's planet in by stage. The same default on every channel (#680). */
export const watchWorldMade = defineParam({
  id: 'lobby.watchWorldMade', label: 'Dive: watch the world being made (experiment)', group: 'Graphics', scope: 'client', lobbyGroup: 'Planets',
  default: 0, min: 0, max: 1, step: 1,
})

// The timing of the stages over the dive's flight, tuned by feel from film. Hidden while the
// feature is an experiment; the same default on every channel (#680). They are read only while
// a dive is watching a build, so they change nothing with lobby.watchWorldMade at 0.
const TIMING = { group: 'Graphics' as const, scope: 'client' as const, hidden: true }
/**
 * The share of the flight at which the stages may begin: the view has come round to the world's
 * lit side and is closing on it. An earlier start spent itself on a small disc seen from its
 * night side.
 */
export const watchWorldMadeFrom = defineParam({
  ...TIMING, id: 'lobby.watchWorldMadeFrom', label: 'Dive, world being made: stages begin (share of the flight)',
  default: 0.45, min: 0, max: 0.95, step: 0.01,
})
/**
 * The share of the flight the stages take when the work keeps up. From 0.45 they end at 0.74,
 * with the world filling the view and the dive's light only a tenth up. A shorter span was over
 * in three frames.
 */
export const watchWorldMadeSpan = defineParam({
  ...TIMING, id: 'lobby.watchWorldMadeSpan', label: 'Dive, world being made: stages last (share of the flight)',
  default: 0.29, min: 0.02, max: 1, step: 0.01,
})
/** How quickly the planet follows the work, per second: higher is tighter, lower is smoother. */
export const watchWorldMadeRate = defineParam({
  ...TIMING, id: 'lobby.watchWorldMadeRate', label: 'Dive, world being made: follow rate (per second)',
  default: 14, min: 1, max: 60, step: 1,
})

interface Making { stages: readonly string[]; done: number }
/** The builds under way, by world. An entry lives from the request to the worker's answer. */
const making = new Map<string, Making>()
/**
 * More than ProceduralTerrain ever has in flight (the world being entered and the room's own),
 * so a build that never answers cannot grow this for ever.
 */
const MOST = 4

/** The reports the worker sends for a world whose generation runs `passes`, in order. */
export function workerStages(passes: readonly string[]): string[] { return [...passes, WORKER_LAST_STAGE] }

/** A world's build has been asked of the worker; `stages` are the reports it will send, in order. */
export function beginMaking(key: string, stages: readonly string[]): void {
  making.delete(key)
  while (making.size >= MOST) making.delete(making.keys().next().value!)
  making.set(key, { stages, done: 0 })
}

/** The worker finished a stage of the world named by `key`. */
export function stageMade(key: string, stage: string): void {
  const build = making.get(key)
  if (!build) return
  const at = build.stages.indexOf(stage)
  // A stage this list does not know still counts as one more done.
  build.done = Math.min(build.stages.length, Math.max(build.done + (at < 0 ? 1 : 0), at + 1))
}

/** The world arrived, or will be made another way: there is nothing left to watch. */
export function finishMaking(key: string): void {
  making.delete(key)
}

/**
 * How much of the world named by `key` is made, 0 to below 1, while the worker is building it.
 * The last share is the far chunks and the reply, which no stage reports. Null when that world
 * is not being built: never asked for, already arrived, or its worker failed. A caller that was
 * watching it then treats it as whole.
 */
export function makingNow(key: string): { made: number } | null {
  const build = making.get(key)
  return build ? { made: build.done / (build.stages.length + 1) } : null
}

terrainProgress.heard = stageMade
