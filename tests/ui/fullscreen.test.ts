import { afterEach, expect, it, vi } from 'vitest'
import { fullscreenButton } from '../../src/ui/fullscreen'

afterEach(() => { vi.unstubAllGlobals() })

function setup({ enabled = true, missing = false, webkit = false, fullscreen = false, native = false, standalone = false, noExit = false } = {}) {
  const request = vi.fn<() => Promise<void> | void>()
  const exit = vi.fn()
  const root = missing ? {} : webkit ? { webkitRequestFullscreen: request } : { requestFullscreen: request }
  const mode = Object.assign(new EventTarget(), { matches: fullscreen })
  const makeButton = () => Object.assign(new EventTarget(), { hidden: false, dataset: { tip: '' }, setAttribute: vi.fn(), innerHTML: '' })
  const doc = Object.assign(new EventTarget(), {
    createElement: makeButton,
    exitFullscreen: webkit || noExit ? undefined : exit,
    webkitExitFullscreen: webkit && !noExit ? exit : undefined,
    documentElement: root,
    fullscreenEnabled: enabled && !webkit,
    webkitFullscreenEnabled: enabled && webkit,
    fullscreenElement: null as object | null,
    webkitFullscreenElement: null as object | null,
  })
  vi.stubGlobal('document', doc)
  vi.stubGlobal('window', {
    matchMedia: (query: string) => query === '(display-mode: fullscreen)' ? mode : Object.assign(new EventTarget(), { matches: standalone }),
    Capacitor: { isNativePlatform: () => native },
  })
  const controller = new AbortController()
  const create = (where: 'rail' | 'lobby') => fullscreenButton(where, controller.signal) as unknown as ReturnType<typeof makeButton>
  const button = create('rail'), lobby = create('lobby')
  const click = () => button.dispatchEvent(new Event('click'))
  return { button, lobby, click, controller, doc, mode, request, exit, root }
}

it('offers fullscreen again after denial', async () => {
  const { button, click, request } = setup()
  expect(button.hidden).toBe(false)
  expect(button.setAttribute).toHaveBeenCalledWith('aria-label', 'Enter fullscreen')
  expect(button.dataset.tip).toBe('Enter fullscreen')
  request.mockRejectedValueOnce(new Error('Denied'))
  click()
  await Promise.resolve()
  expect(request).toHaveBeenCalledOnce()
  expect(button.hidden).toBe(false)
})

it.each([false, true])('tracks entry and exit with WebKit prefix = %s', webkit => {
  const { button, lobby, click, doc, request, exit, root } = setup({ webkit })
  const field = webkit ? 'webkitFullscreenElement' : 'fullscreenElement'
  const event = webkit ? 'webkitfullscreenchange' : 'fullscreenchange'
  const arrow = (control: typeof button) => control.innerHTML.match(/<path d="([^"]+)"/)?.[1]
  const expand = arrow(button)
  // Both diagonal glyphs should leave breathing room inside the 24 unit view box.
  function checkMargin(path: string | undefined) {
    const coordinates = path?.match(/[\d.]+/g)?.map(Number) ?? []
    expect(coordinates.length).toBeGreaterThan(0)
    expect(Math.min(...coordinates)).toBeGreaterThan(4)
    expect(Math.max(...coordinates)).toBeLessThan(20)
  }
  checkMargin(expand)
  lobby.dispatchEvent(new Event('click'))
  expect(request).toHaveBeenCalledOnce()
  doc[field] = root
  doc.dispatchEvent(new Event(event))
  for (const control of [button, lobby]) {
    expect(control.hidden).toBe(false)
    checkMargin(arrow(control))
    expect(arrow(control)).not.toBe(expand)
    expect(control.dataset.tip).toBe('Exit fullscreen')
    expect(control.setAttribute).toHaveBeenCalledWith('aria-label', 'Exit fullscreen')
    expect(control.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'true')
  }
  click()
  expect(exit).toHaveBeenCalledOnce()
  doc[field] = null
  doc.dispatchEvent(new Event(event))
  for (const control of [button, lobby]) {
    expect(control.hidden).toBe(false)
    expect(arrow(control)).toBe(expand)
    expect(control.dataset.tip).toBe('Enter fullscreen')
    expect(control.setAttribute).toHaveBeenLastCalledWith('aria-pressed', 'false')
  }
})

it.each([{ enabled: false }, { missing: true }, { native: true }, { standalone: true }, { noExit: true }])('hides unavailable entry %o', options => {
  const { button, lobby, click, request } = setup(options)
  expect(lobby.hidden).toBe(true)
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
