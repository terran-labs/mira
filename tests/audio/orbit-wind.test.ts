import { expect, it } from 'vitest'
import { windVoice } from '../../src/audio/weatherWind'
import { airAt } from '../../src/world/sky/planetaryAtmo'
import { atmoDensity } from '../../src/audio/atmoAcoustics'
import { scoreAirShare } from '../../src/audio/score/ScoreSynth'

it('darkens both wind bands on climb and never replaces dying wind with score hiss', () => {
  const heights = [0, 300, 720, 1200]
  const voices = heights.map(y => windVoice(100, atmoDensity(y, 1), undefined, true))
  for (const [i, voice] of voices.entries()) {
    if (!i) continue
    for (const key of ['level', 'body', 'whistle', 'whistleLevel'] as const) {
      expect(voice[key]).toBeLessThan(voices[i - 1][key])
    }
    for (const weather of [0, .5, 1]) {
      expect(scoreAirShare(voice.level, weather * voice.level))
        .toBeLessThan(scoreAirShare(voices[i - 1].level, weather * voices[i - 1].level))
    }
  }
  expect(voices.at(-1)?.level).toBe(0)
  expect(scoreAirShare(0, 0)).toBe(0)
  expect(windVoice(100, atmoDensity(0, 1), undefined, true)).toEqual(voices[0])
})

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
