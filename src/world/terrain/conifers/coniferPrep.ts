/**
 * Main-thread side of the tree prep worker (issue 762). The terrain's prepare step starts it for an
 * Alpine world (ProceduralTerrain.prepare), alongside the terrain worker; the rebuild waits for it,
 * briefly, before planting the trees. Whatever it has not delivered by then is done on the main
 * thread exactly as before, so a missing or slow worker only costs the old startup time.
 */
import type { AtlasLevels } from './coniferAtlas'
import type { RawMesh } from './coniferTree'

type Variants = { base: RawMesh; detail: RawMesh | null; far?: RawMesh | null; picture?: RawMesh }[]
interface Result { deep: boolean; levels: AtlasLevels; variants: Variants; paintMs: number; growMs: number }

let job: { deep: boolean; done: Promise<void>; result?: Result; settled?: boolean } | undefined
/** Past this the planting stops waiting for the worker and does the work itself. */
const PREP_DEADLINE_MS = 10_000
/** What the last prep took in the worker, for the startup log. */
export const conifersPrepTiming: { paintMs?: number; growMs?: number; fromWorker: { atlas: boolean; variants: boolean } } = { fromWorker: { atlas: false, variants: false } }

/** Start painting and growing in a worker, once per session and crown style. Resolves when done or failed. */
export function prefetchConiferPrep(deep: boolean): Promise<void> {
  if (job && job.deep === deep) return job.done
  if (typeof Worker === 'undefined') return Promise.resolve()
  let worker: Worker
  try {
    worker = new Worker(new URL('./coniferPrepWorker.ts', import.meta.url), { type: 'module' })
  } catch (error) {
    console.warn('[conifers] prep worker could not start; trees grow on the main thread.', error)
    return Promise.resolve()
  }
  console.info(`[conifers] prep worker started (${deep ? 'layered' : 'plain'} crowns)`)
  const current: NonNullable<typeof job> = { deep, done: Promise.resolve() }
  const started = performance.now()
  current.done = new Promise<void>(settle => {
    const resolve = () => { current.settled = true; settle() }
    setTimeout(resolve, PREP_DEADLINE_MS)
    worker.onmessage = (event: MessageEvent<Result>) => {
      current.result = event.data
      conifersPrepTiming.paintMs = event.data.paintMs
      conifersPrepTiming.growMs = event.data.growMs
      // Field evidence: a result that arrives after the planting is simply unused.
      console.info(`[conifers] prep worker done ${Math.round(performance.now() - started)} ms after start `
        + `(paint ${Math.round(event.data.paintMs)} ms, grow ${Math.round(event.data.growMs)} ms)`)
      worker.terminate()
      resolve()
    }
    worker.onerror = event => {
      console.warn('[conifers] prep worker failed; trees grow on the main thread.', event.message)
      worker.terminate()
      resolve()
    }
  })
  worker.postMessage({ deep })
  job = current
  return current.done
}

/** The worker's atlas levels, once; null if they are not here (paint on the main thread). */
export function takePreparedAtlas(): AtlasLevels | null {
  const levels = job?.result?.levels
  if (!levels || !job?.result) return null
  job.result.levels = undefined as unknown as AtlasLevels
  conifersPrepTiming.fromWorker.atlas = true
  return levels
}

/** The worker's grown variants for this crown style, once; null if they are not here. */
export function takePreparedVariants(deep: boolean): Variants | null {
  const result = job?.result
  if (!result || result.deep !== deep || !result.variants) return null
  const variants = result.variants
  result.variants = undefined as unknown as Variants
  conifersPrepTiming.fromWorker.variants = true
  return variants
}

/** True while a worker for this crown style is still working and inside its deadline: the planting may wait for it. */
export function conifersPrepPending(deep: boolean): boolean {
  return !!job && job.deep === deep && !job.settled && !job.result
}
