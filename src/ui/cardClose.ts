/**
 * Every card's close control: a bare, drawn X, no word and no pill (the owner, 22 November 2026:
 * "the close button should also just be a larger X"). One vector path, the same in the lobby's
 * Settings card, Welcome and Updates, the in-play guide and an open panel on a phone. Styled by
 * .card-close (card-chrome.css), at the same size for every input.
 */
export const CARD_CLOSE = '<svg viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M5 5L19 19M19 5L5 19"/></svg>'

/**
 * Which input moved focus last: `data-focus-by="pointer"` or `"keyboard"` on <html>.
 *
 * Driving and shortcut keys (WASD, V, Escape, arrows on the canvas) are gameplay input, not UI
 * focus navigation, so they do not flip modality to `"keyboard"` and trigger focus rings on
 * opening modals (#803). Only Tab, or navigation/activation keys on an already-focused interactive
 * UI control, mark keyboard focus modality.
 */
const NAV_KEYS = new Set(['ArrowUp', 'ArrowDown', 'ArrowLeft', 'ArrowRight', 'Home', 'End', 'PageUp', 'PageDown', 'Enter', ' '])
const INTERACTIVE_UI = 'a[href], button:not(.pause-veil), input, select, textarea, summary, [role="button"], [role="tab"], [role="switch"], [role="slider"], [role="option"], [tabindex]:not([tabindex="-1"])'

export function trackFocusModality(signal: AbortSignal): void {
  const root = document.documentElement
  const set = (by: 'pointer' | 'keyboard') => { if (root.dataset.focusBy !== by) root.dataset.focusBy = by }
  addEventListener('pointerdown', () => set('pointer'), { capture: true, passive: true, signal })
  addEventListener('keydown', event => {
    if (event.key === 'Shift' || event.key === 'Control' || event.key === 'Alt' || event.key === 'Meta') return
    if (event.key === 'Tab') { set('keyboard'); return }
    if (!NAV_KEYS.has(event.key)) return
    const target = typeof Element !== 'undefined' && event.target instanceof Element ? event.target : null
    if (target?.closest(INTERACTIVE_UI)) set('keyboard')
  }, { capture: true, signal })
}
