import { afterEach, describe, expect, it, vi } from 'vitest'
import { GameAudio } from '../../src/audio'
import { synthMaterialize } from '../../src/audio/VehicleCues'
import * as roomArrival from '../../src/audio/RoomArrival'
import * as engine from '../../src/audio/Engine'
import { musicMuted, musicVolume, muted } from '../../src/audio/params'
import { songMusicDip } from '../../src/audio/song/params'
import { params } from '../../shared/params'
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
  it('schedules the original opening once and ramps from the current master gain', () => {
    const { audio, clock, output } = mix()
    const bang = vi.fn()
    audio['context'] = Object.assign(clock, { close: vi.fn(), baseLatency: .02 }) as unknown as AudioContext
    audio['master'] = output as unknown as GainNode
    audio['score'] = { synth: { bang }, dispose: vi.fn() } as unknown as NonNullable<typeof audio['score']>
    try {
      expect(audio.beginIfRunning(1.2)).toBe(true)
      expect(audio.beginIfRunning(1.2)).toBe(false)
      expect(bang).toHaveBeenCalledOnce()
      const [start, pop] = bang.mock.calls[0]
      expect(pop - start).toBeCloseTo(1.2)
      expect(audio.bangAt?.context).toBeCloseTo(start + .02)
      expect(output.gain.cancelAndHoldAtTime).toHaveBeenCalledWith(clock.currentTime)
      expect(output.gain.linearRampToValueAtTime).toHaveBeenCalledWith(expect.any(Number), start)
    } finally { audio.dispose() }
  })

  it('does not play a pending Bang after the veil has left while the graph is building', async () => {
    const { audio, clock, output } = mix()
    let finishGraph!: () => void, stillOpening = true
    const bang = vi.fn()
    audio['pending'] = Object.assign(clock, { close: vi.fn(), resume: vi.fn(async () => {}) }) as unknown as AudioContext
    audio['graph'] = new Promise<void>(resolve => { finishGraph = resolve })
    audio['master'] = { gain: { ...output.gain, cancelScheduledValues: vi.fn() }, disconnect: vi.fn() } as unknown as GainNode
    audio['score'] = { synth: { bang }, setActive: vi.fn(), dispose: vi.fn() } as unknown as NonNullable<typeof audio['score']>
    vi.spyOn(audio as unknown as { syncMix(): void }, 'syncMix').mockImplementation(() => {})
    try {
      const start = audio.begin(1.2, () => stillOpening)
      stillOpening = false
      finishGraph()
      await start
      expect(bang).not.toHaveBeenCalled()
      expect(audio.bangAt).toBeUndefined()
    } finally { audio.dispose() }
  })

  it('lets the lobby score fade before lowering the music for a link straight to the fire', () => {
    const { audio } = mix()
    const gain = { ...param(), setTargetAtTime: vi.fn() }
    audio['music'] = { ...node(), gain } as unknown as GainNode
    try {
      audio.enabled = true
      audio['syncMusicLevel'](10)
      expect(gain.setTargetAtTime).toHaveBeenCalledOnce()
      const entry = gain.setTargetAtTime.mock.calls[0]
      expect(entry[0]).toBe(musicVolume.value)
      for (let i = 0; i < 30; i++) audio['followFireSong'](10 + i / 10, true)
      expect(gain.setTargetAtTime).toHaveBeenCalledOnce()
      audio['followFireSong'](13, true)
      audio['followFireSong'](15, true)
      expect(gain.setTargetAtTime.mock.lastCall?.[0]).toBeLessThan(musicVolume.value)
      audio.enabled = false
      audio['syncMusicLevel'](16)
      expect(audio['fireMix']).toBe(0)
    } finally { audio.dispose() }
  })

  // Bugs caught: the campfire fade sets the music's gain every frame and lifts it back over a friend who is
  // talking (#854), or adds its dip to the speech one so the music all but disappears.
  it('keeps the music down for heard speech while it fades at the fire', () => {
    const { audio } = mix()
    const gain = { ...param(), setTargetAtTime: vi.fn() }
    audio['music'] = { ...node(), gain } as unknown as GainNode
    audio.enabled = true
    const atFire = (t: number) => { audio['followFireSong'](t, true); return gain.setTargetAtTime.mock.lastCall![0] as number }
    try {
      audio['followFireSong'](0, true)
      const sung = atFire(2)
      expect(sung).toBeLessThan(musicVolume.value)
      audio['resetFireMix']()
      audio.setSpeechPresence(1)
      const spoken = musicVolume.value * audio['duck']()
      expect(spoken).toBeLessThan(musicVolume.value)
      audio['followFireSong'](3, true)
      for (let t = 3.1; t < 5; t += .1) expect(atFire(t)).toBeLessThanOrEqual(spoken + 1e-9)
      expect(atFire(6)).toBeCloseTo(Math.min(sung, spoken))
      audio.setSpeechPresence(0)
      expect(audio['musicLevel']()).toBeCloseTo(sung)
    } finally { audio.dispose() }
  })

  it('restores the score after driving on or losing the singing circle, without changing the lab or a mute', () => {
    const { audio, output } = mix()
    const gain = { ...param(), setTargetAtTime: vi.fn() }
    audio['music'] = { ...node(), gain } as unknown as GainNode
    audio['labMusic'] = output as unknown as GainNode
    audio.enabled = true
    const tick = (t: number, near: boolean, speed = 0) => {
      audio.motion.speed = speed
      audio['followFireSong'](t, near)
      return gain.setTargetAtTime.mock.lastCall?.[0]
    }
    const normal = musicVolume.value, off = musicMuted.value
    try {
      const low = normal * 10 ** (-songMusicDip.value / 20)
      tick(0, true)
      expect(tick(1, true)).toBeGreaterThan(low)
      expect(tick(2, true)).toBeCloseTo(low)
      expect(tick(12, true)).toBeCloseTo(low)
      expect(tick(14, true, 10)).toBeCloseTo(normal)
      expect(tick(16, true)).toBeCloseTo(low)
      expect(tick(18, false)).toBeCloseTo(normal)
      expect(tick(20, true)).toBeCloseTo(low)
      musicMuted.value = true
      gain.setTargetAtTime.mockClear()
      tick(22, true)
      expect(gain.setTargetAtTime).not.toHaveBeenCalled()
      expect(audio['musicLevel']()).toBe(0)
      musicMuted.value = false
      expect(audio['musicLevel']()).toBe(normal)
      expect(output.gain.linearRampToValueAtTime).not.toHaveBeenCalled()
    } finally {
      musicMuted.value = off
      audio.dispose()
    }
  })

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

  it('plays a direct arrival only after the final hold and cancels it when another load starts', () => {
    const { audio, clock, output } = mix()
    const noise = vi.spyOn(engine, 'whiteBuffer').mockReturnValue({} as AudioBuffer)
    const stop = vi.fn()
    const synth = vi.spyOn(roomArrival, 'synthRoomArrival').mockImplementation((_context, _output, _noise, ended) => {
      stop.mockImplementation(ended)
      return stop
    })
    audio['context'] = Object.assign(clock, { close: vi.fn() }) as unknown as AudioContext
    audio['uiCueBus'] = output as unknown as GainNode
    audio.enabled = true
    try {
      const outer = audio.holdLoadingAudio(), inner = audio.holdLoadingAudio()
      inner()
      const reveal = vi.fn()
      audio.roomArrival(reveal)
      expect(reveal).toHaveBeenCalledOnce()
      expect(synth).not.toHaveBeenCalled()
      outer()
      audio.roomArrival(reveal)
      expect(synth).toHaveBeenCalledOnce()
      const next = audio.holdLoadingAudio()
      expect(stop).toHaveBeenCalledOnce()
      next()
    } finally { audio.dispose(); synth.mockRestore(); noise.mockRestore() }
  })

  it('keeps a muted direct reveal from falling back to the local materialization voice', () => {
    const { audio, clock, output } = mix()
    const originalMute = muted.value
    const synth = vi.spyOn(roomArrival, 'synthRoomArrival')
    const local = {} as NonNullable<typeof audio['local']>
    try {
      params.set(muted.def.id, true)
      audio['context'] = Object.assign(clock, { close: vi.fn() }) as unknown as AudioContext
      audio['uiCueBus'] = output as unknown as GainNode
      audio['local'] = local
      audio.enabled = true
      const position = { x: 0, y: 0, z: 0 }
      audio.roomArrival(() => audio.materialize('materializeStart', position, local, 1))
      audio.materialize('materializeRelease', position, local)
      expect(synth).not.toHaveBeenCalled()
      expect(audio.diagnostics.oneShots).toBe(0)
    } finally { audio.dispose(); synth.mockRestore(); params.set(muted.def.id, originalMute) }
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
