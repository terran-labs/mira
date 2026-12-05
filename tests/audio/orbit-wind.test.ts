import { expect, it } from 'vitest'
import { windVoice } from '../../src/audio/weatherWind'
import { airAt } from '../../src/world/sky/planetaryAtmo'

it('quiets wind at constant airspeed as the listener climbs out of the atmosphere', () => {
  const shape = { radius: 770, height: 720 }
  const levels = [0, 100, 500, 1500, 3000].map(h => windVoice(100, airAt(h, shape)).level)
  expect(levels[0]).toBe(1)
  for (let i = 1; i < levels.length; i++) {
    expect(levels[i]).toBeGreaterThanOrEqual(0)
    expect(levels[i]).toBeLessThan(levels[i - 1])
  }
  expect(levels.at(-1)).toBeCloseTo(0)
})
