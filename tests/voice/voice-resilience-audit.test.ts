import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { masterVolume, muted } from '../../src/audio/params'
import { VoiceControl } from '../../src/voice/VoiceControl'
import { VoiceSession } from '../../src/voice/VoiceSession'
import type { ClientMessage } from '../../shared/protocol'

class Track extends EventTarget {
  kind = 'audio'
  enabled = true
  readyState = 'live'
  stop = vi.fn(() => { this.readyState = 'ended' })
}

class Stream {
  constructor(private tracks: Track[]) {}
  getTracks = () => this.tracks
  getAudioTracks = () => this.tracks
}

class Peer {
  signalingState = 'stable'
  connectionState = 'new'
  iceConnectionState = 'new'
  localDescription: RTCSessionDescriptionInit | null = null
  ontrack: ((event: { track: Track; transceiver: { mid: string | null } }) => void) | null = null
  onconnectionstatechange: (() => void) | null = null
  oniceconnectionstatechange: (() => void) | null = null
  config: RTCConfiguration
  constructor(config: RTCConfiguration) { this.config = config }
  addTransceiver = vi.fn(() => ({ mid: '0' }))
  close = vi.fn()
  getConfiguration = () => this.config
  setConfiguration = vi.fn((config: RTCConfiguration) => { this.config = config })
  createOffer = vi.fn(async () => ({ type: 'offer' as const, sdp: 'v=0\r\nlocal-offer' }))
  createAnswer = vi.fn(async () => ({ type: 'answer' as const, sdp: 'v=0\r\nlocal-answer' }))
  setLocalDescription = vi.fn(async (d: RTCSessionDescriptionInit) => { this.localDescription = d })
  setRemoteDescription = vi.fn(async () => {})
}

describe('Voice non-finite edge resilience', () => {
  afterEach(() => {
    vi.useRealTimers()
    vi.unstubAllGlobals()
  })

  it('VoiceSession.scheduleRefresh falls back cleanly on non-finite ttl without 0 ms spin', async () => {
    vi.useFakeTimers()
    const track = new Track()
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: vi.fn(async () => new Stream([track])) } })
    vi.stubGlobal('RTCPeerConnection', Peer)
    vi.stubGlobal('MediaStream', Stream)
    vi.stubGlobal('AudioContext', undefined)

    const sent: ClientMessage[] = []
    const voice = new VoiceSession({
      send: m => sent.push(m),
      onRemoteAudio: vi.fn(),
      onState: vi.fn(),
    })
    try {
      await voice.enable()
      await voice.receive({
        type: 'voice-session',
        gen: 1,
        iceServers: [{ urls: ['turn:turn.example:3478'], username: 'u', credential: 'c' }],
        ttl: Number.NaN,
      })
      await voice.receive({ type: 'voice-answer', gen: 1, sdp: 'v=0\r\nsfu-answer' })
      sent.length = 0
      vi.advanceTimersByTime(10_000)
      expect(sent).toEqual([])
      vi.advanceTimersByTime(300_000)
      expect(sent).toEqual([{ type: 'voice-ice', gen: 1 }])
    } finally {
      voice.dispose()
    }
  })

  it('VoiceControl.elementSpeaker stays finite when masterVolume is NaN', () => {
    const prevMute = muted.value
    const prevVol = masterVolume.value
    const elements: AudioStub[] = []
    class AudioStub {
      muted = false
      private _vol = 1
      srcObject: MediaStream | null = null
      constructor() { elements.push(this) }
      get volume() { return this._vol }
      set volume(v: number) {
        if (!Number.isFinite(v)) throw new TypeError('The provided double value is non-finite')
        this._vol = v
      }
      async play() {}
      pause = vi.fn()
    }
    vi.stubGlobal('Audio', AudioStub)
    const control = Object.assign(Object.create(VoiceControl.prototype), {
      host: {
        muted: () => false,
        audio: {},
      },
    }) as VoiceControl
    try {
      params.set(muted.def.id, false)
      masterVolume.value = Number.NaN
      const speaker = control['elementSpeaker'](7, {} as MediaStream)
      expect(Number.isFinite(elements[0].volume)).toBe(true)
      expect(elements[0].volume).toBe(1)
      expect(elements[0].muted).toBe(false)
      speaker.dispose()
    } finally {
      params.set(muted.def.id, prevMute)
      masterVolume.value = prevVol
    }
  })
})
