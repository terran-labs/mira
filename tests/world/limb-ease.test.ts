// #607: the planet's outline from above. The ease must never touch the ground a player is on or near,
// must be exactly 0 below its derived floor, and must not pop as the camera climbs.
import { describe, expect, it } from 'vitest'
import { easedHeight, grazingSine, limbAngle, limbEase, limbEaseFloor, limbWeight, type LimbEaseInput } from '../../src/world/terrain/limbEase'
import { planetRadius } from '../../src/world/curve'

// A 2,048 m tile at the default roundness, with tall relief: the case the #607 desert rim showed.
const R = planetRadius(2048) / 0.75
const base: LimbEaseInput = { radius: R, height: 0, halfTile: 1024, relief: 230, strength: 1, startDegrees: 25 }
const at = (height: number, over: Partial<LimbEaseInput> = {}) => limbEase({ ...base, ...over, height })

describe('limb ease (#607)', () => {
  it('is exactly 0 on the ground and up to the derived floor', () => {
    const floor = limbEaseFloor(R, 1024, 230)
    // R / cos(E - B) - R, from the tile, the radius and the relief.
    expect(floor).toBeCloseTo(R / Math.cos(1024 / R - limbAngle(R, 230)) - R, 6)
    expect(floor).toBeGreaterThan(150)
    for (const h of [0, 1, 2, 10, 50, 100, floor * 0.999, floor]) expect(at(h).gain).toBe(0)
    expect(at(floor * 1.05).gain).toBeGreaterThan(0)
  })

  it('is 0 for any camera on the ground, however tall the relief', () => {
    for (const relief of [0, 100, 600, 5000]) expect(at(0, { relief }).gain).toBe(0)
  })

  it('is off when the setting is 0 or the world is flat', () => {
    expect(at(3000, { strength: 0 }).gain).toBe(0)
    expect(at(3000, { radius: Infinity }).gain).toBe(0)
    expect(at(3000, { radius: 0 }).gain).toBe(0)
  })

  it('leaves the land near the camera alone at every height', () => {
    for (const h of [200, 400, 700, 1000, 2000, 4000, 8000]) {
      const e = at(h)
      // Within 150 m of the camera's ground point nothing is eased (the band starts 25 degrees before the limb).
      for (const d of [0, 50, 150]) expect(limbWeight(e, d / R)).toBe(0)
    }
  })

  it('is continuous in altitude: no step between neighbouring heights', () => {
    let last = at(0)
    for (let h = 1; h <= 9000; h += 1) {
      const e = at(h)
      expect(Math.abs(e.gain - last.gain)).toBeLessThan(0.01)
      // A vertex's own weight moves smoothly too, wherever it stands.
      for (const d of [500, 752, 900, 1024]) expect(Math.abs(limbWeight(e, d / R) - limbWeight(last, d / R))).toBeLessThan(0.02)
      last = e
    }
  })

  it('rises toward the limb and is full there once the land meets the limb', () => {
    const e = at(8000)
    expect(e.gain).toBeCloseTo(1, 6)
    expect(limbWeight(e, e.from)).toBe(0)
    expect(limbWeight(e, e.to)).toBeCloseTo(1, 6)
    expect(limbWeight(e, (e.from + e.to) / 2)).toBeCloseTo(0.5, 6)
  })

  it('eases only what stands above the sphere, and meets it at 0', () => {
    expect(easedHeight(100, 0)).toBe(100)
    expect(easedHeight(100, 1)).toBe(0)
    expect(easedHeight(100, 0.25)).toBe(75)
    expect(easedHeight(-20, 1)).toBe(-20)
    expect(easedHeight(1e-6, 1)).toBeCloseTo(0, 9)
  })

  describe('grazing band', () => {
    const graze = (height: number, reachDegrees = 45) => at(height, { mode: 1, reachDegrees })

    it('measures the camera over the point\'s own horizon: 1 below it, 0 at the limb, negative past it', () => {
      expect(grazingSine(R, 2000, 0)).toBeCloseTo(1, 9)
      expect(grazingSine(R, 2000, limbAngle(R, 2000))).toBeCloseTo(0, 9)
      expect(grazingSine(R, 2000, limbAngle(R, 2000) + 0.1)).toBeLessThan(0)
    })

    it('is exactly 0 on the ground and below the derived floor, as the angle band is', () => {
      const floor = limbEaseFloor(R, 1024, 230)
      for (const h of [0, 10, 100, floor]) expect(graze(h).gain).toBe(0)
    })

    it('never touches land seen from straight above, at any height', () => {
      for (const h of [300, 700, 2000, 4000, 8000]) {
        const e = graze(h)
        for (const d of [0, 50, 100]) expect(limbWeight(e, d / R)).toBe(0)
      }
    })

    it('is full where the camera grazes the horizon and past the limb', () => {
      const e = graze(8000)
      expect(limbWeight(e, limbAngle(R, 8000))).toBeCloseTo(1, 6)
      expect(limbWeight(e, limbAngle(R, 8000) + 0.2)).toBeCloseTo(1, 6)
    })

    it('is continuous in altitude for every vertex', () => {
      let last = graze(0)
      for (let h = 1; h <= 9000; h += 1) {
        const e = graze(h)
        for (const d of [300, 500, 752, 900, 1024]) expect(Math.abs(limbWeight(e, d / R) - limbWeight(last, d / R))).toBeLessThan(0.02)
        last = e
      }
    })
  })
})
