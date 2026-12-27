/**
 * Compact top-center mobile PWA nudge pill shown when returning from a world or after lingering
 * in the lobby on a mobile browser. 100% procedural CSS + inline SVG (zero bitmaps).
 */
import { ICON_MARGIN, ICON_RINGS, ICON_SIZE, ICON_STAR, ICON_WORLDS } from '../brand/wordmarkPath'
import {
  dismissMobileNudge,
  pwaInstall,
  shouldShowMobileNudge,
  type PwaInstallController,
} from '../pwa/install'
import './keep.css'

const DISMISS_ICON = '<svg viewBox="0 0 16 16" aria-hidden="true" focusable="false"><path d="M4 4l8 8"/><path d="M12 4l-8 8"/></svg>'

/** Procedural rounded-square Mira app icon SVG using the vector brand geometry (zero bitmaps). */
export function miraAppIconSvg(size: number, gradientId: string, className = 'keep-app-icon'): string {
  const side = ICON_SIZE + 2 * ICON_MARGIN
  const pad = -ICON_MARGIN
  return `<svg class="${className}" width="${size}" height="${size}" viewBox="${pad} ${pad} ${side} ${side}" aria-hidden="true" focusable="false">`
    + '<defs>'
    + `<linearGradient id="${gradientId}-bg" x1="0" y1="0" x2="1" y2="1">`
    + '<stop offset="0" stop-color="#111728"/>'
    + '<stop offset="0.55" stop-color="#070a14"/>'
    + '<stop offset="1" stop-color="#03050a"/>'
    + '</linearGradient>'
    + `<radialGradient id="${gradientId}-halo" cx="50%" cy="50%" r="50%">`
    + '<stop offset="0" stop-color="#f3d6a4" stop-opacity="0.34"/>'
    + '<stop offset="0.55" stop-color="#f0c38e" stop-opacity="0.1"/>'
    + '<stop offset="1" stop-color="#000000" stop-opacity="0"/>'
    + '</radialGradient>'
    + '</defs>'
    + `<rect x="${pad}" y="${pad}" width="${side}" height="${side}" rx="46" fill="url(#${gradientId}-bg)"/>`
    + `<rect x="${pad}" y="${pad}" width="${side}" height="${side}" rx="46" fill="url(#${gradientId}-halo)"/>`
    + '<circle cx="34" cy="34" r="2.2" fill="#ffe7c4" opacity="0.55"/>'
    + '<circle cx="164" cy="158" r="2" fill="#d9e7ff" opacity="0.45"/>'
    + '<circle cx="152" cy="30" r="1.5" fill="#ffe7c4" opacity="0.4"/>'
    + '<circle cx="44" cy="170" r="1.6" fill="#d9e7ff" opacity="0.4"/>'
    + `<path fill="#e7c38f" fill-opacity="0.88" fill-rule="evenodd" d="${ICON_RINGS}"/>`
    + `<path fill="#fff4e0" d="${ICON_WORLDS}"/>`
    + `<path fill="#fffaf0" d="${ICON_STAR}"/>`
    + `<rect x="${pad + 1.5}" y="${pad + 1.5}" width="${side - 3}" height="${side - 3}" rx="44.5" fill="none" stroke="#fff0d8" stroke-opacity="0.22" stroke-width="3"/>`
    + '</svg>'
}

export interface MobileNudgeOptions {
  onOpenKeep: () => void
  controller?: PwaInstallController
  isSuppressed?: () => boolean
  storage?: Storage
}

export interface MobileNudgeView {
  readonly element: HTMLElement
  /** True while the home screen prompt is eligible to appear or showing (not dismissed, not standalone, mobile browser). */
  readonly pending: boolean
  notifyWorldReturn(): void
  sync(): void
  dispose(): void
}

export function mountMobileNudge(parent: HTMLElement, opts: MobileNudgeOptions): MobileNudgeView {
  const controller = opts.controller ?? pwaInstall
  const abort = new AbortController()
  let triggered = false
  let dismissedInSession = false
  let prompting = false
  let disposed = false
  let wasShown = false
  let lastModeMask = -1

  const element = document.createElement('div')
  element.className = 'keep-mobile-nudge liquid-glass'
  element.setAttribute('role', 'region')
  element.setAttribute('aria-label', 'Pin Mira to home screen')
  element.hidden = true

  const iconSlot = document.createElement('span')
  iconSlot.className = 'keep-nudge-icon-wrap'
  iconSlot.innerHTML = miraAppIconSvg(28, 'keep-nudge', 'keep-nudge-icon')

  const copy = document.createElement('div')
  copy.className = 'keep-nudge-copy'
  const titleEl = document.createElement('strong')
  titleEl.className = 'keep-nudge-title'
  const subEl = document.createElement('span')
  subEl.className = 'keep-nudge-sub'
  copy.append(titleEl, subEl)

  const ctaBtn = document.createElement('button')
  ctaBtn.type = 'button'
  ctaBtn.className = 'keep-nudge-cta'

  const dismissBtn = document.createElement('button')
  dismissBtn.type = 'button'
  dismissBtn.className = 'keep-nudge-dismiss'
  dismissBtn.setAttribute('aria-label', 'Dismiss home screen prompt')
  dismissBtn.innerHTML = DISMISS_ICON

  element.append(iconSlot, copy, ctaBtn, dismissBtn)
  parent.append(element)

  const sync = () => {
    if (disposed) return
    // Fast-path before snapshot() and localStorage checks on every lobby frame while untriggered or dismissed.
    if (!triggered || dismissedInSession) {
      if (wasShown || !element.hidden) {
        wasShown = false
        element.classList.remove('is-visible')
        element.hidden = true
      }
      return
    }
    const suppressed = opts.isSuppressed?.() ?? false
    if (suppressed) {
      if (wasShown || !element.hidden) {
        wasShown = false
        element.classList.remove('is-visible')
        element.hidden = true
      }
      return
    }
    const snap = controller.snapshot()
    if (!shouldShowMobileNudge(snap, opts.storage)) {
      if (wasShown || !element.hidden) {
        wasShown = false
        element.classList.remove('is-visible')
        element.hidden = true
      }
      return
    }
    const modeMask = (snap.inAppIos ? 1 : 0) | (snap.canPrompt ? 2 : 0) | (prompting ? 4 : 0)
    if (modeMask !== lastModeMask) {
      lastModeMask = modeMask
      titleEl.textContent = snap.inAppIos ? 'Open in Safari to pin' : 'Play Mira full screen'
      subEl.textContent = prompting
        ? 'Opening install prompt...'
        : snap.inAppIos
          ? 'Full-screen play, 1-tap launch'
          : 'Pin to your home screen for 1-tap launch'
      ctaBtn.textContent = snap.canPrompt ? 'Install' : 'Pin'
      ctaBtn.disabled = prompting
    }
    if (!wasShown || element.hidden) {
      wasShown = true
      element.classList.remove('is-visible')
      element.hidden = false
      void element.offsetHeight
      element.classList.add('is-visible')
    }
  }

  ctaBtn.addEventListener('click', async () => {
    if (disposed || prompting) return
    const snap = controller.snapshot()
    if (!snap.canPrompt) {
      opts.onOpenKeep()
      return
    }
    prompting = true
    lastModeMask = -1
    sync()
    try {
      await controller.prompt()
    } catch {
      // Prompt failure still restores the button cleanly.
    } finally {
      prompting = false
      lastModeMask = -1
      if (!disposed) sync()
    }
  }, { signal: abort.signal })

  dismissBtn.addEventListener('click', () => {
    if (disposed) return
    dismissedInSession = true
    dismissMobileNudge(opts.storage)
    sync()
  }, { signal: abort.signal })

  const unsub = controller.subscribe(sync)
  sync()

  return {
    element,
    get pending(): boolean {
      return !disposed && !dismissedInSession && shouldShowMobileNudge(controller.snapshot(), opts.storage)
    },
    notifyWorldReturn: () => {
      triggered = true
      sync()
    },
    sync,
    dispose: () => {
      if (disposed) return
      disposed = true
      unsub()
      abort.abort()
      element.remove()
    },
  }
}
