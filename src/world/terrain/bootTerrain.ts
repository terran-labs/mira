/**
 * The first world's ground, asked of the terrain worker as soon as the world to open is known
 * (#866). It used to be generated on the main thread inside the terrain's constructor, with the
 * page frozen for as long as it took, after the renderer and physics had already been waited for.
 * Asked for here, it is generated while those start. (How long that freeze was is not measured
 * here; the Diagnostics report's "Initial terrain generation" line gives it for a real load.)
 *
 * Nothing depends on it arriving. A worker that cannot run, fails or goes silent resolves to null,
 * and so does a result for settings that changed while it was at work; the terrain then generates
 * the world itself, as before.
 *
 * No failure here may cost more than that one request. Boot is the worst moment to judge a worker:
 * its script is still being fetched on a cold cache beside the physics download and the shader
 * compile, so silence means slow far more often than dead. A boot request that times out ends
 * that worker, so the abandoned job does not run beside the main thread's own build or stand in
 * the queue ahead of the first dive, and hands back "none yet": the terrain makes a fresh worker
 * on its next request. Only an error event, which proves a worker cannot run here, hands back
 * "never" for the visit.
 *
 * The ground is asked for, and its caves after it (#904), never the far chunks. Their level comes from the graphics level,
 * whose preset reaches the registry during game.init (QualityController.initialize, after the
 * adapter probe), later than this request. Chunks asked for here would be built at the registry's
 * default, the finest and dearest level, and thrown away on every device that plays below it. The
 * far terrain asks for them itself once the level is known, as it did before this change.
 */
import { archSeatKey } from '../arch/archGround'
import { groundKey, handWork, hasHandWork } from './handWork'
import { keepOutKey, scatterKey } from './scatter'
import { type TerrainSettings, currentTerrainSettings } from './settings'
import { type TerrainResult, WORKER_TIMEOUT_MS, requestTerrain } from './terrainWorkerClient'

/**
 * One world's identity to the worker and the terrain: its seed, every setting that shapes it and what
 * was made there by hand (#542). `work` unsaid is what the world in the parameters is made with.
 */
export function terrainKey(seed: number, settings: TerrainSettings, work = handWork(settings)): string {
  return terrainKeys(seed, settings, work).worker
}

// The worker returns a site even on untouched ground. Once built, that ground can
// stay put while reseatWorldArch checks whether the sea actually moved the ring.
export function terrainKeys(seed: number, settings: TerrainSettings, work = handWork(settings)) {
  const ground = groundKey(seed, settings, work.sculpt, work.paths, null)
  const land = ground + scatterKey(work.scatter) + keepOutKey(work.keepOut)
  const worker = work.arch ? `${land}:arch ${archSeatKey(work.arch)}` : land
  return { worker, standing: work.arch && !hasHandWork(work) ? land : worker }
}

export interface BootTerrain {
  key: string
  /**
   * The worker, to keep for later worlds. Undefined is "none yet": this one was ended after a boot
   * timeout and the terrain makes another when it next needs one. Null is "never this visit": an
   * error event or a failed post showed a worker cannot run.
   */
  worker: Worker | null | undefined
  /** The world, or null when the terrain must generate it itself. Never rejects. */
  result: Promise<TerrainResult | null>
  /** Main thread clock when this request delivered ground, even if nobody was waiting yet. */
  readyMs?: number
  /** True once the worker has said anything at all. */
  heard(): boolean
  /**
   * This world is no longer wanted from the worker. An unanswered request is ended with its worker
   * and `result` becomes null; an idle worker is given back for the next world. Returns `worker`.
   */
  release(): Worker | null | undefined
}

/** A settled request: what the terrain's constructor takes. */
export type BootGround = Pick<BootTerrain, 'key' | 'worker'> & { result: TerrainResult | null; cover?: Promise<boolean> }

/**
 * `timeoutMs`: how long the worker may stay silent on this request (for tests; the game uses the default).
 * `idle`: a worker an earlier request has finished with.
 * `flight`: the player has picked different ground. Prepare its Fire sites during the dive.
 */
export function startBootTerrain(seed: number, timeoutMs = WORKER_TIMEOUT_MS, idle?: Worker, flight = false): BootTerrain | null {
  if (typeof Worker === 'undefined') return null
  let worker: Worker
  try { worker = idle ?? new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' }) } catch { return null }
  const settings = currentTerrainSettings(), work = handWork()
  let heard = false, open = true, end = () => {}
  worker.addEventListener('message', () => { heard = true }, { once: true })
  const ended = new Promise<null>(resolve => { end = () => resolve(null) })
  const boot: BootTerrain = {
    key: terrainKey(seed, settings, work), worker, result: Promise.resolve(null),
    heard: () => heard,
    release() {
      if (open) {
        open = false
        worker.terminate()
        boot.worker = undefined
        end()
      }
      return boot.worker
    },
  }
  // A shaped world is asked for with the unshaped one, which its reshapes are measured against.
  const answer = requestTerrain(worker, boot.key, seed, settings, timeoutMs, undefined, true, { ...work, made: true }, flight).then(result => {
    // Released: whatever became of the request, nobody is waiting for it.
    if (!open) return null
    open = false
    if ('data' in result) {
      boot.readyMs = performance.now()
      return result
    }
    if ('broken' in result) {
      // Either way this instance is ended: its job is abandoned and must not run on. An error is
      // "never this visit"; a timeout is only "none yet" and leaves no late answer behind.
      worker.terminate()
      if (result.dead === 'error') {
        console.warn('Terrain worker unavailable; generating on the main thread.', result.broken)
        boot.worker = null
      } else {
        console.warn('Terrain worker not ready for the first world; generating it on the main thread.', result.broken)
        boot.worker = undefined
      }
    } else console.warn('Terrain worker failed; generating on the main thread.', result.failed)
    return null
  })
  boot.result = Promise.race([answer, ended])
  return boot
}
