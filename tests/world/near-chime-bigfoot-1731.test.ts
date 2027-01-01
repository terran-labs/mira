import { expect, it } from 'vitest'
import { presetFor } from '../../src/core/quality'
import { bigfootLevel } from '../../src/world/creatures/bigfootAlpine'
import { chimeLevel } from '../../src/world/creatures/obsidianFauna/chimeSite'

it('keeps the choir and Bigfoot detailed through 25 m with a middle shape beyond', () => {
  for (const [profile, level] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const preset = presetFor(level, profile)
    const chime = (m: number) => chimeLevel(m*m, profile === 'mobile', Number(preset['fauna.range']), Number(preset['fauna.detail']))
    const walker = (m: number) => bigfootLevel(m, Number(preset['fauna.residentNear']), Number(preset['fauna.residentMid']))
    for (const shape of [chime, walker]) {
      expect([10, 24.99, 25].map(shape)).toEqual([0, 0, 0])
      expect(shape(30.99)).toBe(1)
      expect(shape(100)).toBe(2)
    }
  }
  // A player can ask for a longer full coat than the plain coat setting allows.
  expect(bigfootLevel(39, 40, 20)).toBe(0)
  expect(bigfootLevel(45, 40, 20)).toBe(1)
})
