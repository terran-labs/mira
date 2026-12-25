/**
 * The level the who-is-talking marks read (#852) is 0 whenever the player cannot hear speech.
 * The bug this catches: the player mutes the game, or drags master volume to zero, while someone
 * talks; the audio clock suspends, the analyser keeps returning its last loud block, and the
 * ring, rim and dot stay lit for a voice nobody can hear.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { masterVolume, muted } from '../../src/audio/params'

const param = () => ({ value: 0, setTargetAtTime() {}, setValueAtTime() {}, cancelScheduledValues() {} })
const node = (extra: object = {}) => ({ connect() {}, disconnect() {}, ...extra })

/** attachSpeech on a bare GameAudio with a running context whose analyser always reads loud speech. */
function speech() {
  vi.stubGlobal('Audio', class { muted = false; srcObject: unknown = null; play() { return Promise.resolve() } pause() {} })
  const context = {
    currentTime: 1,
    state: 'running' as AudioContextState,
    createMediaStreamSource: () => node(),
    createGain: () => node({ gain: param() }),
    createPanner: () => node({ panningModel: 'equalpower', rolloffFactor: 1, positionX: param(), positionY: param(), positionZ: param() }),
    createAnalyser: () => node({ fftSize: 256, getFloatTimeDomainData(out: Float32Array) { out.fill(0.5) } }),
  }
  const audio = Object.assign(Object.create(GameAudio.prototype), { context, speechBus: node(), speechCount: 0, position: { x: 0, y: 0, z: 0 } }) as GameAudio
  const attached = audio.attachSpeech({} as MediaStream)!
  attached.position(undefined, 'global') // an Everyone speaker: audible wherever they are
  return { context, attached }
}

afterEach(() => {
  params.set(muted.def.id, false)
  params.set(masterVolume.def.id, masterVolume.def.default)
  vi.unstubAllGlobals()
})

describe('the speech level behind the talking marks', () => {
  it('reads speech the player can hear', () => {
    expect(speech().attached.level()).toBeGreaterThan(0)
  })

  it('is 0 while the game is muted', () => {
    const { attached } = speech()
    params.set(muted.def.id, true)
    expect(attached.level()).toBe(0)
    params.set(muted.def.id, false)
    expect(attached.level()).toBeGreaterThan(0)
  })

  it('is 0 with master volume at zero', () => {
    const { attached } = speech()
    params.set(masterVolume.def.id, 0)
    expect(attached.level()).toBe(0)
  })

  it('is 0 while the audio clock is not running', () => {
    const { context, attached } = speech()
    context.state = 'suspended'
    expect(attached.level()).toBe(0)
  })
})
