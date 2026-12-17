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
  }, new AbortController().signal)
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
})
