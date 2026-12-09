import type { Exclusion } from './layout'

// The gear selector's own box reserves room for its detail pane even when that pane is empty,
// and on a phone that box spans the screen's middle. Avoid only what is drawn: the drum and
// each detail line while it is showing (empty lines carry [hidden] and are skipped below).
// The world inspector is the same: its box is the whole right-hand column, top to bottom, while
// only its command bar, its cards and its foot are drawn. Avoiding the column hid every label on
// the right of a desktop screen, which looked like your own wings hiding them in flight.
const SELECTORS = '.world-inspector .rail-command,.world-inspector .wi-cards > *,.world-inspector .rail-foot,.shell-minimap,.gear-selector .gs-drum,.gear-selector .gs-detail > *,.gear-selector .gs-meter > *,.gear-actions,.hud-accessories .acc-row,.hud-chat .acc-row,.touch-actions,.touch-stick,.match-hud,.match-announcement,.race-hud,.performance-recommendation,.inspector-toggle,.spawn-help,.focus-hud .fh-read'
/** Passive text (speed, height): a label may cover these when a step up does not clear them.
 *  Everything else is hard, including the gear drum, the gear's explanation and its key lines
 *  (a label over them made them unreadable: the owner, 18 November 2026), the left column's
 *  rows and the world name and heading line (.fh-top), a title. */
const SOFT = '.focus-hud .fh-read:not(.fh-top)'
/** How often the HUD is re-measured even when nothing announced a change (style-only edits). */
const BACKSTOP_MS = 250

/**
 * HUD rectangles for labels to avoid, cached. Measuring forces style and layout, which costs
 * milliseconds when done mid-frame after the HUD and the plates have written styles. So the
 * draw call only reads the cache, and re-measuring runs in a task after the frame, when style
 * is clean: on HUD class, hidden or child changes, on resize, and every BACKSTOP_MS.
 */
export class HudExclusions {
  private elements: Element[] = []
  private softFlags: boolean[] = []
  private readonly visCache = new Map<Element, boolean>()
  private boxes: Exclusion[] | null = null
  private listDirty = true
  private stale = false
  private measuredAt = 0
  private timer: ReturnType<typeof setTimeout> | undefined
  private pendingWidth = 0
  private pendingHeight = 0
  private readonly observer: MutationObserver
  private readonly onResize = () => { this.stale = true }
  private readonly onMeasureTimer = () => {
    this.timer = undefined
    const view = this.root.ownerDocument.defaultView
    this.measure(view?.innerWidth ?? this.pendingWidth, view?.innerHeight ?? this.pendingHeight)
  }
  constructor(private readonly root: HTMLElement) {
    const outside = (r: MutationRecord) => !(r.target instanceof Element ? r.target : r.target.parentElement)?.closest('.vehicle-nameplates')
    // Only an element that is, or holds, one of SELECTORS arriving or leaving changes the list.
    // Text written into the HUD every frame (speed, height, heading) is a childList change of text
    // nodes, and the scoreboard swaps its own lines; either may move a box, so they mark the
    // rectangles stale, but they never re-query the list.
    const hasElement = (nodes: NodeList) => {
      for (let i = 0; i < nodes.length; i++) {
        const node = nodes[i]
        if (node instanceof Element && (node.matches(SELECTORS) || node.querySelector(SELECTORS))) return true
      }
      return false
    }
    this.observer = new MutationObserver(records => {
      if (this.stale && this.listDirty) return
      for (let i = 0; i < records.length; i++) {
        const r = records[i]
        if (!outside(r)) continue
        this.stale = true
        if (!this.listDirty && r.type === 'childList' && (hasElement(r.addedNodes) || hasElement(r.removedNodes))) {
          this.listDirty = true
          break
        }
      }
    })
    this.observer.observe(root.ownerDocument.body, { subtree: true, childList: true, attributes: true, attributeFilter: ['class', 'hidden'] })
    root.ownerDocument.defaultView?.addEventListener('resize', this.onResize)
  }
  /** The cached rectangles. Only the first call measures synchronously. */
  read(width: number, height: number): Exclusion[] {
    if (!this.boxes) return this.measure(width, height)
    if (!this.timer && (this.stale || performance.now() - this.measuredAt > BACKSTOP_MS)) {
      this.pendingWidth = width
      this.pendingHeight = height
      this.timer = setTimeout(this.onMeasureTimer, 0)
    }
    return this.boxes
  }
  private isVisible(el: Element): boolean {
    const cached = this.visCache.get(el)
    if (cached !== undefined) return cached
    let ok = !el.hasAttribute('hidden')
    if (ok) {
      const s = getComputedStyle(el)
      if (s.display === 'none' || s.visibility === 'hidden' || Number(s.opacity) < .02) ok = false
      else if (el !== this.root.ownerDocument.body && el.parentElement) ok = this.isVisible(el.parentElement)
    }
    this.visCache.set(el, ok)
    return ok
  }
  /** Measure now. Forces style and layout; call it outside the frame's write phase. */
  measure(width: number, height: number): Exclusion[] {
    this.stale = false; this.measuredAt = performance.now()
    if (this.listDirty) {
      this.elements = [...new Set([...this.root.querySelectorAll(SELECTORS), ...this.root.ownerDocument.querySelectorAll('.touch-actions,.touch-stick,.daydream-pill')])]
      this.softFlags.length = this.elements.length
      for (let i = 0; i < this.elements.length; i++) this.softFlags[i] = this.elements[i].matches(SOFT)
      this.listDirty = false
    }
    const boxes: Exclusion[] = []
    this.visCache.clear()
    for (let i = 0; i < this.elements.length; i++) {
      const element = this.elements[i]
      if (!this.isVisible(element)) continue
      const b = element.getBoundingClientRect()
      const left = Math.max(0, b.left - 6), top = Math.max(0, b.top - 6)
      const right = Math.min(width, b.right + 6), bottom = Math.min(height, b.bottom + 6)
      if (right > left && bottom > top) {
        const box: Exclusion = { left, top, right, bottom }
        if (this.softFlags[i]) box.soft = true
        boxes.push(box)
      }
    }
    this.visCache.clear()
    this.boxes = boxes
    return boxes
  }
  dispose(): void {
    this.observer.disconnect(); clearTimeout(this.timer)
    this.root.ownerDocument.defaultView?.removeEventListener('resize', this.onResize)
    this.elements.length = 0; this.softFlags.length = 0; this.visCache.clear(); this.boxes = null
  }
}
