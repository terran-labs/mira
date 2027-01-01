/**
 * Only the managed preview, on its Tailscale address, has a preview manifest. A build served on
 * localhost has none, and asking there logs a 404 on every page, which fails the two player smoke.
 */
export function previewEnabled(host: string, filming: boolean): boolean {
  return !filming && host.endsWith('.ts.net')
}

export async function loadPreviewBuild(lobby: HTMLElement, signal: AbortSignal): Promise<void> {
  try {
    const response = await fetch('/preview-manifest.json', { cache: 'no-store', signal })
    if (!response.ok || response.headers.get('content-type')?.includes('text/html')) return
    const data: unknown = await response.json()
    if (signal.aborted) return
    const { mountPreviewBuild } = await import('./previewPopover')
    if (!signal.aborted) mountPreviewBuild(lobby, data)
  } catch {
    // Optional on the preview too. Missing or malformed metadata must never interrupt the lobby.
  }
}
