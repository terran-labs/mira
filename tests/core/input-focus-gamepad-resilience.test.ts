import { afterEach, describe, expect, it, vi } from 'vitest'
import { PerspectiveCamera } from 'three/webgpu'
import { ChaseCamera } from '../../src/core/ChaseCamera'
import type { Game } from '../../src/core/Game'
import { Input } from '../../src/core/Input'
import type { Terrain } from '../../src/world/Terrain'

function makeWindowWithDoc() {
  const doc = new EventTarget() as EventTarget & { hidden: boolean }
  doc.hidden = false
  const win = new EventTarget() as EventTarget & { document: typeof doc }
  win.document = doc
  return { win: win as unknown as Window, doc }
}

function makePad(opts: {
  axes?: number[]
  rt?: number
  lt?: number
  a?: boolean
  b?: boolean
  y?: boolean
  up?: boolean
  down?: boolean
  connected?: boolean
  index?: number
  id?: string
} = {}): Gamepad {
  const buttons = Array.from({ length: 16 }, () => ({ pressed: false, touched: false, value: 0 }))
  buttons[0].pressed = Boolean(opts.a); buttons[0].value = opts.a ? 1 : 0
  buttons[1].pressed = Boolean(opts.b); buttons[1].value = opts.b ? 1 : 0
  buttons[3].pressed = Boolean(opts.y); buttons[3].value = opts.y ? 1 : 0
  buttons[6].value = opts.lt ?? 0; buttons[6].pressed = (opts.lt ?? 0) > 0.1
  buttons[7].value = opts.rt ?? 0; buttons[7].pressed = (opts.rt ?? 0) > 0.1
  buttons[12].pressed = Boolean(opts.up); buttons[12].value = opts.up ? 1 : 0
  buttons[13].pressed = Boolean(opts.down); buttons[13].value = opts.down ? 1 : 0
  return {
    id: opts.id ?? 'Standard Gamepad',
    index: opts.index ?? 0,
    connected: opts.connected ?? true,
    mapping: 'standard',
    axes: opts.axes ?? [0, 0, 0, 0],
    buttons,
    timestamp: 100,
    vibrationActuator: null,
  } as unknown as Gamepad
}

describe('Input focus-loss, Chat typing, and Gamepad resilience', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('clears held keys, mouseFire, and mouse roll on window blur and document hidden visibilitychange', () => {
    const { win, doc } = makeWindowWithDoc()
    vi.stubGlobal('navigator', {})
    const input = new Input(win)

    for (const code of ['KeyW', 'KeyD', 'ShiftLeft']) {
      win.dispatchEvent(Object.assign(new Event('keydown'), { code, repeat: false }))
    }
    input.mouseFire = true
    win.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 4, preventDefault: () => {} }))

    const active = input.poll()
    expect(active.y).toBe(1)
    expect(active.x).toBe(1)
    expect(active.brakes).toBe(true)
    expect(active.fire).toBe(true)
    expect(active.w).toBe(1)

    // Alt-Tab blur must clear every held key, mouseFire, and mouse roll immediately.
    win.dispatchEvent(new Event('blur'))
    expect(input.mouseFire).toBe(false)
    expect(input.state.y).toBe(0)
    expect(input.state.fire).toBe(false)
    const afterBlur = input.poll()
    expect(afterBlur).toMatchObject({ x: 0, y: 0, z: 0, w: 0, brakes: false, fire: false })

    // Repeat with document visibilitychange -> hidden without firing blur.
    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW', repeat: false }))
    input.mouseFire = true
    expect(input.poll()).toMatchObject({ y: 1, fire: true })
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(input.mouseFire).toBe(false)
    expect(input.poll()).toMatchObject({ x: 0, y: 0, z: 0, w: 0, brakes: false, fire: false })
  })

  it('clears mouseFire and held keys when entering Chat typing so closing Chat never resumes stuck fire', () => {
    const { win } = makeWindowWithDoc()
    vi.stubGlobal('navigator', {})
    const input = new Input(win)

    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW', repeat: false }))
    input.mouseFire = true
    expect(input.poll()).toMatchObject({ y: 1, fire: true })

    input.typing = true
    expect(input.mouseFire).toBe(false)
    // Canvas pointerdown setting mouseFire while Chat is open must never latch across blur.
    input.mouseFire = true
    expect(input.mouseFire).toBe(false)
    expect(input.poll()).toMatchObject({ y: 0, fire: false })

    input.typing = false
    expect(input.poll()).toMatchObject({ y: 0, fire: false })

    // Same guarantee while suspended (Pause / modal open).
    input.suspended = true
    input.mouseFire = true
    expect(input.mouseFire).toBe(false)
    input.suspended = false
    expect(input.poll()).toMatchObject({ fire: false })
  })

  it('notifies onClear synchronously on suspend, typing, blur, and hidden visibilitychange even if poll stops running', () => {
    const { win, doc } = makeWindowWithDoc()
    vi.stubGlobal('navigator', {})
    const input = new Input(win)
    let clears = 0
    const off = input.onClear(() => { clears++ })

    input.mouseFire = true
    input.suspended = true
    expect(clears).toBe(1)
    expect(input.mouseFire).toBe(false)
    input.suspended = false

    input.typing = true
    expect(clears).toBe(2)
    input.typing = false

    win.dispatchEvent(new Event('blur'))
    expect(clears).toBe(3)

    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(clears).toBe(4)

    input.mouseFire = true
    input.throttleBlocked = true
    expect(clears).toBe(5)
    expect(input.mouseFire).toBe(false)
    input.throttleBlocked = false

    input.releaseAll()
    expect(clears).toBe(6)
    off()
  })

  it('clears ChaseCamera scopeHeld on input.releaseHeld, suspended, and releaseAll so shortcut-swallowed KeyF never sticks', () => {
    const { win, doc } = makeWindowWithDoc()
    vi.stubGlobal('window', win)
    vi.stubGlobal('document', doc)
    vi.stubGlobal('HTMLElement', class {})
    vi.stubGlobal('navigator', {})
    const input = new Input(win)
    const canvas = new EventTarget() as unknown as HTMLCanvasElement
    const game = { camera: new PerspectiveCamera(60), canvas, input } as unknown as Game
    const terrain = { heightAt: () => 0 } as unknown as Terrain
    const chase = new ChaseCamera(game, terrain)
    const state = chase as unknown as { scopeHeld: boolean }

    // 1. Opening Search (Cmd+K) calls input.releaseHeld() when macOS swallows KeyF keyup.
    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyF', repeat: false }))
    expect(state.scopeHeld).toBe(true)
    input.releaseHeld()
    expect(state.scopeHeld).toBe(false)

    // 2. Suspending input (Pause / Settings / modal) clears held scope synchronously.
    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyF', repeat: false }))
    expect(state.scopeHeld).toBe(true)
    input.suspended = true
    expect(state.scopeHeld).toBe(false)
    input.suspended = false

    // 3. World entry (releaseAll) notifies onClear so scope and camera drag reset cleanly.
    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyF', repeat: false }))
    expect(state.scopeHeld).toBe(true)
    input.releaseAll(true)
    expect(state.scopeHeld).toBe(false)
    chase.dispose()
  })

  it('sanitizes NaN gamepad axes and resets buttons and special edge cleanly on abrupt disconnect', () => {
    const { win } = makeWindowWithDoc()
    let pads: (Gamepad | null)[] = [makePad({ axes: [0.05, -0.8, 0.5, -0.6], rt: 0.9, a: true, b: true, y: true })]
    vi.stubGlobal('navigator', { getGamepads: () => pads })
    const input = new Input(win)

    const s1 = input.poll()
    expect(s1.x).toBe(0) // inside 0.12 deadzone
    expect(s1.y).toBeCloseTo(0.9, 5)
    expect(s1.w).toBeCloseTo(0.5, 5)
    expect(s1.z).toBeCloseTo(0.6, 5)
    expect(s1.fire).toBe(true)
    expect(s1.brakes).toBe(true)
    expect(s1.special).toBe(true)

    // Broken NaN / Infinity axes must never leak non-finite numbers into InputState.
    pads = [makePad({ axes: [Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, Number.NaN], rt: Number.NaN, lt: Number.NaN })]
    const sNan = input.poll()
    expect(Number.isFinite(sNan.x) && Number.isFinite(sNan.y) && Number.isFinite(sNan.z) && Number.isFinite(sNan.w)).toBe(true)
    expect(sNan).toMatchObject({ x: 0, y: 0, z: 0, w: 0 })

    // Abrupt disconnect while holding triggers and Y button zeroes axes cleanly and resets Y edge.
    pads = [makePad({ axes: [0.9, -0.9, 0.8, -0.8], rt: 1, a: true, b: true, y: true })]
    input.poll()
    const prevSpecial = input.state.special
    const oldPad = pads[0]!
    pads = [null]
    win.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: oldPad }))
    const sDisc = input.poll()
    expect(sDisc).toMatchObject({ x: 0, y: 0, z: 0, w: 0, brakes: false, fire: false })

    // Reconnecting and pressing Y triggers a fresh special toggle cleanly.
    pads = [makePad({ y: true })]
    input.poll()
    expect(input.state.special).toBe(!prevSpecial)
  })

  it('clears held Mouse 4/5 air-roll and mouseFire when pointer lock exits without pointerup', () => {
    const doc = new EventTarget() as EventTarget & { hidden: boolean; pointerLockElement: object | null }
    doc.hidden = false
    doc.pointerLockElement = { tagName: 'CANVAS' }
    const win = new EventTarget() as EventTarget & { document: typeof doc }
    win.document = doc
    vi.stubGlobal('navigator', {})
    const input = new Input(win as unknown as Window)
    let clears = 0
    input.onClear(() => { clears++ })

    input.mouseFire = true
    win.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 3, preventDefault: () => {} }))
    expect(input.poll()).toMatchObject({ fire: true, w: -1 })

    // Exiting pointer lock (e.g. Escape) drops mouseFire and Mouse 4/5 roll synchronously.
    doc.pointerLockElement = null
    doc.dispatchEvent(new Event('pointerlockchange'))
    expect(clears).toBe(1)
    expect(input.mouseFire).toBe(false)
    expect(input.state.fire).toBe(false)
    expect(input.state.w).toBe(0)
    expect(input.poll()).toMatchObject({ fire: false, w: 0 })
  })

  it('clears held throttleButtons on suspend/throttleBlocked, ignores non-finite throttle directions, and unbinds listeners on dispose', () => {
    const { win, doc } = makeWindowWithDoc()
    vi.stubGlobal('navigator', {})
    const input = new Input(win)

    // Holding touch throttle across Pause must not leave throttleButtons stuck after resume.
    input.pressThrottle(1, 100)
    expect(input.conflictingThrottle(true, 'KeyR')).toBe(true)
    input.suspended = true
    input.suspended = false
    expect(input.conflictingThrottle(true, 'KeyR')).toBe(false)

    // Same for throttleBlocked (world transition veil).
    input.pressThrottle(-1, 200)
    input.throttleBlocked = true
    input.throttleBlocked = false
    expect(input.conflictingThrottle(true, 'KeyR')).toBe(false)

    // Non-finite or zero directions never poison throttlePresses or throttleButtons.
    input.takeThrottlePresses()
    input.pressThrottle(Number.NaN, 300)
    input.pressThrottle(Number.POSITIVE_INFINITY, 310)
    input.pressThrottle(0, 320)
    input.releaseThrottle(Number.NaN, 330)
    input.throttleEdge('touchUp', Number.NaN, 'press', 340)
    expect(input.takeThrottlePresses()).toBeUndefined()
    expect(input.conflictingThrottle(true, 'KeyR')).toBe(false)

    // dispose() removes all window and document listeners cleanly.
    input.dispose()
    win.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW', repeat: false }))
    win.dispatchEvent(Object.assign(new Event('pointerdown'), { button: 4, preventDefault: () => {} }))
    doc.hidden = true
    doc.dispatchEvent(new Event('visibilitychange'))
    expect(input.poll()).toMatchObject({ y: 0, w: 0 })
  })
})
