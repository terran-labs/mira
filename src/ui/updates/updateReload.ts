import type { OverviewPose } from '../galaxy/Galaxy'

const SHOW_UPDATES = 'mira.update.showUpdates'
const LOBBY_PANELS = ['settings', 'explore', 'worlds', 'advanced', 'welcome', 'keep'] as const

export interface LocalReloadView {
  pose?: OverviewPose
  destination?: string
  panel?: typeof LOBBY_PANELS[number]
}

export function reloadForUpdate(reload: () => void): void {
  try { sessionStorage.setItem(SHOW_UPDATES, '1') } catch { /* Reload even without storage. */ }
  reload()
}

export function hasPendingUpdateReload(): boolean {
  try { return sessionStorage.getItem(SHOW_UPDATES) === '1' } catch { return false }
}

export function consumeUpdateReload(): boolean {
  try {
    if (sessionStorage.getItem(SHOW_UPDATES) !== '1') return false
    sessionStorage.removeItem(SHOW_UPDATES)
    return true
  } catch { return false }
}

function takeReloadRequest(): string | null {
  try {
    const requested = sessionStorage.getItem(SHOW_UPDATES)
    sessionStorage.removeItem(SHOW_UPDATES)
    return requested
  } catch { return null }
}

/** The existing tab-local reload request also carries the lobby view on a development reload. */
export function rememberLocalReloadView(href: string, view: LocalReloadView | undefined): void {
  try {
    if (view) sessionStorage.setItem(SHOW_UPDATES, JSON.stringify({ href, view }))
    else sessionStorage.removeItem(SHOW_UPDATES)
  } catch { /* Storage is optional. */ }
}

export function consumeLocalReloadView(href: string, reloaded: boolean): LocalReloadView | undefined {
  const request = takeReloadRequest()
  if (!reloaded || !request) return
  try {
    const saved = JSON.parse(request) as { href?: string; view?: LocalReloadView } | null
    const view = saved?.view
    if (saved?.href !== href || !view || typeof view !== 'object' || Array.isArray(view)) return
    const { pose, panel, destination } = view
    return {
      pose: pose && [pose.yaw, pose.pitch, pose.distance].every(Number.isFinite) && pose.distance > 0 ? pose : undefined,
      panel: panel && LOBBY_PANELS.includes(panel) ? panel : undefined,
      destination: typeof destination === 'string' ? destination : undefined,
    }
  } catch { /* A stale release marker or malformed snapshot never opens Updates here. */ }
}

export function openUpdatesWhenReady(shell: { transitioning: boolean; showUpdates(): void }): void {
  if (shell.transitioning) requestAnimationFrame(() => openUpdatesWhenReady(shell))
  else shell.showUpdates()
}
