import { describe, expect, it } from 'vitest'
import { SeaWake, WAKE_LEAN_MOST, WAKE_SPAN, type WakeMover } from '../../src/world/terrain/seaWake'
import { waterPlantWake } from '../../shared/previewParams'
import { benthicSolid, STONY_REEF_KINDS } from '../../src/world/terrain/benthic'

// Issue 465: what a player would see go wrong. A wide hull passing through fronds it should part, a
// second vehicle bending nothing, plants snapping upright the frame a vehicle leaves, and a lean
// that is not a number.
const DT = 1 / 60
const hull = (x: number, z: number, vx = 0, vz = 0, halfWidth = 1.1, halfLength = 2.5): WakeMover =>
  ({ x, y: -6, z, vx, vy: 0, vz, fx: 0, fz: -1, halfLength, halfWidth, halfHeight: 1, w: 1 })
const size = (v: { x: number; z: number }) => Math.hypot(v.x, v.z)
/** Hold a hull still for a second. */
function rest(wake: SeaWake, movers: WakeMover[]): void { for (let i = 0; i < 60; i++) wake.update(DT, 0, 0, movers, movers.length) }

describe('the wake in the sea\'s plants', () => {
  it('parts plants out from both sides of a resting hull', () => {
    const wake = new SeaWake()
    rest(wake, [hull(0, 0)])
    expect(wake.leanAt(3, 0).x).toBeGreaterThan(0.2)
    expect(wake.leanAt(-3, 0).x).toBeLessThan(-0.2)
    expect(wake.touchAt(3, 0)).toBe(-6)
  })

  it('reaches as far as the hull is wide: a broad hull bends plants a narrow one leaves standing', () => {
    const narrow = new SeaWake(), broad = new SeaWake()
    rest(narrow, [hull(0, 0, 0, 0, 0.6)]); rest(broad, [hull(0, 0, 0, 0, 3.5)])
    expect(size(narrow.leanAt(7, 0))).toBe(0)
    expect(size(broad.leanAt(7, 0))).toBeGreaterThan(0.05)
    // And along its length: a point beside the tail of a long hull, which a point reading would miss.
    const long = new SeaWake()
    rest(long, [hull(0, 0, 0, 0, 1.1, 9)])
    expect(size(long.leanAt(2.5, 7))).toBeGreaterThan(0.3)
  })

  it('answers every mover, not the first', () => {
    const wake = new SeaWake()
    rest(wake, [hull(-20, 0), hull(20, 5)])
    expect(size(wake.leanAt(-17, 0))).toBeGreaterThan(0.2)
    expect(size(wake.leanAt(23, 5))).toBeGreaterThan(0.2)
  })

  it('remembers: plants stay bent when the hull has gone, swing back past upright and come to rest', () => {
    const wake = new SeaWake()
    rest(wake, [hull(0, 0)])
    const pushed = wake.leanAt(3, 0).x
    wake.update(DT, 0, 0, [], 0)
    // The frame after it leaves they are still leaning.
    expect(wake.leanAt(3, 0).x).toBeGreaterThan(pushed * 0.8)
    let swungBack = false
    for (let i = 0; i < 60 * 40; i++) {
      wake.update(DT, 0, 0, [], 0)
      const lean = wake.leanAt(3, 0)
      expect(Number.isFinite(lean.x + lean.z)).toBe(true)
      expect(size(lean)).toBeLessThanOrEqual(WAKE_LEAN_MOST + 1e-5)
      if (lean.x < 0) swungBack = true
    }
    expect(swungBack).toBe(true)
    expect(wake.hasActive).toBe(false)
    expect(size(wake.leanAt(3, 0))).toBe(0)
  })

  it('sweeps plants along with a moving hull', () => {
    const wake = new SeaWake()
    // Heading and travelling north (-z) at 8 m/s.
    for (let i = 0; i < 90; i++) { const z = -i * 8 * DT; const m = hull(0, z, 0, -8); wake.update(DT, 0, z, [m], 1) }
    const z = -89 * 8 * DT
    expect(wake.leanAt(2.5, z).z).toBeLessThan(-0.1)
    expect(wake.leanAt(2.5, z).x).toBeGreaterThan(0)
  })

  it('a blast throws plants out from it, a gust sweeps them along it, and a pull draws them in', () => {
    const blast = new SeaWake()
    blast.update(DT, 0, 0, [], 0)
    expect(blast.blast(0, -5, 0, 12, 1)).toBeGreaterThan(0)
    for (let i = 0; i < 20; i++) blast.update(DT, 0, 0, [], 0)
    expect(blast.leanAt(4, 0).x).toBeGreaterThan(0.1)
    expect(blast.leanAt(0, -4).z).toBeLessThan(-0.1)
    expect(size(blast.leanAt(30, 0))).toBe(0)

    const gust = new SeaWake()
    gust.update(DT, 0, 0, [], 0)
    gust.gust(0, -5, 0, 1, 0, 20, Math.cos(0.5), 1)
    for (let i = 0; i < 20; i++) gust.update(DT, 0, 0, [], 0)
    expect(gust.leanAt(8, 0).x).toBeGreaterThan(0.1)
    expect(size(gust.leanAt(-8, 0))).toBe(0)
    expect(size(gust.leanAt(0, 8))).toBe(0)

    const pull = new SeaWake()
    pull.update(DT, 0, 0, [], 0)
    pull.gust(0, -5, 0, 1, 0, 20, Math.cos(0.5), -1)
    for (let i = 0; i < 20; i++) pull.update(DT, 0, 0, [], 0)
    expect(pull.leanAt(8, 0).x).toBeLessThan(-0.1)

    const poke = new SeaWake()
    poke.update(DT, 0, 0, [], 0)
    poke.impulse(5, -5, 5, 0, 1, 1)
    for (let i = 0; i < 20; i++) poke.update(DT, 0, 0, [], 0)
    expect(poke.leanAt(5, 5).z).toBeGreaterThan(0.1)
  })

  it('takes nothing that is not a number, and forgets what leaves its window', () => {
    const wake = new SeaWake()
    wake.update(DT, 0, 0, [{ ...hull(0, 0), x: NaN }, { ...hull(0, 0), halfWidth: Infinity }], 2)
    expect(wake.blast(NaN, 0, 0, 5, 1)).toBe(0)
    expect(wake.gust(0, 0, 0, 0, 0, 5, 0.5, 1)).toBe(0)
    expect(wake.impulse(0, 0, 0, 1, 0, NaN)).toBe(0)
    expect(wake.hasActive).toBe(false)
    rest(wake, [hull(0, 0)])
    expect(wake.hasActive).toBe(true)
    // The camera goes further than the window is wide: the plants there are other plants.
    wake.update(DT, WAKE_SPAN * 3, 0, [], 0)
    expect(wake.hasActive).toBe(false)
    // A mover far outside the window presses nothing.
    wake.update(DT, 0, 0, [hull(WAKE_SPAN, 0)], 1)
    expect(wake.hasActive).toBe(false)
  })

  it('is a preview: off in production, on in the beta, a world setting; off, nothing is remembered and small stony corals are as shipped', () => {
    expect(waterPlantWake.def.default).toBe(0)
    expect(waterPlantWake.def.betaDefault).toBe(1)
    expect(waterPlantWake.def.scope).toBe('world')
    const wake = new SeaWake()
    for (let i = 0; i < 60; i++) wake.update(DT, 0, 0, [hull(0, 0)], 1, 1, false)
    expect(wake.leanAt(3, 0).x).toBeGreaterThan(0.2)
    // The hull gone: the plants stand at once.
    wake.update(DT, 0, 0, [], 0, 1, false)
    expect(wake.hasActive).toBe(false)
    expect(size(wake.leanAt(3, 0))).toBe(0)
    const was = waterPlantWake.value
    try {
      waterPlantWake.value = 1
      for (const kind of STONY_REEF_KINDS) expect(benthicSolid(kind, 0.2)).toBe(true)
      waterPlantWake.value = 0
      expect(STONY_REEF_KINDS.some(kind => !benthicSolid(kind, 0.2))).toBe(true)
    } finally { waterPlantWake.value = was }
  })
})
