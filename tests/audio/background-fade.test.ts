/**
 * Smooth logarithmic audio fade-out on background/tab switch and smooth fade-in on return (#543).
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  AUDIO_BG_FADE_IN, AUDIO_BG_FADE_OUT, AUDIO_FADE_TAU_DIVISOR,
  scheduleMasterFadeIn, scheduleMasterFadeOut,
} from '../../src/audio'

interface FakeAudioParam {
  value: number
  calls: { fn: string; args: number[] }[]
  cancelScheduledValues(t: number): void
  cancelAndHoldAtTime(t: number): void
  setValueAtTime(v: number, t: number): void
  setTargetAtTime(v: number, t: number, tau: number): void
  linearRampToValueAtTime(v: number, t: number): void
}

function makeGainParam(initial = 0.8): FakeAudioParam {
  const calls: { fn: string; args: number[] }[] = []
  return {
    value: initial,
    calls,
    cancelScheduledValues(t: number) { calls.push({ fn: 'cancelScheduledValues', args: [t] }) },
    cancelAndHoldAtTime(t: number) { calls.push({ fn: 'cancelAndHoldAtTime', args: [t] }) },
    setValueAtTime(v: number, t: number) { this.value = v; calls.push({ fn: 'setValueAtTime', args: [v, t] }) },
    setTargetAtTime(v: number, t: number, tau: number) { calls.push({ fn: 'setTargetAtTime', args: [v, t, tau] }) },
    linearRampToValueAtTime(v: number, t: number) { calls.push({ fn: 'linearRampToValueAtTime', args: [v, t] }) },
  }
}

afterEach(() => {
  vi.useRealTimers()
})

describe('smooth logarithmic audio fade-out and fade-in (#543)', () => {
  it('uses an exponential setTargetAtTime decay for background fade-out instead of an abrupt linear cut', () => {
    expect(AUDIO_BG_FADE_OUT).toBeGreaterThanOrEqual(0.8)
    expect(AUDIO_BG_FADE_OUT).toBeLessThanOrEqual(1.1)
    expect(AUDIO_BG_FADE_IN).toBeGreaterThanOrEqual(0.4)
    expect(AUDIO_BG_FADE_IN).toBeLessThanOrEqual(0.7)

    const gain = makeGainParam(0.75)
    scheduleMasterFadeOut(gain as unknown as AudioParam, 10, AUDIO_BG_FADE_OUT)

    // Must not snap to 0 at t = 10 and must not use linearRampToValueAtTime.
    expect(gain.calls.some((c) => c.fn === 'linearRampToValueAtTime')).toBe(false)
    expect(gain.calls.some((c) => c.fn === 'setValueAtTime' && c.args[0] === 0)).toBe(false)

    const targetCall = gain.calls.find((c) => c.fn === 'setTargetAtTime')
    expect(targetCall).toBeDefined()
    expect(targetCall!.args[0]).toBe(0)
    expect(targetCall!.args[1]).toBe(10)
    expect(targetCall!.args[2]).toBeCloseTo(AUDIO_BG_FADE_OUT / AUDIO_FADE_TAU_DIVISOR, 5)
  })

  it('uses a smooth exponential fade-in back to target volume on return', () => {
    const gain = makeGainParam(0)
    scheduleMasterFadeIn(gain as unknown as AudioParam, 25, 0.85, AUDIO_BG_FADE_IN)

    expect(gain.calls[0]).toEqual({ fn: 'cancelScheduledValues', args: [25] })
    expect(gain.calls[1]).toEqual({ fn: 'setValueAtTime', args: [0, 25] })
    const targetCall = gain.calls.find((c) => c.fn === 'setTargetAtTime')
    expect(targetCall).toBeDefined()
    expect(targetCall!.args[0]).toBeCloseTo(0.85, 6)
    expect(targetCall!.args[1]).toBe(25)
    expect(targetCall!.args[2]).toBeCloseTo(AUDIO_BG_FADE_IN / 4, 5)
  })

  it('handles zero-duration fades and non-finite targets safely without throwing', () => {
    const gain = makeGainParam(0.5)
    scheduleMasterFadeOut(gain as unknown as AudioParam, 4, 0)
    expect(gain.calls.at(-1)).toEqual({ fn: 'setValueAtTime', args: [0, 4] })

    const gainIn = makeGainParam(0)
    scheduleMasterFadeIn(gainIn as unknown as AudioParam, 5, Number.NaN, 0.5)
    expect(gainIn.calls.at(-1)).toEqual({ fn: 'setValueAtTime', args: [0, 5] })
  })
})
