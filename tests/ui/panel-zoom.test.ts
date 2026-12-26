import { expect, it } from 'vitest'
import { preventPanelZoom } from '../../src/ui/panelZoom'

it('blocks panel pinch gestures without swallowing scroll or canvas input', () => {
  const controller = new AbortController()
  let panel = true
  const shell = Object.assign(new EventTarget(), { closest: () => panel ? {} : null })
  preventPanelZoom(shell as unknown as HTMLElement, controller.signal)
  const allowed = (type: string, ctrlKey = false) =>
    shell.dispatchEvent(Object.assign(new Event(type, { cancelable: true }), { ctrlKey }))
  expect(allowed('wheel', true)).toBe(false)
  expect(allowed('wheel')).toBe(true)
  expect(allowed('gesturestart')).toBe(false)
  expect(allowed('gesturechange')).toBe(false)
  panel = false
  expect(allowed('wheel', true)).toBe(true)
  controller.abort()
  panel = true
  expect(allowed('wheel', true)).toBe(true)
})
