import { describe, expect, it, vi } from 'vitest'
import {
  PwaInstallController,
  canonicalAppUrl,
  defaultGuideTab,
  detectPwaPlatform,
} from '../../src/ui/pwa/install'

describe('PWA install detection', () => {
  it('detects Safari on iPhone and iPad, including desktop-class iPadOS UAs', () => {
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    })).toBe('ios-safari')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.0 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 5,
    })).toBe('ios-safari')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
    })).toBe('ios-other')
  })

  it('distinguishes Android Chromium vs Firefox and macOS Safari vs Desktop browsers', () => {
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36',
    })).toBe('android-chromium')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (Android 15; Mobile; rv:132.0) Gecko/132.0 Firefox/132.0',
    })).toBe('android-firefox')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Safari/605.1.15',
      platform: 'MacIntel',
      maxTouchPoints: 0,
    })).toBe('macos-safari')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36',
    })).toBe('desktop-chromium')
    expect(detectPwaPlatform({
      userAgent: 'Mozilla/5.0 (X11; Linux x86_64; rv:132.0) Gecko/20100101 Firefox/132.0',
    })).toBe('desktop-firefox')
  })

  it('maps detected platforms to default guide tabs and normalizes root URLs', () => {
    expect(defaultGuideTab('ios-safari')).toBe('ios')
    expect(defaultGuideTab('ios-other')).toBe('ios')
    expect(defaultGuideTab('android-chromium')).toBe('android')
    expect(defaultGuideTab('android-firefox')).toBe('android')
    expect(defaultGuideTab('macos-safari')).toBe('macos')
    expect(defaultGuideTab('desktop-chromium')).toBe('desktop')
    expect(defaultGuideTab('desktop-firefox')).toBe('desktop')
    expect(defaultGuideTab('other')).toBe('desktop')

    expect(canonicalAppUrl('https://mira.cc/?planet=badlands&room=test#creator=1')).toBe('https://mira.cc/')
    expect(canonicalAppUrl('https://beta.mira.cc/v/26.12.1/?seed=7')).toBe('https://beta.mira.cc/')
    expect(canonicalAppUrl('not-a-url')).toBe('https://mira.cc/')
  })
})

describe('PwaInstallController', () => {
  it('captures beforeinstallprompt, handles accepted/dismissed outcomes, and clears on appinstalled', async () => {
    const winTarget = new EventTarget()
    const fakeWin = Object.assign(winTarget, {
      matchMedia: vi.fn().mockImplementation((query: string) => ({
        matches: false,
        media: query,
        addEventListener: vi.fn(),
        removeEventListener: vi.fn(),
      })),
    }) as unknown as Window
    const fakeNav = { userAgent: 'Chrome', platform: 'MacIntel', maxTouchPoints: 0 } as unknown as Navigator

    const ctrl = new PwaInstallController()
    const notify = vi.fn()
    ctrl.subscribe(notify)
    ctrl.init(fakeWin, fakeNav)

    expect(ctrl.snapshot().canPrompt).toBe(false)
    expect(ctrl.snapshot().platform).toBe('desktop-chromium')
    expect(await ctrl.prompt()).toBe('unavailable')

    // Dismissed prompt consumes the single-use event and leaves justInstalled false
    const promptFn = vi.fn(async () => {})
    const ev = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'dismissed' as const, platform: 'web' }),
    })
    winTarget.dispatchEvent(ev)
    expect(ev.defaultPrevented).toBe(true)
    expect(ctrl.snapshot().canPrompt).toBe(true)
    expect(notify).toHaveBeenCalledTimes(1)

    expect(await ctrl.prompt()).toBe('dismissed')
    expect(promptFn).toHaveBeenCalledTimes(1)
    expect(ctrl.snapshot().canPrompt).toBe(false)
    expect(ctrl.snapshot().justInstalled).toBe(false)

    // Accepted prompt marks justInstalled and clears deferred prompt
    const evAccept = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    })
    winTarget.dispatchEvent(evAccept)
    expect(ctrl.snapshot().canPrompt).toBe(true)
    expect(await ctrl.prompt()).toBe('accepted')
    expect(ctrl.snapshot().canPrompt).toBe(false)
    expect(ctrl.snapshot().justInstalled).toBe(true)

    // appinstalled clears any prompt and marks installed
    const ev2 = Object.assign(new Event('beforeinstallprompt', { cancelable: true }), {
      prompt: promptFn,
      userChoice: Promise.resolve({ outcome: 'accepted' as const, platform: 'web' }),
    })
    winTarget.dispatchEvent(ev2)
    expect(ctrl.snapshot().canPrompt).toBe(true)
    winTarget.dispatchEvent(new Event('appinstalled'))
    expect(ctrl.snapshot().canPrompt).toBe(false)
    expect(ctrl.snapshot().justInstalled).toBe(true)

    ctrl.dispose()
  })
})
