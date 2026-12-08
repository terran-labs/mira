import { readFileSync } from 'node:fs'
import { afterEach, expect, it, vi } from 'vitest'

import { Shell } from '../../src/ui/Shell'

const source = (path: string) => readFileSync(new URL('../../src/ui/' + path, import.meta.url), 'utf8')

it('uses the shared card, close glyph and vehicle choices in the switcher', () => {
  const dialog = source('Shell.ts').split('private openVehicleSwitcher(): void {')[1].split('private helpAction')[0]
  expect(dialog).toContain('modal-card wi-glass')
  expect(dialog).toContain('class="card-close" aria-label="Close">${CARD_CLOSE}')
  expect(dialog).toContain('class="wi-vehicle-picker"')
  expect(dialog).toContain('for (const vehicle of playVehicles())')
  expect(dialog).toContain('vehicleOption(vehicle, vehicle.id === current)')
  const option = source('VehicleChoice.ts')
  expect(option).toContain('viewBox="0 0 24 14"')
  expect(option).toContain('d="${option.glyph}"')
  expect(option).toContain("button.setAttribute('aria-checked', String(selected))")
  expect(dialog).toContain('dialog.close(); this.switchVehicle(vehicle.id)')
})

it('withdraws the inspector behind native dialogs and the exit confirmation', () => {
  expect(source('inspector/inspector.css')).toMatch(/:has\(dialog\[open\], \.exit-confirm:not\(\[hidden\]\)[^{]+\.world-inspector[^{]+\{\s*opacity: 0; translate: 24px 0; pointer-events: none;/)
})

class KeyTarget {
  constructor(readonly tagName = 'CANVAS') {}
  closest() { return null }
}

afterEach(() => vi.unstubAllGlobals())

function awayFromPad() {
  vi.stubGlobal('Element', KeyTarget)
  vi.stubGlobal('HTMLElement', KeyTarget)
  const document = { documentElement: { dataset: {} }, querySelector: vi.fn(), activeElement: null }
  vi.stubGlobal('document', document)
  const net = { gear: { current: 'bungee' }, bungee: { attached: false } }
  const shell = Object.assign(Object.create(Shell.prototype), {
    started: true, element: document, inspector: { open: false }, touch: { available: true },
    sessionNet: () => net, nearVehiclePad: () => false, openVehicleSwitcher: vi.fn(),
  })
  const event = { code: 'KeyV', target: new KeyTarget(), preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  return { shell, event, net, document }
}

it('opens away from the pad and consumes V before gear sees it', () => {
  const { shell, event } = awayFromPad()
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).toHaveBeenCalledOnce()
  expect(event.stopImmediatePropagation).toHaveBeenCalledOnce()
})

it('passes V to a latched grapple only while it is in hand', () => {
  const { shell, event, net } = awayFromPad()
  net.bungee.attached = true
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).not.toHaveBeenCalled()
  expect(event.stopImmediatePropagation).not.toHaveBeenCalled()
  net.gear.current = 'laser'
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).toHaveBeenCalledOnce()
})

it.each(['INPUT', 'TEXTAREA', 'SELECT'])('leaves V alone while editing a %s', tag => {
  const { shell, event } = awayFromPad()
  shell.keydown({ ...event, target: new KeyTarget(tag) })
  expect(shell.openVehicleSwitcher).not.toHaveBeenCalled()
  expect(event.preventDefault).not.toHaveBeenCalled()
})

it.each(['repeat', 'ctrlKey', 'metaKey', 'altKey'])('leaves V alone with %s', flag => {
  const { shell, event } = awayFromPad()
  shell.keydown({ ...event, [flag]: true })
  expect(shell.openVehicleSwitcher).not.toHaveBeenCalled()
})

it('switches to the chosen vehicle in place through the picker opened with V', () => {
  const { shell, event, document: dom } = awayFromPad()
  const makeButton = () => ({ dataset: {}, setAttribute: vi.fn(), append: vi.fn(), onclick: () => {} })
  const options: ReturnType<typeof makeButton>[] = []
  const dialog = {
    setAttribute: vi.fn(), close: vi.fn(), showModal: vi.fn(),
    querySelector: (selector: string) => selector === 'button' ? makeButton() : { append: (button: ReturnType<typeof makeButton>) => options.push(button) },
  }
  Object.assign(dom, { createElement: (tag: string) => tag === 'dialog' ? dialog : makeButton(), append: vi.fn() })
  Object.assign(shell, {
    openVehicleSwitcher: Shell.prototype['openVehicleSwitcher'], game: { canvas: {}, input: {} }, choice: { vehicleKind: 'buggy-syn3h' },
    vehicleSwap: vi.fn(() => ({ kind: 'jet' })), audio: { cue: vi.fn() },
  })
  shell.keydown(event)
  expect(dialog.showModal).toHaveBeenCalledOnce()
  options.find(button => (button.dataset as { segVehicle?: string }).segVehicle === 'jet')!.onclick()
  expect(dialog.close).toHaveBeenCalledOnce()
  expect(shell.vehicleSwap).toHaveBeenCalledWith('jet')
  expect(shell.choice.vehicleKind).toBe('jet')
})

it.each([{ started: false }, { menuVisible: true }, { userPaused: true }, { inviteOpen: true }, { exitAsking: true }])('keeps the picker closed behind %o', state => {
  const { shell, event } = awayFromPad()
  Object.assign(shell, state)
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).not.toHaveBeenCalled()
})

it('lets V close the switcher and leaves other dialogs open', () => {
  const { shell, event, document } = awayFromPad()
  const close = vi.fn()
  for (const title of ['other-modal-title', 'vehicle-switcher-title']) {
    document.querySelector.mockReturnValue({ getAttribute: () => title, close })
    shell.keydown(event)
    expect(close).toHaveBeenCalledTimes(title === 'vehicle-switcher-title' ? 1 : 0)
  }
  expect(shell.openVehicleSwitcher).not.toHaveBeenCalled()
})
