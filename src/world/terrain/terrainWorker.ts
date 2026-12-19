/**
 * Generates a world's terrain off the main thread: 100 ms on a fast desktop, several times
 * that on a phone, which would otherwise be one frozen frame while entering a world.
 * Generation is pure (a seed and settings in, arrays out), so the result is the same as the
 * main thread's. One request at a time, answered with the arrays transferred.
 *
 * It also lays out and meshes rock bricks (#762, rock/brickWorker.ts): a `rockLayout` or
 * `rockBrick` request carries its own copy of the grid, so it needs no world from an earlier one.
 */
import { generateTerrain } from './generate'
import { answerRockRequest, isRockBrickRequest, type RockBrickRequest, type RockLayoutRequest } from './rock/brickWorker'
import { sealSeam } from './sampler'
import type { TerrainSettings } from './settings'

interface Request { key: string; seed: number; settings: TerrainSettings }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request | RockBrickRequest | RockLayoutRequest>) => void) | null; postMessage(message: unknown, transfer?: Transferable[]): void }
scope.onmessage = event => {
  if (isRockBrickRequest(event.data)) {
    try {
      const { reply, transfer } = answerRockRequest(event.data)
      scope.postMessage(reply, transfer)
    } catch (error) {
      scope.postMessage({ key: event.data.key, error: String(error) })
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
