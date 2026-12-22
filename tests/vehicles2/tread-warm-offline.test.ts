import { afterEach, describe, expect, it, vi } from 'vitest'

let shouldFail = true
let calls: string[] = []

function makeFailingFactory(name: string) {
  return () => {
    calls.push(name)
    if (shouldFail) throw new TypeError(`Failed to fetch dynamically imported module: ${name}`)
    return {}
  }
}

vi.mock('../../src/vehicles/cyber/behemothWheel', makeFailingFactory('cyber/behemothWheel'))
vi.mock('../../src/vehicles/omega/omegaChassis', makeFailingFactory('omega/omegaChassis'))
vi.mock('../../src/vehicles/omega/stockBase', makeFailingFactory('omega/stockBase'))
vi.mock('../../src/vehicles/omega/behemothWheel', makeFailingFactory('omega/behemothWheel'))
vi.mock('../../src/vehicles/omega/omegaWheels', makeFailingFactory('omega/omegaWheels'))
vi.mock('../../src/vehicles/tracks/stockTrackPod', makeFailingFactory('tracks/stockTrackPod'))

import { prefetchAlternateTreadModules } from '../../src/vehicles/treadWarm'

describe('prefetchAlternateTreadModules offline safety', () => {
  afterEach(() => {
    shouldFail = true
    calls = []
  })

  it('emits zero unhandled rejections when dynamic imports fail offline and allows retry once online', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)
    try {
      shouldFail = true
      prefetchAlternateTreadModules(['cyber', 'omega'])
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(unhandled).toHaveLength(0)
      expect(calls.length).toBeGreaterThanOrEqual(1)

      // Subsequent call after coming back online still executes without throwing or leaking rejections.
      vi.resetModules()
      shouldFail = false
      calls = []
      const fresh = await import('../../src/vehicles/treadWarm')
      fresh.prefetchAlternateTreadModules(['cyber', 'omega'])
      await new Promise(resolve => setTimeout(resolve, 25))
      expect(unhandled).toHaveLength(0)
      expect(calls.length).toBeGreaterThanOrEqual(6)
    } finally {
      process.off('unhandledRejection', onUnhandled)
    }
  })
})
