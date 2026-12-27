import { describe, expect, it } from 'vitest'
import { FLORA, shapeMass } from '../../src/world/terrain/flora'
import { layerShapes } from '../../src/world/terrain/groundcover'

/**
 * The bug this catches (#1035, the owner, 24 December 2026: "your darker grass is still popping in
 * and out"): a plant's cheaper far shape covering more ground with a darker colour than its full
 * shape, so every plant darkens and gains mass at the distance it changes shape. The Alpine fern's
 * far fronds covered 2.5 times the ground at 86% of the brightness.
 */
describe('a plant looks the same at the distance it changes shape (#1035)', () => {
  const luma = (m: { r: number; g: number; b: number }) => 0.2126 * m.r + 0.7152 * m.g + 0.0722 * m.b
  // Every world type that grows something, and both Alpine layouts (the second is the glacial shore's).
  const worlds: [string, () => ReturnType<(typeof FLORA)[number]['layers']>][] = [
    ...[0, 1, 2, 3, 5, 6, 8].map((look): [string, () => ReturnType<(typeof FLORA)[number]['layers']>] => [`look ${look}`, () => FLORA[look].layers(100)]),
    ['look 2 with the glacial shore', () => FLORA[2].layers(100, true)],
  ]
  for (const [name, layers] of worlds) {
    it(`${name}: no far shape is darker, brighter or fuller than its full shape`, () => {
      let pairs = 0
      for (const spec of layers()) {
        for (const shape of layerShapes(spec)) {
          if (!shape.far || shape.far === shape.geometry) continue
          const near = shapeMass(shape.geometry), far = shapeMass(shape.far)
          if (!(near.mass > 0) || !(far.mass > 0)) continue
          pairs++
          // It may show less of itself (fewer blades of the same tuft), never more.
          expect(far.mass, 'cover').toBeLessThanOrEqual(near.mass * 1.02)
          // A tuft whose far shape is its own first blades differs by which blades those are, up to a sixth.
          expect(luma(far) / luma(near), 'brightness').toBeGreaterThan(0.8)
          expect(luma(far) / luma(near), 'brightness').toBeLessThan(1.25)
        }
      }
      if (name.startsWith('look 2')) expect(pairs).toBeGreaterThan(0)
    })
  }

  // The bug this catches (#1067): the Tropic turf's blades leave the sand on a narrow foot close by, and stood on one
  // three times as wide in the distance, so every foot shrank as you drove up to it.
  it('the Tropic turf stands on no wider a foot in the distance than close by', () => {
    const turf = FLORA[3].layers(100).find(spec => spec.shade)!, [{ geometry, far }] = layerShapes(turf)
    /** The widest cut the ground makes through one blade, metres. */
    const foot = (g: typeof geometry) => {
      const pos = g.getAttribute('position'), sway = g.getAttribute('aShape')
      let widest = 0
      for (let i = 0; i < pos.count; i += 3) {
        const low = [i, i + 1, i + 2].filter(k => sway.getX(k) === 0)
        for (const a of low) for (const b of low) widest = Math.max(widest, Math.hypot(pos.getX(a) - pos.getX(b), pos.getZ(a) - pos.getZ(b)))
        expect(low.every(k => pos.getY(k) < 0), 'the end of a blade is under the ground').toBe(true)
      }
      return widest
    }
    expect(foot(geometry)).toBeGreaterThan(0)
    expect(foot(far!)).toBeLessThanOrEqual(foot(geometry))
  })
})
