import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import * as cues from '../../src/audio/Cues'
import { rollingDetail, type MotionAudio } from '../../src/audio/Engine'
import { effectsVolume } from '../../src/audio/params'

function mix() {
  const cueStops = new Set<() => void>()
  const resetTravel = vi.fn(), resetDescent = vi.fn()
  const effects = { gain: { value: 1 } }
  const createPanner = vi.fn()
  const audio: GameAudio = Object.assign(Object.create(GameAudio.prototype), {
    cueStops, effects, uiCueBus: {}, engine: {},
    score: { resetTravel, resetDescent, accent: vi.fn() },
    context: { state: 'running', createPanner, createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }) },
    sweepScrapes: vi.fn(), crashes: { reset: vi.fn() },
    loadingHolds: 0, loadingListeners: new Set(),
  })
  const synth = vi.spyOn(cues, 'synthCue').mockImplementation((_ctx, _output, _cue, _noise, close) => () => close?.())
  return { audio, cueStops, synth, effects, createPanner, resetTravel, resetDescent }
}

afterEach(() => vi.restoreAllMocks())

describe('procedural soundscape feedback', () => {
  it('keeps interface feedback and countdown and victory cues available under action saturation', () => {
    const { audio, cueStops, synth } = mix()
    for (let i = 0; i < 36; i++) audio.play('laserShot')
    expect(cueStops.size).toBeLessThan(32)
    const actionCount = cueStops.size
    synth.mockClear()
    for (let i = 0; i < 8; i++) audio.cue('click')
    audio.cue('tick')
    audio.cue('win')
    expect(synth.mock.calls.map(call => call[2])).toEqual(['click', 'click', 'tick', 'win'])
    expect(cueStops.size).toBe(actionCount + 4)
    expect(cueStops.size).toBe(32)
    audio.cue('win')
    expect(synth).toHaveBeenCalledTimes(4)
    for (const stop of cueStops) stop()
    expect(cueStops.size).toBe(0)
  })

  it('does not allocate a panner for a positional shot on a silent effects bus', () => {
    const { audio, synth, effects, createPanner } = mix()
    const savedVolume = effectsVolume.value
    try {
      params.set(effectsVolume.def.id, 0)
      effects.gain.value = 0
      audio.play('laserShot', { x: 5, y: 1, z: 0 })
      expect(createPanner).not.toHaveBeenCalled()
      expect(synth).not.toHaveBeenCalled()
      audio.cue('tick')
      expect(synth).toHaveBeenCalledOnce()
    } finally { params.set(effectsVolume.def.id, savedVolume) }
  })

  it('resets travel on the first loading hold and on pause without resetting on nested releases', () => {
    const { audio, resetTravel, resetDescent } = mix()
    Object.assign(audio, { context: undefined })
    const first = audio.holdLoadingAudio(), second = audio.holdLoadingAudio()
    expect(resetTravel).toHaveBeenCalledOnce()
    first()
    expect(resetDescent).not.toHaveBeenCalled()
    second()
    expect(resetDescent).toHaveBeenCalledOnce()
    expect(resetTravel).toHaveBeenCalledOnce()
    audio.pause()
    audio.pause()
    expect(resetTravel).toHaveBeenCalledTimes(2)
  })

  it('adds rolling texture only for genuine moving contact and leaves room for slide feedback', () => {
    const rolling: MotionAudio = { speed: 14, throttle: .4, airborne: false, grounded: true, rollingContact: 1 }
    const amount = rollingDetail(rolling)
    expect(amount).toBeGreaterThan(0)
    expect(rollingDetail({ ...rolling, rollingContact: .5 })).toBeLessThan(amount)
    expect(rollingDetail({ ...rolling, slip: 7 })).toBeLessThan(amount)
    expect(rollingDetail({ ...rolling, slide: 12 })).toBe(0)
    for (const variation of [{ airborne: true }, { rollingContact: 0 }, { submerged: 1 }, { zorbed: true }, { speed: 0 }]) {
      expect(rollingDetail({ ...rolling, ...variation })).toBe(0)
    }
  })
})
