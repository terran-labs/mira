/**
 * Regression invariants for GameAudio pause/mute/hush lifecycle, shared AudioContext statechange
 * listener cleanup, non-finite spatial coordinate safety, Score/ScoreSynth disposal hygiene,
 * safe mid-playback source stopping, and 8 kHz Nyquist clamping.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { synthImpact } from '../../src/audio/Impacts'
import { muted } from '../../src/audio/params'
import { synthRoomArrival } from '../../src/audio/RoomArrival'
import { Score, scoreLite } from '../../src/audio/score/Score'
import { ScoreSynth } from '../../src/audio/score/ScoreSynth'
import { synthMaterializeDrop } from '../../src/audio/VehicleCues'

function makeParam(initial = 1) {
  const written: number[] = []
  let value = initial
  return {
    get value() { return value },
    set value(v: number) {
      if (!Number.isFinite(v)) throw new TypeError('non-finite AudioParam write')
      value = v
      written.push(v)
    },
    written,
    setValueAtTime: vi.fn((v: number) => { written.push(v) }),
    setTargetAtTime: vi.fn((v: number) => { written.push(v) }),
    linearRampToValueAtTime: vi.fn((v: number) => { written.push(v) }),
    exponentialRampToValueAtTime: vi.fn((v: number) => { written.push(v) }),
    setValueCurveAtTime: vi.fn(),
    cancelScheduledValues: vi.fn(),
    cancelAndHoldAtTime: vi.fn(),
  }
}

function makeMockAudioContext(sampleRate = 48000, initialState: AudioContextState = 'running') {
  const oscs: Array<{ frequency: ReturnType<typeof makeParam>; stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; onended: null | (() => void) }> = []
  const node = <T extends object>(extra: T) => ({ connect: vi.fn((n: unknown) => n), disconnect: vi.fn(), ...extra })
  let stateChangeCount = 0
  const capacityListeners = new Set<(...args: unknown[]) => void>()
  const base = new EventTarget()
  const addOrig = base.addEventListener.bind(base)
  const remOrig = base.removeEventListener.bind(base)
  const ctx = Object.assign(base, {
    sampleRate,
    currentTime: 10,
    state: initialState,
    destination: node({}),
    listener: {
      positionX: makeParam(0), positionY: makeParam(0), positionZ: makeParam(0),
      forwardX: makeParam(0), forwardY: makeParam(0), forwardZ: makeParam(-1),
      upX: makeParam(0), upY: makeParam(1), upZ: makeParam(0),
    },
    audioWorklet: { addModule: vi.fn(() => Promise.reject(new Error('no worklet in unit mock'))) },
    renderCapacity: {
      start: vi.fn(),
      addEventListener: vi.fn((_t: string, fn: (...args: unknown[]) => void) => { capacityListeners.add(fn) }),
      removeEventListener: vi.fn((_t: string, fn: (...args: unknown[]) => void) => { capacityListeners.delete(fn) }),
    },
    addEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | AddEventListenerOptions) {
      if (type === 'statechange') stateChangeCount++
      addOrig(type, listener, options)
    },
    removeEventListener(type: string, listener: EventListenerOrEventListenerObject, options?: boolean | EventListenerOptions) {
      if (type === 'statechange') stateChangeCount--
      remOrig(type, listener, options)
    },
    resume: vi.fn(async () => { ctx.state = 'running'; ctx.dispatchEvent(new Event('statechange')) }),
    suspend: vi.fn(async () => { ctx.state = 'suspended'; ctx.dispatchEvent(new Event('statechange')) }),
    close: vi.fn(async () => { ctx.state = 'closed' }),
    createBuffer: (_c: number, length: number) => ({ length, duration: length / sampleRate, numberOfChannels: 1, sampleRate, getChannelData: () => new Float32Array(length) }),
    createGain: () => node({ gain: makeParam(1) }),
    createDelay: () => node({ delayTime: makeParam(0) }),
    createChannelMerger: () => node({}),
    createPeriodicWave: () => ({}),
    createStereoPanner: () => node({ pan: makeParam(0) }),
    createPanner: () => node({ panningModel: 'HRTF', distanceModel: 'inverse', refDistance: 1, maxDistance: 1000, rolloffFactor: 1, positionX: makeParam(0), positionY: makeParam(0), positionZ: makeParam(0) }),
    createDynamicsCompressor: () => node({ threshold: makeParam(-24), knee: makeParam(30), ratio: makeParam(12), attack: makeParam(0.003), release: makeParam(0.25) }),
    createConvolver: () => node({ buffer: null as unknown }),
    createWaveShaper: () => node({ curve: null as unknown, oversample: 'none' }),
    createConstantSource: () => node({ offset: makeParam(0), start: vi.fn(), stop: vi.fn() }),
    createBiquadFilter: () => node({ type: 'lowpass' as BiquadFilterType, frequency: makeParam(350), Q: makeParam(1), gain: makeParam(0), context: { sampleRate } }),
    createBufferSource: () => node({ buffer: null as unknown, loop: false, start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) }),
    createOscillator: () => {
      const o = node({ type: 'sine', frequency: makeParam(440), detune: makeParam(0), setPeriodicWave: vi.fn(), start: vi.fn(), stop: vi.fn(), onended: null as null | (() => void) })
      oscs.push(o)
      return o
    },
    getStateChangeListenerCount: () => stateChangeCount,
    getCapacityListenerCount: () => capacityListeners.size,
  })
  return { ctx: ctx as unknown as AudioContext & typeof ctx, oscs }
}

afterEach(() => {
  vi.useRealTimers()
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
  params.set(muted.def.id, false)
  params.set(scoreLite.def.id, scoreLite.def.default)
})

function stubDom() {
  vi.stubGlobal('document', { addEventListener: vi.fn(), removeEventListener: vi.fn(), hidden: false })
  vi.stubGlobal('window', { addEventListener: vi.fn(), removeEventListener: vi.fn(), setTimeout, clearTimeout })
}

describe('GameAudio mute -> pause -> unmute -> resume lifecycle and listener hygiene', () => {
  it('clears hushed after unmuting while paused so update() resumes cleanly on resume()', () => {
    vi.useFakeTimers()
    stubDom()
    const { ctx } = makeMockAudioContext(48000, 'running')
    const audio = new GameAudio(new PerspectiveCamera())
    const master = ctx.createGain()
    const engineUpdate = vi.fn()
    const worldUpdate = vi.fn()
    const weatherUpdate = vi.fn(() => 0)
    const syncMixSpy = vi.fn()
    Object.assign(audio as unknown as Record<string, unknown>, {
      context: ctx,
      master,
      music: ctx.createGain(),
      effects: ctx.createGain(),
      cueBus: ctx.createGain(),
      uiCueBus: ctx.createGain(),
      worldBus: ctx.createGain(),
      remoteBus: ctx.createGain(),
      submerge: ctx.createBiquadFilter(),
      engine: { update: engineUpdate, noise: ctx.createBuffer(1, 48000, 48000), dispose: vi.fn() },
      world: { update: worldUpdate, dispose: vi.fn() },
      weatherWind: { update: weatherUpdate, dispose: vi.fn() },
    })
    audio.enabled = true

    // 1. Mute and let the 200 ms hush timer suspend the context and set hushed = true.
    params.set(muted.def.id, true)
    vi.advanceTimersByTime(250)
    expect((audio as unknown as { hushed: boolean }).hushed).toBe(true)

    // 2. Pause while muted, then unmute inside Pause Settings, then resume.
    audio.pause(0)
    params.set(muted.def.id, false)
    audio.resume(0.5)
    expect((audio as unknown as { hushed: boolean }).hushed).toBe(false)

    // 3. update() must now tick the engine instead of staying deadlocked in hushed state.
    audio.update()
    expect(engineUpdate).toHaveBeenCalledTimes(1)
    void syncMixSpy
    audio.dispose()
  })

  it('removes statechange listeners when pausing/disposing while context is suspended', () => {
    stubDom()
    const { ctx } = makeMockAudioContext(48000, 'suspended')
    // Keep resume pending (e.g. iOS awaiting user tap) so statechange stays armed until cleared.
    ctx.resume = vi.fn(async () => {})
    const audio = new GameAudio(new PerspectiveCamera())
    Object.assign(audio as unknown as Record<string, unknown>, {
      context: ctx,
      master: ctx.createGain(),
    })

    audio.pause(0)
    audio.resume(0.5)
    expect(ctx.getStateChangeListenerCount()).toBe(1)

    // Repeated pause/resume must not stack listeners.
    audio.pause(0)
    expect(ctx.getStateChangeListenerCount()).toBe(0)
    audio.resume(0.5)
    expect(ctx.getStateChangeListenerCount()).toBe(1)

    audio.dispose()
    expect(ctx.getStateChangeListenerCount()).toBe(0)
  })

  it('guards non-finite panner and listener coordinates without throwing TypeError', () => {
    stubDom()
    const { ctx } = makeMockAudioContext(48000, 'running')
    const camera = new PerspectiveCamera()
    camera.position.set(Number.NaN, 5, 0)
    const audio = new GameAudio(camera)
    Object.assign(audio as unknown as Record<string, unknown>, {
      context: ctx,
      master: ctx.createGain(),
      music: ctx.createGain(),
      effects: ctx.createGain(),
      cueBus: ctx.createGain(),
      uiCueBus: ctx.createGain(),
      worldBus: ctx.createGain(),
      remoteBus: ctx.createGain(),
      submerge: ctx.createBiquadFilter(),
      engine: { update: vi.fn(), noise: ctx.createBuffer(1, 48000, 48000), dispose: vi.fn() },
      world: { update: vi.fn(), dispose: vi.fn() },
      weatherWind: { update: vi.fn(() => 0), dispose: vi.fn() },
    })
    audio.enabled = true

    expect(() => audio.update()).not.toThrow()
    expect(() => audio.play('laserShot', { x: Number.NaN, y: 0, z: Number.POSITIVE_INFINITY })).not.toThrow()
    expect(() => audio.cue('splash', { x: Number.POSITIVE_INFINITY, y: 0, z: 0 })).not.toThrow()
    audio.dispose()
  })
})

describe('Safe mid-playback stop, Score/ScoreSynth disposal, and 8 kHz Nyquist clamping', () => {
  it('completes disconnect and onEnd in synthRoomArrival and synthMaterializeDrop even if an earlier source throws on stop()', () => {
    const { ctx, oscs } = makeMockAudioContext(48000, 'running')
    const out = ctx.createGain()
    const noise = ctx.createBuffer(1, 48000, 48000)

    const onArrivalEnd = vi.fn()
    const stopArrival = synthRoomArrival(ctx, out, noise, onArrivalEnd)
    oscs[0].stop.mockImplementationOnce(() => { throw new DOMException('already stopped', 'InvalidStateError') })
    expect(() => stopArrival()).not.toThrow()
    expect(onArrivalEnd).toHaveBeenCalledOnce()

    const beforeDrop = oscs.length
    const onDropEnd = vi.fn()
    const stopDrop = synthMaterializeDrop(ctx, out, onDropEnd)
    oscs[beforeDrop].stop.mockImplementationOnce(() => { throw new DOMException('already stopped', 'InvalidStateError') })
    expect(() => stopDrop()).not.toThrow()
    expect(oscs[beforeDrop + 1].stop).toHaveBeenCalledTimes(2) // scheduled stop(at + end) + immediate stop()
    expect(onDropEnd).toHaveBeenCalledOnce()
  })

  it('removes renderCapacity listener and flushes retiring synth on Score.dispose(), and stops active glass tones on ScoreSynth.dispose()', () => {
    vi.useFakeTimers()
    const { ctx, oscs } = makeMockAudioContext(48000, 'running')
    const out = ctx.createGain()
    const score = new Score(ctx, out, 42)
    expect(ctx.getCapacityListenerCount()).toBe(1)

    // Trigger a lite tier swap so the old synth is queued on a 1500 ms retire timer.
    const oldSynth = score.synth
    const oldDispose = vi.spyOn(oldSynth, 'dispose')
    params.set(scoreLite.def.id, !scoreLite.value)
    score.update({ playing: false, speed: 0, throttle: 0, airborne: false, clearance: 0, altitude: 0, submerged: 0, lava: 0 }, 10.5)
    expect(oldDispose).not.toHaveBeenCalled()

    // Trigger a lobby glass note on the active synth, then dispose Score immediately.
    const beforeGlass = oscs.length
    score.synth.play({ index: 0, glass: { midi: 72, velocity: 0.5, steps: 8 } }, 10.6, 0.15)
    const glassOscs = oscs.slice(beforeGlass)
    expect(glassOscs.length).toBe(4)

    score.dispose()
    expect(ctx.getCapacityListenerCount()).toBe(0)
    expect(oldDispose).toHaveBeenCalledOnce()
    for (const o of glassOscs) {
      expect(o.stop).toHaveBeenCalledTimes(2) // initial scheduled stop(end) + immediate dispose stop()
      expect(o.disconnect).toHaveBeenCalled()
    }
  })

  it('clamps glass impact oscillator tones below Nyquist on 8 kHz contexts', () => {
    const { ctx, oscs } = makeMockAudioContext(8000, 'running')
    const out = ctx.createGain()
    const stop = synthImpact(ctx, out, { kind: 'glass', strength: 1, seed: 7 })
    for (const o of oscs) {
      for (const hz of o.frequency.written) {
        expect(hz).toBeLessThanOrEqual(4000)
        expect(hz).toBeGreaterThanOrEqual(1)
      }
    }
    stop()
  })
})
