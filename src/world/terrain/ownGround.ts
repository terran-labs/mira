/**
 * The ground made by the page itself, because the terrain worker could not or did not (#1435).
 *
 * The same world as the worker's (terrainWorker.ts), to the last byte, given back in the same shape
 * so that it is taken by the same door (ProceduralTerrain.adoptWorkerGround). It comes in pieces of
 * a few milliseconds. It used to come in one: a worker that said nothing for a moment cost a page
 * frozen for ten seconds, on the machine least able to pay for it.
 */
import type { SliceStep } from '../../core/sliced'
import { realHoleOpeningSteps } from './caves/realHoles'
import { generateTerrainSteps } from './generate'
import { sealSeam } from './sampler'
import type { TerrainSettings } from './settings'
import type { TerrainResult } from './terrainWorkerClient'

export function* ownGroundSteps(seed: number, settings: TerrainSettings): Generator<SliceStep, TerrainResult> {
  const job = pieces(seed, settings)
  // The work alone, without the lobby's frames between: what the Diagnostics report says it took.
  let ms = 0
  for (;;) {
    const from = performance.now()
    const step = job.next()
    ms += performance.now() - from
    if (step.done) return { ...step.value, ms, by: 'main' }
    yield step.value
  }
}

function* pieces(seed: number, settings: TerrainSettings): Generator<SliceStep, Pick<TerrainResult, 'data' | 'seam'>> {
  const data = yield* generateTerrainSteps(seed, settings)
  yield
  const seam = sealSeam(data)
  yield
  yield* realHoleOpeningSteps(data)
  return { data, seam }
}
