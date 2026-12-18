import { expect, it } from 'vitest'
import { cushion, sierraBankScrub, sierraShingle, sierraTurf, stone, tuft } from '../../src/world/terrain/flora'
import { makeSierraShoreField, sierraFloorCover, sierraShoreOpen } from '../../src/world/terrain/sierraShore'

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

it('keeps tall cover out of the wildlife paths and breaks scrub around roots and shingle', () => {
  const cover = { grass: 0, scrub: 0, sprigs: 0 }
  const bank = { bank: 1, gravel: 0, turf: 0.8, open: false }
  sierraFloorCover(bank, 0.6, 0.2, cover)
  const plantedBank = { ...cover }
  sierraFloorCover({ ...bank, gravel: 1 }, 0.6, 0.2, cover)
  expect(cover.grass).toBeLessThan(plantedBank.grass)
  expect(cover.scrub).toBeLessThan(plantedBank.scrub)
  expect(cover.sprigs).toBeLessThan(plantedBank.sprigs)
  sierraFloorCover({ ...bank, bank: 0 }, 0.7, 0, cover)
  const standEdge = cover.scrub
  sierraFloorCover({ ...bank, bank: 0 }, 0.7, 1, cover)
  expect(cover.scrub).toBeLessThan(standEdge)
  sierraFloorCover({ ...bank, open: true }, 0.9, 1, cover)
  expect(cover.grass).toBeGreaterThan(0)
  expect(cover.scrub).toBe(0)
  expect(cover.sprigs).toBe(0)
})

it('keeps the replacement slots within their near mesh budgets and buries both LODs', () => {
  for (const [near, far, old] of [
    [sierraTurf(), sierraTurf(true), tuft(7, 0.42, 0x2a5418, 0xa6d060)],
    [sierraBankScrub(), sierraBankScrub(true), cushion()],
  ]) {
    try {
      expect(near.getAttribute('position').count).toBeLessThanOrEqual(old.getAttribute('position').count)
      expect(far.getAttribute('position').count).toBeLessThan(near.getAttribute('position').count)
      for (const shape of [near, far]) {
        shape.computeBoundingBox()
        expect(shape.boundingBox!.min.y).toBeLessThan(0)
        expect(shape.boundingBox!.max.y).toBeGreaterThan(0)
      }
    } finally {
      near.dispose()
      far.dispose()
      old.dispose()
    }
  }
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
