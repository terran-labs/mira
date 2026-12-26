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
    : canEnter(doc, doc.documentElement) && !window.matchMedia?.('(display-mode: fullscreen)').matches
}

export async function toggleFullscreen(): Promise<void> {
  const doc = document as WebKitDocument
  const root = doc.documentElement as FullscreenRoot
  try {
    if (doc.fullscreenElement || doc.webkitFullscreenElement) {
      if (doc.exitFullscreen) await doc.exitFullscreen()
      else await doc.webkitExitFullscreen?.()
    } else if (root.requestFullscreen) await root.requestFullscreen()
    else await root.webkitRequestFullscreen?.()
  } catch {
    // The browser may deny a request even during a user gesture.
  }
}

/** Keep the rail entry-only. Search can also leave a DOM fullscreen session. */
export function mountFullscreen(pause: HTMLButtonElement, icon: string, signal: AbortSignal): void {
  const doc = document as WebKitDocument
  const root = doc.documentElement as FullscreenRoot
  const mode = window.matchMedia?.('(display-mode: fullscreen)')


  const button = doc.createElement('button')
  button.type = 'button'
  button.className = 'rail-fullscreen wi-glass'
  button.setAttribute('aria-label', 'Enter fullscreen')
  button.title = 'Fullscreen'
  button.innerHTML = icon

  const sync = () => {
    button.hidden = !canEnter(doc, root) || !!doc.fullscreenElement || !!doc.webkitFullscreenElement || !!mode?.matches
  }
  sync()
  pause.before(button)
  doc.addEventListener('fullscreenchange', sync, { signal })
  doc.addEventListener('webkitfullscreenchange', sync, { signal })
  mode?.addEventListener('change', sync, { signal })
  button.addEventListener('click', async () => {
    if (button.hidden) return
    await toggleFullscreen()
  }, { signal })
}
