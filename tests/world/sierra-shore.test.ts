import { expect, it } from 'vitest'
import { sierraShingle, stone } from '../../src/world/terrain/flora'
import { makeSierraShoreField, sierraShoreOpen } from '../../src/world/terrain/sierraShore'

it('keeps shoreline gravel out of liquid and the inlet wildlife clearings', () => {
  const field = makeSierraShoreField(2048, 373048)
  const cover = { bank: 0, gravel: 0, turf: 0, open: false }
  field(55, -60, 0.2, cover)
  expect(cover.gravel).toBe(0)
  expect(cover.bank).toBe(0)
  for (const [x, z] of [[9, 3], [-3, 6], [5, -8], [-13, 0], [0, -22]]) {
    expect(sierraShoreOpen(x, z)).toBe(true)
    field(x, z, 1.2, cover)
    expect(cover.gravel).toBe(0)
  }
  expect(sierraShoreOpen(55, -60)).toBe(false)
  field(55, -60, 1.2, cover)
  expect(cover.bank).toBeGreaterThan(0)
})

it('reuses one stone slot with smaller distant geometry and buried roots', () => {
  const full = sierraShingle(), far = sierraShingle(true), original = stone()
  try {
    const fullPositions = full.getAttribute('position')
    expect(fullPositions.count).toBeLessThanOrEqual(original.getAttribute('position').count)
    expect(far.getAttribute('position').count).toBeLessThan(fullPositions.count)
    full.computeBoundingBox()
    expect(full.boundingBox!.min.y).toBeLessThan(0)
    expect(full.boundingBox!.max.y).toBeLessThan(0.20)
  } finally {
    full.dispose()
    far.dispose()
    original.dispose()
  }
})
