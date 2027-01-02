/**
 * Regression invariants for Web Audio numerical stability, Nyquist clamping at 8 kHz,
 * 192 kHz delay-line sizing, non-finite AudioParam resilience, worklet-less context fallback,
 * and post-dispose silence across src/audio/**.
 */
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import vm from 'node:vm'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { AirLevel } from '../../src/audio/airLevel'
import { AtmosphericMix } from '../../src/audio/AtmosphericMix'
import { synthCue } from '../../src/audio/Cues'
import { synthDescentWhoosh } from '../../src/audio/DescentWhoosh'
import { holdGain } from '../../src/audio/holdGain'
import { scheduleMasterFadeIn, scheduleMasterFadeOut } from '../../src/audio'
import { LandmarkVoice } from '../../src/audio/landmarkVoice'
import { ScoreSynth } from '../../src/audio/score/ScoreSynth'
import { BeamVoice, CraftVoice, Silence, UfoBus, WorldBed, playEvent } from '../../src/audio/ufo/voices'
import { WorldAudio } from '../../src/audio/WorldAudio'
import { sanctuaryVisit } from '../../src/world/terrain/sanctuaryVisit'

interface StrictParam {
  value: number
  minValue: number
  maxValue: number
  written: number[]
  setValueAtTime: ReturnType<typeof vi.fn>
  setTargetAtTime: ReturnType<typeof vi.fn>
  linearRampToValueAtTime: ReturnType<typeof vi.fn>
  exponentialRampToValueAtTime: ReturnType<typeof vi.fn>
  cancelScheduledValues: ReturnType<typeof vi.fn>
  cancelAndHoldAtTime: ReturnType<typeof vi.fn>
}

function makeStrictParam(initial = 1, minValue = -Infinity, maxValue = Infinity): StrictParam {
  const written: number[] = []
  let value = initial
  const assertFinite = (v: number, label: string) => {
    if (!Number.isFinite(v)) throw new TypeError(`non-finite ${label}: ${v}`)
  }
  const assertPositive = (v: number, label: string) => {
    assertFinite(v, label)
    if (v <= 0) throw new RangeError(`non-positive ${label}: ${v}`)
  }
  return {
    minValue,
    maxValue,
    written,
    get value() { return value },
    set value(v: number) {
      assertFinite(v, 'value')
      value = v
      written.push(v)
    },
    setValueAtTime: vi.fn((v: number, t: number) => {
      assertFinite(v, 'setValueAtTime.value')
      assertFinite(t, 'setValueAtTime.time')
      value = v
      written.push(v)
    }),
    setTargetAtTime: vi.fn((v: number, t: number, tau: number) => {
      assertFinite(v, 'setTargetAtTime.value')
      assertFinite(t, 'setTargetAtTime.time')
      assertPositive(tau, 'setTargetAtTime.tau')
      value = v
      written.push(v)
    }),
    linearRampToValueAtTime: vi.fn((v: number, t: number) => {
      assertFinite(v, 'linearRampToValueAtTime.value')
      assertFinite(t, 'linearRampToValueAtTime.time')
      value = v
      written.push(v)
    }),
    exponentialRampToValueAtTime: vi.fn((v: number, t: number) => {
      assertPositive(v, 'exponentialRampToValueAtTime.value')
      assertFinite(t, 'exponentialRampToValueAtTime.time')
      value = v
      written.push(v)
    }),
    cancelScheduledValues: vi.fn((t: number) => { assertFinite(t, 'cancelScheduledValues.time') }),
    cancelAndHoldAtTime: vi.fn((t: number) => { assertFinite(t, 'cancelAndHoldAtTime.time') }),
  }
}

function makeStrictAudioContext(sampleRate = 8000, withWorklet = true) {
  const nyquist = sampleRate * 0.5
  const freqParams: StrictParam[] = []
  let convolverCount = 0
  const node = <T extends object>(extra: T) => ({ connect: vi.fn((n: unknown) => n), disconnect: vi.fn(), ...extra })
  const makeFreq = (initial: number) => {
    const p = makeStrictParam(initial, -nyquist, nyquist)
    freqParams.push(p)
    return p
  }
  const ctx = {
    sampleRate,
    currentTime: 5,
    state: 'running' as AudioContextState,
    destination: node({}),
    audioWorklet: withWorklet ? { addModule: vi.fn(() => Promise.reject(new Error('unit mock'))) } : undefined,
    createBuffer: (_c: number, length: number) => ({
      length, duration: length / sampleRate, numberOfChannels: _c, sampleRate,
      getChannelData: () => new Float32Array(length),
    }),
    createGain: () => node({ gain: makeStrictParam(1) }),
    createDelay: () => node({ delayTime: makeStrictParam(0) }),
    createChannelMerger: () => node({}),
    createPeriodicWave: () => ({}),
    createStereoPanner: () => node({ pan: makeStrictParam(0, -1, 1) }),
    createDynamicsCompressor: () => node({
      threshold: makeStrictParam(-24), knee: makeStrictParam(30), ratio: makeStrictParam(12),
      attack: makeStrictParam(0.003), release: makeStrictParam(0.25),
    }),
    createConvolver: () => { convolverCount++; return node({ buffer: null as unknown }) },
    createWaveShaper: () => node({ curve: null as unknown, oversample: 'none' }),
    createConstantSource: () => node({ offset: makeStrictParam(0), start: vi.fn(), stop: vi.fn() }),
    createBiquadFilter: () => node({
      type: 'lowpass' as BiquadFilterType,
      frequency: makeFreq(350),
      Q: makeStrictParam(1),
      gain: makeStrictParam(0),
      context: { sampleRate },
    }),
    createBufferSource: () => node({
      buffer: null as unknown, loop: false, playbackRate: makeStrictParam(1),
      start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void),
    }),
    createOscillator: () => node({
      type: 'sine' as OscillatorType,
      frequency: makeFreq(440),
      detune: makeStrictParam(0),
      setPeriodicWave: vi.fn(),
      start: vi.fn(),
      stop: vi.fn(),
      onended: null as null | (() => void),
    }),
    getConvolverCount: () => convolverCount,
    maxWrittenHz: () => {
      let max = 0
      for (const p of freqParams) {
        for (const v of p.written) if (Math.abs(v) > max) max = Math.abs(v)
      }
      return max
    },
  }
  return ctx as unknown as BaseAudioContext & typeof ctx
}

type WorkletInstance = {
  port: { onmessage: ((ev: { data: unknown }) => void) | null }
  process: (inputs: Float32Array[][], outputs: Float32Array[][], params: Record<string, Float32Array>) => boolean
  [key: string]: unknown
}

function loadWorkletClass(file: string, sampleRate: number, initialTime = 0) {
  let registered: (new (options?: unknown) => WorkletInstance) | undefined
  class FakeAudioWorkletProcessor {
    port = { onmessage: null as ((ev: { data: unknown }) => void) | null }
  }
  const sandbox = {
    AudioWorkletProcessor: FakeAudioWorkletProcessor,
    registerProcessor: (_name: string, ctor: new (options?: unknown) => WorkletInstance) => { registered = ctor },
    sampleRate,
    currentTime: initialTime,
    Float32Array,
    Float64Array,
    Int32Array,
    Math,
    Number,
    Array,
  }
  const code = readFileSync(resolve(process.cwd(), 'src/audio/score', file), 'utf8')
  vm.runInNewContext(code, sandbox, { filename: file })
  if (!registered) throw new Error(`Processor not registered in ${file}`)
  return { Ctor: registered, sandbox }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  sanctuaryVisit.charge = 0
  sanctuaryVisit.strength = 0
  sanctuaryVisit.effect = 0
})

describe('AudioWorkletProcessor numerical stability and sample-rate bounds', () => {
  it('choir.worklet.js stays finite at 8 kHz (women formant 5 above Nyquist) and with non-finite params / 256-frame blocks', () => {
    const { Ctor } = loadWorkletClass('choir.worklet.js', 8000)
    const proc = new Ctor()
    proc.port.onmessage?.({ data: { notes: [220, 330, 440, 550], glide: 0.05 } })
    const outL = new Float32Array(256)
    const outR = new Float32Array(256)
    for (let block = 0; block < 200; block++) {
      outL.fill(0); outR.fill(0)
      proc.process([], [[outL, outR]], {
        men: new Float32Array([1]),
        women: new Float32Array([1]),
        open: new Float32Array([1]),
      })
      for (let i = 0; i < outL.length; i++) {
        expect(Number.isFinite(outL[i])).toBe(true)
        expect(Number.isFinite(outR[i])).toBe(true)
        expect(Math.abs(outL[i])).toBeLessThan(10)
        expect(Math.abs(outR[i])).toBeLessThan(10)
      }
    }
    outL.fill(0); outR.fill(0)
    proc.process([], [[outL, outR]], {
      men: new Float32Array([NaN]),
      women: new Float32Array([Infinity]),
      open: new Float32Array([NaN]),
    })
    expect(outL.every(Number.isFinite)).toBe(true)
    expect(outR.every(Number.isFinite)).toBe(true)
  })

  it('hall.worklet.js sanitizes NaN input and invalid decay/damping without permanent feedback poisoning', () => {
    const { Ctor } = loadWorkletClass('hall.worklet.js', 48000)
    const proc = new Ctor({ processorOptions: { sleep: false } })
    const badInL = new Float32Array(128).fill(NaN)
    const badInR = new Float32Array(128).fill(Infinity)
    const outL = new Float32Array(128)
    const outR = new Float32Array(128)
    proc.process([[badInL, badInR]], [[outL, outR]], {
      decay: new Float32Array([0]),
      damping: new Float32Array([NaN]),
    })
    expect(outL.every(Number.isFinite)).toBe(true)
    expect(outR.every(Number.isFinite)).toBe(true)

    const goodIn = new Float32Array(128)
    goodIn[0] = 0.5
    for (let b = 0; b < 40; b++) {
      proc.process([[b === 0 ? goodIn : new Float32Array(128)]], [[outL, outR]], {
        decay: new Float32Array([-5]),
        damping: new Float32Array([2.5]),
      })
      expect(outL.every(Number.isFinite)).toBe(true)
      expect(outR.every(Number.isFinite)).toBe(true)
    }
  })

  it('shimmer.worklet.js sizes its ring buffer for 192 kHz and sanitizes NaN input / out-of-range feedback', () => {
    const { Ctor } = loadWorkletClass('shimmer.worklet.js', 192000)
    const proc = new Ctor({ processorOptions: { sleep: false } })
    expect((proc.size as number)).toBeGreaterThan((proc.echo as number) + (proc.grain as number))
    const inL = new Float32Array(128)
    inL[0] = NaN; inL[1] = 0.25
    const outL = new Float32Array(128)
    const outR = new Float32Array(128)
    for (let b = 0; b < 20; b++) {
      proc.process([[b === 0 ? inL : new Float32Array(128)]], [[outL, outR]], {
        feedback: new Float32Array([b === 0 ? NaN : 5]),
      })
      expect(outL.every(Number.isFinite)).toBe(true)
      expect(outR.every(Number.isFinite)).toBe(true)
    }
  })

  it('pluck.worklet.js clamps velocity, ignores corrupt pending messages, and tolerates non-finite tine fields', () => {
    const { Ctor } = loadWorkletClass('pluck.worklet.js', 48000, 1)
    const proc = new Ctor()
    proc.port.onmessage?.({ data: null })
    proc.port.onmessage?.({ data: { t: NaN, hz: 440, velocity: 1, sustain: 2 } })
    for (let i = 0; i < 100; i++) {
      proc.port.onmessage?.({ data: { t: 999, hz: 440, velocity: 0.5, sustain: 2 } })
    }
    expect((proc.pending as unknown[]).length).toBeLessThanOrEqual(64)
    proc.port.onmessage?.({ data: { t: 1, hz: 440, velocity: 5, sustain: 2, tine: { overtone: NaN, texture: Infinity } } })
    proc.port.onmessage?.({ data: { t: 1, hz: 330, velocity: -2, sustain: 2 } })
    const outL = new Float32Array(128)
    const outR = new Float32Array(128)
    for (let b = 0; b < 10; b++) {
      outL.fill(0); outR.fill(0)
      proc.process([], [[outL, outR]], {})
      for (let i = 0; i < 128; i++) {
        expect(Number.isFinite(outL[i])).toBe(true)
        expect(Number.isFinite(outR[i])).toBe(true)
        expect(Math.abs(outL[i])).toBeLessThan(10)
      }
    }
  })
})

describe('ScoreSynth worklet-less fallback, post-dispose catch, Nyquist clamping, and non-finite guards', () => {
  it('builds cleanly without context.audioWorklet and does not allocate fallback convolver after dispose()', async () => {
    const noWorkletCtx = makeStrictAudioContext(8000, false)
    const synthNoWorklet = new ScoreSynth(noWorkletCtx, noWorkletCtx.destination, false, true)
    await synthNoWorklet.ready
    expect(noWorkletCtx.getConvolverCount()).toBe(1)
    synthNoWorklet.dispose()

    let rejectHall!: (e: Error) => void
    const deferredCtx = makeStrictAudioContext(48000, true)
    ;(deferredCtx as unknown as { audioWorklet?: unknown }).audioWorklet = {
      addModule: vi.fn((url: string) => {
        if (url.includes('hall.worklet.js')) return new Promise<void>((_res, rej) => { rejectHall = rej })
        return Promise.reject(new Error('mock'))
      }),
    }
    const synth = new ScoreSynth(deferredCtx, deferredCtx.destination, false, true)
    synth.dispose()
    rejectHall(new Error('late reject'))
    await synth.ready
    expect(deferredCtx.getConvolverCount()).toBe(0)
  })

  it('guards non-finite calls and clamps high tag/brass/chord frequencies below 8 kHz Nyquist', () => {
    const ctx = makeStrictAudioContext(8000, false)
    const synth = new ScoreSynth(ctx, ctx.destination, false, false)
    synth.setLevel(1, 0)
    expect(() => synth.beginDescent(NaN)).not.toThrow()
    synth.resetDescent()
    expect(() => synth.braam(NaN, NaN)).not.toThrow()
    expect(() => synth.riser(5, NaN)).not.toThrow()
    expect(() => synth.impact(NaN, NaN)).not.toThrow()
    expect(() => synth.bang(NaN, NaN)).not.toThrow()
    expect(() => synth.play({
      index: 0,
      chord: { mode: 'lydian', degree: 0, pad: [60, 64, 67, 71, 74], root: 48, tonic: 0 },
      tag: { midi: 112, velocity: 1, steps: 1 },
      brass: { midi: 84, velocity: 1, steps: 4 },
      bass: { midi: 48, velocity: 1, steps: 2 },
      lead: { midi: 108, velocity: 1, steps: 2 },
    }, 5, 0.125)).not.toThrow()
    expect(ctx.maxWrittenHz()).toBeLessThanOrEqual(4000)
    synth.dispose()
  })
})

describe('Cues, DescentWhoosh, holdGain, AirLevel, WorldAudio, AtmosphericMix, LandmarkVoice, and master fades', () => {
  it('guards non-finite options and clamps all cue frequencies at 8 kHz', () => {
    vi.useFakeTimers()
    const ctx = makeStrictAudioContext(8000, false)
    const noise = ctx.createBuffer(1, 8000, 8000)
    const stops: Array<() => void> = []
    for (const cue of ['click', 'lava', 'beam', 'tagged', 'materialize', 'emerge', 'splash', 'thunderCrackle'] as const) {
      expect(() => {
        stops.push(synthCue(ctx, ctx.destination, cue, noise, () => {}, { level: NaN, seconds: NaN }))
      }).not.toThrow()
    }
    expect(ctx.maxWrittenHz()).toBeLessThanOrEqual(4000)
    for (const stop of stops) stop()
  })

  it('guards DescentWhoosh.cut(NaN), holdGain(NaN), AirLevel(NaN), and scheduleMasterFadeOut/In(NaN)', () => {
    const ctx = makeStrictAudioContext(48000, false)
    const noise = ctx.createBuffer(1, 48000, 48000)
    const whoosh = synthDescentWhoosh(ctx, ctx.destination, noise, 1.5, () => {})
    expect(() => whoosh.cut(NaN)).not.toThrow()
    expect(Number.isFinite(whoosh.end)).toBe(true)
    whoosh.stop()

    const p = makeStrictParam(0.5) as unknown as AudioParam
    expect(() => holdGain(p, NaN)).not.toThrow()
    const air = new AirLevel()
    expect(() => air.update(p, NaN, 5, NaN, false)).not.toThrow()
    expect(() => scheduleMasterFadeOut(p, 5, NaN)).not.toThrow()
    expect(() => scheduleMasterFadeIn(p, 5, 0.8, NaN)).not.toThrow()
    expect(() => scheduleMasterFadeOut(p, NaN, 0.5)).not.toThrow()
    expect(() => scheduleMasterFadeIn(p, NaN, 0.8, 0.5)).not.toThrow()
  })

  it('ignores update() after dispose() in WorldAudio and AtmosphericMix, and guards LandmarkVoice visit fields', () => {
    const ctx = makeStrictAudioContext(8000, false)
    const noise = ctx.createBuffer(1, 8000, 8000)
    const world = new WorldAudio(ctx, ctx.destination, noise)
    world.dispose()
    expect(() => world.update(1, true, { waterfall: 1, archDraft: 1 }, 10)).not.toThrow()
    expect(() => world.update(1, true, undefined, NaN)).not.toThrow()

    const mix = new AtmosphericMix(ctx, ctx.destination)
    expect(() => mix.update(0.5, NaN)).not.toThrow()
    mix.dispose()
    expect(() => mix.update(0.5, 10)).not.toThrow()

    const lm = new LandmarkVoice(ctx, ctx.destination)
    sanctuaryVisit.charge = Infinity
    sanctuaryVisit.effect = 5
    sanctuaryVisit.strength = NaN
    expect(() => lm.update(
      { active: true, kind: 0, seed: 1, x: 0, y: 0, z: 0, radius: 50, distance: 10, speed: 5, swell: 0.8, clock: 1, effect: 1, gathered: 4, chorus: 4 },
      { x: 10, y: 0, z: 0 },
      { x: 0, y: 0, z: 0, w: 1 },
      true,
      5,
      1,
      1,
    )).not.toThrow()
    lm.dispose()
  })
})

describe('UFO voices Nyquist clamping, non-finite guards, and post-dispose safety', () => {
  it('clamps orb partials, condense, and squeal at 8 kHz and guards non-finite parameters', () => {
    const ctx = makeStrictAudioContext(8000, false)
    const makeGainNode = (_c: BaseAudioContext, opts?: { gain?: number }) => {
      const n = ctx.createGain()
      if (opts?.gain !== undefined) n.gain.value = opts.gain
      return n
    }
    vi.stubGlobal('GainNode', vi.fn(function (c: BaseAudioContext, opts?: { gain?: number }) { return makeGainNode(c, opts) }))
    vi.stubGlobal('StereoPannerNode', vi.fn(function () { return ctx.createStereoPanner() }))
    vi.stubGlobal('BiquadFilterNode', vi.fn(function (_c: BaseAudioContext, opts?: { type?: BiquadFilterType; frequency?: number; Q?: number }) {
      const f = ctx.createBiquadFilter()
      if (opts?.type) f.type = opts.type
      if (opts?.frequency !== undefined) f.frequency.value = opts.frequency
      if (opts?.Q !== undefined) f.Q.value = opts.Q
      return f
    }))
    vi.stubGlobal('OscillatorNode', vi.fn(function (_c: BaseAudioContext, opts?: { type?: OscillatorType; frequency?: number }) {
      const o = ctx.createOscillator()
      if (opts?.type) o.type = opts.type
      if (opts?.frequency !== undefined) o.frequency.value = opts.frequency
      return o
    }))
    vi.stubGlobal('AudioBufferSourceNode', vi.fn(function (_c: BaseAudioContext, opts?: { buffer?: AudioBuffer; loop?: boolean }) {
      const s = ctx.createBufferSource()
      if (opts?.buffer) s.buffer = opts.buffer
      if (opts?.loop !== undefined) s.loop = opts.loop
      return s
    }))
    vi.stubGlobal('DynamicsCompressorNode', vi.fn(function () { return ctx.createDynamicsCompressor() }))

    const bus = new UfoBus(ctx, ctx.destination)
    expect(() => bus.setVolume(NaN)).not.toThrow()

    const craft = new CraftVoice(ctx, bus.input, 'orb', 42, 3)
    expect(() => craft.update(50, -200, NaN, NaN, NaN, NaN, NaN)).not.toThrow()
    craft.dispose()
    expect(() => craft.update(50, 0, 1, 0, 1, 1, 1)).not.toThrow()

    const bed = new WorldBed(ctx, ctx.destination, 7)
    expect(() => bed.setLevel(NaN)).not.toThrow()
    const silence = new Silence(ctx, bed)
    expect(() => silence.hush(NaN, NaN, NaN)).not.toThrow()
    bed.dispose()
    expect(() => bed.setLevel(1)).not.toThrow()

    const beam = new BeamVoice(ctx, bus.input, 3)
    expect(() => beam.set(NaN, NaN, NaN)).not.toThrow()
    beam.dispose()
    expect(() => beam.set(1, 1, 1)).not.toThrow()

    expect(() => playEvent(ctx, bus.input, 'materialise', { seed: 7, family: 'orb', look: 'condense', distance: 40, size: 3, level: NaN })).not.toThrow()
    expect(() => playEvent(ctx, bus.input, 'squeal', { seed: 7, family: 'orb', distance: 40, size: 3, level: 1 })).not.toThrow()
    expect(ctx.maxWrittenHz()).toBeLessThanOrEqual(4000)

    bus.dispose()
  })
})
