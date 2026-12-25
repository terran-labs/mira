// Issue #972. Bug caught: a laptop with a touchscreen got the phone's thumb buttons, and no cursor capture,
// while it was being played with a mouse and keyboard. The browser half is tests/ui/touch-laptop.mjs.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Shell } from '../../src/ui/Shell'
import { thumbLayout, watchTouchInUse, type TouchDevice } from '../../src/ui/touchInUse'

function player(device: Partial<TouchDevice>, typing = false) {
  const target = new EventTarget(), abort = new AbortController()
  const state = { inUse: false }
  state.inUse = watchTouchInUse(target, { available: true, coarse: false, fine: false, captures: true, ...device }, () => typing, inUse => { state.inUse = inUse }, abort.signal)
  const press = (pointerType: string) => { target.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerType })) }
  const key = (code: string) => { target.dispatchEvent(Object.assign(new Event('keydown'), { code })) }
  return { state, press, key }
}
const LAPTOP = { coarse: false, fine: true }, PHONE = { coarse: true, fine: false }

describe('controls follow what the player is using (#972)', () => {
  it('a touchscreen laptop starts on its mouse, and changes with the hand that is used', () => {
    const { state, press, key } = player(LAPTOP)
    expect(state.inUse).toBe(false)
    press('touch'); expect(state.inUse).toBe(true)
    press('mouse'); expect(state.inUse).toBe(false)
    press('touch'); key('KeyW'); expect(state.inUse).toBe(false)
  })

  it('a phone keeps its thumb buttons, whatever else it reports', () => {
    const { state, press, key } = player(PHONE)
    expect(state.inUse).toBe(true)
    press('mouse'); key('KeyV')
    expect(state.inUse).toBe(true)
  })

  it('typing W in chat is not driving', () => {
    const { state, key } = player(PHONE, true)
    key('KeyW')
    expect(state.inUse).toBe(true)
  })

  it('a device with no touchscreen never counts as touch', () => {
    const { state, press } = player({ available: false, fine: true })
    press('touch')
    expect(state.inUse).toBe(false)
  })
})

describe('the layout is chosen once, from the main pointer (#972)', () => {
  const layout = (device: Partial<TouchDevice>) => thumbLayout({ available: true, coarse: false, fine: false, captures: true, ...device })

  it('a laptop whose main pointer is a mouse or trackpad gets the desktop, touchscreen or not', () => {
    expect(layout(LAPTOP)).toBe(false)
    expect(layout({ available: false, fine: true })).toBe(false)
  })

  it('phones and tablets keep the touch layout', () => {
    expect(layout(PHONE)).toBe(true)
    // A pen or a paired mouse does not make a phone a desktop.
    expect(layout({ coarse: true, fine: true })).toBe(true)
    // A tablet that cannot capture a cursor has no other way to open its panels than the Controls button.
    expect(layout({ fine: true, captures: false })).toBe(true)
  })
})

describe('the panels when a finger takes over from the mouse (#972)', () => {
  afterEach(() => vi.unstubAllGlobals())
  function laptop() {
    const canvas = { requestPointerLock() {} }, document = { activeElement: null, pointerLockElement: null as object | null }
    vi.stubGlobal('document', document); vi.stubGlobal('HTMLElement', class {})
    const node = () => ({ classList: { toggle() {} }, setAttribute() {}, inert: false })
    const inspector = { open: false, element: node(), hideTooltip() {} }, touch = { inUse: false }
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true, menuVisible: false, userPaused: false, touchPanels: false, touch, inspector,
      game: { canvas, input: { suspended: false } }, gearSelector: { element: node() }, interfaceVeil: { update() {} },
      element: { classList: { toggle() {} }, querySelector: node },
    }) as unknown as { syncPanels(): boolean }
    return { frame: () => { shell.syncPanels(); return inspector.open }, touch, capture: (on: boolean) => { document.pointerLockElement = on ? canvas : null } }
  }

  it('open panels stay open under the finger that touches them', () => {
    const { frame, touch } = laptop()
    expect(frame()).toBe(true)
    touch.inUse = true
    expect(frame()).toBe(true)
  })

  it('a finger that takes over while driving does not open them', () => {
    const { frame, touch, capture } = laptop()
    capture(true)
    expect(frame()).toBe(false)
    touch.inUse = true; capture(false)
    expect(frame()).toBe(false)
  })
})

// Bug caught: a finger on a laptop's panels moved the help on top of the rows it stands under, SWITCH VEHICLE over WINGS.
describe('where the help stands (#972)', () => {
  afterEach(() => vi.unstubAllGlobals())
  function help(layout: boolean) {
    const canvas = {}, document = { pointerLockElement: null as object | null }, places: string[] = []
    vi.stubGlobal('document', document)
    const touch = { inUse: layout, layout }
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: false, touch, game: { canvas, input: { state: {} } }, drivenVehicle: null, sessionNet: () => undefined, telemetry: {},
      pilotingHints: { performed: new Set(), suspend() {} }, helpStateCache: { init: false }, help: { update: (_: unknown, place: string) => { places.push(place) } },
    }) as unknown as { updateContextHelp(dt: number, now: number): void }
    return { place: () => { shell.updateContextHelp(0, 0); return places.at(-1) }, touch, capture: (on: boolean) => { document.pointerLockElement = on ? canvas : null } }
  }

  it('on a laptop it follows the cursor, not the finger', () => {
    const { place, touch, capture } = help(false)
    expect(place()).toBe('column')
    touch.inUse = true
    expect(place()).toBe('column')
    touch.inUse = false; capture(true)
    expect(place()).toBe('drum')
  })

  it('on a phone it stands under the gear drum', () => expect(help(true).place()).toBe('drum'))
})

// Bug caught: a place picked in the World search closed a laptop's panels under the mouse, because it has a touchscreen.
describe('a place picked in the search (#972)', () => {
  const closes = (touch: { layout: boolean; inUse: boolean }) => {
    const returnToDriving = vi.fn(), field = { value: '', blur() {} }
    const shell = Object.assign(Object.create(Shell.prototype), { touch, returnToDriving, audio: { cue() {} }, inspector: { open: true, element: { querySelector: () => field } } })
    ;(shell as { guidePicked(pinned: boolean): void }).guidePicked(true)
    return returnToDriving.mock.calls.length > 0
  }

  it('leaves the panels open for the mouse, and gives a finger the view', () => {
    expect(closes({ layout: false, inUse: false })).toBe(false)
    expect(closes({ layout: false, inUse: true })).toBe(true)
    expect(closes({ layout: true, inUse: true })).toBe(true)
  })
})
