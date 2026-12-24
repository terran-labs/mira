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
 * compile, so silence means slow far more often than dead. A boot request that times out falls
 * back alone and the worker stays for every later world; only an error event, which proves it
 * cannot run, gives it up. Its late answer comes back under a key no other request listens for.
 *
 * Only the ground is asked for, never the far chunks. Their level comes from the graphics level,
 * whose preset reaches the registry during game.init (QualityController.initialize, after the
 * adapter probe), later than this request. Chunks asked for here would be built at the registry's
 * default, the finest and dearest level, and thrown away on every device that plays below it. The
 * far terrain asks for them itself once the level is known, as it did before this change.
 */
import { type TerrainSettings, currentTerrainSettings } from './settings'
import { type TerrainResult, WORKER_TIMEOUT_MS, requestTerrain } from './terrainWorkerClient'
import { rememberWorld } from './worldStore'

/** One world's identity to the worker and the terrain: its seed and every setting that shapes it. */
export function terrainKey(seed: number, settings: TerrainSettings): string { return `${seed | 0}:${JSON.stringify(settings)}` }

export interface BootTerrain {
  key: string
  /** The worker, to keep for later worlds; null only once an error event has shown it cannot run. */
  worker: Worker | null
  /** The world, or null when the terrain must generate it itself. Never rejects. */
  result: Promise<TerrainResult | null>
}

/** A settled request: what the terrain's constructor takes. */
export type BootGround = Omit<BootTerrain, 'result'> & { result: TerrainResult | null }

/**
 * The boot request's key on the wire. A boot request that timed out may still be answered much
 * later; under the world's own key that answer could be taken by a later request for the same
 * world, which asked for far chunks and would get a world without them. Nothing else ever
 * listens for this one.
 */
const bootWireKey = (key: string) => `boot:${key}`

/** `timeoutMs`: how long the worker may stay silent on this request (for tests; the game uses the default). */
export function startBootTerrain(seed: number, timeoutMs = WORKER_TIMEOUT_MS): BootTerrain | null {
  if (typeof Worker === 'undefined') return null
  let worker: Worker
  try { worker = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' }) } catch { return null }
  const settings = currentTerrainSettings()
  const boot: BootTerrain = { key: terrainKey(seed, settings), worker, result: Promise.resolve(null) }
  // Remember the last world (#872): this ground-only request is answered from any kept copy of
  // the same world, without that copy's far chunks (worldStore.ts).
  boot.result = requestTerrain(worker, bootWireKey(boot.key), seed, settings, timeoutMs, undefined, rememberWorld.value > 0.5).then(result => {
    if ('data' in result) return result
    if ('broken' in result) {
      if (result.dead === 'error') {
        console.warn('Terrain worker unavailable; generating on the main thread.', result.broken)
        worker.terminate()
        boot.worker = null
      } else {
        // Slow, not broken: this world is generated on the main thread, the worker is kept.
        console.warn('Terrain worker not ready for the first world; generating it on the main thread.', result.broken)
      }
    } else console.warn('Terrain worker failed; generating on the main thread.', result.failed)
    return null
  })
  return boot
}

/** Wait for a boot request and hand over what the terrain's constructor needs. */
export async function settleBootTerrain(boot: BootTerrain | null): Promise<BootGround | undefined> {
  if (!boot) return undefined
  const result = await boot.result
  return { key: boot.key, worker: boot.worker, result }
}
