import type { TerrainData } from './generate'
import { terrainSnowHeight } from './alpineIce'
import { zoneTop } from './elevationZones'
import { alpineRevision } from './settings'

/** Where snow lies on this world: rocks are coloured by it, so they are remade when it moves (#542). */
export const snowKey = (data: TerrainData): string =>
  `${terrainSnowHeight(data)}|${alpineRevision(data.settings) >= 1 ? zoneTop(data) : 0}`
