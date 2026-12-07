/** The portal can close while the browser is still initializing a device or a model.
 * Notify the inner document synchronously before removing it. Native pagehide also
 * handles normal navigation; a page held in the back/forward cache can resume. */
export function labLifetime(): AbortSignal {
  const lifetime = new AbortController()
  const { signal } = lifetime
  document.addEventListener('mira-lab-dispose', () => lifetime.abort(), { signal })
  window.addEventListener('pagehide', event => {
    if (!event.persisted) lifetime.abort()
  }, { signal })
  return signal
}

export function disposeLabFrame(frame: HTMLIFrameElement) {
  frame.contentDocument?.dispatchEvent(new Event('mira-lab-dispose'))
  frame.remove()
}
