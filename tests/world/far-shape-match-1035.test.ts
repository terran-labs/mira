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
})
