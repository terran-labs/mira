/**
 * Invariant check for #2135: tools/handling-report.ts pins the weather/wind clock so wave-rest
 * figures match across runs regardless of the ambient wall clock, and restores the live clock
 * afterwards. No tuned values are pinned here.
 */
import { afterEach, beforeAll, describe, expect, it } from 'vitest'
import { roomSeconds } from '../../src/core/clock'
import { initPhysics } from '../../src/core/physics'
import { prevailingWindHeading, setWeatherClock, weatherTime } from '../../src/world/weather'
import {
  HANDLING_REPORT_WEATHER_TIME,
  buggyWaveRestFigures,
  waveRestSkipFigures,
} from '../../tools/handling-report'

beforeAll(initPhysics)
afterEach(() => setWeatherClock(roomSeconds))

describe('handling report wave figures are deterministic across ambient wall times (#2135)', () => {
  const T1 = HANDLING_REPORT_WEATHER_TIME - 731
  const T2 = HANDLING_REPORT_WEATHER_TIME + 14_923

  it('produces identical buggy sea/lake/lava wave-rest figures across different ambient clocks', async () => {
    expect(prevailingWindHeading(T1)).not.toBe(prevailingWindHeading(T2))

    setWeatherClock(() => T1)
    const first = await buggyWaveRestFigures()

    setWeatherClock(() => T2)
    const second = await buggyWaveRestFigures()

    expect(first).toHaveLength(9)
    expect(second).toEqual(first)
    for (const f of first) {
      expect(typeof f.value, f.label).toBe('number')
      expect(Number.isFinite(f.value), f.label).toBe(true)
    }
    expect(Math.abs(weatherTime() - Date.now() / 1000)).toBeLessThan(5)
  })

  it('produces identical Jet sea-wave rest figures across different ambient clocks', async () => {
    setWeatherClock(() => T1)
    const first = await waveRestSkipFigures('jet')

    setWeatherClock(() => T2)
    const second = await waveRestSkipFigures('jet')

    expect(first).toHaveLength(3)
    expect(second).toEqual(first)
    for (const f of first) {
      expect(typeof f.value, f.label).toBe('number')
      expect(Number.isFinite(f.value), f.label).toBe(true)
    }
    expect(Math.abs(weatherTime() - Date.now() / 1000)).toBeLessThan(5)
  })
})
