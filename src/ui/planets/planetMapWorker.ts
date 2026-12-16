/**
 * Paints planet maps off the main thread. Generating an island and painting its map takes
 * 65 to 84 ms on a desktop and several times that on a phone: here it can never hold up a
 * tap or a frame. One request at a time, answered with the pixels as a transferred buffer.
 */
import '../../core/clientDefaults'
import type { ParamValue } from '../../../shared/params'
import { DESERT_STUDY_TERRAIN } from '../../core/desertStudy'
import { paintCombinedDesertMap, paintPlanetMap } from '../../world/planetMap'

interface Request { key: string; id: string; seed: number; width: number; height: number; overrides?: Record<string, ParamValue>; terrainMode?: typeof DESERT_STUDY_TERRAIN }
const scope = self as unknown as { onmessage: ((event: MessageEvent<Request>) => void) | null; postMessage(message: unknown, transfer: Transferable[]): void }
scope.onmessage = event => {
  const { key, id, seed, width, height, overrides, terrainMode } = event.data
  if (terrainMode !== undefined && (!import.meta.env.DEV || terrainMode !== DESERT_STUDY_TERRAIN)) {
    throw new Error('The requested map mode is unavailable.')
  }
  const map = import.meta.env.DEV && terrainMode === DESERT_STUDY_TERRAIN
    ? paintCombinedDesertMap(seed, width, height)
    : paintPlanetMap(id, seed, width, height, overrides)
  scope.postMessage({ key, width: map.width, height: map.height, site: map.site, data: map.data }, [map.data.buffer])
}
