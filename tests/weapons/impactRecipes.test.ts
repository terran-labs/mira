/**
 * Gear impacts by surface (src/weapons/impact/recipes.ts). Bugs these catch: a shot into a lake
 * drawn on the bed beneath it, where nobody sees it; a surface kind with no look (a crash on a
 * new terrain); a scorch left floating on water or stuck to a vehicle; counts that go negative,
 * fractional, or grow when quality falls.
 */
import { describe, expect, it } from 'vitest'
import { classifyImpact, impactCounts, RECIPES } from '../../src/weapons/impact/recipes'
import { SURFACE_KINDS } from '../../src/world/terrain/surface'

const out = { x: 0, y: 0, z: 0 }
const flatLake = (kind: 'water' | 'lava') => ({ surfaceAt: () => 'sand' as const, liquidHeightAt: () => 5, liquidKindAt: () => kind })

describe('impact by surface', () => {
  it('has a look for every surface, liquid and vehicle, and never scorches a liquid or a vehicle', () => {
    for (const kind of [...SURFACE_KINDS, 'water', 'lava', 'vehicle'] as const) expect(RECIPES[kind]).toBeDefined()
    for (const kind of ['water', 'lava', 'vehicle'] as const) expect(RECIPES[kind].scorch).toBe(false)
  })
  it('draws spray only for a measured liquid entry', () => {
    for (const kind of ['water', 'lava'] as const) {
      expect(classifyImpact({ x: 7, z: 0 }, false, flatLake(kind), true)).toBe(kind)
    }
  })

  it('uses rock without terrain and gives vehicle contacts priority', () => {
    expect(classifyImpact(out, false, undefined)).toBe('rock')
    expect(classifyImpact(out, true, flatLake('water'))).toBe('vehicle')
  })
  it('counts whole, never negative, fewer at lower quality, more for Thunder', () => {
    for (const recipe of Object.values(RECIPES)) for (const level of [0, 1, 2]) for (const thunder of [false, true]) {
      const c = impactCounts(recipe, 18, level, thunder)
      for (const v of [c.sparks, c.debris]) { expect(Number.isInteger(v)).toBe(true); expect(v).toBeGreaterThanOrEqual(0) }
      if (level > 0) expect(impactCounts(recipe, 18, level - 1, thunder).sparks).toBeLessThanOrEqual(c.sparks)
      if (!thunder) expect(impactCounts(recipe, 18, level, true).sparks).toBeGreaterThanOrEqual(c.sparks)
    }
    expect(impactCounts(RECIPES.rock, 0, 2, true)).toEqual({ sparks: 0, debris: 0 })
  })
})
