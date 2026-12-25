/**
 * Asking the terrain worker (terrainWorker.ts) for one world's heights, with every way it can
 * fail ending in null, so the caller generates on the main thread instead. A world must never
 * wait on a worker that did not load (blocked, 404 in a built site), threw, or never answers:
 * the dive into it would hold in the air for nothing.
 */
import type { SculptStamp } from './sculpt'
import type { KeepOut, ScatterStamp } from './scatter'
import { hasPaths, pathTuning, type PlayerPaths } from './playerPaths'
import type { TerrainData } from './generate'
import type { TerrainSettings } from './settings'
import type { RtinBuild } from './rtin/rtinMesh'
import type { SerializedRealHoleState } from './caves/realHoles'

/** `rtin`: the far chunks, when asked for with `rtinLevels` and built (#762). */
export interface TerrainResult {
  data: TerrainData
  seam: number
  ms: number
  rtin?: RtinBuild | null
  realHoles?: SerializedRealHoleState | null
}
/** What the worker is to this module: something to post to and hear from. */
export interface TerrainWorkerLike {
  postMessage(message: unknown): void
  addEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void
  removeEventListener(type: 'message' | 'error' | 'messageerror', listener: (event: Event) => void): void
}
type Reply = {
  key: string
  data?: TerrainData
  seam?: number
  ms?: number
  rtin?: RtinBuild | null
  realHoles?: SerializedRealHoleState | null
  error?: string
  /** The stage the worker has just finished: it is still at work on this world. */
  progress?: string
}

/**
 * How long the worker may stay silent before it is given up. It reports after every stage of a
 * world (terrainWorker.ts), and each report starts the wait again, so this bounds one stage, not
 * the whole world: a slow or hot phone that needs longer in total is still heard from and is left
 * to finish. Giving up on a worker that was only slow cost the wait and then the same build again
 * on the main thread, with the page frozen throughout (#840). A worker that stops talking is
 * still given up after this long, so it does not hold the dive to its own ceiling.
 */
export const WORKER_TIMEOUT_MS = 6000

/**
 * A request the worker did not serve. That is a judgement of the request: the caller generates
 * this world on the main thread. Whether the worker is to be given up is a second judgement,
 * `dead`, and only these prove it (#866):
 * - `'error'`: it raised an error event or could not be posted to. It cannot run.
 * - `'silent'`: it said nothing at all, for this request or any other, for the whole allowance.
 * Without `dead` the request went quiet while the worker was heard at work on something else (a
 * job queued ahead of this one): it is alive and serves later requests.
 */
export interface TerrainWorkerBroken { broken: string; dead?: 'error' | 'silent' }

/**
 * Ask for one world. Resolves with the result, or with `{ failed }` when the worker answered
<<<<<<< HEAD
 * with an error (it still works for later worlds), or `{ broken }` when it could not run or
 * never answered (do not use it again). Never rejects. `made`: with a shaped world, the unshaped one too.
||||||| 86aaf502b
 * with an error (it still works for later worlds), or `{ broken }` when it could not run or
 * never answered (do not use it again). Never rejects.
=======
 * with an error (it still works for later worlds), or `{ broken }` when this request got no
 * answer; `broken.dead` then says whether the worker itself is to be given up. Never rejects.
>>>>>>> 00915318df417353e945f0eb63f7d47b9e894f94
 */
export function requestTerrain(worker: TerrainWorkerLike, key: string, seed: number, settings: TerrainSettings, timeoutMs = WORKER_TIMEOUT_MS,
<<<<<<< HEAD
  rtinLevels?: readonly number[], sculpt?: readonly SculptStamp[], paths?: PlayerPaths, scatter?: readonly ScatterStamp[], keepOut?: readonly KeepOut[], made = false): Promise<TerrainResult | { failed: string } | { broken: string }> {
||||||| 86aaf502b
  rtinLevels?: readonly number[]): Promise<TerrainResult | { failed: string } | { broken: string }> {
=======
  rtinLevels?: readonly number[]): Promise<TerrainResult | { failed: string } | TerrainWorkerBroken> {
>>>>>>> 00915318df417353e945f0eb63f7d47b9e894f94
  const waitMs = Number.isFinite(timeoutMs) && timeoutMs > 0 ? timeoutMs : WORKER_TIMEOUT_MS
  return new Promise(resolve => {
    let settled = false
    let timer: ReturnType<typeof setTimeout> | undefined
    // Whether the worker has said anything for another request since this one's wait last began.
    let heardElsewhere = false
    const finish = (result: TerrainResult | { failed: string } | TerrainWorkerBroken) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      worker.removeEventListener('message', onMessage); worker.removeEventListener('error', onError); worker.removeEventListener('messageerror', onError)
      resolve(result)
    }
    // Wait `waitMs` from now for the worker's next word. Another request's words do not extend
    // this wait; they only show that the worker is alive.
    const listen = () => {
      clearTimeout(timer)
      heardElsewhere = false
      if (!settled) timer = setTimeout(() => finish(heardElsewhere
        ? { broken: `no answer in ${waitMs} ms` }
        : { broken: `no answer in ${waitMs} ms`, dead: 'silent' }), waitMs)
    }
    const onMessage = (event: Event) => {
      const reply = (event as MessageEvent<Reply>).data
      if (!reply || reply.key !== key) { heardElsewhere = true; return }
      if (reply.progress !== undefined && !reply.data && reply.error === undefined) { listen(); return }
      if (reply.data) finish({
        data: reply.data,
        seam: reply.seam ?? 0,
        ms: reply.ms ?? 0,
        ...(reply.rtin ? { rtin: reply.rtin } : {}),
        ...(reply.realHoles ? { realHoles: reply.realHoles } : {}),
      })
      else finish({ failed: reply.error ?? 'no data' })
    }
    const onError = (event: Event) => finish({ broken: (event as ErrorEvent).message || event.type, dead: 'error' })
    worker.addEventListener('message', onMessage); worker.addEventListener('error', onError); worker.addEventListener('messageerror', onError)
    listen()
<<<<<<< HEAD
    try { worker.postMessage({ key, seed: seed | 0, settings, ...(rtinLevels?.length ? { rtinLevels: [...rtinLevels] } : {}), ...(sculpt?.length ? { sculpt: [...sculpt] } : {}), ...(hasPaths(paths) ? { paths, pathTuning: pathTuning() } : {}), ...(scatter?.length ? { scatter: [...scatter] } : {}), ...(keepOut?.length ? { scatterKeepOut: [...keepOut] } : {}), ...(made ? { made } : {}) }) } catch (error) { finish({ broken: String(error) }) }
||||||| 86aaf502b
    try { worker.postMessage({ key, seed: seed | 0, settings, ...(rtinLevels?.length ? { rtinLevels: [...rtinLevels] } : {}) }) } catch (error) { finish({ broken: String(error) }) }
=======
    try { worker.postMessage({ key, seed: seed | 0, settings, ...(rtinLevels?.length ? { rtinLevels: [...rtinLevels] } : {}) }) } catch (error) { finish({ broken: String(error), dead: 'error' }) }
>>>>>>> 00915318df417353e945f0eb63f7d47b9e894f94
  })
}
