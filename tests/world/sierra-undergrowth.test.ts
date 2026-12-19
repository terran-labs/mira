import { describe, expect, it } from 'vitest'
import { FLORA } from '../../src/world/terrain/flora'
import { MAX_PLANT_HEIGHT, layerShapes, plantTop } from '../../src/world/terrain/groundcover'

// #762: ferns, low shrubs and litter belong to the glacial Alpine lake only. Every other world
// keeps exactly the cover it had, and nothing here may stand taller than the cover's cap.
describe('Sierra undergrowth', () => {
  it('grows only on the glacial Alpine lake', () => {
    for (const [look, flora] of Object.entries(FLORA)) {
      const layers = flora.layers(100, false)
      expect(layers.some((spec) => spec.undergrowth || spec.forestFloor === 'under' || spec.forestFloor === 'litter'), `look ${look}`).toBe(false)
    }
    const glacial = FLORA[2].layers(510, true).filter((spec) => spec.undergrowth)
    expect(glacial.map((spec) => spec.forestFloor).sort()).toEqual(['litter', 'sward', 'under'])
  })

  it('keeps every undergrowth and meadow shape under the plant height cap', () => {
    for (const spec of FLORA[2].layers(510, true).filter((s) => s.undergrowth || s.shade)) {
      for (const shape of layerShapes(spec)) {
        const top = plantTop(shape.geometry)
        expect(top).toBeGreaterThan(0)
        // Layer.plantCell presses every plant under the cap; the shape itself must start below it.
        expect(top).toBeLessThanOrEqual(MAX_PLANT_HEIGHT)
        if (shape.far) expect(shape.far.getAttribute('position').count).toBeLessThan(shape.geometry.getAttribute('position').count)
      }
    }
  })
})
