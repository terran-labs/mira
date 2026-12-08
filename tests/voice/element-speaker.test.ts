import { afterEach, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { masterVolume, muted } from '../../src/audio/params'
import { VoiceControl } from '../../src/voice/VoiceControl'

afterEach(() => vi.unstubAllGlobals())

it('silences direct voice during loading and restores only an audible peer on release', () => {
  const previousMute = muted.value, previousVolume = masterVolume.value
  let peerMuted = false, held = true
  const listeners = new Set<(held: boolean) => void>()
  const setLoading = (next: boolean) => {
    held = next
    for (const listener of listeners) listener(held)
  }
  const elements: AudioStub[] = []
  class AudioStub {
    muted = false
    volume = 1
    srcObject: MediaStream | null = null
    mutedAtPlay?: boolean
    constructor() { elements.push(this) }
    async play() { this.mutedAtPlay = this.muted }
    pause = vi.fn()
  }
  vi.stubGlobal('Audio', AudioStub)
  const control = Object.assign(Object.create(VoiceControl.prototype), {
    host: {
      muted: () => peerMuted,
      audio: {
        onLoadingAudioChange(listener: (held: boolean) => void) {
          listeners.add(listener)
          listener(held)
          return () => listeners.delete(listener)
        },
      },
    },
  }) as VoiceControl
  try {
    params.set(muted.def.id, false)
    masterVolume.value = 0.4
    const stream = {} as MediaStream
    const speaker = control['elementSpeaker'](4, stream)
    const element = elements[0]
    expect(element.mutedAtPlay).toBe(true)
    expect(element.srcObject).toBe(stream)

    peerMuted = true
    setLoading(false)
    expect(element.muted).toBe(true)
    peerMuted = false
    setLoading(true)
    params.set(muted.def.id, true)
    setLoading(false)
    expect(element.muted).toBe(true)
    params.set(muted.def.id, false)
    setLoading(true)
    masterVolume.value = 0
    setLoading(false)
    expect(element.muted).toBe(true)

    masterVolume.value = 0.4
    speaker.position(undefined, 'spatial', false)
    expect(element.muted).toBe(false)
    expect(element.volume).toBe(0.4)
    setLoading(true)
    expect(element.muted).toBe(true)
    setLoading(false)
    expect(element.muted).toBe(false)
    speaker.dispose()
    expect(listeners.size).toBe(0)
    expect(element.pause).toHaveBeenCalledOnce()
    expect(element.srcObject).toBeNull()
  } finally {
    params.set(muted.def.id, previousMute)
    masterVolume.value = previousVolume
  }
})
