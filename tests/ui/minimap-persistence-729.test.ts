import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import {
  MINIMAP_LAYERS_STORAGE_KEY,
  loadMinimapLayerPrefs,
  mapCutaway,
  mapLandmarks,
  mapNorthUp,
  mapSanctums,
  mapSurface,
  mapWildlife,
  persistMinimapLayers,
  saveMinimapLayerPrefs,
} from '../../src/ui/minimapLayers'

function memoryStorage() {
  const data = new Map<string, string>()
  return {
    data,
    getItem: (k: string) => data.get(k) ?? null,
    setItem: (k: string, v: string) => { data.set(k, v) },
    removeItem: (k: string) => { data.delete(k) },
  }
}

const touched = [mapCutaway, mapWildlife, mapNorthUp, mapLandmarks.inland, mapSurface.roads, mapSanctums]

afterEach(() => {
  for (const p of touched) params.set(p.def.id, p.def.default)
})

describe('minimap visibility persistence (#729)', () => {
  it('persists local toggles, restores them on reload, and prunes defaults back to empty', () => {
    const store = memoryStorage()
    const stop = persistMinimapLayers(store)
    try {
      params.set(mapCutaway.def.id, false, 'local')
      params.set(mapWildlife.def.id, false, 'local')
      params.set(mapNorthUp.def.id, true, 'local')
      params.set(mapLandmarks.inland.def.id, false, 'local')
      params.set(mapSurface.roads.def.id, false, 'local')

      const saved = JSON.parse(store.getItem(MINIMAP_LAYERS_STORAGE_KEY)!)
      expect(saved).toEqual({
        'hud.mapCutaway': false,
        'hud.mapWildlife': false,
        'hud.mapNorthUp': true,
        'hud.mapInland': false,
        'hud.mapRoads': false,
      })

      // Reset in-memory params to defaults as a fresh page reload would.
      for (const p of touched) params.set(p.def.id, p.def.default, 'remote')
      expect(mapCutaway.value).toBe(true)
      expect(mapNorthUp.value).toBe(false)

      loadMinimapLayerPrefs(store)
      expect(mapCutaway.value).toBe(false)
      expect(mapWildlife.value).toBe(false)
      expect(mapNorthUp.value).toBe(true)
      expect(mapLandmarks.inland.value).toBe(false)
      expect(mapSurface.roads.value).toBe(false)

      // Returning every switch to its default clears storage cleanly.
      params.set(mapCutaway.def.id, true, 'local')
      params.set(mapWildlife.def.id, true, 'local')
      params.set(mapNorthUp.def.id, false, 'local')
      params.set(mapLandmarks.inland.def.id, true, 'local')
      params.set(mapSurface.roads.def.id, true, 'local')
      expect(store.getItem(MINIMAP_LAYERS_STORAGE_KEY)).toBeNull()
    } finally {
      stop()
    }
  })

  it('never persists admin-only sanctum switches and ignores non-local changes or broken JSON', () => {
    const store = memoryStorage()
    const stop = persistMinimapLayers(store)
    try {
      params.set(mapSanctums.def.id, false, 'local')
      params.set(mapCutaway.def.id, false, 'remote') // non-local
      expect(store.getItem(MINIMAP_LAYERS_STORAGE_KEY)).toBeNull()

      store.setItem(MINIMAP_LAYERS_STORAGE_KEY, '{bad json')
      expect(() => loadMinimapLayerPrefs(store)).not.toThrow()

      store.setItem(MINIMAP_LAYERS_STORAGE_KEY, JSON.stringify({ 'hud.mapSanctums': false, 'hud.mapCutaway': 'nope' }))
      params.set(mapSanctums.def.id, true)
      params.set(mapCutaway.def.id, true)
      loadMinimapLayerPrefs(store)
      expect(mapSanctums.value).toBe(true)
      expect(mapCutaway.value).toBe(true)

      saveMinimapLayerPrefs(store)
      expect(store.getItem(MINIMAP_LAYERS_STORAGE_KEY)).toBeNull()
    } finally {
      stop()
    }
  })
})
