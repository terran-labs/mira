import type { TerrainData } from '../terrain/generate'
import { hasMarsOceans } from '../terrain/settings'

// The normal entry pays for the planner in the terrain worker only. When
// the page has to make the ground, load it before the synchronous build.
let planner: typeof import('./plan').finishRift | undefined

export async function prepareRiftFallback() {
  planner ??= (await import('./plan')).finishRift
}

export function finishRiftFallback(data: TerrainData, sea: number) {
  if (!hasMarsOceans(data.settings) || !planner) return
  const start = performance.now()
  planner(data, sea)
  try { performance.measure('mira:terrain Rift fallback', { start }) } catch { /* Older engines. */ }
}
