import { expect, it } from 'vitest'
import { presetCell } from '../../src/core/quality'
import { alpineLevel, alpineMiddleLevel, smallDrawRange } from '../../src/world/creatures/worldFauna'

it('keeps Alpine faces intact through 25 m and shows the middle shape before the far one', () => {
  for (const [profile, level] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const scale = Number(presetCell('fauna.range', level, profile))
    const detailed = presetCell('fauna.detail', level, profile)
    const mobile = profile === 'mobile'
    const herd = mobile ? 6 : 9
    for (const [near, far] of [
      [herd, herd * (detailed ? 3.4 : 2)], // Bears and elk
      [herd, mobile ? 18 : 30], // Deer
      mobile ? [3.6, 10] : [5.2, 18], // Loon
    ]) {
      const shape = (m: number) => alpineLevel(m ** 2, near * scale, far * scale)
      expect([shape(10), shape(20), shape(25)]).toEqual([0, 0, 0])
      expect(shape(30)).toBe(1)
      expect(shape(32)).toBe(2)
    }
  }
  // A longer range selected by the player still wins.
  expect(alpineLevel(27 ** 2, 28, 35)).toBe(0)
  expect(alpineLevel(34 ** 2, 28, 35)).toBe(1)
})

it('keeps small animals, otters and goats in their middle shape through 25 m without extending the close coat', () => {
  for (const [profile, level] of [['mobile', 2], ['desktop', 3], ['desktop', 4]] as const) {
    const scale = Number(presetCell('fauna.range', level, profile))
    const mobile = profile === 'mobile'
    for (const [start, end] of [
      mobile ? [1.8, 5] : [2.6, 9], // Cottontails, kit, chipmunk and bank beaver
      mobile ? [3.6, 10] : [5.2, 18], // Swimming beaver, pond turtles and otters
      mobile ? [6, 18] : [9, 30], // Goats
    ]) {
      const near = start * scale, far = end * scale
      const shape = (m: number) => alpineMiddleLevel(m ** 2, near, far)
      expect([shape(near), shape(near + .01), shape(20), shape(25)]).toEqual([0, 1, 1, 1])
      const last = Math.max(25, far)
      expect([shape(last), shape(last + .01)]).toEqual([1, 2])
    }
    for (const range of [24, 36, 42]) {
      expect(smallDrawRange(range, scale)).toBeGreaterThanOrEqual(25)
      expect(smallDrawRange(range, 0)).toBe(0)
    }
  }
})
