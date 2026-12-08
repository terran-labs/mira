import { describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { AtmosphericMix } from '../../src/audio/AtmosphericMix'
import { AirLevel } from '../../src/audio/airLevel'
import { atmoAcousticState, atmoAirDensityNow, atmoDensity } from '../../src/audio/atmoAcoustics'
import { airAt, atmoLive } from '../../src/world/sky/planetaryAtmo'
import { skyAtmoHeight } from '../../src/world/sky/skyParams'
import { atmosphereValue } from '../../src/world/weather/params'

describe('listener transmission', () => {
  it('writes a finite zero endpoint for environmental noise and cancels it on early reentry', () => {
    const level = new AirLevel()
    const param = { cancelAndHoldAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), setTargetAtTime: vi.fn() }
    const update = (target: number, now: number, vacuum: boolean) =>
      level.update(param as unknown as AudioParam, target, now, 2, vacuum)
    // The composer had already requested silence, but that asymptotic glide can still be audible.
    update(.2, 0, false)
    update(0, 1, false)
    update(0, 1.1, true)
    const [zero, end] = param.linearRampToValueAtTime.mock.lastCall!
    expect(zero).toBe(0)
    expect(end).toBeGreaterThan(1.1)
    expect(Number.isFinite(end)).toBe(true)
    const during = (1.1 + end) / 2
    update(0, during, true)
    expect(param.linearRampToValueAtTime).toHaveBeenCalledOnce()
    update(.2, during, false)
    expect(param.cancelAndHoldAtTime).toHaveBeenLastCalledWith(during)
    expect(param.setTargetAtTime).toHaveBeenLastCalledWith(.2, during, 2)
    expect(param.cancelAndHoldAtTime.mock.invocationCallOrder.at(-1)!)
      .toBeLessThan(param.setTargetAtTime.mock.invocationCallOrder.at(-1)!)
  })

  it('shares the exponential sky column and preserves the local hull on an airless planet', () => {
    const heights = [0, 300, 720, 1200]
    const states = heights.map(y => atmoAcousticState(atmoDensity(y, 1)))
    for (const [i, y] of heights.entries()) {
      expect(atmoDensity(y, 8)).toBe(8 * airAt(y, { radius: 770, height: 720 }))
      expect(atmoDensity(y, 0)).toBe(0)
      if (!i) continue
      for (const key of ['density', 'airGain', 'airCutoff', 'hullRoarShare', 'hullRoarCutoff'] as const) {
        expect(states[i][key]).toBeLessThan(states[i - 1][key])
      }
    }
    const vacuum = atmoAcousticState(0)
    expect(states.at(-1)?.airGain).toBe(vacuum.airGain)
    expect(vacuum.airGain).toBe(0)
    expect(vacuum.hullRoarShare).toBeGreaterThan(0)
    expect(vacuum.hullRoarCutoff).toBeGreaterThan(0)
    expect(atmoAcousticState(8)).toEqual({ ...states[0], density: 8 })
    expect(atmoAcousticState(atmoDensity(0, 1))).toEqual(states[0])
  })

  it('supplies finite audio targets even at extreme heights and shell sizes', () => {
    for (const y of [-Infinity, -Number.MAX_VALUE, 0, .1, Number.MAX_VALUE, NaN, Infinity])
      for (const air of [-1, 0, 1, Number.MAX_VALUE, NaN])
        for (const h of [0, Number.MIN_VALUE, 720, Number.MAX_VALUE]) {
          const state = atmoAcousticState(atmoDensity(y, air, h))
          expect(Object.values(state).every(Number.isFinite)).toBe(true)
          expect(state.airGain).toBeLessThanOrEqual(1)
        }
  })

  it('uses the active sky shell or the configured shell with the sky renderer disabled', () => {
    const initial = { on: atmoLive.on, height: atmoLive.height }, setting = skyAtmoHeight.value
    try {
      params.set(skyAtmoHeight.def.id, 400)
      atmoLive.height = 1200
      atmoLive.on = 1
      expect(atmoAirDensityNow(400)).toBe(atmoDensity(400, atmosphereValue(), 1200))
      atmoLive.on = 0
      expect(atmoAirDensityNow(400)).toBe(atmoDensity(400, atmosphereValue(), 400))
    } finally {
      Object.assign(atmoLive, initial)
      params.set(skyAtmoHeight.def.id, setting)
    }
  })

  it('silences the whole external bus on the hardware clock and restores it on descent or immersion', () => {
    const output = {}
    const gain = { gain: { cancelAndHoldAtTime: vi.fn(), linearRampToValueAtTime: vi.fn() }, connect: vi.fn(), disconnect: vi.fn() }
    const filter = { Q: { value: 0 }, frequency: { value: 0, setTargetAtTime: vi.fn() }, connect: vi.fn(() => gain), disconnect: vi.fn() }
    const ctx = { sampleRate: 48000, createBiquadFilter: () => filter, createGain: () => gain }
    const mix = new AtmosphericMix(ctx as unknown as BaseAudioContext, output as AudioNode)
    expect(filter.connect).toHaveBeenCalledWith(gain)
    expect(gain.connect).toHaveBeenCalledWith(output)
    for (const [now, y] of [0, 300, 720, 1200, 0].entries()) mix.update(atmoDensity(y, 1), now)
    const targets = gain.gain.linearRampToValueAtTime.mock.calls.map(([value]) => value)
    expect(targets).toEqual([300, 720, 1200, 0].map(y => atmoAcousticState(atmoDensity(y, 1)).airGain))
    expect(filter.frequency.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(atmoAcousticState(1).airCutoff)
    mix.update(0, 6)
    mix.update(undefined, 7)
    expect(gain.gain.linearRampToValueAtTime.mock.calls.at(-1)?.[0]).toBe(1)
    expect(filter.frequency.setTargetAtTime.mock.calls.at(-1)?.[0]).toBe(ctx.sampleRate / 2)
    mix.dispose()
    expect(filter.disconnect).toHaveBeenCalledOnce()
    expect(gain.disconnect).toHaveBeenCalledOnce()
  })
})
