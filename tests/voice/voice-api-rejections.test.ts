import { afterEach, describe, expect, it, vi } from 'vitest'
import { VoiceControl } from '../../src/voice/VoiceControl'
import { shareableShot, shareShot } from '../../src/ui/screenshot'

afterEach(() => vi.unstubAllGlobals())

describe('Browser API rejection hygiene (VoiceControl & screenshot share)', () => {
  it('does not leak an unhandledRejection when getUserMedia denies and audio.unlock() also rejects', async () => {
    const unhandled: unknown[] = []
    const onUnhandled = (reason: unknown) => { unhandled.push(reason) }
    process.on('unhandledRejection', onUnhandled)

    const makeEl = () => Object.assign(new EventTarget(), {
      className: '',
      textContent: '',
      type: '',
      hidden: false,
      open: false,
      disabled: false,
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

    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('Option', class { constructor(public text = '', public value = '') {} })
    vi.stubGlobal('document', Object.assign(new EventTarget(), {
      activeElement: null,
      body: makeEl(),
      createElement: () => makeEl(),
    }))
    vi.stubGlobal('navigator', {
      mediaDevices: {
        getUserMedia: () => Promise.reject(new DOMException('Mic denied', 'NotAllowedError')),
        enumerateDevices: () => Promise.reject(new DOMException('Devices denied', 'NotAllowedError')),
      },
    })

    const vc = new VoiceControl({
      switches: { elementVoice: false, listenOnly: false, echoCancellation: true, relayOnly: false },
      name: () => 'Me',
      otherHumans: () => 1,
      audio: {
        voiceContext: {} as AudioContext,
        unlock: () => Promise.reject(new DOMException('Audio blocked', 'NotAllowedError')),
        attachSpeech: () => undefined,
      },
      send: () => {},
      position: () => undefined,
      muted: () => false,
      mutedIds: () => [],
      setMuted: () => {},
      onMuteChange: () => () => {},
      isHost: () => true,
    })

    try {
      vc.attach()
      vc.update(true)
      await vc.start()
      // Flush microtask and macrotask turns so Node would report any unhandledRejection.
      await new Promise(r => setTimeout(r, 20))
      expect(unhandled).toEqual([])
    } finally {
      vc.dispose()
      process.off('unhandledRejection', onUnhandled)
    }
  })

  it('falls back cleanly when navigator.canShare throws synchronously or navigator.share rejects', async () => {
    vi.stubGlobal('navigator', {
      share: () => Promise.reject(new DOMException('Share denied', 'NotAllowedError')),
      canShare: () => { throw new DOMException('Blocked in WebView', 'SecurityError') },
    })

    const blob = new Blob(['png'], { type: 'image/png' })
    expect(shareableShot(blob, 'mira.png')).toBeNull()

    const file = new File([blob], 'mira.png', { type: 'image/png' })
    await expect(shareShot(file)).resolves.toBe('blocked')
  })
})
