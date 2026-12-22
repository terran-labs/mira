/**
 * The one tooltip for icon-only buttons (the owner, 22 November 2026: "these buttons need to have
 * a tooltip on non-touch devices"). Any element with `data-tip` names itself in a small plate
 * beside it while the pointer rests on it or it has keyboard focus. Only on a device that can
 * hover: a finger gets the button's accessible name instead, which every one keeps (aria-label).
 *
 * One element for the whole page, generated, faded in and out (no slide). Its place is read once
 * as it shows, never per frame. Styled by tooltip.css.
 *
 * The plate and its tail are one generated outline (tipOutline), drawn as an SVG path behind the
 * words, so the tail is the plate's own edge with no seam (the owner: tooltips "should have a tail
 * connecting them to whatever hovered element is"). The tail sits on the side facing the element
 * and points at its centre, also when the plate is nudged along to stay on screen.
 */
import './tooltip.css'

const SHOW_DELAY_MS = 350
/** The tail: how far it stands out from the plate, and its width at the plate's edge, px. */
export const TAIL_DEPTH = 6
export const TAIL_WIDTH = 12
/** The plate's corner radius at most, px (a one-line plate is a pill). */
const RADIUS = 14
/** Room between the element and the tail's point, and between the plate and the screen's edge. */
const GAP = 4, MARGIN = 8

export type TipSide = 'top' | 'bottom' | 'left' | 'right'

const round2 = (v: number): number => Math.round(v * 100) / 100
const clamp = (v: number, lo: number, hi: number): number => (v < lo ? lo : v > hi ? hi : v)

/**
 * The plate's outline, w by h, with the tail on `side` (the edge facing the element) centred at
 * `at` along that edge (x for top and bottom, y for left and right), kept clear of the corners.
 * Coordinates are the plate's own, half a pixel in so a 1 px stroke lands on whole pixels.
 */
export function tipOutline(w: number, h: number, side: TipSide, at: number): string {
  const sw = Number.isFinite(w) && w > 1 ? w : 1
  const sh = Number.isFinite(h) && h > 1 ? h : 1
  const r = Math.min(RADIUS, sh / 2, sw / 2), half = TAIL_WIDTH / 2, d = TAIL_DEPTH
  const x0 = .5, y0 = .5, x1 = sw - .5, y1 = sh - .5
  const along = side === 'top' || side === 'bottom' ? sw : sh
  const lo = r + half
  const hi = Math.max(lo, along - r - half)
  const t = clamp(Number.isFinite(at) ? at : along * 0.5, lo, hi)
  const rn = round2(r)
  const x0r = round2(x0 + r), x1r = round2(x1 - r), y0r = round2(y0 + r), y1r = round2(y1 - r)
  let out = `M${x0r} ${y0}`
  if (side === 'top') out += `L${round2(t - half)} ${y0}L${round2(t)} ${round2(y0 - d)}L${round2(t + half)} ${y0}`
  out += `L${x1r} ${y0}A${rn} ${rn} 0 0 1 ${x1} ${y0r}`
  if (side === 'right') out += `L${x1} ${round2(t - half)}L${round2(x1 + d)} ${round2(t)}L${x1} ${round2(t + half)}`
  out += `L${x1} ${y1r}A${rn} ${rn} 0 0 1 ${x1r} ${y1}`
  if (side === 'bottom') out += `L${round2(t + half)} ${y1}L${round2(t)} ${round2(y1 + d)}L${round2(t - half)} ${y1}`
  out += `L${x0r} ${y1}A${rn} ${rn} 0 0 1 ${x0} ${y1r}`
  if (side === 'left') out += `L${x0} ${round2(t + half)}L${round2(x0 - d)} ${round2(t)}L${x0} ${round2(t - half)}`
  out += `L${x0} ${y0r}A${rn} ${rn} 0 0 1 ${x0r} ${y0}Z`
  return out
}

/**
 * Where the plate goes for an element at `box`: under it, else over it, else beside it (left,
 * then right), nudged along to stay on screen. `side` is the plate's edge that faces the element.
 * `prefer: 'left'` tries beside it on the left first: a setting's reset (resetControl.ts), whose
 * plate would otherwise land on the next control down, sets it with data-tip-place="left".
 */
export function placeTip(box: { left: number; top: number; right: number; bottom: number }, w: number, h: number, view: { width: number; height: number }, prefer: 'below' | 'left' = 'below'): { x: number; y: number; side: TipSide; at: number } {
  const cx = (box.left + box.right) / 2, cy = (box.top + box.bottom) / 2, off = GAP + TAIL_DEPTH
  if (prefer === 'left' && box.left - off - w >= MARGIN) {
    const y = clamp(cy - h / 2, MARGIN, view.height - h - MARGIN)
    return { x: box.left - off - w, y, side: 'right', at: cy - y }
  }
  if (box.bottom + off + h <= view.height - MARGIN) {
    const x = clamp(cx - w / 2, MARGIN, view.width - w - MARGIN)
    return { x, y: box.bottom + off, side: 'top', at: cx - x }
  }
  if (box.top - off - h >= MARGIN) {
    const x = clamp(cx - w / 2, MARGIN, view.width - w - MARGIN)
    return { x, y: box.top - off - h, side: 'bottom', at: cx - x }
  }
  if (box.left - off - w >= MARGIN) {
    const y = clamp(cy - h / 2, MARGIN, view.height - h - MARGIN)
    return { x: box.left - off - w, y, side: 'right', at: cy - y }
  }
  const y = clamp(cy - h / 2, MARGIN, view.height - h - MARGIN)
  return { x: Math.min(box.right + off, view.width - w - MARGIN), y, side: 'left', at: cy - y }
}
const FOCUS_DELAY_MS = 450

export function installTooltips(signal: AbortSignal): void {
  if (signal.aborted) return
  if (typeof matchMedia === 'undefined' || !matchMedia('(hover: hover)').matches) return
  const tip = document.createElement('div')
  tip.className = 'ui-tip'; tip.setAttribute('aria-hidden', 'true')
  tip.innerHTML = '<svg class="ui-tip-plate" aria-hidden="true" focusable="false"><path/></svg><span class="ui-tip-text"></span>'
  const outline = tip.querySelector('path')!, words = tip.querySelector<HTMLElement>('.ui-tip-text')!
  document.body.append(tip)
  let owner: HTMLElement | null = null, timer: ReturnType<typeof setTimeout> | undefined
  signal.addEventListener('abort', () => { clearTimeout(timer); owner = null; tip.remove() }, { once: true })
  const view = { width: 0, height: 0 }

  const place = (el: HTMLElement) => {
    words.textContent = el.dataset.tip ?? ''
    const box = el.getBoundingClientRect(), w = tip.offsetWidth, h = tip.offsetHeight
    view.width = innerWidth; view.height = innerHeight
    const at = placeTip(box, w, h, view, el.dataset.tipPlace === 'left' ? 'left' : 'below')
    outline.setAttribute('d', tipOutline(w, h, at.side, at.at))
    tip.dataset.side = at.side
    tip.style.translate = `${Math.round(at.x)}px ${Math.round(at.y)}px`
  }
  const show = (el: HTMLElement, delay: number) => {
    clearTimeout(timer); owner = el
    timer = setTimeout(() => { if (owner !== el || !el.isConnected || !el.dataset.tip) return; place(el); tip.classList.add('is-shown') }, delay)
  }
  const hide = (el?: HTMLElement) => {
    if (el && el !== owner) return
    clearTimeout(timer); owner = null; tip.classList.remove('is-shown')
  }
  const target = (event: Event) => (event.target instanceof Element ? event.target.closest<HTMLElement>('[data-tip]') : null)

  document.addEventListener('pointerover', event => {
    if ((event as PointerEvent).pointerType !== 'mouse') return
    const el = target(event); if (el && el !== owner) show(el, SHOW_DELAY_MS)
  }, { signal, passive: true })
  document.addEventListener('pointerout', event => {
    const el = target(event); if (!el) return
    const to = (event as PointerEvent).relatedTarget
    if (!(to instanceof Node && el.contains(to))) hide(el)
  }, { signal, passive: true })
  // Keyboard focus only: WebKit counts focus a sheet moves to its X after a click as visible, so the
  // last input decides, and with no input yet it is not a keyboard's (cardClose.ts trackFocusModality). The short wait lets an opening sheet
  // settle before the tip measures where its button is.
  document.addEventListener('focusin', event => {
    const el = target(event)
    if (el?.matches(':focus-visible') && document.documentElement.dataset.focusBy === 'keyboard') show(el, FOCUS_DELAY_MS)
  }, { signal })
  document.addEventListener('focusout', event => { const el = target(event); if (el) hide(el) }, { signal })
  // A press acts on the button: the name has done its job.
  document.addEventListener('pointerdown', () => hide(), { signal, passive: true })
  document.addEventListener('keydown', event => { if (event.key === 'Escape') hide() }, { signal })
  addEventListener('scroll', () => hide(), { signal, capture: true, passive: true })
}
