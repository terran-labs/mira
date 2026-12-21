/**
 * Paints planet maps off the main thread. Generating an island and painting its map takes
 * 65 to 84 ms on a desktop and several times that on a phone: here it can never hold up a
 * tap or a frame. One request at a time, answered with the pixels as a transferred buffer.
 */
import '../../core/clientDefaults'
import type { ParamValue } from '../../../shared/params'
import { paintPlanetMap } from '../../world/planetMap'

interface Request {
  key: string; id: string; seed: number; width: number; height: number; overrides?: Record<string, ParamValue>
  /** Also paint the half-size ground height (planetMap.ts PlanetRelief, #747). */
  relief?: boolean
}
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void }
scope.onmessage = event => {
  const { key, id, seed, width, height, overrides, relief } = event.data
  const map = paintPlanetMap(id, seed, width, height, overrides, undefined, relief === true)
  const transfer: Transferable[] = [map.data.buffer]
  if (map.relief) transfer.push(map.relief.data.buffer)
  scope.postMessage({ key, width: map.width, height: map.height, site: map.site, data: map.data, ...(map.relief ? { relief: map.relief } : {}) }, transfer)
}
