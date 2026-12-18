import { beforeEach, expect, it, vi } from 'vitest'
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

function mount() {
  const lifetime = new AbortController()
  const button = Object.assign(new EventTarget(), { disabled: false, hidden: false }) as unknown as HTMLButtonElement
  const label = { firstChild: null, textContent: '' } as unknown as HTMLElement
  bindPhoneHomeButton(button, label, lifetime.signal)
  return { button, label, click: () => button.dispatchEvent(new Event('click')), dispose: () => lifetime.abort() }
}

it('disables immediately after an accepted call and permits another after the encounter clears', () => {
  const call = vi.spyOn(controller.state, 'call')
  const { button, label, click, dispose } = mount()
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe('Phone home')

  click()
  expect(button.disabled).toBe(true)
  expect(label.textContent).toBe('Friends are on their way.')
  click()
  expect(call).toHaveBeenCalledTimes(1)

  controller.state.busy = false
  controller.emit()
  expect(button.disabled).toBe(false)
  expect(label.textContent).toBe('Phone home')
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
  expect(label.textContent).toBe('Phone home')
  dispose()
})
