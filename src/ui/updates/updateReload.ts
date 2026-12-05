const SHOW_UPDATES = 'mira.update.showUpdates'

export function reloadForUpdate(reload: () => void): void {
  try { sessionStorage.setItem(SHOW_UPDATES, '1') } catch { /* Reload even without storage. */ }
  reload()
}

export function consumeUpdateReload(): boolean {
  try {
    const requested = sessionStorage.getItem(SHOW_UPDATES) === '1'
    sessionStorage.removeItem(SHOW_UPDATES)
    return requested
  } catch { return false }
}

export function openUpdatesWhenReady(shell: { transitioning: boolean; showUpdates(): void }): void {
  if (shell.transitioning) requestAnimationFrame(() => openUpdatesWhenReady(shell))
  else shell.showUpdates()
}
