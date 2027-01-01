import { afterEach, expect, it, vi } from 'vitest'

import { Shell } from '../../src/ui/Shell'
import { TintTransition } from '../../src/vehicles/tints'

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
    started: true, element: document, inspector: { open: false }, touch: { available: true, inUse: true },
    sessionNet: () => net, nearVehiclePad: () => false, openVehicleSwitcher: vi.fn(),
  })
  const event = { code: 'KeyV', target: new KeyTarget(), preventDefault: vi.fn(), stopImmediatePropagation: vi.fn() }
  return { shell, event, net, document }
}

it('cancels a parked switch when the player picks the current vehicle again', async () => {
  const { shell } = awayFromPad()
  const pending = Promise.resolve(true)
  Object.assign(shell, {
    activeVehicleKind: 'buggy', activeVehicleConfig: 0, choice: { vehicleKind: 'buggy' },
    vehiclePrepareTurn: 0, vehiclePrepare: vi.fn().mockReturnValueOnce(pending), vehicleSwap: vi.fn(),
  })
  shell.switchVehicle('jet', 0)
  shell.switchVehicle('buggy', 0)
  await pending
  expect(shell.vehiclePrepare).toHaveBeenCalledOnce()
  expect(shell.vehicleSwap).not.toHaveBeenCalled()
})

it('keeps the active vehicle when preparing another one fails', async () => {
  const { shell } = awayFromPad()
  const pending = Promise.resolve(false)
  Object.assign(shell, {
    activeVehicleKind: 'buggy', activeVehicleConfig: 0, choice: { vehicleKind: 'buggy' },
    vehiclePrepareTurn: 0, vehiclePrepare: vi.fn().mockReturnValueOnce(pending), vehicleSwap: vi.fn(),
  })
  shell.switchVehicle('jet', 0)
  await pending
  expect(shell.vehicleSwap).not.toHaveBeenCalled()
  expect(shell.activeVehicleKind).toBe('buggy')
})

it('opens away from the pad and consumes V before gear sees it', () => {
  const { shell, event } = awayFromPad()
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).toHaveBeenCalledOnce()
  expect(event.stopImmediatePropagation).toHaveBeenCalledOnce()
})

it.each(['bungee', 'beam'])('opens on V with a latched grapple while holding %s', gear => {
  const { shell, event, net } = awayFromPad()
  net.gear.current = gear
  net.bungee.attached = true
  shell.keydown(event)
  expect(shell.openVehicleSwitcher).toHaveBeenCalledOnce()
  expect(event.stopImmediatePropagation).toHaveBeenCalledOnce()
  expect(net.bungee.attached).toBe(true)
})

it('passes X to a selected, attached grapple but still lets X resume play', () => {
  const { shell, event, net } = awayFromPad()
  Object.assign(shell, { requestPause: vi.fn(), requestResume: vi.fn() })
  const x = { ...event, code: 'KeyX' }
  net.bungee.attached = true
  shell.keydown(x)
  expect(shell.requestPause).not.toHaveBeenCalled()
  expect(event.stopImmediatePropagation).not.toHaveBeenCalled()

  shell.userPaused = true
  shell.keydown(x)
  expect(shell.requestResume).toHaveBeenCalledOnce()
  shell.userPaused = false
  net.gear.current = 'beam'
  shell.keydown(x)
  expect(shell.requestPause).toHaveBeenCalledOnce()
  net.gear.current = 'bungee'
  net.bungee.attached = false
  shell.keydown(x)
  expect(shell.requestPause).toHaveBeenCalledTimes(2)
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

it('switches to the chosen vehicle in place and mounts config + palette controls in the V picker', () => {
  const { shell, event, document: dom } = awayFromPad()
  type StubNode = {
    tag: string
    className: string
    type?: string
    value?: string
    textContent?: string
    innerHTML?: string
    title?: string
    dataset: Record<string, string>
    children: StubNode[]
    attrs: Record<string, string>
    listeners: Record<string, (() => void)[]>
    setAttribute: (k: string, v: string) => void
    addEventListener: (k: string, fn: () => void) => void
    append: (...nodes: StubNode[]) => void
    replaceChildren: (...nodes: StubNode[]) => void
    onclick: () => void
  }
  const makeNode = (tag = 'button'): StubNode => {
    const n: StubNode = {
      tag, className: '', dataset: {}, children: [], attrs: {}, listeners: {},
      setAttribute(k, v) { n.attrs[k] = v },
      addEventListener(k, fn) { (n.listeners[k] ??= []).push(fn) },
      append(...nodes) { n.children.push(...nodes) },
      replaceChildren(...nodes) { n.children = nodes },
      onclick: () => {},
    }
    return n
  }
  const picker = makeNode('div')
  const section = makeNode('section')
  const closeBtn = makeNode('button')
  const dialog = {
    setAttribute: vi.fn(), close: vi.fn(), showModal: vi.fn(), remove: vi.fn(),
    onclose: undefined as (() => void) | undefined,
    querySelector: (selector: string) => {
      if (selector === 'button') return closeBtn
      if (selector === '.wi-vehicle-picker') return picker
      if (selector === 'section') return section
      return makeNode('div')
    },
  }
  const swap = vi.fn(() => ({ kind: 'jet' }))
  const resumedTint = { body: '#1768b4', accent: '#49e6ff', trim: '#292132' }
  Object.assign(dom, { createElement: (tag: string) => tag === 'dialog' ? dialog : makeNode(tag), append: vi.fn() })
  Object.assign(shell, {
    openVehicleSwitcher: Shell.prototype['openVehicleSwitcher'], game: { canvas: {}, input: {} },
    choice: { vehicleKind: 'buggy-syn3h', bodyColor: '#1768b4', accentColor: '#49e6ff' },
    resumedTint, tintTransition: new TintTransition({ body: resumedTint.body, accent: resumedTint.accent }),
    shownColors: { body: '', accent: '', trim: '' },
    activeVehicleKind: 'buggy-syn3h', activeVehicleConfig: 0,
    syncThrottleBlock: vi.fn(),
    vehicleSwap: swap, audio: { cue: vi.fn() },
    setTint: vi.fn(), randomizeTint: vi.fn(), openColorPalette: vi.fn(),
  })
  shell.keydown(event)
  expect(dialog.showModal).toHaveBeenCalledOnce()
  const tintWrap = section.children.find(c => c.className === 'wi-tint')
  expect(tintWrap).toBeDefined()
  const swatches = tintWrap!.children.filter(c => c.className === 'wi-swatch')
  expect(swatches.map(s => s.children[1]?.textContent)).toEqual(['Body', 'Accent', 'Trim', 'Skin Tone'])
  expect(swatches.map(s => s.children[0]?.value)).toEqual([resumedTint.body, resumedTint.accent, resumedTint.trim, '#ef7719'])
  expect(tintWrap!.children.some(c => c.className === 'wi-skin-tones')).toBe(false)
  const skin = swatches[3].children[0]
  expect(swatches[3].tag).toBe('label')
  expect(skin.type).toBe('color')
  expect(skin.dataset.tint).toBe('skin')
  skin.value = '#e7b676'
  skin.listeners.input[0]()
  expect(shell.setTint).toHaveBeenCalledWith('skin', '#e7b676')
  const actions = tintWrap!.children.find(c => c.className === 'wi-tint-actions')!
  expect(actions.children.map(c => c.className)).toEqual(['wi-randomize', 'wi-palette'])
  picker.children.find(button => button.dataset.segVehicle === 'jet')!.onclick()
  expect(dialog.close).toHaveBeenCalledOnce()
  expect(swap).toHaveBeenCalledWith('jet')
  expect(swap.mock.invocationCallOrder[0]).toBeLessThan(dialog.close.mock.invocationCallOrder[0])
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
