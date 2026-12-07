/** Stop input, animation and workers immediately. Keep the document attached until
 * its renderer has deleted its GPU resources and released its context. */
export function labLifetime(): AbortSignal {
  const lifetime = new AbortController()
  const pending: Promise<void>[] = []
  const collect = (task: Promise<void>) => pending.push(task)
  const release = (event: Event) => {
    lifetime.abort(collect)
    const request = event as CustomEvent<Promise<void>[]>
    request.detail?.push(...pending)
    if (pending.length) void Promise.allSettled(pending).then(detach)
    else detach()
  }
  const detach = () => document.removeEventListener('mira-lab-dispose', release)
  document.addEventListener('mira-lab-dispose', release)
  window.addEventListener('pagehide', event => {
    if (!event.persisted) release(event)
  }, { signal: lifetime.signal })
  return lifetime.signal
}

export function waitForLabRelease(signal: AbortSignal, task: Promise<void> | undefined) {
  if (task && typeof signal.reason === 'function') signal.reason(task)
}

export function disposeLabDocument(doc: Document | null): Promise<void> | undefined {
  const pending: Promise<void>[] = []
  doc?.dispatchEvent(new CustomEvent('mira-lab-dispose', { detail: pending }))
  if (!pending.length) return
  // A driver that never answers a device request must not trap the player in the Lab.
  return new Promise(resolve => {
    const deadline = setTimeout(resolve, 3000)
    void Promise.allSettled(pending).then(() => { clearTimeout(deadline); resolve() })
  })
}

export function disposeLabFrame(frame: HTMLIFrameElement): Promise<void> | undefined {
  const pending = disposeLabDocument(frame.contentDocument)
  if (pending) return pending.then(() => frame.remove())
  frame.remove()
}
