/** The floating thumb stick's maths: deflection, dead zone, fixed base and drag threshold. */
import { describe, expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'
import { jetDoubleTap, ThrottleLatch } from '../../src/core/ThrottleLatch'
import { TouchControls, bindThrottleButton, DRAG_THRESHOLD, STICK_DEAD_ZONE, isDrag, stickRadius, stickResponse, stickVector } from '../../src/ui/TouchControls'

it('marks only the latched Jet throttle button, including minimum throttle', () => {
  const makeButton = (action: string) => {
    const attrs = new Map<string, string>()
    return {
      dataset: { action }, getAttribute: (name: string) => attrs.get(name) ?? null,
      setAttribute: vi.fn((name: string, value: string) => attrs.set(name, value)),
    }
  }
  const up = makeButton('throttleUp'), down = makeButton('throttleDown')
  const controls: TouchControls = Object.assign(Object.create(TouchControls.prototype), {
    kind: 'jet', active: true, jetThrottleLatch: null, throttleButtons: [up, down], resetters: [],
  })
  const pressed = () => [up.getAttribute('aria-pressed'), down.getAttribute('aria-pressed')]

  controls.setJetThrottleLatch(1)
  expect(pressed()).toEqual(['true', 'false'])
  controls.setJetThrottleLatch(0)
  expect(pressed()).toEqual(['false', 'true'])
  const writes = [up.setAttribute.mock.calls.length, down.setAttribute.mock.calls.length]
  controls.setJetThrottleLatch(0)
  expect([up.setAttribute.mock.calls.length, down.setAttribute.mock.calls.length]).toEqual(writes)
  controls.cancelActive()
  expect(pressed()).toEqual(['false', 'false'])
})

it.each([1, -1] as const)('treats overlapping fingers as one THR press and ignores lost capture after release (%s)', direction => {
  const input = new Input(new EventTarget() as Window)
  const button = Object.assign(new EventTarget(), { setPointerCapture() {} }) as unknown as HTMLButtonElement
  const latch = new ThrottleLatch()
  const reset = bindThrottleButton(button, input, direction, () => true, down => {
    input.external.z = down ? direction : 0
  }, new AbortController().signal, () => true)
  const send = (type: string, pointerId: number) => button.dispatchEvent(Object.assign(new Event(type), { pointerId }))
  const sample = () => latch.apply(input, { ...input.poll() }, true, 1 / 60)
  send('pointerdown', 1); send('pointerdown', 2); send('pointerup', 1); send('lostpointercapture', 1)
  sample()
  expect(input.external.z).toBe(direction)
  expect(latch.value).toBeNull()
  send('pointerup', 2); send('lostpointercapture', 2)
  send('pointerdown', 3); send('pointerup', 3); send('lostpointercapture', 3)
  sample()
  expect(input.external.z).toBe(0)
  expect(latch.value).toBe(direction === 1 ? 1 : 0)
  for (const interrupted of ['pointercancel', 'lostpointercapture', 'reset']) {
    send('pointerdown', 4)
    if (interrupted === 'reset') reset()
    else send(interrupted, 4)
    send('lostpointercapture', 4)
    send('pointerdown', 5); send('pointerup', 5)
    sample()
    expect(latch.value).toBeNull()
    expect(input.external.z).toBe(0)
  }
})

it.each([
  [1, false, false], [-1, false, true], [1, true, true], [-1, true, false],
] as const)('latches the observed Jet touch pair (%s, flight %s, queued %s)', (direction, flight, queued) => {
  const input = new Input(new EventTarget() as Window), latch = new ThrottleLatch()
  const button = Object.assign(new EventTarget(), { setPointerCapture() {} }) as unknown as HTMLButtonElement
  const reset = bindThrottleButton(button, input, direction, () => true, down => {
    input.external.z = down ? direction : 0
  }, new AbortController().signal, () => true)
  input.state.special = flight
  input.sampleTouchDrive(.8, 1)
  const latchedThrottle = direction === 1 ? 1 : flight ? 0 : -1
  // Preserve the proportions of the observed 187 ms press and 165 ms gap if the window is tuned.
  const relative = (ms: number) => 1000 + ms * (jetDoubleTap.value / .3)
  const send = (type: string, timeStamp: number) => {
    const event = Object.assign(new Event(type), { pointerId: 1 })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    button.dispatchEvent(event)
  }
  const frame = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, true, 1 / 60)
    return command
  }

  send('pointerdown', relative(0))
  if (!queued) {
    expect(frame()).toMatchObject({ y: .8, z: direction })
    expect(latch.value).toBeNull()
  }
  send('pointerup', relative(187))
  if (!queued) expect(frame().z).toBe(0)
  send('pointerdown', relative(352))
  if (!queued) {
    expect(frame().z).toBe(latchedThrottle)
    expect(latch.value).toBe(Number(direction > 0))
  }
  send('pointerup', relative(516))
  expect(frame()).toMatchObject({ y: .8, z: latchedThrottle })
  expect(latch.value).toBe(Number(direction > 0))
  send('pointerdown', relative(537)); send('pointerup', relative(577))
  expect(frame().z).toBe(0)
  expect(latch.value).toBeNull()

  const overWindow = Math.ceil(jetDoubleTap.value * 1000) + 1
  const start = relative(577) + overWindow
  // A long hold cannot prime a latch even when the next touch lands immediately after lift.
  send('pointerdown', start)
  send('pointerup', start + overWindow)
  send('pointerdown', start + overWindow + 1)
  expect(frame().z).toBe(direction)
  expect(latch.value).toBeNull()
  reset()
  // A short tap cannot prime a latch past the full gap, either.
  const later = start + 2 * overWindow
  send('pointerdown', later)
  send('pointerup', later + 1)
  send('pointerdown', later + 1 + overWindow)
  expect(frame().z).toBe(direction)
  expect(latch.value).toBeNull()
  reset()
})

it('recognizes two full drive strokes between polls and discards interrupted or late strokes', () => {
  const events = new EventTarget(), lifetime = new AbortController()
  const input = new Input(events as Window), latch = new ThrottleLatch()
  const base = Object.assign(new EventTarget(), {
    style: {}, offsetWidth: 100, classList: { add() {}, remove() {} },
    setPointerCapture() {}, querySelector: () => ({ style: {} }),
  })
  // Install TouchControls' actual stick listeners. Hit testing and layout need a browser.
  const controls = Object.assign(Object.create(TouchControls.prototype), {
    input, active: true, driven: true, kind: 'buggy', resetters: [],
    gestures: { claimed: () => false }, role: () => 'drive', element: { querySelector: () => base },
  })
  const send = (type: string, clientY: number, timeStamp: number) => {
    const event = Object.assign(new Event(type), { pointerType: 'touch', pointerId: 1, clientX: 100, clientY })
    Object.defineProperty(event, 'timeStamp', { value: timeStamp })
    const target = type === 'lostpointercapture' ? base : events
    target.dispatchEvent(event)
  }
  const stroke = (start: number, end = 'pointerup') => {
    send('pointerdown', 100, start)
    send('pointermove', 50, start + 1)
    send(end, 50, start + 2)
  }
  const poll = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, false, 1 / 60)
    return command.y
  }
  try {
    vi.stubGlobal('addEventListener', events.addEventListener.bind(events))
    vi.stubGlobal('document', { querySelector: () => null })
    controls.stick(lifetime.signal)
    stroke(10); send('lostpointercapture', 50, 13); stroke(30)
    expect(input.external.y).toBe(0)
    expect(poll()).toBe(1)
    for (const [start, end] of [[50, 'pointercancel'], [90, 'lostpointercapture']] as const) {
      stroke(start, end); stroke(start + 20)
      expect(poll()).toBe(0)
      expect(latch.value).toBeNull()
    }
    const later = 1000 + jetDoubleTap.value * 1000 + 1
    stroke(1000); stroke(later)
    expect(poll()).toBe(0)
    expect(latch.value).toBeNull()
  } finally { lifetime.abort(); vi.unstubAllGlobals() }
})

describe('touch stick maths', () => {
  it('keeps the permanent stick radius: 0.34 of the base width', () => {
    expect(stickRadius(140)).toBeCloseTo(47.6)
    expect(stickRadius(124)).toBeCloseTo(42.16)
    expect(stickRadius(0)).toBe(0)
  })

  it('maps the finger offset to a deflection inside the unit circle', () => {
    const out = { x: 9, y: 9 }
    expect(stickVector({ x: 100, y: 100 }, 100, 100, 50, out)).toEqual({ x: 0, y: 0 })
    expect(stickVector({ x: 100, y: 100 }, 125, 100, 50, out)).toEqual({ x: 0.5, y: 0 })
    expect(stickVector({ x: 100, y: 100 }, 100, 50, 50, out)).toEqual({ x: 0, y: -1 })
    // Past the radius it is clamped to unit length, keeping the direction.
    stickVector({ x: 0, y: 0 }, 300, 400, 50, out)
    expect(out.x).toBeCloseTo(0.6); expect(out.y).toBeCloseTo(0.8); expect(Math.hypot(out.x, out.y)).toBeCloseTo(1)
  })

  it('writes into the object it is given and survives a zero radius', () => {
    const out = { x: 1, y: 1 }
    expect(stickVector({ x: 0, y: 0 }, 10, 10, 0, out)).toBe(out)
    expect(out).toEqual({ x: 0, y: 0 })
    expect(stickVector({ x: 0, y: 0 }, 10, 10, Number.NaN, out)).toEqual({ x: 0, y: 0 })
  })

  it('zeroes each axis inside the dead zone without rescaling outside it', () => {
    expect(stickResponse(0)).toBe(0)
    expect(stickResponse(STICK_DEAD_ZONE - 0.001)).toBe(0)
    expect(stickResponse(-(STICK_DEAD_ZONE - 0.001))).toBe(0)
    expect(stickResponse(STICK_DEAD_ZONE)).toBe(STICK_DEAD_ZONE)
    expect(stickResponse(-0.5)).toBe(-0.5)
    expect(stickResponse(1)).toBe(1)
  })

  it('keeps the anchor fixed past the rim and returns through the same centre', () => {
    const origin = Object.freeze({ x: 50, y: 80 }), out = { x: 0, y: 0 }
    for (const distance of [40, 120, 1000]) {
      stickVector(origin, 50 + distance, 80, 40, out)
      expect(out).toEqual({ x: 1, y: 0 })
      expect(origin).toEqual({ x: 50, y: 80 })
    }
    stickVector(origin, 50, 80, 40, out)
    expect(out).toEqual({ x: 0, y: 0 })
    stickVector(origin, 10, 80, 40, out)
    expect(out).toEqual({ x: -1, y: 0 })
  })

  it('needs about 8 px of travel before a touch is a drag', () => {
    expect(DRAG_THRESHOLD).toBe(8)
    expect(isDrag(10, 10, 10, 10)).toBe(false)
    expect(isDrag(10, 10, 15, 15)).toBe(false)
    expect(isDrag(10, 10, 18, 10)).toBe(true)
    expect(isDrag(10, 10, 4, 4)).toBe(true)
  })

  it('releases active touch controls when input becomes suspended (e.g. Pause open)', () => {
    const input = new Input(new EventTarget() as Window)
    let resets = 0
    const touch = Object.assign(Object.create(TouchControls.prototype), {
      available: true,
      input,
      wasSuspended: false,
      kind: 'buggy',
      active: true,
      jetThrottleLatch: null,
      throttleButtons: [],
      cordButtons: [],
      tagStick: { held: false },
      lastCord: false,
      lastSpecialPressed: false,
      lastZorbPressed: false,
      syncGearButton() {},
      resetters: [() => { resets++; input.external.x = 0; input.external.y = 0; input.external.brakes = false }],
    }) as TouchControls

    input.external.x = 0.6
    input.external.y = 0.8
    input.external.brakes = true
    touch.update()
    expect(resets).toBe(0)

    input.suspended = true
    touch.update()
    expect(resets).toBe(1)
    expect(input.external.x).toBe(0)
    expect(input.external.y).toBe(0)
    expect(input.external.brakes).toBe(false)

    // Staying suspended does not repeatedly reset every frame.
    touch.update()
    expect(resets).toBe(1)

    // Resuming and pausing again triggers another clean reset.
    input.suspended = false
    touch.update()
    input.suspended = true
    touch.update()
    expect(resets).toBe(2)
  })

  it('releases held BRAKE and FLIP state when setFlipReady hides either button', () => {
    const input = new Input(new EventTarget() as Window)
    const makeBtn = () => {
      const classes = new Set<string>(['held'])
      return {
        hidden: false,
        textContent: '',
        setAttribute() {},
        classList: {
          remove(name: string) { classes.delete(name) },
          contains(name: string) { return classes.has(name) },
        },
      }
    }
    const brakesButton = makeBtn()
    const flipButton = makeBtn()
    flipButton.hidden = true
    let brakeReleases = 0
    let flipReleases = 0
    const buttonReleasers = new Map<unknown, () => void>([
      [brakesButton, () => { brakeReleases++; input.external.brakes = false; brakesButton.classList.remove('held') }],
      [flipButton, () => { flipReleases++; flipButton.classList.remove('held') }],
    ])
    const touch = Object.assign(Object.create(TouchControls.prototype), {
      available: true,
      flipReady: null,
      brakesButton,
      flipButton,
      buttonReleasers,
    }) as TouchControls

    // Holding BRAKE while capsizing must release external.brakes and visual highlight once FLIP replaces BRAKE.
    input.external.brakes = true
    touch.setFlipReady('flip')
    expect(flipButton.textContent).toBe('FLIP')
    expect(brakesButton.hidden).toBe(true)
    expect(flipButton.hidden).toBe(false)
    expect(brakeReleases).toBe(1)
    expect(input.external.brakes).toBe(false)
    expect(brakesButton.classList.contains('held')).toBe(false)

    // Righted in a pocket with no way out, the same button offers the lift (#542).
    touch.setFlipReady('lift')
    expect(flipButton.textContent).toBe('LIFT')
    expect(brakesButton.hidden).toBe(true)

    // Returning upright hides FLIP, restores BRAKE, and clears any held state on FLIP.
    touch.setFlipReady(null)
    expect(flipButton.hidden).toBe(true)
    expect(brakesButton.hidden).toBe(false)
    expect(flipReleases).toBe(1)
    expect(flipButton.classList.contains('held')).toBe(false)
  })

  it('ignores throttle button presses and resets active touch controls while Chat is typing', () => {
    const input = new Input(new EventTarget() as Window)
    const button = new EventTarget() as unknown as HTMLButtonElement
    const abort = new AbortController()
    let heldCount = 0
    bindThrottleButton(button, input, 1, () => true, (down) => { if (down) heldCount++ }, abort.signal)

    input.typing = true
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 1 }))
    expect(heldCount).toBe(0)

    input.typing = false
    button.dispatchEvent(Object.assign(new Event('pointerdown'), { pointerId: 2 }))
    expect(heldCount).toBe(1)
    abort.abort()
  })
})
