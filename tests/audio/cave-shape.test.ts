/** Caves that sound like their shape (#870): the echoes follow the dimensions, and stay finite. */
import { describe, expect, it } from 'vitest'
import { SHAPE_DELAY_MAX, SHAPE_DELAY_MIN, caveShapeMoved, caveShapeTaps } from '../../src/audio/caveShape'
import { caveShapeEcho } from '../../src/audio/params'

describe('cave shape echoes', () => {
  // Bug caught: the experiment reaching players before the owner has heard it.
  it('is off by default', () => { expect(caveShapeEcho.def.default).toBe(false) })
  // Bug caught: a tunnel and a hall given the same echo, which is what the experiment replaces.
  it('times each echo from its own dimension', () => {
    const tunnel = { ...caveShapeTaps({ wide: 7, high: 5, long: 90 }) }
    const hall = { ...caveShapeTaps({ wide: 40, high: 22, long: 50 }) }
    expect(tunnel.wide).toBeCloseTo(14 / 343, 5)
    expect(hall.high).toBeCloseTo(44 / 343, 5)
    expect(tunnel.wide).toBeLessThan(hall.wide)
    expect(tunnel.long).toBeGreaterThan(hall.long)
    // Near walls flutter longer and brighter than far ones.
    expect(tunnel.wideFb).toBeGreaterThan(hall.wideFb)
    expect(tunnel.wideHz).toBeGreaterThan(hall.wideHz)
  })
  // Bug caught: a feedback of 1 or more, which never dies away, or a delay outside what the node holds.
  it('stays stable and in range for any measurement', () => {
    for (const d of [0, 0.5, 3, 30, 400, 1e6, NaN, -5, Infinity]) {
      const t = caveShapeTaps({ wide: d, high: d, long: d })
      for (const time of [t.wide, t.high, t.long]) { expect(time).toBeGreaterThanOrEqual(SHAPE_DELAY_MIN); expect(time).toBeLessThanOrEqual(SHAPE_DELAY_MAX) }
      for (const fb of [t.wideFb, t.highFb, t.longFb]) { expect(fb).toBeGreaterThan(0); expect(fb).toBeLessThan(0.7) }
      for (const hz of [t.wideHz, t.highHz, t.longHz]) expect(Number.isFinite(hz) && hz > 500).toBe(true)
    }
  })
  it('swaps banks for a change you could hear and not for a wobble', () => {
    const a = { wide: 8, high: 5, long: 60 }
    expect(caveShapeMoved(a, { wide: 8.5, high: 5.2, long: 63 })).toBe(false)
    expect(caveShapeMoved(a, { wide: 20, high: 5, long: 60 })).toBe(true)
    expect(caveShapeMoved(a, { wide: 8, high: 12, long: 60 })).toBe(true)
  })
})
