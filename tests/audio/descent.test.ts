// The dive into a world (issue 453): the music slows, dims and fades under a whoosh. What must
// stay true: every ramp and stop is scheduled on the audio clock when the dive starts, so a main
// thread that stalls building the world still ends in exact silence with nothing left sounding;
// a skipped dive is silent at once; and with the preview off the shipped 0.12 s cut is unchanged.
// How it sounds (the pitch drop, the filter's sweep, the whoosh's levels) is tuning, heard in a
// browser, and is not pinned here beyond its direction.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { GameAudio } from '../../src/audio'
import { synthDescentWhoosh } from '../../src/audio/DescentWhoosh'
import { DESCENT_SECONDS, ScoreSynth } from '../../src/audio/score/ScoreSynth'
import { params } from '../../shared/params'
import { descentWarp } from '../../src/audio/params'

type Call = [string, ...number[]]
/** An AudioParam that records what was scheduled on it, in order. */
function param(value = 1) {
  const calls: Call[] = []
  const record = (name: string) => vi.fn((...args: number[]) => { calls.push([name, ...args]) })
  return {
    value, calls, cancelAndHoldAtTime: record('hold'), cancelScheduledValues: record('cancel'), setValueAtTime: record('set'),
    linearRampToValueAtTime: record('linear'), exponentialRampToValueAtTime: record('exponential'), setTargetAtTime: record('target'),
  }
}
type Param = ReturnType<typeof param>
/** The last thing scheduled on a param: [value, time]. */
const last = (p: Param) => p.calls.filter(c => c[0] !== 'hold' && c[0] !== 'cancel').at(-1)!.slice(1) as [number, number]
function node<T extends object>(extra: T) {
  return { connect: vi.fn((next: unknown) => next), disconnect: vi.fn(), ...extra }
}
/** A context that hands out recording nodes and keeps them for inspection. */
function clock(now = 10) {
  const made = { gains: [] as { gain: Param; connect: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn> }[], filters: [] as ReturnType<typeof filter>[], sources: [] as ReturnType<typeof source>[], constants: [] as ReturnType<typeof constant>[] }
  const source = () => node({ type: 'sine', buffer: null as unknown, loop: false, frequency: param(440), detune: param(0), start: vi.fn(), stop: vi.fn(), onended: undefined as undefined | (() => void) })
  const filter = () => node({ type: 'lowpass', frequency: param(350), Q: param(1) })
  const constant = () => node({ offset: param(1), start: vi.fn(), stop: vi.fn() })
  const context = Object.assign(new EventTarget(), {
    currentTime: now, state: 'running', destination: node({}), sampleRate: 8000,
    createBuffer: (_channels: number, length: number) => { const data = new Float32Array(length); return { length, numberOfChannels: 1, sampleRate: 8000, getChannelData: () => data } },
    createGain: () => { const g = node({ gain: param(1) }); made.gains.push(g); return g },
    createOscillator: () => { const s = source(); made.sources.push(s); return s },
    createBufferSource: () => { const s = source(); made.sources.push(s); return s },
    createBiquadFilter: () => { const f = filter(); made.filters.push(f); return f },
    createConstantSource: () => { const c = constant(); made.constants.push(c); return c },
  })
  return { context, made }
}
/** Fail the test if the code under test asks the main thread to do anything later. */
function noTimers() {
  const timeout = vi.spyOn(globalThis, 'setTimeout'), interval = vi.spyOn(globalThis, 'setInterval')
  return () => { expect(timeout).not.toHaveBeenCalled(); expect(interval).not.toHaveBeenCalled() }
}

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); params.set(descentWarp.def.id, descentWarp.def.default) })

describe('the score during a dive', () => {
  /** A synth with only what the dive touches: its sustained voices and the last two gains of its output. */
  function synth() {
    const { context, made } = clock()
    const voice = () => node({ detune: param(0) })
    const voices = { padOscs: [[voice(), voice()], [voice()]], drone: [voice()], choirOscs: [voice()], organOscs: [voice()], haloOscs: [voice()], leadOscs: [voice()] }
    const swell = node({ gain: param(0.8) }), out = node({ gain: param(1) })
    const play = vi.fn()
    const s = Object.assign(Object.create(ScoreSynth.prototype), { context, swell, out, disposed: false, voice: play, ...voices }) as ScoreSynth
    return { s, context, made, swell, out, play, all: [...voices.padOscs.flat(), ...voices.drone, ...voices.choirOscs, ...voices.organOscs, ...voices.haloOscs, ...voices.leadOscs] }
  }

  it('schedules the pitch drop, the closing filter and exact silence at the end of the dive, with no timer', () => {
    const { s, context, made, swell, out, all } = synth(), timers = noTimers()
    s.beginDescent(1.5)
    const end = context.currentTime + 1.5
    const [detune] = made.constants, [filter] = made.filters, gain = made.gains.at(-1)!
    // One shared signal lowers every sustained voice, added to each voice's own tuning.
    expect(detune.offset.value).toBe(0)
    for (const voice of all) { expect(detune.connect).toHaveBeenCalledWith(voice.detune); expect(voice.detune.calls).toEqual([]) }
    expect(detune.start).toHaveBeenCalledOnce()
    const [cents, centsAt] = last(detune.offset)
    expect(cents).toBeLessThan(0); expect(centsAt).toBe(end)
    // The filter closes downward and the level reaches exact zero, both at the same audio-clock time.
    const [hz, hzAt] = last(filter.frequency)
    expect(hz).toBeLessThan(filter.frequency.calls[0][1]); expect(hzAt).toBe(end)
    expect(last(filter.Q)[1]).toBe(end)
    expect(last(gain.gain)).toEqual([0, end])
    for (const p of [detune.offset, filter.frequency, filter.Q, gain.gain]) for (const call of p.calls) expect(call.at(-1)).toBeLessThanOrEqual(end)
    // The whole score passes through the dive's filter and gain, and no longer straight to the output.
    expect(swell.connect).toHaveBeenCalledWith(filter); expect(swell.disconnect).toHaveBeenCalledWith(out)
    expect(gain.connect).toHaveBeenCalledWith(out)
    expect(s.descending).toBe(true); expect(s.descentEnd).toBe(end)
    timers()
  })

  it('holds the length to its range and schedules no new notes while diving', () => {
    const short = synth(); short.s.beginDescent(0.1)
    expect(short.s.descentEnd).toBe(short.context.currentTime + DESCENT_SECONDS[0])
    const long = synth(); long.s.beginDescent(60)
    expect(long.s.descentEnd).toBe(long.context.currentTime + DESCENT_SECONDS[1])
    long.s.play({ chord: { pad: [60], root: 36 } } as never, 11, 0.1)
    expect(long.play).not.toHaveBeenCalled()
  })

  it('returns to the plain score on reset: the dive nodes are stopped and unplugged and the output is direct again', () => {
    const { s, made, swell, out } = synth()
    s.resetDescent() // Nothing to undo: nothing is touched.
    expect(swell.disconnect).not.toHaveBeenCalled()
    s.beginDescent(1.4)
    const [detune] = made.constants, [filter] = made.filters, gain = made.gains.at(-1)!
    s.resetDescent(); s.resetDescent()
    expect(detune.stop).toHaveBeenCalledOnce()
    for (const n of [detune, filter, gain]) expect(n.disconnect).toHaveBeenCalledOnce()
    expect(swell.connect).toHaveBeenLastCalledWith(out)
    expect(s.descending).toBe(false)
    // A second dive starts from the plain score with fresh nodes.
    s.beginDescent(1.4)
    expect(made.constants).toHaveLength(2)
  })
})

describe('the warp whoosh', () => {
  it('fades every voice to exact zero and stops every source at the deadline on the audio clock, then tidies up once', () => {
    const { context, made } = clock(), timers = noTimers(), ended = vi.fn()
    const whoosh = synthDescentWhoosh(context as unknown as BaseAudioContext, node({}) as unknown as AudioNode, {} as AudioBuffer, 1.5, ended)
    const end = context.currentTime + 1.5
    expect(whoosh.end).toBe(end)
    expect(made.sources.length).toBeGreaterThan(0)
    for (const source of made.sources) { expect(source.start).toHaveBeenCalledOnce(); expect(source.stop).toHaveBeenLastCalledWith(end) }
    for (const gain of made.gains) { expect(gain.gain.value).toBe(0); expect(last(gain.gain)).toEqual([0, end]) }
    timers()
    made.sources[0].onended!(); whoosh.stop()
    expect(ended).toHaveBeenCalledOnce()
    for (const n of [...made.sources, ...made.gains, ...made.filters]) expect(n.disconnect).toHaveBeenCalledOnce()
  })

  it('cut short, reaches exact zero and stops within the fade, never later than it already would', () => {
    const { context, made } = clock()
    const whoosh = synthDescentWhoosh(context as unknown as BaseAudioContext, node({}) as unknown as AudioNode, {} as AudioBuffer, 1.5, vi.fn())
    context.currentTime += 0.4
    whoosh.cut(0.12)
    const at = context.currentTime + 0.12
    for (const gain of made.gains) expect(last(gain.gain)).toEqual([0, at])
    for (const source of made.sources) expect(source.stop).toHaveBeenLastCalledWith(at)
    // A cut that would end after the whoosh's own end changes nothing.
    context.currentTime = whoosh.end - 0.01
    whoosh.cut(0.12)
    expect(whoosh.end).toBe(at)
  })
})

describe('the loading hold during a dive', () => {
  function mix(on: boolean) {
    vi.stubGlobal('document', new EventTarget())
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('requestIdleCallback', () => 1)
    vi.stubGlobal('cancelIdleCallback', () => {})
    params.set(descentWarp.def.id, on)
    const audio = new GameAudio(new PerspectiveCamera())
    const { context: bare, made } = clock()
    const context = Object.assign(bare, { close: vi.fn(async () => {}) })
    const output = node({ gain: param(1), context })
    const score = { beginDescent: vi.fn(), resetDescent: vi.fn(), dispose: vi.fn() }
    Object.assign(audio as unknown as Record<string, unknown>, { context, loadingGain: output, score, uiCueBus: node({ gain: param(1) }) })
    return { audio, context, made, output, score }
  }

  it('fades over the dive to exact zero at its end, starts the score dive and the whoosh, and uses no timer', () => {
    const { audio, context, made, output, score } = mix(true), timers = noTimers()
    const release = audio.holdLoadingAudio({ descentSeconds: 1.5 })
    const end = context.currentTime + 1.5
    expect(last(output.gain)).toEqual([0, end])
    // Nothing is scheduled to cut the sound early: full level is kept until shortly before the end.
    const ramps = output.gain.calls.filter(c => c[0] === 'linear')
    expect(ramps).toHaveLength(2); expect(ramps[0][1]).toBe(1); expect(ramps[0][2]).toBeGreaterThan(context.currentTime); expect(ramps[0][2]).toBeLessThan(end)
    expect(score.beginDescent).toHaveBeenCalledWith(1.5)
    expect(made.sources.length).toBeGreaterThan(0)
    for (const source of made.sources) expect(source.stop).toHaveBeenLastCalledWith(end)
    timers()
    // Arrival: the score is back to itself before the output rises.
    context.currentTime += 6
    release()
    expect(score.resetDescent).toHaveBeenCalledOnce()
    expect(last(output.gain)[0]).toBe(1)
    expect(score.resetDescent.mock.invocationCallOrder[0]).toBeLessThan(output.gain.linearRampToValueAtTime.mock.invocationCallOrder.at(-1)!)
    audio.dispose()
  })

  it('a skipped dive is silent within the short cut, whoosh included', () => {
    const { audio, context, made, output } = mix(true)
    audio.cutLoadingFade() // No hold: nothing happens.
    expect(output.gain.calls).toEqual([])
    const release = audio.holdLoadingAudio({ descentSeconds: 1.5 })
    context.currentTime += 0.3
    audio.cutLoadingFade()
    const [level, at] = last(output.gain)
    expect(level).toBe(0); expect(at).toBeGreaterThan(context.currentTime); expect(at).toBeLessThan(context.currentTime + 0.5)
    for (const source of made.sources) expect(source.stop).toHaveBeenLastCalledWith(at)
    for (const gain of made.gains) expect(last(gain.gain)).toEqual([0, at])
    release(); audio.dispose()
  })

  it('with the preview off, a stopped clock or no length asked for, it is the shipped short cut and nothing else', () => {
    const cases: [boolean, string, { descentSeconds?: number } | undefined][] = [[false, 'running', { descentSeconds: 1.5 }], [true, 'running', undefined], [true, 'running', {}]]
    for (const [on, state, options] of cases) {
      const { audio, context, made, output, score } = mix(on)
      context.state = state
      const release = audio.holdLoadingAudio(options)
      const [level, at] = last(output.gain)
      expect(level).toBe(0); expect(at).toBeGreaterThan(context.currentTime); expect(at).toBeLessThan(context.currentTime + 0.5)
      expect(score.beginDescent).not.toHaveBeenCalled(); expect(made.sources).toHaveLength(0)
      release(); audio.dispose()
    }
    // Muted or the master at zero: the clock is stopped, so silence is set at once and nothing is started.
    const { audio, context, made, output, score } = mix(true)
    context.state = 'suspended'
    const release = audio.holdLoadingAudio({ descentSeconds: 1.5 })
    expect(last(output.gain)).toEqual([0, context.currentTime])
    expect(score.beginDescent).not.toHaveBeenCalled(); expect(made.sources).toHaveLength(0)
    release(); audio.dispose()
  })

  it('only the first hold starts a dive, and returning to the lobby restores the score when nothing is held', () => {
    const { audio, score } = mix(true)
    const plain = audio.holdLoadingAudio()
    const dive = audio.holdLoadingAudio({ descentSeconds: 1.5 })
    expect(score.beginDescent).not.toHaveBeenCalled()
    audio.setLobbyVisible(true)
    expect(score.resetDescent).not.toHaveBeenCalled()
    plain(); dive()
    expect(score.resetDescent).toHaveBeenCalledOnce()
    audio.setLobbyVisible(true)
    expect(score.resetDescent).toHaveBeenCalledTimes(2)
    audio.dispose()
  })
})
