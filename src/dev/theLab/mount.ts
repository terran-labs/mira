import { disposeLabFrame } from './lifetime'
import { forgeRoute } from './forgeRoute'
import { copyLabVisitSwitches } from './visitURL'

declare const __MIRA_COMMIT__: string

interface LabCallbacks {
  onClose(): void
  onPlaytest(url: URL): void
  onReady?(): void
  onAudioActive?(active: boolean): void
  entryURL?: URL
  signal?: AbortSignal
}

/** Workbench controls edit the registry and renderer uniforms in their own document.
 * Removing that document also releases specimen modules, workers and GPU contexts. */
export function openCreationLab(root: HTMLElement, callbacks: LabCallbacks): () => Promise<void> | undefined {
  const frame = document.createElement('iframe')
  frame.title = 'The Forge'
  frame.style.cssText = 'display:block;width:100%;height:100%;border:0;background:#faf3df'
  const entry = callbacks.entryURL ?? new URL(location.href)
  const url = copyLabVisitSwitches(entry, new URL('/lab.html', entry))
  for (const [key, value] of forgeRoute(entry.searchParams)) url.searchParams.set(key, value)
  if (!import.meta.env.DEV) {
    const version = url.searchParams.get('v')
    url.pathname = (version ? '/v/' + version : '') + '/assets/creation-' + __MIRA_COMMIT__ + '/lab.html'
  }
  url.searchParams.set('portal', '1')
  frame.src = url.href
  let disposed = false
  let pending: Promise<void> | undefined
  const dispose = () => {
    if (disposed) return pending
    disposed = true
    callbacks.onAudioActive?.(false)
    window.removeEventListener('message', receive)
    callbacks.signal?.removeEventListener('abort', dispose)
    pending = disposeLabFrame(frame)
    return pending
  }
  function receive(event: MessageEvent) {
    if (event.source !== frame.contentWindow || event.origin !== location.origin) return
    if (event.data?.type === 'mira-lab-ready') callbacks.onReady?.()
    if (event.data?.type === 'mira-lab-audio') callbacks.onAudioActive?.(Boolean(event.data.active))
    if (event.data?.type === 'mira-lab-close') {
      const release = dispose()
      if (release) void release.then(callbacks.onClose)
      else callbacks.onClose()
    } else if (event.data?.type === 'mira-lab-playtest' && typeof event.data.href === 'string') {
      let play: URL
      try { play = new URL(event.data.href) } catch { return }
      if (play.origin !== location.origin || play.pathname !== '/') return
      play.searchParams.delete('forge')
      const release = dispose()
      if (release) void release.then(() => callbacks.onPlaytest(play))
      else callbacks.onPlaytest(play)
    }
  }
  if (!callbacks.signal?.aborted) {
    window.addEventListener('message', receive)
    callbacks.signal?.addEventListener('abort', dispose, { once: true })
    root.append(frame)
  }
  return dispose
}
