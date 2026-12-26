import './fullscreen.css'

type WebKitDocument = Document & {
  webkitFullscreenEnabled?: boolean
  webkitFullscreenElement?: Element | null
}
type FullscreenRoot = HTMLElement & { webkitRequestFullscreen?: () => void | Promise<void> }
type AppWindow = Window & { Capacitor?: { isNativePlatform?: () => boolean } }

/** Only offer entry. The browser owns the exit gesture and may deny a request. */
export function mountFullscreen(pause: HTMLButtonElement, icon: string, signal: AbortSignal): void {
  const doc = document as WebKitDocument
  const root = doc.documentElement as FullscreenRoot
  const mode = window.matchMedia?.('(display-mode: fullscreen)')
  const native = (window as AppWindow).Capacitor?.isNativePlatform?.() ||
    (navigator as Navigator & { standalone?: boolean }).standalone

  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'rail-fullscreen wi-glass'
  button.setAttribute('aria-label', 'Enter fullscreen')
  button.title = 'Fullscreen'
  button.innerHTML = icon

  const sync = () => {
    const supported = (doc.fullscreenEnabled || doc.webkitFullscreenEnabled) &&
      (typeof root?.requestFullscreen === 'function' || typeof root?.webkitRequestFullscreen === 'function')
    button.hidden = !supported || !!native || !!doc.fullscreenElement || !!doc.webkitFullscreenElement || !!mode?.matches
  }
  sync()
  pause.before(button)
  doc.addEventListener('fullscreenchange', sync, { signal })
  doc.addEventListener('webkitfullscreenchange', sync, { signal })
  mode?.addEventListener('change', sync, { signal })
  button.addEventListener('click', async () => {
    if (button.hidden) return
    try {
      if (typeof root.requestFullscreen === 'function') await root.requestFullscreen()
      else await root.webkitRequestFullscreen?.()
    } catch {
      // A denied request leaves the window and its entry button as they were.
    }
  }, { signal })
}
