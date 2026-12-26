import { afterEach, describe, expect, it, vi } from 'vitest'
import { LOOK_MIRE } from '../../src/world/terrain/SucculentGroves'

let shouldFail = true
let loadAttempts = 0

vi.mock('../../src/world/terrain/mireFlora/grove', () => {
  loadAttempts++
  if (shouldFail) throw new TypeError('Failed to fetch dynamically imported module: grove')
  return {
    prepareGrove: function* () { return null },
    createGroveSteps: function* () { return {
      floraSprings: [],
      springPlantCount: 0,
      colliderCount: () => 0,
      syncColliders: () => {},
      stepSprings: () => {},
      precompileMeshes: function* () {},
      update: () => {},
      dispose: () => {},
    } },
  }
})

import { MireFlora } from '../../src/world/terrain/mireFlora/MireFlora'

describe('MireFlora offline dynamic import resilience', () => {
  afterEach(() => {
    shouldFail = true
    loadAttempts = 0
    vi.restoreAllMocks()
  })

  it('catches offline import failures with zero unhandled rejections and retries after cooldown', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {})
    process.on('unhandledRejection', onUnhandled)
    try {
      const flora = new MireFlora(
        {} as never,
        { data: { settings: { look: LOOK_MIRE } } } as never,
        { position: { x: 0, y: 0, z: 0 } } as never,
        () => true,
        () => [],
        () => 0,
        () => 1,
      )
      flora.prepareCoveredDraw()
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(unhandled).toHaveLength(0)
      expect(loadAttempts).toBe(1)
      expect(warnSpy).toHaveBeenCalledTimes(1)

      // Within the 5s retry cooldown, per-frame update does not spam failing imports.
      flora.update(0.016)
      await new Promise(resolve => setTimeout(resolve, 10))
      expect(loadAttempts).toBe(1)
      expect(unhandled).toHaveLength(0)

      flora.dispose()
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
