/**
 * Asking the terrain worker (terrainWorker.ts) for a world's far RTIN chunks (#762, rtinMesh.ts),
 * so a phone pays nothing for them on the main thread while entering a world. Every way it can fail
 * ends in null, and the caller builds on the main thread instead, as terrainWorkerClient.ts does.
 */
import type { TerrainData } from '../generate'
import type { TerrainWorkerLike } from '../terrainWorkerClient'
import type { RtinBuild } from './rtinMesh'

export interface RtinRequest {
  kind: 'rtin'
  key: string
  heights: Float32Array
  resolution: number
  cell: number
  size: number
  levels: number[]
  /** Cells an inset draws itself (terrainInsets.ts insetHoleCells), or null. */
  holes: Uint8Array | null
}
type Reply = { key: string; rtin?: RtinBuild; error?: string }

/** Long enough for a slow phone (about 1 s at load in emulation); short enough not to hold a world. */
export const RTIN_WORKER_TIMEOUT_MS = 8000

/** Every buffer a build holds, to transfer rather than copy. */
export function rtinTransfers(build: RtinBuild): ArrayBuffer[] {
  const out: ArrayBuffer[] = []
  for (const c of build.chunks) for (const l of c.levels) out.push(l.positions.buffer as ArrayBuffer, l.frame.buffer as ArrayBuffer, l.indices.buffer as ArrayBuffer)
  return out
}

/** Ask for one world's chunks. Resolves with the build, or null on any failure. Never rejects. */
export function requestRtin(worker: TerrainWorkerLike, key: string, data: Pick<TerrainData, 'heights' | 'resolution' | 'cell' | 'size'>, levels: readonly number[],
  holes: Uint8Array | null, timeoutMs = RTIN_WORKER_TIMEOUT_MS): Promise<RtinBuild | null> {
  return new Promise(resolve => {
    let timer: ReturnType<typeof setTimeout> | undefined
    const finish = (result: RtinBuild | null, why?: string) => {
      clearTimeout(timer)
      worker.removeEventListener('message', onMessage); worker.removeEventListener('error', onError); worker.removeEventListener('messageerror', onError)
      if (!result) console.warn('Far terrain: worker build failed; building on the main thread.', why)
      resolve(result)
    }
    const onMessage = (event: Event) => {
      const reply = (event as MessageEvent<Reply>).data
      if (!reply || reply.key !== key) return
      finish(reply.rtin ?? null, reply.error)
    }
    const onError = (event: Event) => finish(null, (event as ErrorEvent).message || event.type)
    worker.addEventListener('message', onMessage); worker.addEventListener('error', onError); worker.addEventListener('messageerror', onError)
    timer = setTimeout(() => finish(null, `no answer in ${timeoutMs} ms`), timeoutMs)
    // A copy of the heights goes over (transferred): the world keeps its own.
    const heights = data.heights.slice()
    const holesCopy = holes ? holes.slice() : null
    const request: RtinRequest = { kind: 'rtin', key, heights, resolution: data.resolution, cell: data.cell, size: data.size, levels: [...levels], holes: holesCopy }
    const transfer: Transferable[] = [heights.buffer]
    if (holesCopy) transfer.push(holesCopy.buffer)
    try {
      (worker as unknown as { postMessage(m: unknown, t: Transferable[]): void }).postMessage(request, transfer)
    } catch (error) { finish(null, String(error)) }
  })
}
