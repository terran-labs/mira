/**
 * The launch note (issue 922, src/audio/launchVoice.ts).
 *
 * Bugs these catch:
 *  1. A truck that is not armed and not launching making the launch sound.
 *  2. An armed truck, a spin-up or a launch being silent.
 *  3. NaN or Infinity reaching a Web Audio AudioParam from a bad spin, surge or slider value
 *     (setTargetAtTime throws on a non-finite value and takes the whole mix down).
 */
import { afterEach, describe, expect, it } from 'vitest'
import { params } from '../../shared/params'
import { launchMix } from '../../src/audio/launchVoice'
import { engineVolume, launchBaseHz, launchRise, launchVolume } from '../../src/audio/params'

afterEach(() => { for (const p of params.all()) params.set(p.def.id, p.def.default) })

describe('the launch note', () => {
  it('is silent unless a truck is armed or launching, and outside play', () => {
    expect(launchMix(false, 0, 0, true).gain).toBe(0)
    // A spin value left over on a truck that is no longer armed makes no sound.
    expect(launchMix(false, 1, 0, true).gain).toBe(0)
    expect(launchMix(true, 1, 1, false).gain).toBe(0)
  })

  it('is heard armed, louder spun up, and through the launch', () => {
    const standby = launchMix(true, 0, 0, true).gain
    const spun = launchMix(true, 1, 0, true).gain
    expect(standby).toBeGreaterThan(0)
    expect(spun).toBeGreaterThan(standby)
    expect(launchMix(false, 0, 1, true).gain).toBeGreaterThan(0)
    // The motor winds up: the note never falls as the spin rises.
    let last = 0
    for (let spin = 0; spin <= 1; spin += 0.1) {
      const pitch = launchMix(true, spin, 0, true).pitch
      expect(pitch).toBeGreaterThanOrEqual(last)
      last = pitch
    }
  })

  it('stays finite and non-negative for any input and slider value', () => {
    const bad = [NaN, Infinity, -Infinity, -5, 1e9]
    for (const spin of bad) for (const surge of bad) for (const slider of bad) {
      engineVolume.value = slider; launchVolume.value = slider; launchBaseHz.value = slider; launchRise.value = slider
      for (const armed of [true, false]) {
        const mix = launchMix(armed, spin, surge, true, slider)
        for (const v of [mix.gain, mix.pitch, mix.cutoff, mix.beat, mix.turbine]) {
          expect(Number.isFinite(v)).toBe(true)
          expect(v).toBeGreaterThanOrEqual(0)
        }
      }
    }
  })
})
