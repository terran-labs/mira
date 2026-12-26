// Issue #972. Bug caught: a laptop with a touchscreen got the phone's thumb buttons, and no cursor capture,
// while it was being played with a mouse and keyboard. The browser half is tests/ui/touch-laptop.mjs.
import { afterEach, describe, expect, it, vi } from 'vitest'
import { MODE_EXPLORE } from '../../shared/protocol'
import { NetClient } from '../../src/net'
import { Shell } from '../../src/ui/Shell'
import { thumbLayout, watchTouchInUse, type TouchDevice } from '../../src/ui/touchInUse'

function player(device: Partial<TouchDevice>, typing = false) {
  const target = new EventTarget(), abort = new AbortController()
  const state = { inUse: false }
  state.inUse = watchTouchInUse(target, { available: true, coarse: false, fine: false, captures: true, ...device }, () => typing, inUse => { state.inUse = inUse }, abort.signal)
  const send = (type: string, pointerType: string, more: object = {}) => { target.dispatchEvent(Object.assign(new Event(type), { pointerType, pointerId: 1, isPrimary: true, ...more })) }
  const press = (pointerType: string) => { send('pointerdown', pointerType); send('pointerup', pointerType) }
  const key = (code: string, repeat = false) => { target.dispatchEvent(Object.assign(new Event('keydown'), { code, repeat })) }
  return { state, send, press, key }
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

  // Bug caught: with W held, every repeat of the key cancelled the look or the stick of the finger beside it.
  it('a finger on the screen keeps it, whatever is pressed beside it', () => {
    const { state, send, press, key } = player(LAPTOP)
    send('pointerdown', 'touch')
    const beside = () => { key('KeyW'); key('KeyW', true); send('pointermove', 'mouse', { movementX: 4 }) }
    beside(); expect(state.inUse).toBe(true)
    send('pointerdown', 'touch', { pointerId: 2, isPrimary: false }); send('pointerup', 'touch')
    beside(); expect(state.inUse).toBe(true)
    send('pointercancel', 'touch', { pointerId: 2, isPrimary: false })
    // A key that was held all along, and a mouse that only reports where it stands, are nobody's change of hands.
    key('KeyW', true); send('pointermove', 'mouse', { movementX: 0, movementY: 0 })
    expect(state.inUse).toBe(true)
    key('KeyA'); expect(state.inUse).toBe(false)
    // Not every browser says how far a mouse moved.
    press('touch'); send('pointermove', 'mouse'); expect(state.inUse).toBe(false)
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

describe('the panels when the player changes hands (#972)', () => {
  afterEach(() => vi.unstubAllGlobals())
  /** A shell in play. The browser answers a request for the cursor only when the test says so. */
  function playing(touch: { layout: boolean; inUse: boolean }) {
    let press: ((event: object) => void) | undefined
    const input = { suspended: false, mouseFire: false }, document = { addEventListener() {}, activeElement: null, pointerLockElement: null as object | null, exitPointerLock: () => { document.pointerLockElement = null } }
    let answer: { yes(): void; no(): void } | undefined
    const canvas = { setPointerCapture() {}, addEventListener: (name: string, heard: (event: object) => void) => { if (name === 'pointerdown') press = heard }, requestPointerLock: () => new Promise<void>((yes, no) => { answer = { yes: () => { document.pointerLockElement = canvas; yes() }, no: () => no(new Error('refused')) } }) }
    vi.stubGlobal('document', document); vi.stubGlobal('HTMLElement', class {}); vi.stubGlobal('window', { addEventListener() {} })
    const node = () => ({ classList: { toggle() {} }, setAttribute() {}, inert: false })
    const controls = node()
    const inspector = { open: false, element: node(), hideTooltip() {} }, classes = new Map<string, boolean>()
    const shell = Object.assign(Object.create(Shell.prototype), {
      started: true, menuVisible: false, userPaused: false, touchPanels: false, cursorPending: false, cursorRefused: false, cursorRequest: 0, touch: Object.assign(touch, { available: true }), inspector,
      abort: new AbortController(), game: { canvas, input }, gearSelector: { element: node() }, interfaceVeil: { update() {} },
      element: { classList: { toggle: (name: string, on: boolean) => classes.set(name, on) }, querySelector: () => controls },
    }) as unknown as { syncPanels(): boolean; showPanels(): void; drive(): void; captureCursor(): Promise<void>; bindCanvas(canvas: object): void }
    shell.bindCanvas(canvas)
    return {
      shell, touch, controls, inspector, open: () => { shell.syncPanels(); return inspector.open },
      /** The driving view hides the Controls button. */
      hidesControls: () => { shell.syncPanels(); return classes.get('is-focus') ?? false },
      capture: (on: boolean) => { document.pointerLockElement = on ? canvas : null }, captured: () => document.pointerLockElement === canvas,
      /** A click of the mouse on the view. Returns whether it fires. */
      click: () => { input.mouseFire = false; press!({ pointerType: 'mouse', button: 0, pointerId: 1, stopImmediatePropagation() {} }); return input.mouseFire },
      /** Refused twice over: Shell asks again without raw motion. */
      refuse: async () => { for (let i = 0; i < 2; i++) { answer!.no(); await new Promise(done => setTimeout(done)) } },
      grant: async () => { answer!.yes(); await new Promise(done => setTimeout(done)) },
    }
  }
  const laptop = () => playing({ layout: false, inUse: false }), tablet = () => playing({ layout: true, inUse: true })

  it('takes the rail and left controls out of hit testing as soon as the cursor locks', () => {
    const { open, capture, inspector, controls } = laptop()
    expect(open()).toBe(true)
    for (const locked of [true, false]) {
      capture(locked)
      expect(open()).toBe(!locked)
      expect(inspector.element.inert).toBe(locked)
      expect(controls.inert).toBe(locked)
    }
  })

  it('open panels stay open under the finger that touches them', () => {
    const { open, touch } = laptop()
    expect(open()).toBe(true)
    touch.inUse = true
    expect(open()).toBe(true)
  })

  it('a finger that takes over while driving does not open them, and opening them lets the cursor go', () => {
    const { shell, open, touch, capture, captured } = laptop()
    capture(true)
    expect(open()).toBe(false)
    touch.inUse = true
    expect(open()).toBe(false)
    shell.showPanels()
    expect(open()).toBe(true); expect(captured()).toBe(false)
  })

  // Bug caught: from finger to W, the panels began to open and closed again once the browser gave the cursor.
  it('on a laptop, going from a finger to W keeps them closed while the cursor is asked for', async () => {
    const { shell, open, touch, grant } = laptop()
    touch.inUse = true; shell.drive()
    expect(open()).toBe(false)
    touch.inUse = false; void shell.captureCursor()
    expect(open()).toBe(false)
    await grant()
    expect(open()).toBe(false)
  })

  it('asking for them wins over a cursor that is still being asked for', async () => {
    const { shell, open, touch, grant, captured } = laptop()
    touch.inUse = true; shell.drive(); touch.inUse = false; void shell.captureCursor()
    shell.showPanels()
    expect(open()).toBe(true)
    await grant()
    expect(captured()).toBe(false); expect(open()).toBe(true)
  })

  // Bug caught: on a tablet with a keyboard or mouse, W or a nudge opened the panels over the game, and Close could not close them.
  it('on a tablet whose browser refuses the cursor, keys and a mouse leave them alone and can still close them', async () => {
    const { shell, open, touch, refuse } = tablet()
    expect(open()).toBe(false)
    touch.inUse = false; void shell.captureCursor()
    expect(open()).toBe(false)
    await refuse()
    expect(open()).toBe(false)
    shell.showPanels(); expect(open()).toBe(true)
    shell.drive(); await refuse()
    expect(open()).toBe(false)
  })

  // Bug caught: every click only asked for the cursor again, so a mouse on such a tablet could never fire.
  it('on a tablet whose browser refuses the cursor, the next click fires, and once it is given the first click only captures', async () => {
    const { touch, click, refuse, grant, capture } = tablet()
    touch.inUse = false
    expect(click()).toBe(false)
    await refuse()
    expect(click()).toBe(true)
    await grant(); capture(false)
    expect(click()).toBe(false)
  })

  // Bug caught: after W the cursor was captured, which hides Controls, and a finger had no way left to the panels.
  it('on a tablet that captured the cursor, a finger finds the Controls button and can open them', () => {
    const { shell, open, hidesControls, touch, capture, captured } = tablet()
    touch.inUse = false; capture(true)
    expect(open()).toBe(false); expect(hidesControls()).toBe(true)
    touch.inUse = true
    expect(hidesControls()).toBe(false)
    shell.showPanels()
    expect(open()).toBe(true); expect(captured()).toBe(false)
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
    // The cursor is still captured under a finger, and the rows are back.
    touch.inUse = true
    expect(place()).toBe('column')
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

// Bug caught: a laptop with a touchscreen told a player on its keys to press BRAKE, a thumb button that is not on screen.
describe('how to break free of a cord (#972)', () => {
  afterEach(() => vi.unstubAllGlobals())
  const told = (inUse: boolean) => {
    vi.stubGlobal('document', { documentElement: { hasAttribute: (name: string) => name === 'data-touch-in-use' && inUse } })
    const event = vi.fn(), net = { bungee: { hookedBy: () => [2] }, cordOnUs: false, cordHints: 0, mode: MODE_EXPLORE, event }
    ;(NetClient.prototype as unknown as { cordHint(this: unknown): void }).cordHint.call(net)
    return event.mock.calls[0][0] as string
  }

  it('names the control under the player\'s hand', () => {
    expect(told(true)).toContain('BRAKE')
    expect(told(false)).toContain('Shift')
  })
})
