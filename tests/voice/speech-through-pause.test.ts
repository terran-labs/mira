/**
 * The player's own pause keeps voice (#966). Received speech plays on the game's audio clock, so
 * the clock must keep running through a pause while anyone's speech is attached, and must stop
 * whenever nobody can be heard. The bugs: a paused player deaf to a room that still hears them,
 * and a game burning the battery on silent audio in a pause, on a hidden page or while muted.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { masterVolume, muted } from '../../src/audio/params'

const param = () => ({ value: 1, setTargetAtTime(v: number) { this.value = v }, setValueAtTime(v: number) { this.value = v }, cancelScheduledValues() {}, linearRampToValueAtTime(v: number) { this.value = v } })
const node = (extra: object = {}) => ({ connect(to: unknown) { return to }, disconnect() {}, ...extra })

/** A GameAudio in play with a running clock and only the parts pause, mute and speech touch. */
function playing() {
  vi.stubGlobal('Audio', class { muted = false; srcObject: unknown = null; play() { return Promise.resolve() } pause() {} })
  const context = Object.assign(new EventTarget(), {
    currentTime: 1,
    state: 'running' as string,
    async suspend() { this.state = 'suspended' },
    async resume() { this.state = 'running' },
    createMediaStreamSource: () => node(),
    createGain: () => node({ gain: param() }),
    createPanner: () => node({ positionX: param(), positionY: param(), positionZ: param() }),
    createAnalyser: () => node({ fftSize: 256, getFloatTimeDomainData(out: Float32Array) { out.fill(0.5) } }),
  })
  const speechBus = node({ gain: param(), context }) as unknown as { gain: { value: number } }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, master: node({ gain: param() }), speechBus, speechCount: 0, position: { x: 0, y: 0, z: 0 },
    paused: false, backgrounded: false, disposed: false, enabled: true,
    crashes: { reset() {} }, sweepScrapes() {},
  }) as GameAudio
  const inner = audio as unknown as { fadeToBackground(): void; returnFromBackground(): void; syncHush(): void }
  const join = () => { const s = audio.attachSpeech({} as MediaStream)!; s.position(undefined, 'global'); return s }
  return { audio, inner, context, speechBus, join }
}
const long = () => vi.advanceTimersByTime(5_000)

beforeEach(() => { vi.useFakeTimers() })
afterEach(() => {
  vi.useRealTimers()
  params.set(muted.def.id, false)
  params.set(masterVolume.def.id, masterVolume.def.default)
  vi.unstubAllGlobals()
})

describe('speech through a pause', () => {
  it('stops the audio clock when nobody is in voice', () => {
    const { audio, context } = playing()
    audio.pause(0.5); long()
    expect(context.state).toBe('suspended')
  })

  it('keeps speech audible while the player has paused', () => {
    const { audio, context, speechBus, join } = playing()
    const voice = join()
    audio.pause(0.5); long()
    expect(context.state).toBe('running')
    expect(speechBus.gain.value).toBeGreaterThan(0)
    expect(voice.level()).toBeGreaterThan(0)
  })

  it('starts the clock for a voice that joins during a pause, and stops it when the last one leaves', () => {
    const { audio, context, join } = playing()
    audio.pause(0.5); long()
    const a = join(), b = join()
    expect(context.state).toBe('running')
    a.dispose(); a.dispose() // twice counts once
    expect(context.state).toBe('running')
    b.dispose()
    expect(context.state).toBe('suspended')
  })

  it('stops the clock on a hidden page whoever is talking, and starts it again on a page still paused', () => {
    const { audio, inner, context, speechBus, join } = playing()
    join()
    audio.pause(0.5); long()
    inner.fadeToBackground(); long()
    expect(context.state).toBe('suspended')
    expect(speechBus.gain.value).toBe(0)
    inner.returnFromBackground()
    expect(context.state).toBe('running')
    expect(speechBus.gain.value).toBeGreaterThan(0)
  })

  it("stops the clock when the page's own pause and hiding arrive together", () => {
    const { audio, inner, context, join } = playing()
    join()
    inner.fadeToBackground(); audio.pause(0.5); long()
    expect(context.state).toBe('suspended')
  })

  // The clock runs on for voice, so a game sound asked for in a pause would no longer be dropped by a
  // stopped clock. The bug: work for sounds nobody hears, or a stale one sounding on resume.
  it('starts no game sound in a pause that voice keeps running', () => {
    const { audio, context, join } = playing()
    join()
    audio.pause(0.5); long()
    expect(context.state).toBe('running')
    const output = vi.fn()
    Object.assign(audio, { output, loadingHolds: 0, cueStops: new Set() })
    audio.play('laserHit')
    expect(output).not.toHaveBeenCalled()
  })

  it('follows the game mute during a pause', () => {
    const { audio, inner, context, join } = playing()
    join()
    audio.pause(0.5); long()
    params.set(muted.def.id, true); inner.syncHush(); long()
    expect(context.state).toBe('suspended')
    params.set(muted.def.id, false); inner.syncHush()
    expect(context.state).toBe('running')
  })
})
