/**
 * Regression guard (#408): NO vehicle class may define `drawCoveredGear`, which collides with
 * `System.drawCoveredGear(draw: () => void)` in `Game.warmEntry()` (owned by `weapons/warm.ts`'s
 * `GearWarm`). Previously `Jet.drawCoveredGear(deploy, draw)` threw `TypeError: draw is not a
 * function` on every Jet entry, and `Omega.drawCoveredGear(draw)` silently shadowed `GearWarm`.
 */
import { describe, expect, it } from 'vitest'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { Jet } from '../../src/vehicles/Jet'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { Cyber } from '../../src/vehicles/cyber/Cyber'
import { Omega } from '../../src/vehicles/omega/Omega'
import { Rey } from '../../src/vehicles/rey/Rey'

describe('Vehicle covered entry warm-up System hook isolation (#408)', () => {
  it.each([
    ['MiraBuggy', MiraBuggy],
    ['Jet', Jet],
    ['Hovercraft', Hovercraft],
    ['Cyber', Cyber],
    ['Omega', Omega],
    ['Rey', Rey],
  ] as const)('%s does not define drawCoveredGear and cannot shadow GearWarm in Game.systems', (_name, Cls) => {
    expect('drawCoveredGear' in Cls.prototype).toBe(false)
  })

  it('exposes explicit non-colliding warm hooks on Jet and Omega', () => {
    expect(typeof Jet.prototype.drawCoveredLandingGear).toBe('function')
    expect(typeof Omega.prototype.drawCoveredRunningGear).toBe('function')
  })
})
