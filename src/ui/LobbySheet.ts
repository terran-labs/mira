/**
 * A lobby sheet: Welcome, Updates and Settings each open one from the lobby's buttons (the
 * owner, 16 and 17 November 2026). No box (the owner, 19 November 2026: "had the contents of
 * each panel appear pretty much where they currently are, but without the box or the planets
 * behind them"): as a sheet opens the worlds fade out, the sky dims a little and the name rises
 * and grows smaller (Galaxy.worlds, backdrop, markLift, set by Shell), and the contents appear
 * under the name on the darkened sky, their scroll edges fading out rather than ending at an edge.
 * Switching between the three swaps the contents in place (open with `morph`, after the open
 * sheet's handOff); the buttons stay beside it. Escape, a tap outside and the one X close it;
 * focus stays inside while it is open and returns to whatever opened it.
 */
import { cycleFocus } from './LobbySettings'
import { CARD_CLOSE } from './cardClose'
import './lobby-sheet.css'


export type Point = readonly [number, number]
/** The wordmark's lines on screen, as Galaxy.wordmarkEdges returns them. */
export interface WordmarkEdges { top: Point[]; bottom: Point[] }
export interface Box { left: number; top: number; width: number; height: number }

export interface LobbySheetOptions {
  /** A short class name for the sheet: lobby-sheet-<name>. */
  name: string
  title: string
  /** Builds the body the first time the sheet opens; nothing is in the page before then. */
  fill(body: HTMLElement, panel: HTMLElement): void
  /** Called on every open, after fill. */
  opened?(body: HTMLElement): void
  /** Called once it has closed. */
  closed?(): void
  /** The wordmark's lines on screen now, or null when it is not in space. */
  edges?(): WordmarkEdges | null
  /** Where focus goes on close when the opener cannot take it: the sheet's icon. */
  home?(): HTMLElement | undefined
  cue?(): void
  /** True while the wordmark is still moving to stand over an open panel: the sheet follows it. */
  following?(): boolean
  /** The reading column's widest, in CSS px, on a computer or a tablet (680 unless set). */
  width?: number
  /**
   * Welcome and Keep Mira (#758): the space under the wordmark's ink matches the space above it,
   * so the name stands evenly between the screen's top and the scroll region, whose top fade it
   * meets, and the X stands just above that region's upper right. Updates keeps its own header.
   */
  balance?: boolean
  /**
   * The body reaches out sideways past the column to both screen edges, so a row may draw there
   * (Welcome's carousel puts its side pictures there). The column itself, the panel, its shade
   * and its X stay where they are; a tap out there still closes. How far, in px past the
   * column's text on each side, is --sheet-reach-left and --sheet-reach-right on the body.
   */
  bleed?: boolean
}

let sheets = 0
export class LobbySheet {
  readonly element = document.createElement('dialog')
  readonly panel = document.createElement('div')
  readonly body = document.createElement('div')
  private readonly close_ = document.createElement('button')
  private readonly abort = new AbortController()
  private filled = false
  private shown = false
  private opener?: HTMLElement
  private fading?: Animation
  private followRaf = 0
  private lastLeft = NaN
  private lastTop = NaN
  private lastWidth = NaN
  private lastBottom = NaN
  private cachedMatchMedia: typeof matchMedia | null = null
  private reducedMotionQuery: MediaQueryList | null = null

  private isReducedMotion(): boolean {
    if (typeof matchMedia !== 'function') return false
    if (this.cachedMatchMedia !== matchMedia) {
      this.cachedMatchMedia = matchMedia
      this.reducedMotionQuery = matchMedia('(prefers-reduced-motion: reduce)')
    }
    return this.reducedMotionQuery?.matches ?? false
  }

  constructor(parent: HTMLElement, private readonly options: LobbySheetOptions) {
    const signal = this.abort.signal, id = `lobby-sheet-${++sheets}`
    this.element.className = `lobby-sheet lobby-sheet-${options.name}`
    this.element.setAttribute('aria-labelledby', `${id}-title`)
    this.panel.className = 'lobby-sheet-panel'
    const title = document.createElement('h2'); title.id = `${id}-title`; title.className = 'lobby-sheet-title'; title.textContent = options.title
    // showModal() focuses the dialog's first control and scrolls it into view: in Welcome that
    // was the carousel's arrow below the screen's edge, which scrolled the whole dialog up 21 px
    // and lifted the panel into the name (lobby-sheet-name.mjs). The X takes that focus instead.
    this.close_.autofocus = true
    this.close_.type = 'button'; this.close_.className = 'lobby-sheet-close lobby-close card-close'; this.close_.setAttribute('aria-label', 'Close'); this.close_.dataset.tip = 'Close'
    // The lobby's one close control, the same in Welcome, Updates and Settings (lobby-sheet.css).
    this.close_.innerHTML = CARD_CLOSE
    this.body.className = 'lobby-sheet-body'
    this.body.append(title)
    this.panel.append(this.body, this.close_)
    this.element.append(this.panel)
    parent.append(this.element)

    this.close_.addEventListener('click', () => this.close(), { signal })
    // A tap on the dialog itself is a tap outside the panel: close, and let it do nothing else.
    this.element.addEventListener('pointerdown', event => { if (event.target === this.element) { event.preventDefault(); this.close() } }, { signal })
    // With bleed the body reaches past the column: a tap on it out there is a tap outside too.
    this.body.addEventListener('pointerdown', event => {
      const c = this.column
      if (event.target === this.body && c && (event.clientX < c.left || event.clientX > c.right)) { event.preventDefault(); this.close() }
    }, { signal })
    // The dialog's own Escape (cancel) closes through here, with the fade.
    this.element.addEventListener('cancel', event => { event.preventDefault(); this.close() }, { signal })
    // While open the sheet owns the keyboard. Escape and Tab are its own, taken first. Every
    // other key reaches what has focus inside the sheet (a settings switch answers Enter) and
    // stops as it leaves the sheet, so nothing behind it (the galaxy, the lobby's shortcuts)
    // hears it; the shell's own shortcut handler stands down while a sheet is open.
    window.addEventListener('keydown', event => {
      if (!this.shown) return
      if (event.key === 'Escape') { event.preventDefault(); event.stopImmediatePropagation(); this.close(); return }
      if (event.key === 'Tab') {
        event.preventDefault(); event.stopImmediatePropagation()
        cycleFocus(this.focusable(), document.activeElement as HTMLElement | null, event.shiftKey)?.focus()
        return
      }
      if (!this.element.contains(event.target as Node)) event.stopImmediatePropagation()
    }, { capture: true, signal })
    this.element.addEventListener('keydown', event => { if (this.shown) event.stopPropagation() }, { signal })
    window.addEventListener('resize', () => { if (this.shown) this.layout() }, { signal })
  }

  get isOpen(): boolean { return this.shown }

  private focusable(): HTMLElement[] {
    // The panel, and the lobby's three buttons when they stand beside it (they switch sheets).
    return [...this.element.querySelectorAll<HTMLElement>('a[href], button, input, select, summary, [tabindex]:not([tabindex="-1"])')]
      .filter(el => !(el as HTMLButtonElement).disabled && !el.closest('[hidden], [inert]') && el.getClientRects().length > 0 && getComputedStyle(el).visibility !== 'hidden')
  }

  /** Where the contents go: most of the screen, under the wordmark where there is room. */
  private frame(): Box {
    const w = innerWidth, h = innerHeight, phone = w <= 600 || h <= 500
    // One reading column, centred: the contents stand where the panel's body stood.
    const width = phone ? w - 16 : Math.min(this.options.width ?? 680, w - 48)
    // Leave room between the live wordmark and the scroll fade, even in short landscape.
    const edges = this.options.edges?.()
    let logoBottom = -Infinity, logoTop = Infinity
    if (edges && edges.bottom.length) {
      for (const [, y] of edges.bottom) if (Number.isFinite(y)) logoBottom = Math.max(logoBottom, y)
    }
    if (edges && edges.top.length) {
      for (const [, y] of edges.top) if (Number.isFinite(y)) logoTop = Math.min(logoTop, y)
    }
    let gap = phone ? 10 : Math.min(28, Math.max(16, h * 0.025))
    // Balanced (#758): the gap under the ink is the margin above it, kept between 8 px and 48 px.
    if (this.options.balance && Number.isFinite(logoTop) && logoTop >= 0) gap = Math.min(48, Math.max(8, logoTop))
    const bottom = h - (phone ? 4 : 12), fallback = phone ? (h < 500 ? 8 : Math.round(h * 0.14)) : Math.round(h * 0.1)
    let top = Math.min(Math.max(0, bottom - 120), logoBottom >= 0 ? logoBottom + gap : fallback)
    // The balanced sheets' X stands above the region (lobby-sheet.css): keep it on the screen.
    if (this.options.balance) top = Math.max(top, Math.min(Math.max(0, bottom - 120), 48))
    const frame = { left: (w - width) / 2, top, width, height: bottom - top }
    // The lobby's buttons stand beside an open sheet (Shell moves them into it): keep clear of
    // them, above a row of them on a phone held upright, left of their column otherwise.
    const dockEl = this.element.querySelector<HTMLElement>('.lobby-gear-dock'), dock = dockEl?.getBoundingClientRect()
    if (dockEl && dock && dock.width && dock.left < frame.left + frame.width && dock.top < frame.top + frame.height) {
      const dockStyle = getComputedStyle(dockEl)
      if (dockStyle.visibility !== 'hidden') {
        // A row (an upright phone lays the buttons side by side) by its layout, not its shape: two
        // stacked buttons are wider than they are tall.
        if (dockStyle.gridAutoFlow.startsWith('column')) frame.height = Math.max(120, dock.top - 8 - frame.top)
        // A column of them at the right (a phone on its side): narrower from both sides, so the sheet
        // stays centred under the name, which is centred on the screen.
        else {
          const right = dock.left - 12, half = Math.max(120, right - w / 2)
          frame.left = Math.max(phone ? 8 : 24, w / 2 - half); frame.width = Math.max(240, right - frame.left)
        }
      }
    }
    return frame
  }

  private layout(): void {
    const frame = this.frame()
    const bottom = innerHeight - frame.top - frame.height
    if (frame.left === this.lastLeft && frame.top === this.lastTop && frame.width === this.lastWidth && bottom === this.lastBottom) return
    this.lastLeft = frame.left; this.lastTop = frame.top; this.lastWidth = frame.width; this.lastBottom = bottom
    const ps = this.panel.style
    ps.left = `${frame.left}px`
    ps.width = `${frame.width}px`
    ps.top = `max(${frame.top}px, env(safe-area-inset-top))`
    ps.bottom = `max(${bottom}px, env(safe-area-inset-bottom))`
    if (this.options.bleed) this.reach(frame)
  }

  /** The column's text, in viewport px, while the body reaches past it (bleed); else null. */
  private column: { left: number; right: number } | null = null
  /**
   * bleed: each side of the body moves out to the screen's edge, with as much padding added, so
   * its content box (the column) stays put and its overflow edge (where a scrolling box clips)
   * moves out. The stylesheet's own padding is read with the inline cleared.
   */
  private reach(frame: Box): void {
    const body = this.body.style
    body.marginLeft = body.marginRight = body.paddingLeft = body.paddingRight = ''
    const style = getComputedStyle(this.body), left = parseFloat(style.paddingLeft) || 0, right = parseFloat(style.paddingRight) || 0
    const outLeft = Math.max(0, Math.floor(frame.left)), outRight = Math.max(0, Math.floor(innerWidth - frame.left - frame.width))
    Object.assign(body, { marginLeft: `${-outLeft}px`, marginRight: `${-outRight}px`, paddingLeft: `${left + outLeft}px`, paddingRight: `${right + outRight}px` })
    body.setProperty('--sheet-reach-left', `${outLeft + left}px`); body.setProperty('--sheet-reach-right', `${outRight + right}px`)
    this.column = { left: frame.left + left, right: frame.left + frame.width - right }
  }

  /**
   * Open the sheet. `morph`: another sheet is handing over to this one (switching between
   * Welcome, Updates and Settings): the sky is already dark, so only the contents change,
   * crossfading.
   */
  open(opener: HTMLElement | null = document.activeElement as HTMLElement | null, morph = false): void {
    if (this.shown) return
    this.shown = true; this.fading?.cancel(); this.fading = undefined
    this.opener = opener ?? undefined
    if (!this.filled) { this.filled = true; this.options.fill(this.body, this.panel) }
    this.options.opened?.(this.body)
    if (!morph) this.options.cue?.()
    // Shown first, so the buttons beside it have a place to keep clear of.
    if (!this.element.open) this.element.showModal()
    this.lastLeft = NaN
    this.layout()
    this.body.scrollTop = 0
    // The contents arrive just after the sky starts to darken and the worlds to fade (150 ms),
    // rising a few pixels into place. Reduced motion: a short crossfade, nothing moves.
    const still = this.isReducedMotion()
    if (still) this.panel.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 120, easing: 'linear' })
    else if (morph) this.body.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 180, easing: 'ease-out' })
    else this.panel.animate([{ opacity: 0, transform: 'translateY(6px)' }, { opacity: 1, transform: 'none' }], { duration: 320, delay: 150, easing: 'cubic-bezier(.2,.7,.2,1)', fill: 'backwards' })
    this.close_.focus({ preventScroll: true })
    // Follow the name while it rises to stand over the panel, so the two stay joined.
    cancelAnimationFrame(this.followRaf)
    const follow = () => {
      this.followRaf = 0
      if (!this.shown) return
      this.layout()
      if (this.options.following?.()) this.followRaf = requestAnimationFrame(follow)
    }
    this.followRaf = requestAnimationFrame(follow)
  }

  /** Give way to another sheet at once: no fade, no focus return, no closed() (the panel stays up). */
  handOff(): void {
    if (!this.shown) return
    this.shown = false; this.opener = undefined; this.fading?.cancel(); this.fading = undefined
    cancelAnimationFrame(this.followRaf); this.followRaf = 0
    this.element.close()
  }

  /** `returnFocus` false: something else is taking over (the settings card) and owns focus. */
  close(returnFocus = true): void {
    if (!this.shown) return
    this.shown = false
    cancelAnimationFrame(this.followRaf); this.followRaf = 0
    const opener = returnFocus ? this.opener : undefined; this.opener = undefined
    const done = () => {
      if (this.shown) return
      this.element.close()
      this.options.closed?.()
      // Back to whatever opened it; if that cannot take focus now (a banner that stepped
      // aside), to the sheet's own icon.
      if (!returnFocus) return
      opener?.focus({ preventScroll: true })
      if (document.activeElement !== opener) this.options.home?.()?.focus({ preventScroll: true })
    }
    // Taken over (the settings card opening): gone at once, so the dialog's own return of focus
    // happens now, before the card takes focus, and not at the end of a fade.
    if (!returnFocus) { done(); return }
    // The contents go first; then (closed, in Shell) the worlds come back and the name settles.
    const still = this.isReducedMotion()
    this.fading = this.panel.animate([{ opacity: 1 }, { opacity: 0 }], { duration: still ? 120 : 150, easing: 'ease-in' })
    this.fading.onfinish = done
  }

  dispose(): void { cancelAnimationFrame(this.followRaf); this.followRaf = 0; this.abort.abort(); this.element.remove() }
}
