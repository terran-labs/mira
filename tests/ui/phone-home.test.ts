import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { bindPhoneHomeButton } from '../../src/ui/inspector/Inspector'

const controller = vi.hoisted(() => {
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const state = {
    available: true, busy: false, accept: true,
    call: () => {
      if (!state.accept) return false
      state.busy = true
      emit()
      return true
    },
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => { listeners.delete(listener) }
    },
  }
  return { state, listeners, emit }
})

vi.mock('../../src/world/ufo/phoneHome', () => ({ phoneHome: controller.state }))

beforeEach(() => {
  controller.listeners.clear()
  Object.assign(controller.state, { available: true, busy: false, accept: true })
  vi.restoreAllMocks()
})

afterEach(() => { vi.useRealTimers(); vi.unstubAllGlobals() })

function mount(animated = false, reduced = false) {
  const lifetime = new AbortController()
  const button = Object.assign(new EventTarget(), { disabled: false, hidden: false }) as unknown as HTMLButtonElement
  const label = { firstChild: null, textContent: '' } as unknown as HTMLElement
  const classes = new Set<string>()
  const attrs = new Map<string, string>()
  Object.assign(button, { setAttribute: (key: string, value: string) => attrs.set(key, value) })
  let frame: FrameRequestCallback | undefined
  if (animated) {
    vi.stubGlobal('matchMedia', () => ({ matches: reduced }))
    vi.stubGlobal('requestAnimationFrame', (fn: FrameRequestCallback) => { frame = fn; return 1 })
    vi.stubGlobal('cancelAnimationFrame', () => { frame = undefined })
    Object.assign(button, { classList: { toggle(name: string, on: boolean) { if (on) classes.add(name); else classes.delete(name) } } })
  }
  const paint = (now: number) => {
    const next = frame
    frame = undefined
    next?.(now)
  }
  bindPhoneHomeButton(button, label, lifetime.signal)
  return { button, label, classes, attrs, paint, pending: () => !!frame, click: () => button.dispatchEvent(new Event('click')), dispose: () => lifetime.abort() }
}

it('disables immediately after an accepted call and permits another after the encounter clears', () => {
  const call = vi.spyOn(controller.state, 'call')
  const { button, label, click, dispose } = mount()
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe('Phone Home')

  click()
  expect(button.disabled).toBe(true)
  expect(label.textContent).toBe('Friends are on their way.')
  click()
  expect(call).toHaveBeenCalledTimes(1)

  controller.state.busy = false
  controller.emit()
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe('Phone Home')
  click()
  expect(call).toHaveBeenCalledTimes(2)
  dispose()
})

it('shows an existing encounter immediately and hides the action outside a playable world', () => {
  Object.assign(controller.state, { busy: true, available: false })
  const { button, label, dispose } = mount()
  expect(button.hidden).toBe(false)
  expect(button.disabled).toBe(true)
  expect(label.textContent).toBe('Friends are on their way.')

  controller.state.busy = false
  controller.emit()
  expect(button.hidden).toBe(true)
  dispose()
  expect(controller.listeners.size).toBe(0)
})

it('leaves the action ready when the controller declines a call', () => {
  controller.state.accept = false
  const { button, label, click, dispose } = mount()
  click()
  expect(button.hidden).toBe(false)
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe('Phone Home')
  dispose()
})

it('backspaces, pauses and types the acknowledgement even if the visit ends early', () => {
  vi.useFakeTimers()
  const { button, label, classes, attrs, paint, click, dispose } = mount(true)
  click()
  expect(classes.has('is-pressing')).toBe(true)
  expect(attrs.get('aria-label')).toBe('Friends are on their way.')
  const seen = new Set([label.textContent])
  for (let ms = 0; ms <= 1500; ms += 10) {
    if (ms === 100) controller.emit()
    if (ms === 220) { controller.state.busy = false; controller.emit() }
    paint(ms)
    seen.add(label.textContent)
    if (ms === 350) expect(label.textContent).toBe('')
  }
  const ready = 'Phone Home', busy = 'Friends are on their way.'
  expect([...seen]).toEqual([
    ...Array.from(ready, (_, i) => ready.slice(0, ready.length - i)),
    '',
    ...Array.from(busy, (_, i) => busy.slice(0, i + 1)),
  ])
  expect(classes.has('is-signalling')).toBe(true)
  expect(button.disabled).toBe(true)
  vi.runAllTimers()
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe(ready)
  dispose()
})

it('never drops characters when preparing the craft delays a paint', () => {
  vi.useFakeTimers()
  const { label, paint, click, dispose } = mount(true)
  click()
  paint(150)
  expect(label.textContent).toBe('Phone Hom')
  paint(300)
  expect(label.textContent).toBe('Phone Ho')
  dispose()
})

it('shows the full acknowledgement immediately with reduced motion', () => {
  const { label, pending, click, dispose } = mount(true, true)
  click()
  expect(label.textContent).toBe('Friends are on their way.')
  expect(pending()).toBe(false)
  dispose()
})

it('keeps the beacon until departure for a long visit and cancels pending timers on disposal', () => {
  vi.useFakeTimers()
  const { button, classes, pending, paint, click, dispose } = mount(true)
  click()
  for (let ms = 0; ms <= 2000; ms += 16) paint(ms)
  vi.runAllTimers()
  expect(button.disabled).toBe(true)
  expect(classes.has('is-signalling')).toBe(true)
  controller.state.busy = false
  controller.emit()
  expect(button.disabled).toBe(false)
  click()
  expect(pending()).toBe(true)
  dispose()
  expect(pending()).toBe(false)
  expect(vi.getTimerCount()).toBe(0)
})
