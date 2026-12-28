import { afterEach, describe, expect, it, vi } from 'vitest'
import { VoiceControl } from '../../src/voice/VoiceControl'

afterEach(() => vi.unstubAllGlobals())

describe('VoiceControl KeyM typing isolation', () => {
  it('ignores KeyM when host.isTyping() is true or document.activeElement is editable, and toggles mute otherwise', () => {
    const win = new EventTarget()
    const doc = { activeElement: null as unknown }
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)

    let typing = true
    const toggleMute = vi.fn()
    const fireM = (target: unknown = win) => ({
      code: 'KeyM',
      repeat: false,
      metaKey: false,
      ctrlKey: false,
      altKey: false,
      shiftKey: false,
      target,
      preventDefault: vi.fn(),
    } as unknown as KeyboardEvent)

    // Exercise the actual instance handler directly via private property on a real instance stub.
    const makeEl = () => Object.assign(new EventTarget(), {
      className: '',
      textContent: '',
      type: '',
      hidden: false,
      open: false,
      classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
      dataset: {} as Record<string, string>,
      add: vi.fn(),
      setAttribute: vi.fn(),
      append: vi.fn(),
      remove: vi.fn(),
      querySelector: () => makeEl(),
      replaceChildren: vi.fn(),
      getAttribute: () => null,
    })
    vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      activeElement: null as unknown,
      body: makeEl(),
      createElement: () => makeEl(),
    }))
    const vc = new VoiceControl({
      switches: { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
      name: () => 'Me',
      otherHumans: () => 1,
      audio: {
        voiceContext: {} as AudioContext,
        unlock: async () => {},
        attachSpeech: () => undefined,
      },
      send: () => {},
      position: () => undefined,
      muted: () => false,
      mutedIds: () => [],
      setMuted: () => {},
      onMuteChange: () => () => {},
      isHost: () => true,
      isTyping: () => typing,
    })
    Object.assign(vc as unknown as Record<string, unknown>, {
      driving: true,
      session: { state: { status: 'live' }, dispose: () => {} },
      toggleMute,
    })
    const handler = (vc as unknown as { onKeyDown(e: KeyboardEvent): void }).onKeyDown

    // Blocked while host.isTyping() is true, even on a non-input target.
    handler(fireM(win))
    expect(toggleMute).not.toHaveBeenCalled()

    // Blocked when document.activeElement is a TEXTAREA even if host.isTyping() is false.
    typing = false
    ;(globalThis.document as unknown as { activeElement: unknown }).activeElement = { tagName: 'TEXTAREA' }
    handler(fireM(win))
    expect(toggleMute).not.toHaveBeenCalled()

    // Allowed once not typing and no editable element has focus.
    ;(globalThis.document as unknown as { activeElement: unknown }).activeElement = null
    handler(fireM(win))
    expect(toggleMute).toHaveBeenCalledTimes(1)

    vc.dispose()
  })

  it('suppresses voice-mutes before voice is live and skips voice-leave on detach()', async () => {
    const win = new EventTarget()
    const makeEl = () => Object.assign(new EventTarget(), {
      className: '', textContent: '', type: '', hidden: false, open: false, disabled: false,
      classList: { toggle: vi.fn(), add: vi.fn(), remove: vi.fn() },
      dataset: {} as Record<string, string>,
      add: vi.fn(), setAttribute: vi.fn(), append: vi.fn(), remove: vi.fn(),
      querySelector: () => makeEl(), replaceChildren: vi.fn(), getAttribute: () => null,
    })
    vi.stubGlobal('window', win)
    vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      activeElement: null as unknown, body: makeEl(), createElement: () => makeEl(),
    }))

    let resolveMic!: (s: unknown) => void
    const micPromise = new Promise(r => { resolveMic = r })
    const fakeTrack = Object.assign(new EventTarget(), { kind: 'audio', enabled: true, readyState: 'live', stop: vi.fn() })
    const fakeStream = { getTracks: () => [fakeTrack], getAudioTracks: () => [fakeTrack] }
    vi.stubGlobal('navigator', { mediaDevices: { getUserMedia: () => micPromise } })
    vi.stubGlobal('RTCPeerConnection', class { close = vi.fn() })
    vi.stubGlobal('AudioContext', undefined)

    const sent: { type: string }[] = []
    let muteListener: (() => void) | undefined
    const mutedSet = new Set<number>()
    const vc = new VoiceControl({
      switches: { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
      name: () => 'Me',
      otherHumans: () => 1,
      audio: { voiceContext: undefined, unlock: async () => {}, attachSpeech: () => undefined },
      send: m => sent.push(m),
      position: () => undefined,
      muted: id => mutedSet.has(id),
      mutedIds: () => [...mutedSet],
      setMuted: (id, on) => { if (on) mutedSet.add(id); else mutedSet.delete(id); muteListener?.() },
      onMuteChange: cb => { muteListener = cb; return () => { muteListener = undefined } },
      isHost: () => true,
    })
    try {
      vc.attach()
      vc.update(true)
      const starting = vc.start()

      // Muting a peer while getUserMedia is still pending must NOT send voice-mutes before voice-join.
      mutedSet.add(7)
      muteListener?.()
      expect(sent).toEqual([])

      // Once mic resolves, voice-join arrives before anything else, and the mute is not lost.
      resolveMic(fakeStream)
      await starting
      expect(sent[0]).toEqual({ type: 'voice-join' })
      expect(sent.filter(m => m.type === 'voice-mutes')).toEqual([{ type: 'voice-mutes', ids: [7] }])

      // Detaching on a dropped socket must clean up locally without sending voice-leave over the dead socket.
      const beforeDetach = sent.length
      vc.detach()
      expect(sent).toHaveLength(beforeDetach)
      expect(fakeTrack.stop).toHaveBeenCalledOnce()
    } finally {
      vc.dispose()
    }
  })
})
