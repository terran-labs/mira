import { describe, expect, it } from 'vitest'
import { Galaxy } from '../../src/ui/galaxy/Galaxy'

describe('Galaxy.clockHold', () => {
  it('snaps clock to orbitClock when enabled so orbits stay in place instead of jumping forward', () => {
    const galaxy: Galaxy = Object.assign(Object.create(Galaxy.prototype), {
      clock: 500,
      orbitClock: 420,
      spinClock: 450,
    })

    expect(galaxy.clockHold).toBe(false)
    galaxy.clockHold = true
    expect(galaxy.clockHold).toBe(true)
    expect(galaxy['clock']).toBe(420)

    // Explicit seeks after enabling clockHold still take effect and are not overwritten by re-setting true.
    galaxy['clock'] = 0
    galaxy.clockHold = true
    expect(galaxy['clock']).toBe(0)

    galaxy.clockHold = false
    expect(galaxy.clockHold).toBe(false)
  })
})
