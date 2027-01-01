import type { Exclusion } from './layout'

// The gear selector's own box reserves room for its detail pane even when that pane is empty,
// and on a phone that box spans the screen's middle. Avoid only what is drawn: the drum and
// each detail line while it is showing (empty lines carry [hidden] and are skipped below).
// The world inspector is the same: its box is the whole right-hand column, top to bottom, while
// only its command bar, its cards and its foot are drawn. Avoiding the column hid every label on
// the right of a desktop screen, which looked like your own wings hiding them in flight.
const SELECTORS = '.world-inspector .rail-command,.world-inspector .wi-cards > *,.world-inspector .rail-foot,.shell-minimap,.gear-selector .gs-drum,.gear-selector .gs-detail > *,.gear-selector .gs-meter > *,.gear-actions,.hud-accessories .acc-row,.hud-chat .acc-row,.touch-actions,.touch-stick,.match-hud,.match-announcement,.race-hud,.performance-recommendation,.inspector-toggle,.spawn-help,.focus-hud .fh-read'
const EXTRA_SELECTORS = '.touch-actions,.touch-stick,.daydream-pill'
const MATCH_SELECTORS = `${SELECTORS},${EXTRA_SELECTORS}`
/** Dynamic-width HUD blocks where pure text-node updates can resize a box; excludes 60 Hz tabular readouts (.focus-hud, FPS) and fixed-width rail pills. */
const DYNAMIC_TEXT = '.gear-selector .gs-detail,.match-hud,.match-announcement,.race-hud,.hud-chat,.performance-recommendation,.spawn-help,.daydream-pill'
/** Passive text (speed, height): a label may cover these when a step up does not clear them.
 *  Everything else is hard, including the gear drum, the gear's explanation and its key lines
 *  (a label over them made them unreadable: the owner, 18 November 2026), the left column's
 *  rows and the world name and heading line (.fh-top), a title. */
const SOFT = '.focus-hud .fh-read:not(.fh-top)'
/** How often the HUD is re-measured even when nothing announced a change (style-only edits). */
const BACKSTOP_MS = 1000
const CHECK_VIS_OPTS = { opacityProperty: true, visibilityProperty: true } as const
const EMPTY_BOXES: Exclusion[] = []

type CheckVisElement = Element & {
  checkVisibility?: (opts?: { opacityProperty?: boolean; visibilityProperty?: boolean }) => boolean
}

function isElementNode(node: Node): node is Element {
  return node.nodeType === 1 || (typeof Element !== 'undefined' && node instanceof Element)
}

/**
 * HUD rectangles for labels to avoid, cached. Measuring forces style and layout, which costs
 * milliseconds when done mid-frame after the HUD and the plates have written styles (#1664).
 * `read()` never measures synchronously: it returns the cached boxes (or `[]` while the initial
 * macrotask seed is pending) and schedules re-measurement outside the frame on real structural,
 * class/hidden, dynamic-text, or resize changes, plus a gentle BACKSTOP_MS backstop.
 */
export class HudExclusions {
  private elements: Element[] = []
  private softFlags: boolean[] = []
  private readonly visCache = new Map<Element, boolean>()
  private boxes: Exclusion[] | null = null
  private listDirty = true
  private stale = false
  private disposed = false
  private measuredAt = 0
  private rafId: number | undefined
  private timer: ReturnType<typeof setTimeout> | undefined
  private pendingWidth = 0
  private pendingHeight = 0
  private readonly observer: MutationObserver
  /** Diagnostics for profiling and tests, not a gameplay setting. */
  readonly stats = { measures: 0, lastMs: 0, maxMs: 0, totalMs: 0 }
  private readonly onResize = () => { this.stale = true }
  private readonly onMeasureRaf = () => {
    this.rafId = undefined
    if (this.disposed) return
    if (this.timer === undefined) this.timer = setTimeout(this.onMeasureTimer, 0)
  }
  private readonly onMeasureTimer = () => {
    this.timer = undefined
    if (this.disposed) return
    const view = this.root.ownerDocument.defaultView
    this.measure(view?.innerWidth || this.pendingWidth, view?.innerHeight || this.pendingHeight)
  }
  constructor(private readonly root: HTMLElement) {
    const targetElement = (r: MutationRecord): Element | null =>
      isElementNode(r.target) ? r.target : r.target.parentElement
    const insideNameplates = (el: Element | null) => Boolean(el?.closest?.('.vehicle-nameplates'))
    const inspectNodes = (nodes: NodeList): { hasAnyElement: boolean; matchesSelector: boolean } => {
      let hasAnyElement = false
      let matchesSelector = false
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        if (!isElementNode(node)) continue
        hasAnyElement = true
        if (!this.listDirty && (node.matches?.(MATCH_SELECTORS) || node.querySelector?.(MATCH_SELECTORS))) {
          matchesSelector = true
          break
        }
      }
      return { hasAnyElement, matchesSelector }
    }
    this.observer = new MutationObserver(records => {
      if (this.stale && this.listDirty) return
      for (let i = 0; i < records.length; i++) {
        const r = records[i]
        const el = targetElement(r)
        if (insideNameplates(el)) continue
        if (r.type === 'attributes') {
          this.stale = true
          continue
        }
        if (r.type === 'childList') {
          const added = inspectNodes(r.addedNodes)
          const removed = !added.matchesSelector ? inspectNodes(r.removedNodes) : { hasAnyElement: false, matchesSelector: false }
          if (added.matchesSelector || removed.matchesSelector) {
            this.stale = true
            this.listDirty = true
            break
          }
          if (added.hasAnyElement || removed.hasAnyElement) {
            this.stale = true
          } else if (!this.stale && el?.closest?.(DYNAMIC_TEXT)) {
            // Pure text-node churn (speed, altitude, heading, FPS counters) is ignored unless it
            // happens inside a dynamic-width HUD block whose box may actually grow or shrink.
            this.stale = true
          }
        }
      }
    })
    this.observer.observe(root.ownerDocument.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] })
    const view = root.ownerDocument.defaultView
    if (view) {
      view.addEventListener('resize', this.onResize)
      // Warm the cache outside the render frame (typically while the boot veil is still up).
      this.scheduleMeasure(view.innerWidth, view.innerHeight)
    }
  }
  private scheduleMeasure(width: number, height: number): void {
    this.pendingWidth = width
    this.pendingHeight = height
    if (this.disposed || this.rafId !== undefined || this.timer !== undefined) return
    const view = this.root.ownerDocument.defaultView
    // Defer to the macrotask after the next animation frame so newly revealed HUD layout
    // is already committed and painted before getBoundingClientRect() reads it (#1664).
    if (typeof view?.requestAnimationFrame === 'function') {
      this.rafId = view.requestAnimationFrame(this.onMeasureRaf)
    } else {
      this.timer = setTimeout(this.onMeasureTimer, 0)
    }
  }
  /** The cached rectangles. Never forces synchronous layout mid-frame; schedules async measurement instead. */
  read(width: number, height: number): Exclusion[] {
    if (!this.boxes) {
      this.scheduleMeasure(width, height)
      return EMPTY_BOXES
    }
    if (this.rafId === undefined && this.timer === undefined && (this.stale || this.listDirty || performance.now() - this.measuredAt > BACKSTOP_MS)) {
      this.scheduleMeasure(width, height)
    }
    return this.boxes
  }
  private isVisible(el: Element): boolean {
    if (el.hasAttribute('hidden')) return false
    const nativeCheck = (el as CheckVisElement).checkVisibility
    if (typeof nativeCheck === 'function') {
      if (!nativeCheck.call(el, CHECK_VIS_OPTS)) return false
      const inlineOp = (el as HTMLElement).style?.opacity
      return !(inlineOp !== undefined && inlineOp !== '' && Number(inlineOp) < .02)
    }
    const cached = this.visCache.get(el)
    if (cached !== undefined) return cached
    let ok = true
    const s = getComputedStyle(el)
    if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < .02) ok = false
    else if (el !== this.root.ownerDocument.body && el.parentElement) ok = this.isVisible(el.parentElement)
    this.visCache.set(el, ok)
    return ok
  }
  /** Measure now. Forces style and layout; call it outside the frame's write phase. */
  measure(width: number, height: number): Exclusion[] {
    const started = performance.now()
    this.stale = false
    this.measuredAt = started
    if (this.listDirty) {
      this.elements = [...new Set([...this.root.querySelectorAll(SELECTORS), ...this.root.ownerDocument.querySelectorAll(EXTRA_SELECTORS)])]
      this.softFlags.length = this.elements.length
      for (let i = 0; i < this.elements.length; i++) this.softFlags[i] = this.elements[i].matches(SOFT)
      this.listDirty = false
    }
    const boxes: Exclusion[] = []
    this.visCache.clear()
    for (let i = 0; i < this.elements.length; i++) {
      const element = this.elements[i]
      if (element.hasAttribute('hidden')) continue
      // Short-circuit display:none and zero-size elements before checking opacity/visibility.
      const b = element.getBoundingClientRect()
      if (!(b.right - b.left > 0 && b.bottom - b.top > 0)) continue
      const left = Math.max(0, b.left - 6), top = Math.max(0, b.top - 6)
      const right = Math.min(width, b.right + 6), bottom = Math.min(height, b.bottom + 6)
      if (!(right > left && bottom > top)) continue
      if (!this.isVisible(element)) continue
      const box: Exclusion = { left, top, right, bottom }
      if (this.softFlags[i]) box.soft = true
      boxes.push(box)
    }
    this.visCache.clear()
    this.boxes = boxes
    const elapsed = performance.now() - started
    this.stats.measures++
    this.stats.lastMs = elapsed
    if (elapsed > this.stats.maxMs) this.stats.maxMs = elapsed
    this.stats.totalMs += elapsed
    return boxes
  }
  dispose(): void {
    this.disposed = true
    this.observer.disconnect()
    const view = this.root.ownerDocument.defaultView
    if (this.rafId !== undefined) {
      view?.cancelAnimationFrame?.(this.rafId)
      this.rafId = undefined
    }
    clearTimeout(this.timer); this.timer = undefined
    view?.removeEventListener('resize', this.onResize)
    this.elements.length = 0; this.softFlags.length = 0; this.visCache.clear(); this.boxes = null
  }
}
