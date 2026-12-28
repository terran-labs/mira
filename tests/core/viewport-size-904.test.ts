import { afterEach, expect, it, vi } from 'vitest'
import { QualityController } from '../../src/core/quality'

afterEach(() => vi.unstubAllGlobals())

// Unfolding a phone or turning a window large must still lower the drawn pixels, although the
// size is no longer asked for in every frame: asking made a phone lay out the page each time (#904).
it('hears a new window size from the resize event and asks for it in no frame', async () => {
  const store = { getItem: () => null, setItem() {}, removeItem() {} }
  let width = 411, asked = 0
  const window = Object.assign(new EventTarget(), { localStorage: store, sessionStorage: store, devicePixelRatio: 2.6, innerHeight: 797 })
  Object.defineProperty(window, 'innerWidth', { get: () => { asked++; return width } })
  vi.stubGlobal('window', window)
  vi.stubGlobal('document', Object.assign(new EventTarget(), { hidden: false }))
  vi.stubGlobal('navigator', { userAgent: 'anything', maxTouchPoints: 5, gpu: undefined })
  vi.stubGlobal('location', { search: '' })
  const quality = new QualityController()
  await quality.initialize()
  const heard = vi.spyOn(quality.governor, 'setViewport')
  const frame = () => quality.frame({ frameMs: 16, fps: 60, physicsMs: 1, drawCalls: 100, triangles: 1000, firstFrameMs: 1, pipelinesLive: 10, pipelinesFresh: 0 }, true)
  frame(); frame()
  expect(heard).toHaveBeenLastCalledWith(411, 797)
  const before = asked
  for (let i = 0; i < 20; i++) frame()
  expect(asked).toBe(before)
  width = 933
  window.dispatchEvent(new Event('resize'))
  frame()
  expect(heard).toHaveBeenLastCalledWith(933, 797)
  quality.dispose()
})
