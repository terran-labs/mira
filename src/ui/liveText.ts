/**
 * Text that changes every frame (a speedometer, a debug readout), written without restyling the
 * page. Assigning textContent replaces the element's text node, and Chrome treats that insertion
 * as a reason to re-check every :has() rule up the tree; the shell has rules anchored on html and
 * body, so one write restyled the whole page (about 10 ms a frame on a Galaxy Fold). Changing the
 * data of one kept text node is not an insertion, and an unchanged value is not written at all.
 */
export function setLiveText(element: HTMLElement, value: string): void {
  const node = element.firstChild
  if (node && node === element.lastChild && node.nodeType === Node.TEXT_NODE) {
    const text = node as Text
    if (text.data !== value) text.data = value
    return
  }
  if (element.textContent !== value) element.textContent = value
}
