import './scroll-boundary-fade.css'

const horizontal = '.update-table'
const vertical = '.wi-body, .wi-sheet, .chat-log, .chat-pane-voice, .lobby-sheet-body, .about-updates, .lobby-panels > section, .in-play-about, .performance-body, .report-body, [data-card-scroll]'
const targets = `${horizontal}, ${vertical}`
const ruleScrollers = '.wi-body, .chat-log, .chat-pane-voice, .wi-cards, .report-body, [data-scroll-header-body]'
const edgeEpsilon = 0.5 // scroll offsets can be fractional while scroll extents are rounded

export const SCROLL_RULE_EDGE_PX = 0.5
export const SCROLL_RULE_RAMP_PX = 16

/** Opacity (0..1) of a fixed panel header's scroll-revealed hairline for a given vertical scroll offset. */
export function scrollHeaderRuleOpacity(scrollOffsetPx: number): number {
  if (!Number.isFinite(scrollOffsetPx) || scrollOffsetPx <= SCROLL_RULE_EDGE_PX) return 0
  return Math.min(1, scrollOffsetPx / SCROLL_RULE_RAMP_PX)
}

function isRuleScroller(element: Element): boolean {
  return element.matches(ruleScrollers) || !!element.previousElementSibling?.matches('[data-scroll-header-rule]')
}

function resolveGenericScroller(header: HTMLElement): HTMLElement | null {
  const parent = header.parentElement
  const explicit = parent?.querySelector<HTMLElement>(':scope > [data-scroll-header-body]')
  if (explicit) return explicit
  return header.nextElementSibling instanceof HTMLElement ? header.nextElementSibling : null
}

function stickyOverlap(header: HTMLElement, content: HTMLElement): number {
  if (getComputedStyle(header).position !== 'sticky') return 0
  return Math.max(0, header.getBoundingClientRect().bottom - content.getBoundingClientRect().top)
}

function isHiddenInBody(element: HTMLElement, body: HTMLElement): boolean {
  for (let cur: HTMLElement | null = element; cur && cur !== body; cur = cur.parentElement) {
    if (cur.hidden || cur.hasAttribute('hidden')) return true
  }
  return false
}

function headerRuleOffset(header: HTMLElement): number {
  if (header.matches('.wi-head') && !header.closest('.lobby-settings')) {
    const card = header.parentElement
    if (!card?.classList.contains('is-open')) return 0
    const body = card.querySelector<HTMLElement>(':scope > .wi-body')
    if (!body || body.hidden || body.hasAttribute('hidden')) return 0
    let direct = body.scrollTop
    for (const scroller of body.querySelectorAll<HTMLElement>('.chat-log, .chat-pane-voice, [data-scroll-header-body]')) {
      if (!isHiddenInBody(scroller, body)) direct = Math.max(direct, scroller.scrollTop)
    }
    if (direct >= SCROLL_RULE_RAMP_PX) return direct
    return Math.max(direct, stickyOverlap(header, body))
  }
  if (header.matches('.lobby-settings-head')) {
    return header.parentElement?.querySelector<HTMLElement>(':scope > .wi-cards')?.scrollTop ?? 0
  }
  if (header.matches('.report-sheet > header')) {
    return header.parentElement?.querySelector<HTMLElement>(':scope > .report-body')?.scrollTop ?? 0
  }
  const scroller = resolveGenericScroller(header)
  if (!scroller) return 0
  if (scroller.scrollTop >= SCROLL_RULE_RAMP_PX) return scroller.scrollTop
  return Math.max(scroller.scrollTop, stickyOverlap(header, scroller))
}

function headersForScroller(scroller: HTMLElement, into: Set<HTMLElement>): void {
  const parent = scroller.parentElement
  if (scroller.matches('.wi-body')) {
    const head = parent?.querySelector<HTMLElement>(':scope > .wi-head')
    if (head && !head.closest('.lobby-settings')) into.add(head)
  }
  if (scroller.matches('.chat-log, .chat-pane-voice, [data-scroll-header-body]')) {
    const head = scroller.closest('.wi-card')?.querySelector<HTMLElement>(':scope > .wi-head')
    if (head && !head.closest('.lobby-settings')) into.add(head)
  }
  if (scroller.matches('.wi-cards')) {
    if (parent?.classList.contains('lobby-settings')) {
      const head = parent.querySelector<HTMLElement>(':scope > .lobby-settings-head')
      if (head) into.add(head)
    } else {
      for (const card of scroller.querySelectorAll<HTMLElement>(':scope > .wi-card.is-open')) {
        const head = card.querySelector<HTMLElement>(':scope > .wi-head')
        if (head) into.add(head)
      }
    }
  }
  if (scroller.matches('.report-body')) {
    const head = parent?.querySelector<HTMLElement>(':scope > header')
    if (head) into.add(head)
  }
  const prev = scroller.previousElementSibling
  if (prev instanceof HTMLElement && prev.matches('[data-scroll-header-rule]')) into.add(prev)
  if (scroller.matches('[data-scroll-header-body]') && parent) {
    for (const head of parent.querySelectorAll<HTMLElement>(':scope > [data-scroll-header-rule]')) into.add(head)
  }
}

function formatRuleOpacity(opacity: number): string {
  if (opacity <= 0) return ''
  if (opacity >= 1) return '1'
  return opacity.toFixed(3)
}

function boundaryMask(element: HTMLElement): string | null {
  const x = element.matches(horizontal)
  const viewport = x ? element.clientWidth : element.clientHeight
  const range = (x ? element.scrollWidth : element.scrollHeight) - viewport
  if (viewport === 0 || range <= edgeEpsilon) return null

  const style = getComputedStyle(element)
  const overflow = x ? style.overflowX : style.overflowY
  if (overflow !== 'auto' && overflow !== 'scroll') return null
  const rtl = x && style.direction === 'rtl'
  const offset = x ? element.scrollLeft : element.scrollTop
  const before = rtl ? range + offset : offset
  const after = range - before
  const startCap = parseFloat(style.getPropertyValue('--scroll-fade-start')) || 28
  const endCap = parseFloat(style.getPropertyValue('--scroll-fade-end')) || 28
  const start = before > edgeEpsilon ? Math.min(startCap, viewport, before) : 0
  const end = after > edgeEpsilon ? Math.min(endCap, viewport, after) : 0
  if (start === 0 && end === 0) return null

  // Offset the fade to the scrollport and retain opaque strips over borders and native gutters.
  const origin = x ? element.clientLeft : element.clientTop
  const far = origin + viewport
  const direction = x ? 'right' : 'bottom'
  const crossDirection = x ? 'bottom' : 'right'
  const crossStart = x ? element.clientTop : element.clientLeft
  const crossEnd = crossStart + (x ? element.clientHeight : element.clientWidth)
  const shared = [
    `linear-gradient(to ${direction}, #000 ${origin}px, ${start ? 'transparent' : '#000'} ${origin}px, #000 ${origin + start}px, #000 ${far - end}px, ${end ? 'transparent' : '#000'} ${far}px, #000 ${far}px)`,
  ]
  const crossSize = x ? element.offsetHeight : element.offsetWidth
  const gutter = crossStart > 0 || crossEnd < crossSize
    ? `linear-gradient(to ${crossDirection}, #000 ${crossStart}px, transparent ${crossStart}px ${crossEnd}px, #000 ${crossEnd}px)`
    : 'none'
  // Very short scrollports can have overlapping fades. Intersect the two ramps in that case.
  const ink = start + end <= viewport ? shared : [
    `linear-gradient(to ${direction}, #000 ${origin}px, transparent ${origin}px, #000 ${origin + start}px)`,
    `linear-gradient(to ${direction}, #000 ${far - end}px, transparent ${far}px, #000 ${far}px)`,
  ]
  return [gutter, ...ink].join(', ')
}

function hasElementNode(nodes: NodeList): boolean {
  for (let i = 0; i < nodes.length; i++) if (nodes[i] instanceof Element) return true
  return false
}

export function mountScrollBoundaryFades(root: HTMLElement, signal: AbortSignal): void {
  const masks = new Map<HTMLElement, string | null>()
  const ruleValues = new Map<HTMLElement, string>()
  const dirtyMasks = new Set<HTMLElement>()
  const dirtyHeaders = new Set<HTMLElement>()
  let frame = 0

  const refresh = () => {
    frame = 0
    // Read every dirty scrollport and header before setting any inline styles.
    let maskUpdates: { element: HTMLElement; mask: string | null }[] | null = null
    if (dirtyMasks.size > 0) {
      maskUpdates = []
      for (const element of dirtyMasks) {
        maskUpdates.push({ element, mask: root.contains(element) ? boundaryMask(element) : null })
      }
      dirtyMasks.clear()
    }
    let ruleUpdates: { header: HTMLElement; value: string }[] | null = null
    if (dirtyHeaders.size > 0) {
      ruleUpdates = []
      for (const header of dirtyHeaders) {
        ruleUpdates.push({ header, value: root.contains(header) ? formatRuleOpacity(scrollHeaderRuleOpacity(headerRuleOffset(header))) : '' })
      }
      dirtyHeaders.clear()
    }
    if (maskUpdates) {
      for (let i = 0; i < maskUpdates.length; i++) {
        const { element, mask } = maskUpdates[i]
        const prev = masks.get(element) ?? null
        if (prev !== mask) {
          if (mask) {
            element.style.setProperty('--scroll-boundary-mask', mask)
            masks.set(element, mask)
          } else {
            element.style.removeProperty('--scroll-boundary-mask')
            masks.delete(element)
          }
        }
      }
    }
    if (ruleUpdates) {
      for (let i = 0; i < ruleUpdates.length; i++) {
        const { header, value } = ruleUpdates[i]
        if ((ruleValues.get(header) ?? '') !== value) {
          if (value) {
            header.style.setProperty('--scroll-rule-opacity', value)
            ruleValues.set(header, value)
          } else {
            header.style.removeProperty('--scroll-rule-opacity')
            ruleValues.delete(header)
          }
        }
      }
    }
  }

  const queueFrame = () => {
    if ((dirtyMasks.size || dirtyHeaders.size) && !frame) frame = requestAnimationFrame(refresh)
  }

  const markHeaderForCardOrNode = (element: Element) => {
    if (element.matches('.wi-head') && element instanceof HTMLElement) dirtyHeaders.add(element)
    else if (element.matches('.wi-card')) {
      const head = element.querySelector<HTMLElement>(':scope > .wi-head')
      if (head) dirtyHeaders.add(head)
    } else if (element.matches('.report-sheet')) {
      const head = element.querySelector<HTMLElement>(':scope > header')
      if (head) dirtyHeaders.add(head)
    } else if (element.matches('[data-scroll-header-rule]') && element instanceof HTMLElement) {
      dirtyHeaders.add(element)
    }
  }

  const schedule = (target: Element) => {
    markHeaderForCardOrNode(target)
    if (root.contains(target)) {
      let cur: Element | null = target
      while (cur) {
        if (cur instanceof HTMLElement) {
          if (cur.matches(targets)) dirtyMasks.add(cur)
          if (isRuleScroller(cur)) headersForScroller(cur, dirtyHeaders)
        }
        if (cur === root) break
        cur = cur.parentElement
      }
    }
    queueFrame()
  }

  const sizes = new ResizeObserver(entries => {
    for (const { target } of entries) schedule(target)
  })

  const observe = (element: Element) => {
    sizes.observe(element)
    for (const child of element.children) sizes.observe(child)
    schedule(element)
  }

  const unobserve = (element: HTMLElement) => {
    sizes.unobserve(element)
    for (const child of element.children) sizes.unobserve(child)
    dirtyMasks.delete(element)
    masks.delete(element)
    element.style.removeProperty('--scroll-boundary-mask')
    const related = new Set<HTMLElement>()
    headersForScroller(element, related)
    if (element.matches('.wi-head, .lobby-settings-head, .report-sheet > header, [data-scroll-header-rule]')) related.add(element)
    for (const head of related) {
      dirtyHeaders.delete(head)
      ruleValues.delete(head)
      head.style.removeProperty('--scroll-rule-opacity')
    }
  }

  const visit = (node: Node, callback: (element: HTMLElement) => void, removing = false) => {
    if (!(node instanceof HTMLElement)) return
    const visited = new Set<HTMLElement>()
    const add = (el: HTMLElement) => {
      if (visited.has(el)) return
      visited.add(el)
      callback(el)
    }
    if (node.matches(targets) || isRuleScroller(node)) add(node)
    for (const el of node.querySelectorAll<HTMLElement>(`${targets}, ${ruleScrollers}`)) add(el)
    const inspectRuleHeader = (head: HTMLElement) => {
      if (head.nextElementSibling instanceof HTMLElement) add(head.nextElementSibling)
      if (removing) add(head)
      else dirtyHeaders.add(head)
    }
    if (node.matches('[data-scroll-header-rule]')) inspectRuleHeader(node)
    for (const head of node.querySelectorAll<HTMLElement>('[data-scroll-header-rule]')) inspectRuleHeader(head)
  }

  const contents = new MutationObserver(records => {
    for (const record of records) {
      const { target, addedNodes, removedNodes } = record
      if (!(target instanceof Element)) continue
      if (record.type === 'attributes') {
        if (target.matches('.wi-card, .wi-body, .chat-pane, .report-sheet, [data-scroll-header-rule], [data-scroll-header-body]')) schedule(target)
        continue
      }
      const direct = target.matches(targets) || isRuleScroller(target)
      // Changes to text inside a child are covered by its size observer. Ignore ordinary
      // HUD text replacements here, since they can happen on each rendered frame.
      if (!direct && !hasElementNode(addedNodes) && !hasElementNode(removedNodes)) continue
      for (const node of removedNodes) {
        if (!(node instanceof Element)) continue
        if (!root.contains(node)) visit(node, unobserve, true)
        if (direct && (!root.contains(node) || (!node.matches(targets) && !node.parentElement?.matches(targets)))) sizes.unobserve(node)
      }
      for (const node of addedNodes) {
        if (!root.contains(node)) continue
        if (direct && node instanceof Element) sizes.observe(node)
        visit(node, observe)
      }
      schedule(target)
    }
  })
  contents.observe(root, { childList: true, subtree: true, attributes: true, attributeFilter: ['class', 'hidden', 'open'] })
  visit(root, observe)
  root.addEventListener('scroll', event => {
    if (!(event.target instanceof HTMLElement)) return
    let changed = false
    if (event.target.matches(targets)) { dirtyMasks.add(event.target); changed = true }
    if (isRuleScroller(event.target)) { headersForScroller(event.target, dirtyHeaders); changed = true }
    if (changed) queueFrame()
  }, { capture: true, passive: true, signal })
  root.addEventListener('toggle', event => {
    if (event.target instanceof Element) schedule(event.target)
  }, { capture: true, signal })
  window.addEventListener('resize', () => {
    for (const head of root.querySelectorAll<HTMLElement>('.wi-card.is-open > .wi-head, .lobby-settings-head, .report-sheet > header, [data-scroll-header-rule]')) {
      dirtyHeaders.add(head)
    }
    queueFrame()
  }, { passive: true, signal })
  signal.addEventListener('abort', () => {
    cancelAnimationFrame(frame)
    contents.disconnect()
    sizes.disconnect()
    for (const element of masks.keys()) element.style.removeProperty('--scroll-boundary-mask')
    for (const header of ruleValues.keys()) header.style.removeProperty('--scroll-rule-opacity')
  }, { once: true })
}
