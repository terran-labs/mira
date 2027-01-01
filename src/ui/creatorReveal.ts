import { foldPublicSearch } from '../../shared/publicSearch'
import { CARD_CLOSE } from './cardClose'
import { appearModal, cancelModalDissolve, dissolveModalOut } from './hudScan'
import { creatorKeyRow, PORTAL_TITLE } from './creatorKeyRow'

export const PORTAL_SEARCH_ID = 'creator-portal'
export const PORTAL_SEARCH_DETAIL = 'Open'
export const PORTAL_SEARCH_KEYWORDS = 'portal creator admin inter-dimensional interdimensional creator portal'

const PORTAL_SEARCH_TOKENS = foldPublicSearch(`${PORTAL_TITLE} ${PORTAL_SEARCH_KEYWORDS}`)
  .match(/[\p{L}\p{N}]+/gu) ?? []

/**
 * Matches queries aimed at the Dimensional portal (`portal`, `creator`, `admin`,
 * `inter-dimensional`, and case-insensitive prefixes or substrings) without triggering on
 * unrelated short setting fragments like `me` or `min`.
 */
export function matchesPortalSearch(query: string): boolean {
  const phrase = foldPublicSearch(query)
  const words = phrase.match(/[\p{L}\p{N}]+/gu)
  if (!words || !words.some(word => word.length >= 3)) return false
  return words.every(word => PORTAL_SEARCH_TOKENS.some(token =>
    token.startsWith(word) || (word.length >= 4 && token.includes(word)),
  ))
}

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
  const shell = surface && 'classList' in surface ? surface as HTMLElement : null
  const dispose = () => {
    if (disposed) return
    disposed = true
    lifetime.abort()
    dialog.remove()
    options.onClose?.()
  }

  const closeDialog = (animate = true) => {
    if (disposed) return
    if (animate) dissolveModalOut(dialog, { shell, key: 'creator-portal' })
    else cancelModalDissolve(dialog, 'creator-portal')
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

  close.addEventListener('click', () => closeDialog(), { signal: lifetime.signal })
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
  signal.addEventListener('abort', () => { cancelModalDissolve(dialog, 'creator-portal'); dispose() }, { signal: lifetime.signal })

  if (typeof dialog.showModal === 'function') dialog.showModal()
  else dialog.setAttribute('open', '')

  appearModal(dialog, { shell, key: 'creator-portal' })
  const focusTarget = dialog.querySelector<HTMLElement>('.creator-key-input, .creator-key-button') ?? dialog
  focusTarget.focus?.({ preventScroll: true })
  return dialog
}
