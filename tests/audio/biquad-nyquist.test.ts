/**
 * Audio Nyquist clamp & mute lifecycle invariants (#739 + Android 32 kHz BiquadFilter hygiene).
 *
 * Bugs these catch:
 *  - Chromium on Android defaults AudioContext.sampleRate to 32000 Hz (Nyquist 16000 Hz). Writing
 *    20000 or 18000 Hz to a BiquadFilterNode logs Blink's nominal-range clamp console warning.
 *  - Entering a world while muted (audio.muted = true) calling unlock() or warpLoadingOutput()
 *    waking a suspended AudioContext or spawning descent whoosh voices while muted.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { synthImpact } from '../../src/audio/Impacts'
import { clampAudioHz, nyquistOf } from '../../src/audio/nyquist'
import { OmegaVoice } from '../../src/audio/omegaVoice'
import { descentWarp, impactBrightness, muted } from '../../src/audio/params'
import { applySubmerge, ScoreSynth } from '../../src/audio/score/ScoreSynth'

function makeParam(initial = 1) {
  const written: number[] = []
  let value = initial
  return {
    get value() { return value },
    set value(v: number) { value = v; written.push(v) },
    written,
    setValueAtTime: vi.fn((v: number) => { written.push(v) }),
    setTargetAtTime: vi.fn((v: number) => { written.push(v) }),
    linearRampToValueAtTime: vi.fn((v: number) => { written.push(v) }),
    exponentialRampToValueAtTime: vi.fn((v: number) => { written.push(v) }),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockContext(sampleRate: number) {
  const filters: Array<{ type: BiquadFilterType; frequency: ReturnType<typeof makeParam>; Q: ReturnType<typeof makeParam>; context: { sampleRate: number } }> = []
  const node = <T extends object>(extra: T) => ({ connect: vi.fn((n: unknown) => n), disconnect: vi.fn(), ...extra })
  const ctx = Object.assign(new EventTarget(), {
    sampleRate,
    currentTime: 10,
    state: 'running' as AudioContextState,
    destination: node({}),
    createBuffer: (_c: number, length: number) => ({ length, numberOfChannels: 1, sampleRate, getChannelData: () => new Float32Array(length) }),
    createGain: () => node({ gain: makeParam(1) }),
    createOscillator: () => node({ type: 'sine', frequency: makeParam(440), detune: makeParam(0), start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) }),
    createBufferSource: () => node({ buffer: null as unknown, loop: false, start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) }),
    createWaveShaper: () => node({ curve: null as unknown, oversample: 'none' }),
    createConstantSource: () => node({ offset: makeParam(0), start: vi.fn(), stop: vi.fn() }),
    createBiquadFilter: () => {
      const f = node({ type: 'lowpass' as BiquadFilterType, frequency: makeParam(350), Q: makeParam(1), context: { sampleRate } })
      filters.push(f)
      return f
    },
  })
  return { ctx: ctx as unknown as AudioContext, filters }
}

afterEach(() => {
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  params.set(muted.def.id, false)
  params.set(impactBrightness.def.id, impactBrightness.def.default)
  params.set(descentWarp.def.id, descentWarp.def.default)
})

describe('BiquadFilter Nyquist clamping at 32 kHz and lower rates', () => {
  it('clamps out-of-range and non-finite frequencies to [min, sampleRate / 2]', () => {
    expect(nyquistOf({ sampleRate: 32000 })).toBe(16000)
    expect(clampAudioHz({ sampleRate: 32000 }, 20000, 1)).toBe(16000)
    expect(clampAudioHz({ sampleRate: 24000 }, 16000, 1)).toBe(12000)
    expect(clampAudioHz({ sampleRate: 48000 }, 20000, 1)).toBe(20000)
    expect(clampAudioHz({ sampleRate: 32000 }, NaN, 1)).toBe(1)
    expect(clampAudioHz({ sampleRate: 32000 }, Infinity, 1)).toBe(1)
    expect(clampAudioHz({ sampleRate: 32000 }, -50, 1)).toBe(1)
  })

  it.each([32000, 24000, 8000])('never writes a filter frequency above Nyquist at %i Hz', (rate) => {
    const nyquist = rate * 0.5
    const { ctx, filters } = makeMockContext(rate)
    const out = ctx.createGain()

    // applySubmerge at depth = 0 (open sky) and depth = 1 (deep underwater)
    const submerge = ctx.createBiquadFilter()
    applySubmerge(submerge, 0, 10)
    applySubmerge(submerge, 1, 10.5)

    // ScoreSynth.beginDescent (warp dive filter)
    const voice = () => ({ detune: makeParam(0) })
    const swell = { connect: vi.fn(), disconnect: vi.fn() }
    const synth = Object.assign(Object.create(ScoreSynth.prototype), {
      context: ctx, swell, out, disposed: false,
      padOscs: [[voice()]], drone: [voice()], choirOscs: [voice()], organOscs: [voice()], haloOscs: [], leadOscs: [voice()],
    }) as ScoreSynth
    synth.beginDescent(1.4)
    synth.resetDescent()

    // Vehicle impact at maximum strength & brightness
    params.set(impactBrightness.def.id, 2)
    const stopImpact = synthImpact(ctx, out, { kind: 'vehicle', strength: 1, hull: 'jet', other: 'buggy', seed: 7 })
    stopImpact()

    // OmegaVoice dry + submerged
    const omega = new OmegaVoice(ctx, out)
    omega.update({ speed: 30, throttle: 1, grounded: true, submerged: 0, roofOpen: 0, crab: 0 }, 0.016, true, 10, 1)
    omega.dispose()

    expect(filters.length).toBeGreaterThan(3)
    for (const f of filters) {
      for (const hz of f.frequency.written) {
        expect(Number.isFinite(hz)).toBe(true)
        expect(hz).toBeGreaterThanOrEqual(0)
        expect(hz).toBeLessThanOrEqual(nyquist)
      }
    }
  })
})

describe('mute stays silent across lobby and world transitions (#739)', () => {
  it('does not resume a hushed context on unlock() or launch a descent whoosh while muted', async () => {
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', () => {})

    const audio = new GameAudio(new PerspectiveCamera())
    const resume = vi.fn(async () => {})
    const close = vi.fn(async () => {})
    const clock = Object.assign(new EventTarget(), {
      currentTime: 5,
      state: 'suspended' as AudioContextState,
      sampleRate: 32000,
      resume,
      close,
      destination: { connect: vi.fn(), disconnect: vi.fn() },
      createGain: () => ({ gain: makeParam(1), context: clock, connect: vi.fn((n: unknown) => n), disconnect: vi.fn() }),
    })
    const loadingGain = { gain: makeParam(1), context: clock, connect: vi.fn(), disconnect: vi.fn() }
    const beginDescent = vi.fn()
    const resetDescent = vi.fn()
    audio['context'] = clock as unknown as AudioContext
    audio['loadingGain'] = loadingGain as unknown as GainNode
    audio['uiCueBus'] = { gain: makeParam(0.5), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['score'] = { beginDescent, resetDescent, resetTravel: vi.fn(), dispose: vi.fn() } as unknown as NonNullable<typeof audio['score']>
    audio['master'] = { gain: makeParam(0), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['music'] = { gain: makeParam(0), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['effects'] = { gain: makeParam(0.7), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['cueBus'] = { gain: makeParam(0.5), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['worldBus'] = { gain: makeParam(0.45), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode
    audio['remoteBus'] = { gain: makeParam(0.65), connect: vi.fn(), disconnect: vi.fn() } as unknown as GainNode

    try {
      params.set(muted.def.id, true)
      await audio.unlock()
      expect(resume).not.toHaveBeenCalled()

      // Simulate entering a world while muted even if the context has not suspended yet
      clock.state = 'running'
      const release = audio.holdLoadingAudio({ descentSeconds: 1.5 })
      expect(beginDescent).not.toHaveBeenCalled()
      release()

      // Leaving back to lobby keeps muted true
      audio.setLobbyVisible(true)
      expect(audio.isMuted).toBe(true)

      // Unmuting resumes cleanly
      clock.state = 'suspended'
      params.set(muted.def.id, false)
      expect(resume).toHaveBeenCalled()
    } finally {
      audio.dispose()
    }
  })
})
