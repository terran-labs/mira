import { CARD_CLOSE } from './cardClose'
import { creatorKeyRow, PORTAL_TITLE } from './creatorKeyRow'

export interface OpenPortalOptions {
  readonly onBeforeOpen?: () => void
  readonly onClose?: () => void
}

export function bindPortalHeading(
  heading: HTMLElement,
  signal: AbortSignal,
  open: () => unknown = () => openPortal(heading, signal),
  now = () => performance.now(),
): void {
  const taps: number[] = []
  heading.addEventListener('click', () => {
    const time = now()
    while (taps.length && time - taps[0] > 2500) taps.shift()
    taps.push(time)
    if (taps.length === 5) {
      taps.length = 0
      open()
    }
  }, { signal })
}

export function openPortal(
  heading: HTMLElement,
  signal: AbortSignal,
  options: OpenPortalOptions = {},
): HTMLDialogElement | null {
  if (signal.aborted) return null
  const surface = heading.closest?.('.mira-shell') ?? document.body
  if (surface.querySelector('dialog.creator-portal[open]')) return null

  options.onBeforeOpen?.()

  const dialog = document.createElement('dialog')
  dialog.className = 'creator-portal modal-card wi-glass'
  dialog.tabIndex = -1
  dialog.setAttribute('closedby', 'any')
  dialog.setAttribute('aria-labelledby', 'creator-portal-title')

  const head = document.createElement('header')
  const title = document.createElement('h2')
  title.id = 'creator-portal-title'
  title.textContent = PORTAL_TITLE

  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'card-close'
  close.setAttribute('aria-label', 'Close')
  close.setAttribute('data-tip', 'Close')
  close.innerHTML = CARD_CLOSE

  const lifetime = new AbortController()
  let disposed = false
  const dispose = () => {
    if (disposed) return
    disposed = true
    lifetime.abort()
    dialog.remove()
    options.onClose?.()
  }

  const closeDialog = () => {
    if (disposed) return
    if (typeof dialog.close === 'function') {
      try {
        dialog.close()
        return
      } catch {
        /* Environments without native dialog.close fall through. */
      }
    }
    dialog.removeAttribute('open')
    dispose()
  }

  close.addEventListener('click', closeDialog, { signal: lifetime.signal })
  head.append(title, close)
  dialog.append(head, creatorKeyRow(lifetime.signal))
  surface.append(dialog)

  dialog.addEventListener('close', dispose, { once: true })
  dialog.addEventListener('cancel', event => {
    event.preventDefault()
    closeDialog()
  }, { signal: lifetime.signal })
  dialog.addEventListener('click', event => {
    if (event.target === dialog) {
      event.preventDefault()
      event.stopPropagation()
      closeDialog()
    }
  }, { signal: lifetime.signal })
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') {
      event.preventDefault()
      closeDialog()
    }
    event.stopPropagation()
  }, { signal: lifetime.signal })
  signal.addEventListener('abort', dispose, { signal: lifetime.signal })

  if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.setAttribute('open', '')

  const focusTarget = dialog.querySelector<HTMLElement>('.creator-key-input, .creator-key-button') ?? dialog
  focusTarget.focus?.({ preventScroll: true })
  return dialog
}
