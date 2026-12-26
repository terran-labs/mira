/** Keep trackpad pinch gestures in the panels from zooming the page. The game owns its canvas. */
export function preventPanelZoom(shell: HTMLElement, signal: AbortSignal): void {
  const prevent = (event: Event) => {
    if (event.type === 'wheel' && !(event as WheelEvent).ctrlKey) return
    const target = event.target as Element | null
    if (target?.closest('.world-inspector, .lobby-settings, .lobby-panels, .modal-card, .lobby-sheet, dialog, [role="dialog"]')) {
      event.preventDefault()
    }
  }
  for (const type of ['wheel', 'gesturestart', 'gesturechange']) {
    shell.addEventListener(type, prevent, { signal, capture: true, passive: false })
  }
}
