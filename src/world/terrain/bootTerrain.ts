/**
 * The first world's ground, asked of the terrain worker as soon as the world to open is known
 * (#866). It used to be generated on the main thread inside the terrain's constructor: over a
 * second on a desktop and several on a phone, with the page frozen, after the renderer and physics
 * had already been waited for. Asked for here, it is generated while those start.
 *
 * Nothing depends on it arriving. A worker that cannot run, fails or goes silent resolves to null,
 * and so does a result for settings that changed while it was at work; the terrain then generates
 * the world itself, as before.
 */
import { levelsDownTo } from './rtin/rtinMesh'
import { rtinFinest, rtinOn } from './rtin/rtinParams'
import { type TerrainSettings, currentTerrainSettings } from './settings'
import { type TerrainResult, requestTerrain } from './terrainWorkerClient'
import { rememberWorld } from './worldStore'

/** One world's identity to the worker and the terrain: its seed and every setting that shapes it. */
export function terrainKey(seed: number, settings: TerrainSettings): string { return `${seed | 0}:${JSON.stringify(settings)}` }

export interface BootTerrain {
  key: string
  /** The far chunk level the result's RTIN build was asked for. */
  rtinFinest: number
  /** The worker, to keep for later worlds; null once it is known not to work. */
  worker: Worker | null
  /** The world, or null when the terrain must generate it itself. Never rejects. */
  result: Promise<TerrainResult | null>
}

/** A settled request: what the terrain's constructor takes. */
export type BootGround = Omit<BootTerrain, 'result'> & { result: TerrainResult | null }

export function startBootTerrain(seed: number): BootTerrain | null {
  if (typeof Worker === 'undefined') return null
  let worker: Worker
  try { worker = new Worker(new URL('./terrainWorker.ts', import.meta.url), { type: 'module' }) } catch { return null }
  const settings = currentTerrainSettings()
  const finest = Number(rtinFinest.value) || 1
  const boot: BootTerrain = { key: terrainKey(seed, settings), rtinFinest: finest, worker, result: Promise.resolve(null) }
  boot.result = requestTerrain(worker, boot.key, seed, settings, undefined, rtinOn.value > 0.5 ? levelsDownTo(finest) : undefined, rememberWorld.value > 0.5).then(result => {
    if ('data' in result) return result
    if ('broken' in result) {
      console.warn('Terrain worker unavailable; generating on the main thread.', result.broken)
      worker.terminate()
      boot.worker = null
    } else console.warn('Terrain worker failed; generating on the main thread.', result.failed)
    return null
  })
  return boot
}

/** Wait for a boot request and hand over what the terrain's constructor needs. */
export async function settleBootTerrain(boot: BootTerrain | null): Promise<BootGround | undefined> {
  if (!boot) return undefined
  const result = await boot.result
  return { key: boot.key, rtinFinest: boot.rtinFinest, worker: boot.worker, result }
}
