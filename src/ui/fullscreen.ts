import './fullscreen.css'

type WebKitDocument = Document & {
  webkitFullscreenEnabled?: boolean
  webkitExitFullscreen?: () => void | Promise<void>
  webkitFullscreenElement?: Element | null
}
type FullscreenRoot = HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> }
type AppWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } }

function canEnter(doc: WebKitDocument, root: FullscreenRoot): boolean {
  const native = (window as AppWindow).Capacitor?.isNativePlatform?.() ||
    (navigator as Navigator & { standalone?: boolean }).standalone
  return !native && !!(doc.fullscreenEnabled || doc.webkitFullscreenEnabled) &&
    (typeof root?.requestFullscreen === 'function' || typeof root?.webkitRequestFullscreen === 'function')
}

export function canToggleFullscreen(): boolean {
  const doc = document as WebKitDocument
  return doc.fullscreenElement || doc.webkitFullscreenElement
    ? !!(doc.exitFullscreen || doc.webkitExitFullscreen)
    : canEnter(doc, doc.documentElement) && !window.matchMedia?.('(display-mode: fullscreen)').matches &&
      !window.matchMedia?.('(display-mode: standalone)').matches
}

export async function toggleFullscreen(): Promise<void> {
  const doc = document as WebKitDocument
  const root = doc.documentElement as FullscreenRoot
  try {
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.fullscreenElement && typeof doc.exitFullscreen === 'function') await doc.exitFullscreen()
      else await doc.webkitExitFullscreen?.()
    } else if (doc.fullscreenEnabled && typeof root.requestFullscreen === 'function' && typeof doc.exitFullscreen === 'function') await root.requestFullscreen()
    else await root.webkitRequestFullscreen?.()
  } catch {
    // The browser may deny a request even during a user gesture.
  }
}

const EXPAND = 'M6 18L18 6M12 6H18V12M6 12V18H12'
const COLLAPSE = 'M18 6L13.5 10.5M13.5 6V10.5H18M6 18L10.5 13.5M6 13.5H10.5V18'

/** Both controls follow the document, including an exit through Escape or browser chrome. */
export function fullscreenButton(place: 'lobby' | 'rail', signal: AbortSignal): HTMLButtonElement {
  const doc = document as WebKitDocument
  const root = doc.documentElement as FullscreenRoot
  const mode = window.matchMedia?.('(display-mode: fullscreen)')
  const standalone = window.matchMedia?.('(display-mode: standalone)')
  const native = (window as AppWindow).Capacitor?.isNativePlatform?.() ||
    (navigator as Navigator & { standalone?: boolean }).standalone
  const button = doc.createElement('button')
  button.type = 'button'
  button.className = place === 'rail' ? 'rail-fullscreen wi-glass' : 'lobby-fullscreen'
  const icon = place === 'rail' ? 'rail-icon' : 'lobby-mute-icon'
  const active = () => !!(doc.fullscreenElement || doc.webkitFullscreenElement)
  const standard = () => doc.fullscreenEnabled && typeof root.requestFullscreen === 'function' &&
    typeof doc.exitFullscreen === 'function'
  const prefixed = () => doc.webkitFullscreenEnabled && typeof root.webkitRequestFullscreen === 'function' &&
    typeof doc.webkitExitFullscreen === 'function'
  const sync = () => {
    const entered = active()
    // Display mode alone can mean browser fullscreen, which the document cannot exit.
    button.hidden = !!native || (!standard() && !prefixed()) || (!entered && !!(mode?.matches || standalone?.matches))
    const label = entered ? 'Exit fullscreen' : 'Enter fullscreen'
    button.setAttribute('aria-label', label)
    button.setAttribute('aria-pressed', String(entered))
    button.dataset.tip = label
    button.innerHTML = `<svg class="${icon}" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${entered ? COLLAPSE : EXPAND}"/></svg>`
  }
  sync()
  doc.addEventListener('fullscreenchange', sync, { signal })
  doc.addEventListener('webkitfullscreenchange', sync, { signal })
  mode?.addEventListener('change', sync, { signal })
  standalone?.addEventListener('change', sync, { signal })
  button.addEventListener('click', async () => {
    if (button.hidden) return
    await toggleFullscreen()
  }, { signal })
  return button
}
