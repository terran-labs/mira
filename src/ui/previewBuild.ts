/** Only the managed preview and local checkouts can have a preview manifest. */
export function previewEnabled(host: string, filming: boolean): boolean {
  return !filming && (host === 'localhost' || host === '127.0.0.1' || host === '[::1]' || host.endsWith('.ts.net'))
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
    // Optional on local servers. Missing or malformed metadata must never interrupt the lobby.
  }
}
