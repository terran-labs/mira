import { CARD_CLOSE } from './cardClose'
import { creatorKeyRow, PORTAL_TITLE } from './creatorKeyRow'

export function bindPortalHeading(heading: HTMLElement, signal: AbortSignal,
  open = () => openPortal(heading, signal), now = () => performance.now()): void {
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

function openPortal(heading: HTMLElement, signal: AbortSignal): void {
  const dialog = document.createElement('dialog')
  dialog.className = 'creator-portal wi-glass modal-card'
  dialog.setAttribute('closedby', 'any')
  const title = document.createElement('h2')
  title.textContent = PORTAL_TITLE
  dialog.setAttribute('aria-label', PORTAL_TITLE)
  const lifetime = new AbortController()
  const dispose = () => {
    lifetime.abort()
    dialog.remove()
  }
  const head = document.createElement('header')
  const close = document.createElement('button')
  close.type = 'button'
  close.className = 'card-close'
  close.setAttribute('aria-label', 'Close')
  close.innerHTML = CARD_CLOSE
  close.onclick = () => dialog.close()
  head.append(title, close)
  dialog.append(head, creatorKeyRow(lifetime.signal))
  const surface = heading.closest('.lobby-settings, dialog') ?? heading.closest('.mira-shell') ?? document.body
  surface.append(dialog)
  dialog.addEventListener('close', dispose, { once: true })
  dialog.addEventListener('keydown', event => {
    if (event.key === 'Escape') { event.preventDefault(); dialog.close() }
    event.stopPropagation()
  })
  signal.addEventListener('abort', dispose, { signal: lifetime.signal })
  window.addEventListener('pointerdown', event => {
    const r = dialog.getBoundingClientRect()
    if (event.clientX >= r.left && event.clientX <= r.right && event.clientY >= r.top && event.clientY <= r.bottom) return
    event.preventDefault()
    event.stopImmediatePropagation()
    dialog.close()
  }, { capture: true, signal: lifetime.signal })
  dialog.showModal()
}
