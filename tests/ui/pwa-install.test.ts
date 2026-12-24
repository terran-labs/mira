import { describe, expect, it, vi } from 'vitest'
import {
  NUDGE_COOLDOWN_MS,
  NUDGE_DISMISS_KEY,
  PwaInstallController,
  canonicalAppUrl,
  defaultGuideTab,
  detectPwaPlatform,
  dismissMobileNudge,
  isInAppIosBrowser,
  isMobilePwaPlatform,
  isNativeHost,
  isStandaloneDisplay,
  shouldShowMobileNudge,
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

  it('identifies mobile PWA platforms and iOS in-app browsers accurately', () => {
    expect(isMobilePwaPlatform('ios-safari')).toBe(true)
    expect(isMobilePwaPlatform('ios-other')).toBe(true)
    expect(isMobilePwaPlatform('android-chromium')).toBe(true)
    expect(isMobilePwaPlatform('android-firefox')).toBe(true)
    expect(isMobilePwaPlatform('macos-safari')).toBe(false)
    expect(isMobilePwaPlatform('desktop-chromium')).toBe(false)
    expect(isMobilePwaPlatform('desktop-firefox')).toBe(false)
    expect(isMobilePwaPlatform('other')).toBe(false)

    // iOS in-app browsers across social/search wrappers + bare WebKit without Safari/
    for (const token of ['FBAN/FBIOS', 'FBAV/480.0', 'Instagram 357.0', 'Line/14.0', 'Twitter', 'LinkedInApp', 'Discord/250', 'MicroMessenger/8.0', 'Snapchat/13', 'TikTok 36.0', 'GSA/340.0']) {
      const ua = `Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148 ${token}`
      expect(isInAppIosBrowser({ userAgent: ua }), token).toBe(true)
      expect(detectPwaPlatform({ userAgent: ua }), token).toBe('ios-other')
    }
    expect(isInAppIosBrowser({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148',
    })).toBe(true)

    // Standalone browsers on iOS and non-iOS browsers are not flagged as in-app iOS
    expect(isInAppIosBrowser({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.1 Mobile/15E148 Safari/604.1',
    })).toBe(false)
    expect(isInAppIosBrowser({
      userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) CriOS/131.0 Mobile/15E148 Safari/604.1',
    })).toBe(false)
    expect(isInAppIosBrowser({
      userAgent: 'Mozilla/5.0 (Linux; Android 15; Pixel 9) AppleWebKit/537.36 Instagram 357.0',
    })).toBe(false)
  })
})

describe('mobile PWA nudge cooldown and storage safety', () => {
  it('enforces eligibility, 7-day dismissal cooldown, and graceful storage failure handling', () => {
    const map = new Map<string, string>()
    const store = {
      getItem: (k: string) => map.get(k) ?? null,
      setItem: (k: string, v: string) => { map.set(k, v) },
    } as unknown as Storage

    const iosSnap = { platform: 'ios-safari' as const, standalone: false, justInstalled: false }
    const desktopSnap = { platform: 'desktop-chromium' as const, standalone: false, justInstalled: false }
    const installedSnap = { platform: 'android-chromium' as const, standalone: true, justInstalled: false }
    const justInstalledSnap = { platform: 'android-chromium' as const, standalone: false, justInstalled: true }

    expect(shouldShowMobileNudge(iosSnap, store, 1_000_000)).toBe(true)
    expect(shouldShowMobileNudge(desktopSnap, store, 1_000_000)).toBe(false)
    expect(shouldShowMobileNudge(installedSnap, store, 1_000_000)).toBe(false)
    expect(shouldShowMobileNudge(justInstalledSnap, store, 1_000_000)).toBe(false)

    dismissMobileNudge(store, 1_000_000)
    expect(map.get(NUDGE_DISMISS_KEY)).toBe('1000000')
    expect(shouldShowMobileNudge(iosSnap, store, 1_000_000 + 60_000)).toBe(false)
    expect(shouldShowMobileNudge(iosSnap, store, 1_000_000 + NUDGE_COOLDOWN_MS - 1)).toBe(false)
    expect(shouldShowMobileNudge(iosSnap, store, 1_000_000 + NUDGE_COOLDOWN_MS)).toBe(true)

    // Throwing storage never breaks callers
    const brokenStore = {
      getItem: () => { throw new Error('blocked') },
      setItem: () => { throw new Error('quota') },
    } as unknown as Storage
    expect(() => dismissMobileNudge(brokenStore, 100)).not.toThrow()
    expect(shouldShowMobileNudge(iosSnap, brokenStore, 100)).toBe(true)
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
    expect(ctrl.snapshot().isMobile).toBe(false)
    expect(ctrl.snapshot().inAppIos).toBe(false)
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

describe('inside Mira\'s own app', () => {
  // The iPhone app's web view has no "Safari/" in its user agent. Without this the player who
  // installed Mira from the App Store is told to open Safari and pin it.
  const appAgent = 'Mozilla/5.0 (iPhone; CPU iPhone OS 27_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148'
  const nav = { userAgent: appAgent, platform: 'iPhone', maxTouchPoints: 5 } as unknown as Navigator
  const win = (host: boolean) => Object.assign(new EventTarget(), {
    matchMedia: () => ({ matches: false, addEventListener() {}, removeEventListener() {} }),
    ...(host ? { MiraNative: { version: () => 'mira-ios 1.0 (1)' } } : {}),
  }) as unknown as Window

  it('never asks an installed player to pin Mira or open Safari', () => {
    expect(isNativeHost(win(true))).toBe(true)
    expect(isStandaloneDisplay(win(true), nav)).toBe(true)
    const ctrl = new PwaInstallController()
    ctrl.init(win(true), nav)
    const snap = ctrl.snapshot()
    expect(snap.inAppIos).toBe(false)
    expect(shouldShowMobileNudge(snap, undefined)).toBe(false)
    ctrl.dispose()
  })

  it('still guides someone in another app\'s browser, which has no host', () => {
    expect(isNativeHost(win(false))).toBe(false)
    const ctrl = new PwaInstallController()
    ctrl.init(win(false), nav)
    expect(ctrl.snapshot().inAppIos).toBe(true)
    ctrl.dispose()
  })
})
