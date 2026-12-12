import { afterEach, describe, expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'
import { ThrottleLatch } from '../../src/core/ThrottleLatch'

describe.each([
  ['jet hover', true, false], ['jet flight', true, true],
  ['buggy ground', false, false], ['buggy wings', false, true],
  ['hovercraft', false, false], ['tank', false, false],
] as const)('%s throttle', (_name, jet, special) => {
  it.each(['KeyE', 'KeyQ', 'KeyR', 'KeyF', ...(jet ? ['touch+', 'touch-'] : ['stick+', 'stick-']), 'axis+', 'axis-', 'trigger+', 'trigger-', 'pad+', 'pad-'])('holds and releases %s', code => {
    const target = new EventTarget()
    const input = new Input(target as Window)
    input.state.special = special
    const latch = new ThrottleLatch()
    const up = code === 'KeyE' || code === 'KeyR' || code.endsWith('+')
    const button = { pressed: false, value: 0 }
    const axes = [0, 0, 0, 0]
    const original = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
    Object.defineProperty(navigator, 'getGamepads', {configurable: true, value: () => [{
      connected: true, axes, buttons: { [code.startsWith('trigger') ? (up ? 7 : 6) : (up ? 12 : 13)]: button }
    }]})
    function frame() {
      const command = { ...input.poll() }
      latch.apply(input, command, jet, 1/60)
      return command
    }
    try {
      for (let tap = 0; tap < 2; tap++) {
        if (code.startsWith('Key')) target.dispatchEvent(Object.assign(new Event('keydown'), {code}))
        else if (code.startsWith('touch')) input.pressThrottle(up ? 1 : -1)
        else if (code.startsWith('stick')) input.external.y = up ? 1 : -1
        else if (code.startsWith('axis')) axes[3] = up ? -1 : 1
        else { button.pressed = true; button.value = 1 }
        frame()
        target.dispatchEvent(Object.assign(new Event('keyup'), {code}))
        if (code.startsWith('touch')) input.releaseThrottle(up ? 1 : -1)
        input.external.y = 0
        axes[3] = 0
        button.value = 0
        button.pressed = false
        frame()
      }
      expect(latch.value).toBe(Number(up))
      expect(frame()[jet ? 'z' : 'y']).toBe(up ? 1 : jet && !special ? -1 : 0)
      input.external.brakes = true
      frame()
      expect(latch.value).toBeNull()
    } finally {
      if (original) Object.defineProperty(navigator, 'getGamepads', original)
      else Reflect.deleteProperty(navigator, 'getGamepads')
    }
  })
})

afterEach(() => vi.restoreAllMocks())

function controls(jet = true) {
  const target = new EventTarget(), input = new Input(target as Window), latch = new ThrottleLatch()
  let time = 10
  vi.spyOn(performance, 'now').mockImplementation(() => time)
  const key = (code: string, down: boolean) => {
    const e = Object.assign(new Event(down ? 'keydown' : 'keyup'), { code })
    Object.defineProperty(e, 'timeStamp', { value: time })
    target.dispatchEvent(e)
  }
  const tap = (code: string) => { key(code, true); key(code, false) }
  const frame = () => {
    const command = { ...input.poll() }
    latch.apply(input, command, jet, 1/60)
    return command
  }
  return { target, input, latch, key, tap, frame, wait: (ms: number) => { time += ms } }
}

it('reserves hovercraft strafe keys without changing the throttle latch', () => {
  const { input, latch, key, tap, frame, wait } = controls(false)
  input.hoverStrafeEnabled = true
  key('KeyQ', true)
  tap('KeyR'); wait(50); tap('KeyR')
  expect(frame().y).toBe(1)
  expect(input.hoverStrafeAxis).toBe(-1)
  key('KeyE', true)
  frame()
  expect(input.hoverStrafeAxis).toBe(0)
  expect(latch.value).toBe(1)
  key('KeyQ', false)
  expect(input.hoverStrafeAxis).toBe(1)
  input.hoverSubTrim = true
  expect(frame().z).toBe(1)
  expect(input.hoverStrafeAxis).toBe(0)
  expect(latch.value).toBe(1)
  key('KeyE', false)
  input.hoverSubTrim = false
  expect(input.hoverStrafeAxis).toBe(0)
  tap('KeyQ'); wait(50); tap('KeyQ'); frame()
  expect(latch.value).toBe(1)
  input.hoverStrafeEnabled = false
  tap('KeyQ'); wait(50); tap('KeyQ'); frame()
  expect(latch.value).toBe(0)
})

it('requires two separate short presses of the same control', () => {
  const { input, latch, key, tap, frame, wait } = controls()
  key('KeyE', true); wait(600); key('KeyE', false); tap('KeyE'); frame()
  expect(latch.value).toBeNull()
  wait(600)
  key('KeyE', true); key('KeyE', true); key('KeyR', true); frame()
  expect(latch.value).toBeNull()
  key('KeyR', false); key('KeyE', false)
  tap('KeyE'); tap('KeyR'); frame()
  expect(latch.value).toBeNull()
  input.pressThrottle(1); input.pressThrottle(1); frame()
  expect(latch.value).toBeNull()
  input.releaseThrottle(1); wait(50); input.pressThrottle(1); input.releaseThrottle(1); frame()
  expect(latch.value).toBe(1)
})

it('requires a return near center and ignores resting stick noise', () => {
  const { input, latch, frame } = controls(false)
  const stick = (y: number) => { input.external.y = y; return frame().y }
  for (const level of [.9, .52, .98]) stick(level)
  expect(latch.value).toBeNull()
  for (const level of [.04, .2, .9, .05]) stick(level)
  expect(latch.value).toBe(1)
  expect(stick(-.06)).toBe(1)
  expect(stick(-.42)).toBe(-.42)
  expect(latch.value).toBeNull()
})

it('keeps jet pitch independent and yields to partial manual throttle', () => {
  const { input, latch, frame, tap } = controls()
  tap('KeyE'); tap('KeyE'); frame()
  input.external.y = -.7
  expect(frame()).toMatchObject({ y: -.7, z: 1 })
  input.external.z = -.4
  expect(frame()).toMatchObject({ y: -.7, z: -.4 })
  expect(latch.value).toBeNull()
})

it('a ground drive tap between physics steps cancels cruise', () => {
  const { latch, tap, frame } = controls(false)
  tap('KeyE'); tap('KeyE'); frame()
  expect(latch.value).toBe(1)
  tap('KeyW'); frame()
  expect(latch.value).toBeNull()
})

it.each(['typing', 'suspended', 'throttleBlocked', 'flip', 'special', 'zorb', 'brake', 'swap'] as const)(
  '%s clears earlier presses even between physics steps', reason => {
    const { input, latch, tap, frame } = controls()
    tap('KeyE'); frame()
    if (reason === 'flip') input.requestFlip()
    else if (reason === 'special') { input.pressSpecial(); input.pressSpecial() }
    else if (reason === 'zorb') { input.toggleZorb(); input.toggleZorb() }
    else if (reason === 'brake') tap('ShiftLeft')
    else if (reason === 'swap') input.cancelThrottle()
    else { input[reason] = true; tap('KeyE'); input[reason] = false }
    tap('KeyE'); frame()
    expect(latch.value).toBeNull()
    tap('KeyE'); frame()
    expect(latch.value).toBe(1)
  })

it('keeps jet trigger motion on pitch and reserves throttle holds for separate full strokes', () => {
  const { latch, frame, tap } = controls()
  const buttons = Array.from({ length: 14 }, () => ({ value: 0, pressed: false }))
  const axes = [0, 0, 0, 0]
  vi.stubGlobal('navigator', { getGamepads: () => [{ connected: true, buttons, axes }] })
  try {
    tap('KeyE'); tap('KeyE'); frame()
    axes[1] = -.8
    expect(frame()).toMatchObject({ y: .8, z: 1 })
    buttons[7].value = .45
    expect(frame()).toMatchObject({ y: .45, z: 0 })
    expect(latch.value).toBeNull()
    // Quick keyboard taps cannot take over an already held manual trigger.
    tap('KeyE'); tap('KeyE'); frame()
    expect(latch.value).toBeNull()
    buttons[7].value = buttons[6].value = 1; frame()
    buttons[6].value = 0; frame()
    expect(latch.value).toBeNull()
    buttons[7].value = 0; frame()
    const stroke = () => { buttons[7].value = 1; frame(); buttons[7].value = 0; frame() }
    stroke(); stroke()
    expect(latch.value).toBe(1)
    buttons[1].pressed = true
    frame()
    expect(latch.value).toBeNull()
  } finally { vi.unstubAllGlobals() }
})

it('does not carry an analog stroke held through a modal into the next tap', () => {
  const { input, latch, frame } = controls(false)
  input.external.y = 1; frame()
  input.throttleBlocked = true; frame()
  input.throttleBlocked = false; frame()
  input.external.y = 0; frame()
  input.external.y = 1; frame()
  expect(latch.value).toBeNull()
})

it.each([1, -1])('captures two complete touch drive strokes between polls (%i)', direction => {
  const { input, latch, frame } = controls(false)
  for (const at of [1000, 1150]) {
    input.sampleTouchDrive(direction, at)
    input.sampleTouchDrive(0, at + 40)
  }
  expect(input.external.y).toBe(0)
  frame()
  expect(latch.value).toBe(Number(direction > 0))
})

it('uses pointer timestamps and counts a held stroke only once across polls', () => {
  const { input, latch, frame } = controls(false)
  input.sampleTouchDrive(1, 1000)
  frame(); frame()
  input.sampleTouchDrive(0, 1020)
  input.sampleTouchDrive(1, 1800)
  frame()
  expect(latch.value).toBeNull()
  input.sampleTouchDrive(0, 1820)
  input.sampleTouchDrive(1, 1900)
  expect(frame().y).toBe(1)
  expect(latch.value).toBe(1)
})

it('discards a cancelled pointer stroke before polling', () => {
  const { input, latch, frame } = controls(false)
  input.sampleTouchDrive(1, 1000)
  input.cancelThrottle()
  input.sampleTouchDrive(0, 1020)
  input.sampleTouchDrive(1, 1150)
  input.sampleTouchDrive(0, 1170)
  frame()
  expect(latch.value).toBeNull()
})

it.each(['missing', 'replacement', 'same-slot reconnect'] as const)(
  'clears only pad-owned gestures when the controller is %s', loss => {
    const { target, input, latch, tap, frame } = controls()
    const axes = [0, 0, 0, 0]
    let pad = { connected: true, index: 0, id: 'first', axes, buttons: [] }
    vi.stubGlobal('navigator', { getGamepads: () => pad.connected ? [pad] : [] })
    const stroke = () => { axes[3] = -1; frame(); axes[3] = 0; frame() }
    const lose = () => {
      if (loss === 'missing') { pad.connected = false; frame(); pad.connected = true }
      if (loss === 'replacement') pad = { ...pad, id: pad.id + ' replacement' }
      if (loss === 'same-slot reconnect') {
        target.dispatchEvent(Object.assign(new Event('gamepaddisconnected'), { gamepad: pad }))
        pad = { ...pad }
      }
      frame()
    }
    try {
      stroke(); stroke()
      expect(latch.value).toBe(1)
      lose()
      expect(latch.value).toBeNull()
      stroke(); lose(); stroke()
      expect(latch.value).toBeNull()
      tap('KeyE'); tap('KeyE'); frame(); lose()
      expect(latch.value).toBe(1)
      input.pressThrottle(-1); input.releaseThrottle(-1)
      input.pressThrottle(-1); input.releaseThrottle(-1)
      frame(); lose()
      expect(latch.value).toBe(0)
    } finally { vi.unstubAllGlobals() }
  })
