import type { Study } from './planetTerrain'
import type { SpaceBaseSiteRequest } from './spaceBasesTerrain'

export interface LabTerrainRequest {
  kind: 'labTerrain'
  request: Study | SpaceBaseSiteRequest
}

/** Each workbench owns its worker and cached ground. Only the compiled generator is shared. */
export function createPlanetWorker(): Worker {
  return new Worker(new URL('../../world/terrain/terrainWorker.ts', import.meta.url), { type: 'module' })
}

export function requestLabTerrain(worker: Worker, request: LabTerrainRequest['request']): void {
  worker.postMessage({ kind: 'labTerrain', request } satisfies LabTerrainRequest)
}
