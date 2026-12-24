/**
 * Procedural platform detection and browser install-prompt tracking for Keep Mira.
 * Keeps beforeinstallprompt captured early in boot so eligible browsers offer a one-tap install.
 */
export type PwaPlatform =
  | 'ios-safari'
  | 'ios-other'
  | 'android-chromium'
  | 'android-firefox'
  | 'macos-safari'
  | 'desktop-chromium'
  | 'desktop-firefox'
  | 'other'

export type PwaGuideTab = 'ios' | 'android' | 'macos' | 'desktop'

export interface PwaEnv {
  userAgent: string
  platform?: string
  maxTouchPoints?: number
}

export interface BeforeInstallPromptEvent extends Event {
  prompt(): Promise<void>
  readonly userChoice: Promise<{ outcome: 'accepted' | 'dismissed'; platform: string }>
}

export interface PwaInstallSnapshot {
  platform: PwaPlatform
  tab: PwaGuideTab
  standalone: boolean
  canPrompt: boolean
  justInstalled: boolean
  isMobile: boolean
  inAppIos: boolean
}

const IOS_STANDALONE_BROWSER = /CriOS|FxiOS|EdgiOS|OPiOS|DuckDuckGo/i
const IOS_IN_APP_BROWSER = /FBAN|FBAV|Instagram|Line\/|Twitter|LinkedInApp|Discord|MicroMessenger|Snapchat|TikTok|GSA\//i
const CHROMIUM_UA = /Chrome|Chromium|Edg|OPR|Brave|Vivaldi|Arc/i
const IOS_DEVICE_RE = /iPhone|iPad|iPod/i
const MAC_DEVICE_RE = /Macintosh|MacIntel/i
const WEBKIT_RE = /AppleWebKit/i
const SAFARI_SLASH_RE = /Safari\//i
const SAFARI_RE = /Safari/i
const ANDROID_RE = /Android/i
const MAC_UA_RE = /Macintosh|Mac OS X/i
const FIREFOX_RE = /Firefox/i
const SEAMONKEY_RE = /Seamonkey/i

export const NUDGE_DISMISS_KEY = 'mira.keep.nudgeDismissedAt'
export const NUDGE_COOLDOWN_MS = 7 * 86400_000

function isIosDevice(env: PwaEnv): boolean {
  const ua = env.userAgent ?? ''
  const plat = env.platform ?? ''
  const touch = env.maxTouchPoints ?? 0
  return IOS_DEVICE_RE.test(ua) || (touch > 1 && (MAC_DEVICE_RE.test(ua) || MAC_DEVICE_RE.test(plat)))
}

export function isMobilePwaPlatform(platform: PwaPlatform): boolean {
  return platform === 'ios-safari' || platform === 'ios-other' || platform === 'android-chromium' || platform === 'android-firefox'
}

export function isInAppIosBrowser(env: PwaEnv): boolean {
  if (!isIosDevice(env)) return false
  const ua = env.userAgent ?? ''
  if (IOS_IN_APP_BROWSER.test(ua)) return true
  if (IOS_STANDALONE_BROWSER.test(ua)) return false
  return WEBKIT_RE.test(ua) && !SAFARI_SLASH_RE.test(ua)
}

function safeLocalStorage(): Storage | undefined {
  try {
    return typeof localStorage !== 'undefined' ? localStorage : undefined
  } catch {
    return undefined
  }
}

export function shouldShowMobileNudge(
  snap: Pick<PwaInstallSnapshot, 'platform' | 'standalone' | 'justInstalled'>,
  storage: Pick<Storage, 'getItem'> | undefined = safeLocalStorage(),
  now = Date.now(),
): boolean {
  if (snap.standalone || snap.justInstalled) return false
  if (!isMobilePwaPlatform(snap.platform)) return false
  if (storage) {
    try {
      const raw = storage.getItem(NUDGE_DISMISS_KEY)
      if (raw !== null && raw !== '') {
        const dismissedAt = Number(raw)
        if (Number.isFinite(dismissedAt) && now >= dismissedAt && now - dismissedAt < NUDGE_COOLDOWN_MS) {
          return false
        }
      }
    } catch {
      // Storage access is optional in private browsing.
    }
  }
  return true
}

export function dismissMobileNudge(
  storage: Pick<Storage, 'setItem'> | undefined = safeLocalStorage(),
  now = Date.now(),
): void {
  if (!storage) return
  try {
    storage.setItem(NUDGE_DISMISS_KEY, String(now))
  } catch {
    // Storage access is optional.
  }
}

export function detectPwaPlatform(env: PwaEnv): PwaPlatform {
  const ua = env.userAgent ?? ''
  if (isIosDevice(env)) {
    if (IOS_STANDALONE_BROWSER.test(ua) || IOS_IN_APP_BROWSER.test(ua)) return 'ios-other'
    return SAFARI_RE.test(ua) ? 'ios-safari' : 'ios-other'
  }
  if (ANDROID_RE.test(ua)) {
    return FIREFOX_RE.test(ua) ? 'android-firefox' : 'android-chromium'
  }
  if (MAC_UA_RE.test(ua) && SAFARI_RE.test(ua) && !CHROMIUM_UA.test(ua) && !FIREFOX_RE.test(ua)) {
    return 'macos-safari'
  }
  if (FIREFOX_RE.test(ua) && !SEAMONKEY_RE.test(ua)) return 'desktop-firefox'
  if (CHROMIUM_UA.test(ua)) return 'desktop-chromium'
  return 'other'
}

export function defaultGuideTab(platform: PwaPlatform): PwaGuideTab {
  if (platform === 'ios-safari' || platform === 'ios-other') return 'ios'
  if (platform === 'android-chromium' || platform === 'android-firefox') return 'android'
  if (platform === 'macos-safari') return 'macos'
  return 'desktop'
}

const DISPLAY_MODES = ['standalone', 'fullscreen', 'minimal-ui', 'window-controls-overlay'] as const
const DISPLAY_MEDIA_QUERIES = DISPLAY_MODES.map((mode) => `(display-mode: ${mode})`)

/**
 * True inside Mira's own iPhone, Mac, Vision Pro or Android app, which announce themselves as
 * `window.MiraNative` (core/thermal.ts). The player there has already installed Mira: nothing
 * should ask them to pin it, or tell them to open Safari.
 */
export function isNativeHost(win?: Window): boolean {
  const w = win ?? (typeof window !== 'undefined' ? window : undefined)
  return typeof (w as (Window & { MiraNative?: { version?: unknown } }) | undefined)?.MiraNative?.version === 'function'
}

export function isStandaloneDisplay(win?: Window, nav?: Navigator): boolean {
  const w = win ?? (typeof window !== 'undefined' ? window : undefined)
  const n = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
  if (isNativeHost(w)) return true
  if (n && (n as Navigator & { standalone?: boolean }).standalone === true) return true
  if (w?.matchMedia) {
    for (let i = 0; i < DISPLAY_MEDIA_QUERIES.length; i++) {
      if (w.matchMedia(DISPLAY_MEDIA_QUERIES[i]).matches) return true
    }
  }
  return false
}

export function canonicalAppUrl(href?: string): string {
  const raw = href ?? (typeof location !== 'undefined' ? location.href : undefined)
  if (!raw) return 'https://mira.cc/'
  try {
    const parsed = new URL(raw)
    if (parsed.origin && parsed.origin !== 'null') return `${parsed.origin}/`
  } catch {
    // Fall back to the canonical production address when href cannot be parsed.
  }
  return 'https://mira.cc/'
}

export class PwaInstallController {
  private deferredPrompt: BeforeInstallPromptEvent | null = null
  private initialized = false
  private justInstalled = false
  private abort: AbortController | null = null
  private win?: Window
  private nav?: Navigator
  private readonly listeners = new Set<() => void>()

  init(win: Window = window, nav: Navigator = navigator): void {
    if (this.initialized) return
    this.initialized = true
    this.win = win
    this.nav = nav
    const abort = new AbortController()
    this.abort = abort
    const { signal } = abort

    win.addEventListener('beforeinstallprompt', (event) => {
      event.preventDefault()
      this.deferredPrompt = event as BeforeInstallPromptEvent
      this.justInstalled = false
      this.notify()
    }, { signal })

    win.addEventListener('appinstalled', () => {
      this.deferredPrompt = null
      this.justInstalled = true
      this.notify()
    }, { signal })

    if (typeof win.matchMedia === 'function') {
      for (let i = 0; i < DISPLAY_MEDIA_QUERIES.length; i++) {
        win.matchMedia(DISPLAY_MEDIA_QUERIES[i]).addEventListener('change', () => this.notify(), { signal })
      }
    }
  }

  private cachedEnvKey = ''
  private cachedEnvInfo: { platform: PwaPlatform; tab: PwaGuideTab; isMobile: boolean; inAppIos: boolean } | null = null

  snapshot(): PwaInstallSnapshot {
    const n = this.nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
    const userAgent = n?.userAgent ?? ''
    const plat = n?.platform
    const maxTouchPoints = n?.maxTouchPoints
    const key = `${userAgent}\0${plat ?? ''}\0${maxTouchPoints ?? ''}`
    let info = this.cachedEnvInfo
    if (!info || this.cachedEnvKey !== key) {
      const env: PwaEnv = { userAgent, platform: plat, maxTouchPoints }
      const platform = detectPwaPlatform(env)
      info = {
        platform,
        tab: defaultGuideTab(platform),
        isMobile: isMobilePwaPlatform(platform),
        inAppIos: isInAppIosBrowser(env),
      }
      this.cachedEnvKey = key
      this.cachedEnvInfo = info
    }
    return {
      platform: info.platform,
      tab: info.tab,
      standalone: isStandaloneDisplay(this.win, this.nav),
      canPrompt: this.deferredPrompt !== null,
      justInstalled: this.justInstalled,
      isMobile: info.isMobile,
      // The app's own web view has no "Safari/" in its name and would read as an in-app browser.
      inAppIos: info.inAppIos && !isNativeHost(this.win),
    }
  }

  async prompt(): Promise<'accepted' | 'dismissed' | 'unavailable'> {
    const deferred = this.deferredPrompt
    if (!deferred) return 'unavailable'
    this.deferredPrompt = null
    try {
      await deferred.prompt()
      const choice = await deferred.userChoice
      if (choice?.outcome === 'accepted') {
        this.justInstalled = true
        this.notify()
        return 'accepted'
      }
      this.notify()
      return 'dismissed'
    } catch {
      this.notify()
      return 'unavailable'
    }
  }

  subscribe(fn: () => void): () => void {
    this.listeners.add(fn)
    return () => { this.listeners.delete(fn) }
  }

  dispose(): void {
    this.abort?.abort()
    this.abort = null
    this.initialized = false
    this.deferredPrompt = null
    this.justInstalled = false
    this.win = undefined
    this.nav = undefined
    this.cachedEnvKey = ''
    this.cachedEnvInfo = null
    this.listeners.clear()
  }

  private notify(): void {
    for (const fn of this.listeners) fn()
  }
}

export const pwaInstall = new PwaInstallController()
