import { formatInt } from '../formatNumber'
/**
 * Welcome's pictures in a row, styled after the "in Action" carousel on the owner's own site
 * (the owner, 25 November 2026: "This is the style of image carousel you should use for the
 * in-game welcome experience"). One large picture in front, the full width of the column; the one
 * either side of it, the same size, hinged at the front picture's edge and turned away in
 * perspective so about half of it shows, dimmed,
 * standing outside the column where the host lets it show (welcome.css); the rest wait unseen
 * beyond them. Under the front picture its title and caption between a pair of round arrows,
 * then a dot for each picture. One pair of arrows only, beside the caption, at every size (the
 * owner, 25 November 2026: a second pair at the page's edges was one too many).
 *
 * Moving: the arrows, the dots, a swipe across the pictures, the left and right arrow keys
 * anywhere in the panel, or a tap on a side picture. A move turns the panels round their hinges
 * in a short eased rotation while they crossfade; under reduced motion the change is instant.
 * It never moves by itself, so an idle Welcome draws nothing.
 *
 * Narrow screens: when either side has less than SIDE_ROOM px outside the front picture (a phone
 * held upright), the side pictures are hidden rather than shown as slivers, and the front one
 * stays the column's full width.
 *
 * This module requests nothing: the pictures inside are Welcome's own, whose sources are set only
 * when the player opens Welcome (welcome.ts, loadShots).
 */

export interface RingShot { title: string; caption: string }

/** Below this many px either side of the front picture, the side pictures are hidden, not slivers. */
export const SIDE_ROOM = 40

const arrow = (d: string) => `<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="${d}"/></svg>`
const LEFT = 'M15 6l-6 6 6 6', RIGHT = 'M9 6l6 6-6 6'
const escape = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')

/** The ring's markup round `cards` (each a picture's own <figure> html), with its captions and dots. */
export function ringHtml(cards: readonly string[], shots: readonly RingShot[]): string {
  const count = cards.length
  return `<section class="welcome-ring" aria-roledescription="carousel" aria-label="Mira in pictures" style="--count:${count}">
  <div class="welcome-ring-stage">
    <ol class="welcome-ring-track">${cards.map((card, i) => `<li class="welcome-ring-card" aria-roledescription="slide" aria-label="${formatInt(i + 1)} of ${formatInt(count)}">${card}</li>`).join('')}</ol>
  </div>
  <div class="welcome-ring-foot">
    <button type="button" class="welcome-ring-arrow" data-ring="prev" aria-label="Previous picture" data-tip="Previous picture">${arrow(LEFT)}</button>
    <p class="welcome-ring-caption" aria-hidden="true"><strong></strong><span></span></p>
    <button type="button" class="welcome-ring-arrow" data-ring="next" aria-label="Next picture" data-tip="Next picture">${arrow(RIGHT)}</button>
  </div>
  <div class="welcome-ring-dots" role="group" aria-label="Choose a picture">${shots.map((shot, i) => `<button type="button" class="welcome-ring-dot" data-ring-dot="${i}" aria-label="Picture ${formatInt(i + 1)} of ${formatInt(count)}: ${escape(shot.title)}"></button>`).join('')}</div>
  <p class="welcome-ring-status" role="status" aria-live="polite"></p>
</section>`
}

const wrap = (value: number, count: number) => ((value % count) + count) % count
const typing = (el: Element | null) => !!el?.closest('input, textarea, select, [contenteditable=""], [contenteditable=true], [role=tab], [role=slider]')

export interface Ring {
  /** The front picture's index. */
  readonly current: number
  /** Re-measure the room either side (call when the host shows the ring). */
  measure(): void
}

/** Wire a ring made by ringHtml. */
export function wireRing(root: HTMLElement, shots: readonly RingShot[], signal?: AbortSignal): Ring {
  const track = root.querySelector<HTMLElement>('.welcome-ring-track')
  const cards = [...root.querySelectorAll<HTMLElement>('.welcome-ring-card')]
  const count = Math.min(cards.length, shots.length)
  if (!track || count === 0) return { current: 0, measure() {} }
  const dots = [...root.querySelectorAll<HTMLButtonElement>('.welcome-ring-dot')]
  const caption = root.querySelector<HTMLElement>('.welcome-ring-caption')!
  const captionTitle = caption.querySelector('strong')!
  const captionBody = caption.querySelector('span')!
  const status = root.querySelector<HTMLElement>('.welcome-ring-status')!
  const motionQuery = typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null
  const still = () => motionQuery ? motionQuery.matches : false
  // `position` is unwrapped, so the ring always turns the short way and never spins back round.
  let position = 0
  const lastOff = new Array<number>(count).fill(NaN)

  const show = (moved: boolean): void => {
    const current = wrap(position, count), instant = still()
    root.toggleAttribute('data-still', instant)
    const seamWrapped: HTMLElement[] = []
    const enterSide: HTMLElement[] = []
    cards.forEach((card, i) => {
      // Where the card stands from the front, signed: 0 the front, -1 and 1 either side, the rest
      // beyond them. Its place, angle, size and dimming follow from these alone (welcome.css).
      const off = ((i - current) % count + count + Math.floor(count / 2)) % count - Math.floor(count / 2)
      const away = Math.abs(off)
      const prev = lastOff[i]
      const crossSeam = moved && Number.isFinite(prev) && Math.abs(prev) >= 2 && Math.sign(prev) !== Math.sign(off)
      lastOff[i] = off
      if (crossSeam && away === 1) {
        // Snap an unseen far card onto the new side's back slot first so dot jumps enter from behind.
        card.style.transition = 'none'
        card.style.setProperty('--side', String(Math.sign(off)))
        card.style.setProperty('--near', '1')
        card.style.setProperty('--far', '1')
        card.dataset.slot = 'far'
        card.style.zIndex = '2'
        card.setAttribute('aria-hidden', 'true')
        enterSide.push(card)
        return
      }
      if (crossSeam && away >= 2) {
        card.style.transition = 'none'
        seamWrapped.push(card)
      }
      card.style.setProperty('--side', String(Math.sign(off)))
      card.style.setProperty('--near', away >= 1 ? '1' : '0')
      card.style.setProperty('--far', away >= 2 ? '1' : '0')
      card.dataset.slot = away === 0 ? 'front' : away === 1 ? 'side' : 'far'
      // Strict painter ordering: front (10) over incoming/outgoing side (6) over receding far (2).
      card.style.zIndex = away === 0 ? '10' : away === 1 ? '6' : String(Math.max(1, 3 - away))
      card.setAttribute('aria-hidden', String(i !== current))
    })
    if (seamWrapped.length || enterSide.length) {
      void track.offsetWidth
      for (const card of seamWrapped) card.style.transition = ''
      for (const card of enterSide) {
        card.style.transition = ''
        card.style.setProperty('--far', '0')
        card.dataset.slot = 'side'
        card.style.zIndex = '6'
      }
    }
    dots.forEach((dot, i) => { if (i === current) dot.setAttribute('aria-current', 'true'); else dot.removeAttribute('aria-current') })
    const shot = shots[current]!
    captionTitle.textContent = shot.title
    captionBody.textContent = shot.caption
    if (!moved) return
    // Screen readers hear the move; the visible caption is the front figure's own, so it is not read twice.
    status.textContent = `${formatInt(current + 1)} of ${formatInt(count)}: ${shot.title}`
    if (!instant) caption.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 320, easing: 'ease-out' })
  }
  const pick = (index: number): void => {
    const delta = wrap(index - position, count)
    if (delta === 0) return
    position += delta > count / 2 ? delta - count : delta
    show(true)
  }
  const step = (by: number) => pick(wrap(position, count) + by)

  /** Which of the side pictures and the far-edge arrows the room either side allows. */
  const measure = (): void => {
    const ring = root.getBoundingClientRect(), front = track.getBoundingClientRect()
    if (!front.width) return
    const style = getComputedStyle(root)
    const reach = (side: string) => { const v = parseFloat(style.getPropertyValue(`--reach-${side}`)); return Number.isFinite(v) ? v : 32 }
    const room = Math.min(front.left - ring.left + reach('left'), ring.right - front.right + reach('right'))
    root.toggleAttribute('data-sides', room >= SIDE_ROOM)
  }

  for (const button of root.querySelectorAll<HTMLElement>('[data-ring]')) {
    button.addEventListener('click', () => step(button.dataset.ring === 'prev' ? -1 : 1), { signal })
  }
  dots.forEach((dot, i) => dot.addEventListener('click', () => pick(i), { signal }))

  // A swipe across the pictures: a mostly sideways drag of 40 px or more. The click a swipe ends
  // with is swallowed, so it never also picks the picture under the finger;
  // a later tap is never lost, even when a swipe ends without a click.
  let down: { x: number; y: number; id: number } | null = null, swiped = false
  track.addEventListener('pointerdown', event => { swiped = false; down = { x: event.clientX, y: event.clientY, id: event.pointerId } }, { signal })
  track.addEventListener('pointerup', event => {
    if (!down || down.id !== event.pointerId) return
    const dx = event.clientX - down.x, dy = event.clientY - down.y
    down = null
    if (Math.abs(dx) >= 40 && Math.abs(dx) > Math.abs(dy) * 1.2) { swiped = true; step(dx < 0 ? 1 : -1) }
  }, { signal })
  track.addEventListener('pointercancel', () => { down = null }, { signal })
  cards.forEach((card, i) => card.addEventListener('click', () => {
    if (swiped) { swiped = false; return }
    if (card.dataset.slot === 'side') pick(i)
  }, { signal }))

  // The left and right arrow keys, from anywhere in the panel that holds the ring (a lobby sheet
  // or the in-play guide, both dialogs that keep their keys to themselves), while it is shown.
  // Keys meant for a tab list, a slider or a text field are left to them.
  const scope = root.closest('dialog') ?? root
  scope.addEventListener('keydown', event => {
    const key = (event as KeyboardEvent)
    if ((key.key !== 'ArrowLeft' && key.key !== 'ArrowRight') || key.altKey || key.ctrlKey || key.metaKey || key.shiftKey || key.defaultPrevented) return
    if (typing(key.target as Element) || !root.getClientRects().length || root.closest('[hidden], [inert]')) return
    key.preventDefault()
    step(key.key === 'ArrowLeft' ? -1 : 1)
  }, { signal })

  window.addEventListener('resize', measure, { signal })
  // Shown, hidden or resized by its host (a tab, a sheet's column): measure again.
  if (typeof ResizeObserver !== 'undefined' && !signal?.aborted) {
    const observer = new ResizeObserver(measure)
    observer.observe(root)
    signal?.addEventListener('abort', () => observer.disconnect(), { once: true })
  }
  show(false)
  return { get current() { return wrap(position, count) }, measure }
}
