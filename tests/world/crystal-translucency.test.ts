/**
 * Translucent seabed crystals (issue #314, preview `water.crystalTranslucency`). What must stay
 * true for a player: a crystal drawn in two halves is the same crystal (no vertex moved, lost or
 * drawn twice, and its host rock stays the solid half), a spire is never clear where it leaves
 * its rock or along its ridges, and the light inside it sits in the stone and climbs, and holds
 * still when motion is turned off. Thresholds come from the module's own numbers, so retuning
 * the look moves these with it.
 */
import { describe, expect, it } from 'vitest'
import { bareSolid, solidParts } from '../../src/world/terrain/BenthicReef'
import { CRYSTAL, crystalInteriorPoint, crystalOpacity, crystalRefract, crystalRidge, crystalRiseRate } from '../../src/world/terrain/bioGlow'
import { REEF_KIND, buildReefShape } from '../../src/world/terrain/reefShapes'
import { crystalClarity, crystalTranslucency } from '../../shared/previewParams'
import { expectSolid } from './solidChecks'

const SEEDS = [1, 12345, 0x9e3779b1, 77]
const unit = (v: readonly number[]): [number, number, number] => {
  const l = Math.hypot(v[0], v[1], v[2])
  return [v[0] / l, v[1] / l, v[2] / l]
}

describe('translucent crystals (issue #314)', () => {
  it('is off in production and on in the beta preview', () => {
    // Bug this catches: the preview reaching production players before the owner signs it off.
    expect(crystalTranslucency.def).toMatchObject({ scope: 'world', default: 0, betaDefault: 1 })
  })

  it('draws a cluster in two halves without moving, losing or doubling a vertex', () => {
    // Bugs this catches: a spire missing or drawn twice with the preview on, a spire drawn in
    // the opaque half (not translucent) and host rock drawn in the clear half (see-through stone).
    for (const seed of SEEDS) {
      const shape = buildReefShape(REEF_KIND.crystalCluster, seed)
      const rock = solidParts(shape, v => bareSolid(shape, v))
      const spires = solidParts(shape, v => !bareSolid(shape, v))
      expect(rock.parts.length / 2, `seed ${seed}: one host rock`).toBe(1)
      expect(spires.parts.length / 2, `seed ${seed}: spires`).toBe(shape.parts.length / 2 - 1)
      // The rock is the shape's first solid and the spires follow, so the halves end to end are the shape.
      for (const field of ['position', 'normal', 'color', 'surf', 'bio'] as const) {
        expect([...rock[field], ...spires[field]], `seed ${seed}: ${field}`).toEqual([...shape[field]])
      }
      for (let v = 0; v < rock.surf.length / 2; v++) expect(rock.surf[v * 2 + 1]).toBe(1)
      for (let v = 0; v < spires.surf.length / 2; v++) expect(spires.surf[v * 2 + 1]).toBe(0)
      // Each half is closed solids on its own: no half shows an open edge or an inside.
      expectSolid({ ...rock, hulls: shape.hulls }, `seed ${seed} rock half`)
      expectSolid({ ...spires, hulls: shape.hulls }, `seed ${seed} spire half`)
    }
  })

  it('keeps a spire solid at its foot, along its ridges and at a glancing angle', () => {
    const clarity = crystalClarity.def.max as number
    const mid = 0.5 / CRYSTAL.sides
    // The foot, where the spire leaves its rock: no seam to see through.
    for (const along of [0, CRYSTAL.footSolid * 0.5, CRYSTAL.footSolid]) {
      expect(crystalOpacity(1, crystalRidge(mid, along), along, clarity)).toBe(1)
    }
    // The six edges between faces.
    for (let k = 0; k <= CRYSTAL.sides; k++) expect(crystalOpacity(1, crystalRidge(k / CRYSTAL.sides, 0.5), 0.5, clarity)).toBe(1)
    // A face seen edge on.
    expect(crystalOpacity(0, crystalRidge(mid, 0.5), 0.5, clarity)).toBe(1)
    // The middle of a flat face, seen straight on, is the clearest a crystal gets: exactly `clarity`.
    expect(crystalRidge(mid, 0.5)).toBe(0)
    expect(crystalOpacity(1, 0, 0.5, clarity)).toBeCloseTo(1 - clarity, 6)
    // Everywhere it is still mostly stone, and with clarity at 0 it is opaque all over.
    for (let a = 0; a <= 20; a++) for (let u = 0; u <= 20; u++) for (let f = 0; f <= 4; f++) {
      const o = crystalOpacity(f / 4, crystalRidge(u / 20, a / 20), a / 20, clarity)
      expect(o).toBeGreaterThanOrEqual(1 - clarity - 1e-9)
      expect(o).toBeLessThanOrEqual(1)
      expect(crystalOpacity(f / 4, crystalRidge(u / 20, a / 20), a / 20, 0)).toBe(1)
    }
    expect(1 - clarity).toBeGreaterThan(0.25)
  })

  it('reads the inner light from inside the stone, so it shifts as the eye moves', () => {
    // Bug this catches: light that is painted on the facet (the same from every angle).
    const at = [3, -40, 5] as const, normal = [0, 0, 1] as const
    const ahead = unit([0, 0, -1]), aside = unit([0.6, 0.1, -1])
    // Straight on, the line of sight does not bend, and it always carries on into the stone.
    expect(crystalRefract(ahead, normal)).toEqual([0, 0, -1])
    for (const sight of [ahead, aside, unit([-0.9, 0.4, -0.3])]) {
      const ray = crystalRefract(sight, normal)
      expect(Math.hypot(...ray)).toBeCloseTo(1, 6)
      expect(ray[2]).toBeLessThan(0)
    }
    const shift = (depth: number): number => {
      const a = crystalInteriorPoint(at, ahead, normal, depth), b = crystalInteriorPoint(at, aside, normal, depth)
      return Math.hypot(a[0] - b[0], a[1] - b[1], a[2] - b[2])
    }
    expect(shift(CRYSTAL.veinDepth)).toBeGreaterThan(0.05)
    // The deeper layer slides further: two depths are what read as depth.
    expect(shift(CRYSTAL.waveDepth)).toBeGreaterThan(shift(CRYSTAL.veinDepth) * 1.5)
    expect(CRYSTAL.waveDepth).toBeGreaterThan(CRYSTAL.veinDepth)
  })

  it('climbs slowly, and holds still when motion is turned off', () => {
    const at = [0, -30, 0] as const, sight = [0, 0, -1] as const, normal = [0, 0, 1] as const
    const rate = crystalRiseRate(1)
    expect(rate).toBeGreaterThan(0)
    // The pattern is read from lower down as time passes: what is seen climbs the spire.
    const now = crystalInteriorPoint(at, sight, normal, CRYSTAL.veinDepth, 0, rate)
    const later = crystalInteriorPoint(at, sight, normal, CRYSTAL.veinDepth, 5, rate)
    expect(later[1]).toBeCloseTo(now[1] - 5 * rate, 6)
    // It leans as it climbs: never a plain vertical scroll.
    expect(Math.hypot(later[0] - now[0], later[2] - now[2])).toBeGreaterThan(0)
    // Slow: a spire is several metres tall and the light takes tens of seconds to climb it.
    expect(rate * 10).toBeLessThan(3)
    // `water.crystalDrift` 0 and `water.bioPulse` 0 (reduced motion of the living light) hold it still.
    expect(crystalRiseRate(0)).toBe(0)
    expect(crystalRiseRate(1, 0)).toBe(0)
    expect(crystalRiseRate(2)).toBeCloseTo(rate * 2, 9)
    expect(Number.isFinite(crystalRiseRate(Infinity, Infinity))).toBe(true)
  })
})
