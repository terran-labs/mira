/**
 * Regression test: `Jet` must not expose a 2-argument `drawCoveredGear` method that collides with
 * `System.drawCoveredGear(draw: () => void)` in `Game.warmEntry()`, which previously crashed
 * covered entry warm-up with `TypeError: draw is not a function` on every Jet world entry.
 */
import { describe, expect, it } from 'vitest'
import { Jet } from '../../src/vehicles/Jet'

describe('Jet covered entry warm-up contract', () => {
  it('uses drawCoveredLandingGear instead of colliding with System.drawCoveredGear', () => {
    expect('drawCoveredGear' in Jet.prototype).toBe(false)
    expect(typeof Jet.prototype.drawCoveredLandingGear).toBe('function')
  })
})
