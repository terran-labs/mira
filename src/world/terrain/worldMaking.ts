/**
 * Watch your world being made (#873, an experiment, off by default): how far the terrain
 * worker has got with the world the player is diving into, for the lobby to draw.
 *
 * The worker reports each stage of a world as it finishes it (terrainWorker.ts, #840). Those
 * reports already reach the page to keep the wait alive; here they are also counted against
 * the stages that world will run, so the dive's planet can fill in as its ground, water,
 * roads, caves and forest are really made, and never ahead of them.
 */
import { defineParam } from '../../../shared/params'
import { terrainProgress } from './terrainWorkerClient'

/** 1 fills the dive's planet in by stage. The same default on every channel (#680). */
export const watchWorldMade = defineParam({
  id: 'lobby.watchWorldMade', label: 'Dive: watch the world being made (experiment)', group: 'Graphics', scope: 'client', lobbyGroup: 'Planets',
  default: 0, min: 0, max: 1, step: 1,
})

interface Making { key: string; stages: readonly string[]; done: number; finished: boolean; begun: number }
let current: Making | null = null

/** A world's build has been asked of the worker; `stages` are the reports it will send, in order. */
export function beginMaking(key: string, stages: readonly string[]): void {
  current = { key, stages, done: 0, finished: false, begun: performance.now() }
}

/** The worker finished a stage of the world named by `key`. */
export function stageMade(key: string, stage: string): void {
  if (!current || current.key !== key || current.finished) return
  const at = current.stages.indexOf(stage)
  // A stage this list does not know still counts as one more done.
  current.done = Math.min(current.stages.length, Math.max(current.done + (at < 0 ? 1 : 0), at + 1))
}

/** The world arrived, or will be made another way: there is nothing left to watch. */
export function finishMaking(key: string): void {
  if (current?.key === key) current.finished = true
}

/**
 * The build under way: when it was asked for (performance.now) and how much of it is made, 0 to
 * 1. The last share is the far chunks and the reply, which no stage reports. Null when no world
 * has been asked for.
 */
export function makingNow(): { key: string; begun: number; made: number; finished: boolean } | null {
  if (!current) return null
  const made = current.finished ? 1 : current.done / (current.stages.length + 1)
  return { key: current.key, begun: current.begun, made, finished: current.finished }
}

terrainProgress.heard = stageMade
