import { afterEach, expect, it, vi } from 'vitest'
import { mountFullscreen } from '../../src/ui/fullscreen'

afterEach(() => { vi.unstubAllGlobals() })

function setup({ enabled = true, missing = false, webkit = false, fullscreen = false, native = false } = {}) {
  const request = vi.fn<() => Promise<void> | void>()
  const root = missing ? {} : webkit ? { webkitRequestFullscreen: request } : { requestFullscreen: request }
  const mode = Object.assign(new EventTarget(), { matches: fullscreen })
  const button = Object.assign(new EventTarget(), { hidden: false, setAttribute: vi.fn() })
  const doc = Object.assign(new EventTarget(), {
    createElement: () => button,
    documentElement: root,
    fullscreenEnabled: enabled && !webkit,
    webkitFullscreenEnabled: enabled && webkit,
    fullscreenElement: null as object | null,
    webkitFullscreenElement: null as object | null,
  })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', {
    matchMedia: (query: string) => query === '(display-mode: fullscreen)' ? mode : undefined,
    Capacitor: { isNativePlatform: () => native },
  })
  const pause = { before: (el: unknown) => row.splice(row.indexOf(pause), 0, el) }
  const row: unknown[] = ['search', pause]
  const controller = new AbortController()
  mountFullscreen(pause as unknown as HTMLButtonElement, '', controller.signal)
  const click = () => button.dispatchEvent(new Event('click'))
  return { button, click, controller, doc, mode, pause, request, root, row }
}

it('offers fullscreen between Search and Pause and stays available after denial', async () => {
  const { button, click, pause, request, row } = setup()
  expect(row).toEqual(['search', button, pause])
  expect(button.hidden).toBe(false)
  expect(button.setAttribute).toHaveBeenCalledWith('aria-label', 'Enter fullscreen')
  expect(button).toHaveProperty('title', 'Fullscreen')
  request.mockRejectedValueOnce(new Error('Denied'))
  click()
  await Promise.resolve()
  expect(request).toHaveBeenCalledOnce()
  expect(button.hidden).toBe(false)
})

it.each([false, true])('tracks entry and exit with WebKit prefix = %s', webkit => {
  const { button, click, doc, request, root } = setup({ webkit })
  const field = webkit ? 'webkitFullscreenElement' : 'fullscreenElement'
  const event = webkit ? 'webkitfullscreenchange' : 'fullscreenchange'
  click()
  expect(request).toHaveBeenCalledOnce()
  doc[field] = root
  doc.dispatchEvent(new Event(event))
  expect(button.hidden).toBe(true)
  doc[field] = null
  doc.dispatchEvent(new Event(event))
  expect(button.hidden).toBe(false)
})

it.each([{ enabled: false }, { missing: true }, { native: true }])('hides unavailable entry %o', options => {
  const { button, click, request } = setup(options)
  expect(button.hidden).toBe(true)
  click()
  expect(request).not.toHaveBeenCalled()
})

it('tracks fullscreen display mode and stops listening when the HUD is disposed', () => {
  const { button, click, controller, doc, mode, request } = setup({ fullscreen: true })
  expect(button.hidden).toBe(true)
  mode.matches = false
  mode.dispatchEvent(new Event('change'))
  expect(button.hidden).toBe(false)
  controller.abort()
  mode.matches = true
  mode.dispatchEvent(new Event('change'))
  doc.dispatchEvent(new Event('fullscreenchange'))
  doc.dispatchEvent(new Event('webkitfullscreenchange'))
  expect(button.hidden).toBe(false)
  click()
  expect(request).not.toHaveBeenCalled()
})
