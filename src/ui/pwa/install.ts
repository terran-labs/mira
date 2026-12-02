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

export const NUDGE_DISMISS_KEY = 'mira.keep.nudgeDismissedAt'
export const NUDGE_COOLDOWN_MS = 7 * 86400_000

function isIosDevice(env: PwaEnv): boolean {
  const ua = env.userAgent ?? ''
  const plat = env.platform ?? ''
  const touch = env.maxTouchPoints ?? 0
  return /iPhone|iPad|iPod/i.test(ua) || (/Macintosh|MacIntel/i.test(`${ua} ${plat}`) && touch > 1)
}

export function isMobilePwaPlatform(platform: PwaPlatform): boolean {
  return platform === 'ios-safari' || platform === 'ios-other' || platform === 'android-chromium' || platform === 'android-firefox'
}

export function isInAppIosBrowser(env: PwaEnv): boolean {
  if (!isIosDevice(env)) return false
  const ua = env.userAgent ?? ''
  if (IOS_IN_APP_BROWSER.test(ua)) return true
  if (IOS_STANDALONE_BROWSER.test(ua)) return false
  return /AppleWebKit/i.test(ua) && !/Safari\//i.test(ua)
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
    return /Safari/i.test(ua) ? 'ios-safari' : 'ios-other'
  }
  if (/Android/i.test(ua)) {
    return /Firefox/i.test(ua) ? 'android-firefox' : 'android-chromium'
  }
  if (/Macintosh|Mac OS X/i.test(ua) && /Safari/i.test(ua) && !CHROMIUM_UA.test(ua) && !/Firefox/i.test(ua)) {
    return 'macos-safari'
  }
  if (/Firefox/i.test(ua) && !/Seamonkey/i.test(ua)) return 'desktop-firefox'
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

export function isStandaloneDisplay(win?: Window, nav?: Navigator): boolean {
  const w = win ?? (typeof window !== 'undefined' ? window : undefined)
  const n = nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
  if (n && (n as Navigator & { standalone?: boolean }).standalone === true) return true
  if (w?.matchMedia) {
    for (const mode of DISPLAY_MODES) {
      if (w.matchMedia(`(display-mode: ${mode})`).matches) return true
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
      for (const mode of DISPLAY_MODES) {
        win.matchMedia(`(display-mode: ${mode})`).addEventListener('change', () => this.notify(), { signal })
      }
    }
  }

  snapshot(): PwaInstallSnapshot {
    const n = this.nav ?? (typeof navigator !== 'undefined' ? navigator : undefined)
    const env: PwaEnv = {
      userAgent: n?.userAgent ?? '',
      platform: n?.platform,
      maxTouchPoints: n?.maxTouchPoints,
    }
    const platform = detectPwaPlatform(env)
    return {
      platform,
      tab: defaultGuideTab(platform),
      standalone: isStandaloneDisplay(this.win, this.nav),
      canPrompt: this.deferredPrompt !== null,
      justInstalled: this.justInstalled,
      isMobile: isMobilePwaPlatform(platform),
      inAppIos: isInAppIosBrowser(env),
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
    this.listeners.clear()
  }

  private notify(): void {
    for (const fn of this.listeners) fn()
  }
}

export const pwaInstall = new PwaInstallController()
