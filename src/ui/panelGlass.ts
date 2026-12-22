const CLIP_EVENTS = ['scroll', 'input', 'toggle', 'transitionend', 'animationend'] as const

/** A transparent sticky search-result title must still cover the rows scrolling under it. */
export function clipSearchResults(rail: HTMLElement, signal: AbortSignal) {
  if (signal.aborted) return
  let frame = 0
  const lastCut = new WeakMap<HTMLElement, number>()
  const cutEls: HTMLElement[] = []
  const cutVals: number[] = []
  const apply = () => {
    frame = 0
    if (!rail.classList.contains('is-searching')) return
    let count = 0
    const cards = rail.querySelectorAll<HTMLElement>('.wi-card.is-open:not([hidden])')
    for (let i = 0; i < cards.length; i++) {
      const card = cards[i]
      const head = card.querySelector<HTMLElement>(':scope > .wi-head')
      if (!head) continue
      const edge = head.getBoundingClientRect().bottom
      const contents = card.querySelectorAll<HTMLElement>(':scope > .wi-body, :scope > .wi-foot')
      for (let j = 0; j < contents.length; j++) {
        const content = contents[j]
        const raw = edge - content.getBoundingClientRect().top
        cutEls[count] = content
        cutVals[count] = raw > 0 ? raw : 0
        count++
      }
    }
    for (let i = 0; i < count; i++) {
      const content = cutEls[i], cut = cutVals[i]
      if (lastCut.get(content) !== cut) {
        lastCut.set(content, cut)
        content.style.setProperty('--glass-title-overlap', cut + 'px')
      }
      cutEls[i] = null as unknown as HTMLElement
    }
  }
  const refresh = () => {
    if (frame || !rail.classList.contains('is-searching')) return
    frame = requestAnimationFrame(apply)
  }
  for (let i = 0; i < CLIP_EVENTS.length; i++)
    rail.addEventListener(CLIP_EVENTS[i], refresh, { capture: true, passive: true, signal })
  window.addEventListener('resize', refresh, { passive: true, signal })
  signal.addEventListener('abort', () => cancelAnimationFrame(frame), { once: true })
}
