import { expect, it } from 'vitest'
import { cushion, seedGrass, sierraBankScrub, sierraBankSeedHeads, sierraShingle, sierraTurf, stone, tuft } from '../../src/world/terrain/flora'
import { makeSierraShoreField, SIERRA_FLOOR_SUPPORT, SIERRA_SHINGLE_DRY, sierraDryFootprint, sierraFloorCover, sierraShoreOpen } from '../../src/world/terrain/glacialShore'

it.each([1, 373048])('finds the real dry bank and clears stale waterline samples on seed %s', seed => {
  const heightAt = (x: number) => (x - 48) * 0.12
  const field = makeSierraShoreField(2048, seed, heightAt)
  const cover = { bank: 0, gravel: 0, turf: 0, shoulder: 0, open: false }
  field(44, -60, heightAt(44), 0, cover)
  expect(cover.gravel).toBe(0)
  expect(cover.bank).toBe(0)
  expect(cover.shoulder).toBe(0)
  field(55, -60, heightAt(55), 0, cover)
  expect(cover.bank).toBeGreaterThan(0)
  field(60, -60, heightAt(60), 0, cover)
  expect(cover.shoulder).toBeGreaterThan(0)
  field(100, -60, heightAt(100), 0, cover)
  expect(cover.bank).toBe(0)
  expect(cover.shoulder).toBe(0)
  field(100, -60, heightAt(100), 5, cover)
  expect(cover.bank).toBeGreaterThan(0)
})

it('keeps the existing wildlife clearings and rejects footprints with a wet edge', () => {
  const uphill = (x: number) => x - 48
  expect(sierraDryFootprint(uphill, 49, -60, 0.5, SIERRA_SHINGLE_DRY)).toBe(true)
  expect(sierraDryFootprint(uphill, 48.5, -60, 0.5, SIERRA_SHINGLE_DRY)).toBe(false)
  const dry = () => 1.2
  for (const [x, z] of [[9, 3], [-3, 6], [5, -8], [-13, 0], [0, -22]]) {
    expect(sierraShoreOpen(x, z)).toBe(true)
    expect(sierraDryFootprint(dry, x, z, 0.5, SIERRA_SHINGLE_DRY)).toBe(false)
  }
  expect(sierraShoreOpen(4.6, -22)).toBe(false)
  expect(sierraDryFootprint(dry, 4.6, -22, 0.5, SIERRA_SHINGLE_DRY)).toBe(false)
})

it('keeps tall cover out of the wildlife paths and breaks scrub around roots and shingle', () => {
  const cover = { grass: 0, scrub: 0, sprigs: 0 }
  const bank = { bank: 1, gravel: 0, turf: 0.8, shoulder: 0, open: false }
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

it('retains dry shoulder cover through sparse turf and excludes the open approach', () => {
  const cover = { grass: 0, scrub: 0, sprigs: 0 }
  const shoulder = { bank: 1, gravel: 0, turf: 0, shoulder: 0.75, open: false }
  sierraFloorCover({ ...shoulder, shoulder: 0 }, 0, 0, cover)
  const baseline = { ...cover }
  sierraFloorCover(shoulder, 0, 0, cover)
  expect(cover.grass).toBeGreaterThan(baseline.grass)
  expect(cover.scrub).toBeGreaterThan(baseline.scrub)
  expect(cover.sprigs).toBeGreaterThan(baseline.sprigs)
  sierraFloorCover({ ...shoulder, open: true }, 0, 0, cover)
  expect(cover.scrub).toBe(0)
  expect(cover.sprigs).toBe(0)
})

it('keeps the replacement slots within their mesh budgets and dry supports in both LODs', () => {
  for (const [near, far, old, support] of [
    [sierraTurf(), sierraTurf(true), tuft(7, 0.42, 0x2a5418, 0xa6d060), SIERRA_FLOOR_SUPPORT.grass],
    [sierraBankScrub(), sierraBankScrub(true), cushion(), SIERRA_FLOOR_SUPPORT.scrub],
    [sierraBankSeedHeads(), sierraBankSeedHeads(true), seedGrass(3, 0.62, 0x8a8a4a, 0xd8d0a0), SIERRA_FLOOR_SUPPORT.sprig],
  ] as const) {
    try {
      expect(near.getAttribute('position').count).toBeLessThanOrEqual(old.getAttribute('position').count)
      expect(far.getAttribute('position').count).toBeLessThan(near.getAttribute('position').count)
      for (const shape of [near, far]) {
        const p = shape.getAttribute('position')
        for (let i = 0; i < p.count; i++) {
          expect(Math.hypot(p.getX(i), p.getZ(i))).toBeLessThanOrEqual(support)
        }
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

it('keeps the same shingle triangle ceilings and carries the visible crown into the far mesh', () => {
  const full = sierraShingle(), far = sierraShingle(true), original = stone()
  try {
    const fullPositions = full.getAttribute('position')
    expect(fullPositions.count).toBeLessThanOrEqual(original.getAttribute('position').count)
    expect(fullPositions.count / 3).toBeLessThanOrEqual(70)
    expect(far.getAttribute('position').count / 3).toBeLessThanOrEqual(24)
    full.computeBoundingBox()
    far.computeBoundingBox()
    expect(full.boundingBox!.min.y).toBeLessThan(0)
    expect(far.boundingBox!.min.y).toBeLessThan(0)
    expect(full.boundingBox!.max.y).toBeGreaterThan(0.02)
    expect(far.boundingBox!.max.y).toBeCloseTo(full.boundingBox!.max.y)
  } finally {
    full.dispose()
    far.dispose()
    original.dispose()
  }
})
