import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { synthMaterialize } from '../../src/audio/VehicleCues'
import { PerspectiveCamera } from 'three/webgpu'

function param() {
  return { value: 1, cancelAndHoldAtTime: vi.fn(), setValueAtTime: vi.fn(), linearRampToValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() }
}

function node() {
  return { connect: vi.fn((next: unknown) => next), disconnect: vi.fn() }
}

function mix() {
  vi.stubGlobal('document', new EventTarget())
  vi.stubGlobal('navigator', {})
  vi.stubGlobal('requestIdleCallback', () => 1)
  vi.stubGlobal('cancelIdleCallback', () => {})
  const audio = new GameAudio(new PerspectiveCamera())
  const clock = Object.assign(new EventTarget(), { currentTime: 10, state: 'running', destination: node(), createGain: () => output })
  const output = { ...node(), gain: param(), context: clock as EventTarget }
  const mix = node(), meter = node()
  const connect = () => audio['connectLoadingOutput'](clock as unknown as AudioContext, mix as unknown as AudioNode, meter as unknown as AnalyserNode)
  return { audio, clock, output, mix, meter, connect }
}

afterEach(() => vi.unstubAllGlobals())

describe('loading audio', () => {
  it('fades only the SolarForge music envelope and restores it on exit', () => {
    const { audio, clock, output } = mix()
    const music = param(), master = param()
    audio['labMusic'] = output as unknown as GainNode
    audio['music'] = { ...node(), gain: music } as unknown as GainNode
    audio['master'] = { ...node(), gain: master } as unknown as GainNode
    try {
      audio.setLabAudioDuck(true)
      audio.setLabAudioDuck(true)
      expect(output.gain.linearRampToValueAtTime.mock.calls).toEqual([[0, expect.any(Number)]])
      expect(output.gain.linearRampToValueAtTime.mock.lastCall![1]).toBeGreaterThan(clock.currentTime)
      audio.setLabAudioDuck(false)
      expect(output.gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(1, expect.any(Number))
      expect(music.linearRampToValueAtTime).not.toHaveBeenCalled()
      expect(master.linearRampToValueAtTime).not.toHaveBeenCalled()
      clock.state = 'suspended'
      audio.setLabAudioDuck(true)
      expect(output.gain.setValueAtTime).toHaveBeenLastCalledWith(0, clock.currentTime)
    } finally { audio.dispose() }
  })

  it('schedules silence on the speaker clock before another frame and resumes only after the last entry releases', () => {
    const { audio, clock, output, mix: source, meter, connect } = mix()
    try {
      connect()
      expect(source.connect).toHaveBeenCalledWith(output)
      expect(output.connect.mock.calls.map(([sink]) => sink)).toEqual([clock.destination, meter])
      const changed = vi.fn()
      const unsubscribe = audio.onLoadingAudioChange(changed)
      const first = audio.holdLoadingAudio(), second = audio.holdLoadingAudio()
      expect(output.gain.linearRampToValueAtTime.mock.calls).toEqual([[0, expect.any(Number)]])
      expect(output.gain.linearRampToValueAtTime.mock.calls[0][1]).toBeGreaterThan(clock.currentTime)
      expect(output.gain.linearRampToValueAtTime.mock.calls[0][1]).toBeLessThan(clock.currentTime + .5)
      first(); first()
      const joined = vi.fn()
      const unsubJoined = audio.onLoadingAudioChange(joined)
      expect(joined).toHaveBeenCalledWith(true)
      unsubJoined()
      clock.currentTime += 30
      second()
      expect(output.gain.cancelAndHoldAtTime).toHaveBeenLastCalledWith(clock.currentTime)
      const [endGain, endTime] = output.gain.linearRampToValueAtTime.mock.lastCall!
      expect(endGain).toBe(1); expect(endTime).toBeGreaterThan(clock.currentTime)
      expect(changed.mock.calls).toEqual([[false], [true], [false]])
      expect(joined).toHaveBeenCalledTimes(1)
      unsubscribe()
    } finally { audio.dispose() }
  })

  it('starts a late graph silently and keeps a suspended clock silent when the gesture resumes it', () => {
    const { audio, clock, output, connect } = mix()
    try {
      const release = audio.holdLoadingAudio()
      clock.state = 'suspended'
      connect()
      expect(output.gain.value).toBe(0)
      clock.state = 'running'
      clock.dispatchEvent(new Event('statechange'))
      expect(output.gain.setValueAtTime).toHaveBeenLastCalledWith(0, clock.currentTime)
      release()
      const oldRampCount = output.gain.linearRampToValueAtTime.mock.calls.length
      clock.state = 'suspended'
      const interrupted = audio.holdLoadingAudio()
      expect(output.gain.linearRampToValueAtTime.mock.calls).toHaveLength(oldRampCount)
      expect(output.gain.setValueAtTime).toHaveBeenLastCalledWith(0, clock.currentTime)
      interrupted()
    } finally { audio.dispose() }
    expect(output.disconnect).toHaveBeenCalledOnce()
  })

  it('schedules every held materialization voice to fade, stop and clean up when no simulation release arrives', () => {
    const gains: ReturnType<typeof param>[] = []
    const sources: { stop: ReturnType<typeof vi.fn>; disconnect: ReturnType<typeof vi.fn>; onended?: () => void }[] = []
    const source = () => {
      const voice = { ...node(), frequency: param(), start: vi.fn(), stop: vi.fn() }
      sources.push(voice)
      return voice
    }
    const clock = {
      currentTime: 10,
      createGain() { const gain = param(); gains.push(gain); return { ...node(), gain } },
      createOscillator: source, createBufferSource: source,
      createBiquadFilter: () => ({ ...node(), frequency: param(), Q: param() }),
    }
    const expired = vi.fn(), hold = 1.5
    const voice = synthMaterialize(clock as unknown as BaseAudioContext, node() as unknown as AudioNode, {} as AudioBuffer, expired, hold)
    const chargedSources = sources.length
    expect(chargedSources).toBeGreaterThan(0)
    const deadline = sources[0].stop.mock.lastCall![0] as number
    expect(deadline).toBeGreaterThan(clock.currentTime + hold)
    expect(deadline).toBeLessThan(clock.currentTime + hold + 1)
    for (const source of sources) expect(source.stop).toHaveBeenLastCalledWith(deadline)
    const envelopes = gains.filter(g => g.linearRampToValueAtTime.mock.calls.length)
    expect(envelopes.length).toBeGreaterThan(0)
    for (const gain of envelopes) expect(gain.linearRampToValueAtTime).toHaveBeenLastCalledWith(0, deadline)
    sources[0].onended!()
    voice.stop(); voice.release()
    expect(expired.mock.calls).toEqual([[true]])
    expect(sources).toHaveLength(chargedSources)
    for (const source of sources) expect(source.disconnect).toHaveBeenCalledOnce()
  })
})
