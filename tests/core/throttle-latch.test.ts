import { describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { ThrottleLatch } from '../../src/core/ThrottleLatch'

describe.each([
  ['jet hover', true, false], ['jet flight', true, true],
  ['buggy ground', false, false], ['buggy wings', false, true],
  ['hovercraft', false, false], ['tank', false, false],
] as const)('%s throttle', (_name, jet, special) => {
  it.each(['KeyE', 'KeyQ', 'KeyR', 'KeyF', ...(jet ? ['touch+', 'touch-'] : ['stick+', 'stick-', 'trigger+', 'trigger-']), 'pad+', 'pad-'])('holds and releases %s', code => {
    const target = new EventTarget()
    const input = new Input(target as Window)
    input.state.special = special
    const latch = new ThrottleLatch()
    const up = code === 'KeyE' || code === 'KeyR' || code.endsWith('+')
    const button = { pressed: false, value: 0 }
    const original = Object.getOwnPropertyDescriptor(navigator, 'getGamepads')
    Object.defineProperty(navigator, 'getGamepads', {configurable: true, value: () => [{
      connected: true, axes: [], buttons: { [code.startsWith('trigger') ? (up ? 7 : 6) : (up ? 12 : 13)]: button }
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
        else { button.pressed = true; button.value = 1 }
        frame()
        target.dispatchEvent(Object.assign(new Event('keyup'), {code}))
        input.external.y = 0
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
