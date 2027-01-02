import { expect, it } from 'vitest'
import { gardenScale, ribbonWeed, stoneDome } from '../../src/world/terrain/stoneGardens'
import { expectSolid } from './solidChecks'

it('keeps lake domes closed and shaded outwards at every distance', () => {
  for (const seed of [539, 812, 982014]) for (const paired of [true, false]) {
    for (const level of ['near', 'middle', 'far'] as const) {
      const dome = stoneDome(seed, paired, level)
      expectSolid(dome, `lake dome ${seed} ${level}`)
      expect(Math.max(...dome.position.filter((_, i) => i % 3 === 1))).toBeCloseTo(dome.top)
    }
  }
})

it('keeps the same blade tips in the current and out of the air', () => {
  const bed = { depth: 1.11, bedHeight: 4, slope: 0, clearRadius: 2, shoreDistance: 3 }
  const size = gardenScale(bed, 1, 1, 1.6, 0.5)
  expect(size).toBeGreaterThan(0)
  expect(gardenScale({ ...bed, depth: 0.3 }, 1, 1, 1.6, 0.5)).toBe(0)
  for (const form of ['fan', 'upright'] as const) {
    const ends = (['near', 'middle', 'far'] as const).map(level => {
      const { position, index, uv } = ribbonWeed(982014, form, level)
      expect(position.every(Number.isFinite)).toBe(true)
      expect(Math.max(...index)).toBeLessThan(position.length / 3)
      const height = Math.max(...position.filter((_, i) => i % 3 === 1))
      expect(size * height).toBeLessThanOrEqual(bed.depth - 0.3)
      return position.filter((_, i) => i % 3 !== 1 && uv[2 * Math.floor(i / 3) + 1] === 1)
    })
    expect(ends[0].length).toBeGreaterThan(0)
    expect(ends[1]).toEqual(ends[0])
    expect(ends[2]).toEqual(ends[0])
  }
})
