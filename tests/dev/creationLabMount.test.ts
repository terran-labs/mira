import { afterEach, expect, it, vi } from 'vitest'
import { openCreationLab } from '../../src/dev/theLab/mount'

afterEach(() => vi.unstubAllGlobals())

function open() {
  const window = new EventTarget()
  const origin = 'https://beta.mira.cc'
  vi.stubGlobal('window', window)
  vi.stubGlobal('location', new URL(origin))
  const frame = { contentWindow: {}, contentDocument: new EventTarget(), style: {}, src: '', remove: vi.fn() }
  vi.stubGlobal('document', { createElement: () => frame })
  const signal = new AbortController()
  const callbacks = { onClose: vi.fn(), onPlaytest: vi.fn(), onReady: vi.fn(), signal: signal.signal,
    entryURL: new URL(origin + '/?webgl=1&room=private-room&creator=secret') }
  const root = { append: vi.fn() }
  const dispose = openCreationLab(root as unknown as HTMLElement, callbacks)
  const message = (data: object, dataOrigin = origin, source = frame.contentWindow) => {
    const event = Object.assign(new Event('message'), { data, origin: dataOrigin, source })
    window.dispatchEvent(event)
  }
  return { signal, callbacks, frame, dispose, message, root, origin }
}

it('removes the isolated document and detaches its messages when the portal closes', () => {
  const { frame, callbacks, root, message, signal } = open()
  expect(root.append).toHaveBeenCalledWith(frame)
  expect(new URL(frame.src).searchParams.get('webgl')).toBe('1')
  expect(frame.src).not.toMatch(/secret|private-room/)
  message({ type: 'mira-lab-close' }, 'https://example.org')
  message({ type: 'mira-lab-close' }, undefined, {})
  expect(frame.remove).not.toHaveBeenCalled()
  message({ type: 'mira-lab-ready' })
  expect(callbacks.onReady).toHaveBeenCalledOnce()
  const release = vi.fn(() => expect.soft(frame.remove).not.toHaveBeenCalled())
  frame.contentDocument.addEventListener('mira-lab-dispose', release)
  signal.abort()
  expect(release).toHaveBeenCalledOnce()
  expect(frame.remove).toHaveBeenCalledOnce()
  message({ type: 'mira-lab-close' })
  expect(callbacks.onClose).not.toHaveBeenCalled()
})

it('keeps the document attached until asynchronous GPU disposal completes', async () => {
  const { callbacks, frame, message, dispose, origin } = open()
  let finish!: () => void
  const cleanup = new Promise<void>(resolve => { finish = resolve })
  frame.contentDocument.addEventListener('mira-lab-dispose', (event) => {
    ;(event as CustomEvent<Promise<void>[]>).detail.push(cleanup)
  })
  message({ type: 'mira-lab-playtest', href: origin + '/?planet=swamp' })
  const done = dispose()
  expect(dispose()).toBe(done)
  expect(frame.remove).not.toHaveBeenCalled()
  expect(callbacks.onPlaytest).not.toHaveBeenCalled()
  finish()
  await done
  expect(frame.remove).toHaveBeenCalledOnce()
  expect(callbacks.onPlaytest).toHaveBeenCalledOnce()
})

it('tears down the workbench before the one allowed playtest navigation', () => {
  const { frame, callbacks, message, origin } = open()
  callbacks.onPlaytest.mockImplementation(() => expect.soft(frame.remove).toHaveBeenCalledOnce())
  for (const href of ['invalid', 'https://example.org/', origin + '/other']) {
    message({ type: 'mira-lab-playtest', href })
  }
  expect(callbacks.onPlaytest).not.toHaveBeenCalled()
  message({ type: 'mira-lab-playtest', href: origin + '/?planet=swamp' })
  message({ type: 'mira-lab-playtest', href: origin + '/' })
  expect(callbacks.onPlaytest).toHaveBeenCalledExactlyOnceWith(new URL(origin + '/?planet=swamp'))
})
