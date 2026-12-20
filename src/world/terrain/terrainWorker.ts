/**
 * Generates a world's terrain off the main thread: 100 ms on a fast desktop, several times
 * that on a phone, which would otherwise be one frozen frame while entering a world.
 * Generation is pure (a seed and settings in, arrays out), so the result is the same as the
 * main thread's. One request at a time, answered with the arrays transferred.
 */
import { generateTerrain } from './generate'
import { sealSeam } from './sampler'
import type { TerrainSettings } from './settings'
import { buildRtinChunks } from './rtin/rtinMesh'
import { type RtinRequest, rtinTransfers } from './rtin/rtinWorkerClient'

interface Request { kind?: undefined; key: string; seed: number; settings: TerrainSettings }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request | RtinRequest>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }
scope.onmessage = event => {
  // A world's far RTIN chunks (#762, rtin/rtinWorkerClient.ts): heights in, meshes out.
  if (event.data.kind === 'rtin') {
    const r = event.data
    try {
      const rtin = buildRtinChunks(r, r.levels, r.holes)
      scope.postMessage({ key: r.key, rtin }, rtinTransfers(rtin))
    } catch (error) {
      scope.postMessage({ key: r.key, error: String(error) })
    }
    return
  }
  const { key, seed, settings } = event.data
  try {
    const start = performance.now()
    const data = generateTerrain(seed, settings)
    const seam = sealSeam(data)
    const ms = performance.now() - start
    const transfer: Transferable[] = [data.heights.buffer, data.volcanic.buffer, data.roadDist.buffer, data.trees.buffer]
    if (data.treeOriginalSlots) transfer.push(data.treeOriginalSlots.buffer)
    scope.postMessage({ key, data, seam, ms }, transfer)
  } catch (error) {
    scope.postMessage({ key, error: String(error) })
  }
}
