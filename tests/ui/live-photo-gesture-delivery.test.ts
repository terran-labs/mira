import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'

afterEach(() => {
  vi.unstubAllGlobals()
  vi.restoreAllMocks()
})

function makeShellHarness(options: { touch?: boolean; ultraCapturing?: boolean } = {}) {
  const statusEl = { textContent: '' }
  const barEl = { hidden: false }
  const restoreEl = { hidden: true }
  const controls = [{ disabled: false }, { disabled: false }]
  const appended: unknown[] = []
  const classSet = new Set<string>(['is-live-photo'])
  const element = {
    classList: {
      add: (c: string) => classSet.add(c),
      remove: (...cs: string[]) => cs.forEach(c => classSet.delete(c)),
      toggle: (c: string, on?: boolean) => { if (on) classSet.add(c); else classSet.delete(c) },
    },
    querySelector: (sel: string) => {
      if (sel === '.live-photo-status') return statusEl
      if (sel === '.live-photo-bar') return barEl
      if (sel === '.live-photo-restore') return restoreEl
      return { hidden: false, textContent: '' }
    },
    querySelectorAll: () => controls,
    append: (node: unknown) => appended.push(node),
  }

  let paused = false
  const game = {
    get isPaused() { return paused },
    pause: vi.fn(() => { paused = true }),
    resume: vi.fn(() => { paused = false }),
    input: { suspended: true },
    quality: { isUltraCapturing: Boolean(options.ultraCapturing) },
  }

  const shell = Object.assign(Object.create(Shell.prototype), {
    element,
    started: true,
    menuVisible: false,
    dropping: false,
    savedEntering: false,
    userPaused: false,
    inviteOpen: false,
    exitAsking: false,
    aboutOpen: false,
    _livePhotoOpen: true,
    shooting: false,
    qualityVeil: null,
    touch: { available: Boolean(options.touch), inUse: Boolean(options.touch), enabled: false },
    livePhotoInput: { reset: vi.fn() },
    cinematic: { exitLivePhoto: vi.fn() },
    syncPanels: vi.fn(),
    game,
    // The picture is named after the planet, which the game reads from the page's network session.
    placeName: () => 'Test planet',
    captureShot: vi.fn(async () => new Blob([new Uint8Array([137, 80, 78, 71])], { type: 'image/png' })),
  })

  return { shell, statusEl, controls, game, appended }
}

describe('Shell Live Photo Camera gesture delivery and Ultra Shot veil suppression', () => {
  it('starts clipboard delivery synchronously inside the gesture before yielding for Ultrashot rAF frames', async () => {
    const rafQueue: FrameRequestCallback[] = []
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => {
      rafQueue.push(cb)
      return rafQueue.length
    })
    const clipboardWrite = vi.fn(async () => {})
    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 Safari/605.1.15',
      clipboard: { write: clipboardWrite },
    })
    const clickSpy = vi.fn()
    vi.stubGlobal('document', {
      hidden: false,
      createElement: () => ({ href: '', download: '', style: { display: '' }, click: clickSpy, remove: vi.fn() }),
      body: { appendChild: vi.fn(), append: vi.fn() },
    })
    vi.stubGlobal('URL', { createObjectURL: () => 'blob:test', revokeObjectURL: vi.fn() })

    const { shell, statusEl, game } = makeShellHarness({ touch: false })
    const promise = (shell as unknown as { takeLivePhotoShot(ultra: boolean): Promise<void> }).takeLivePhotoShot(true)

    // Synchronous invariant for Safari/WebKit: clipboard.write MUST fire inside the click turn,
    // before the first requestAnimationFrame callback runs.
    expect(clipboardWrite).toHaveBeenCalledTimes(1)
    expect(rafQueue.length).toBe(1)
    expect(statusEl.textContent).toBe('Preparing Ultrashot…')
    expect(game.pause).not.toHaveBeenCalled()

    // Flush the two rAF frames that let "Preparing Ultrashot…" paint before pausing and capturing.
    rafQueue.shift()!(16)
    expect(rafQueue.length).toBe(1)
    rafQueue.shift()!(32)

    await promise
    expect(game.pause).toHaveBeenCalledTimes(1)
    expect(game.resume).toHaveBeenCalledWith(true)
    expect(shell.captureShot).toHaveBeenCalledWith(true)
    expect(statusEl.textContent).toBe('Download requested. Image copied to clipboard.')
  })

  it('caches a Safari blocked share File on Live Photo capture and retries sharing on second tap without recapturing', async () => {
    vi.stubGlobal('requestAnimationFrame', (cb: FrameRequestCallback) => { cb(16); return 1 })
    const clipboardWrite = vi.fn(async () => {})
    class FakeClipboardItem {
      constructor(public readonly items: Record<string, Blob | Promise<Blob>>) {}
    }
    vi.stubGlobal('ClipboardItem', FakeClipboardItem)

    let shareCalls = 0
    const share = vi.fn(async () => {
      shareCalls++
      if (shareCalls === 1) throw new DOMException('User gesture expired', 'NotAllowedError')
    })
    vi.stubGlobal('navigator', {
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) AppleWebKit/605.1.15 Mobile Safari/604.1',
      clipboard: { write: clipboardWrite },
      canShare: () => true,
      share,
    })
    vi.stubGlobal('document', { hidden: false })

    const { shell, statusEl } = makeShellHarness({ touch: true })

    // First tap: share sheet rejects NotAllowedError -> outcome is 'blocked', file cached for retry.
    await (shell as unknown as { takeLivePhotoShot(ultra: boolean): Promise<void> }).takeLivePhotoShot(true)
    expect(shell.captureShot).toHaveBeenCalledTimes(1)
    expect(share).toHaveBeenCalledTimes(1)
    expect(statusEl.textContent).toBe('Tap again to share the picture. Image copied to clipboard.')

    // Second tap: shares the cached File immediately without re-capturing.
    await (shell as unknown as { takeLivePhotoShot(ultra: boolean): Promise<void> }).takeLivePhotoShot(true)
    expect(shell.captureShot).toHaveBeenCalledTimes(1)
    expect(share).toHaveBeenCalledTimes(2)
    expect(statusEl.textContent).toBe('Picture sent to sharing. Image copied to clipboard.')

    // Exiting Live Photo Camera clears any cached blocked retry file cleanly.
    shell.exitLivePhoto(false)
    expect((shell as unknown as { livePhotoShotReady: unknown }).livePhotoShotReady).toBeNull()
  })

  it('ignores applyGlassMaterial and executes queuePostChange inline without opening a veil during isUltraCapturing', () => {
    const { shell, appended } = makeShellHarness({ ultraCapturing: true })
    const loadGlass = vi.fn(async () => {})
    const applyPost = vi.fn()

    shell.applyGlassMaterial(loadGlass)
    ;(shell as unknown as { queuePostChange(l: string, a: () => void): void }).queuePostChange('Updating post effects', applyPost)

    expect(loadGlass).not.toHaveBeenCalled()
    expect(applyPost).toHaveBeenCalledTimes(1)
    expect(appended.length).toBe(0)
    expect((shell as unknown as { qualityVeil: unknown }).qualityVeil).toBeNull()
  })
})
