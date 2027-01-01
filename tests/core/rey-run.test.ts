import { describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'

function keyboard() {
  const doc = Object.assign(new EventTarget(), { hidden: false })
  const target = Object.assign(new EventTarget(), { document: doc })
  const input = new Input(target as unknown as Window)
  input.jumpOnSpace = true
  function key(type: 'keydown' | 'keyup', code: string, time: number, repeat = false) {
    const event = Object.assign(new Event(type), { code, repeat })
    Object.defineProperty(event, 'timeStamp', { value: time })
    target.dispatchEvent(event)
  }
  function tap(time: number, code = 'ShiftLeft') {
    key('keydown', code, time)
    key('keyup', code, time + 60)
  }
  return { target, doc, input, key, tap }
}

describe('Rey run mode', () => {
  it.each(['ShiftLeft', 'ShiftRight'])('locks %s between frames without moving or toggling the board', code => {
    const { input, key, tap } = keyboard()
    tap(0, code)
    tap(160, code)
    expect(input.poll()).toMatchObject({ sprint: true, special: false, brakes: false, y: 0 })
    key('keydown', 'KeyW', 250)
    expect(input.poll()).toMatchObject({ sprint: true, y: 1 })
    tap(300, 'KeyZ')
    expect(input.poll().special).toBe(true)
    tap(400, 'KeyZ')
    expect(input.poll()).toMatchObject({ special: false, sprint: true })
    tap(500, code)
    expect(input.poll().sprint).toBe(false)
    tap(610, code)
    expect(input.poll().sprint).toBe(false)
  })

  it('keeps a hold momentary and ignores repeats, overlapping keys and slow pairs', () => {
    const { input, key, tap } = keyboard()
    tap(0)
    key('keydown', 'ShiftLeft', 120)
    key('keydown', 'ShiftLeft', 180, true)
    expect(input.poll().sprint).toBe(true)
    key('keyup', 'ShiftLeft', 1100)
    tap(1150)
    expect(input.poll().sprint).toBe(false)
    tap(2100)
    expect(input.poll().sprint).toBe(false)
    key('keydown', 'ShiftLeft', 2200)
    tap(2210, 'ShiftRight')
    key('keyup', 'ShiftLeft', 2290)
    expect(input.poll().sprint).toBe(false)
    key('keydown', 'ShiftRight', 2300, true)
    key('keyup', 'ShiftRight', 2350)
    tap(2400)
    expect(input.poll().sprint).toBe(false)
  })

  it.each(['blur', 'hidden', 'menu', 'world', 'vehicle'])('forgets locks and partial taps on %s', reason => {
    const { input, doc, target, tap } = keyboard()
    const reset = () => {
      if (reason === 'blur') target.dispatchEvent(new Event('blur'))
      if (reason === 'hidden') {
        doc.hidden = true
        doc.dispatchEvent(new Event('visibilitychange'))
        doc.hidden = false
      }
      if (reason === 'menu') { input.suspended = true; input.suspended = false }
      if (reason === 'world') input.releaseAll(true)
      if (reason === 'vehicle') { input.jumpOnSpace = false; input.jumpOnSpace = true }
    }
    tap(0)
    reset()
    tap(150)
    expect(input.poll().sprint).toBe(false)
    tap(300, 'ShiftRight')
    expect(input.poll().sprint).toBe(true)
    reset()
    expect(input.poll().sprint).toBe(false)
  })

  it('leaves the shared vehicle brake momentary after switching away from Rey', () => {
    const { input, tap, key } = keyboard()
    tap(0)
    tap(150)
    input.jumpOnSpace = false
    tap(260)
    key('keydown', 'ShiftLeft', 410)
    expect(input.poll()).toMatchObject({ brakes: true, special: false })
    key('keyup', 'ShiftLeft', 470)
    expect(input.poll().brakes).toBe(false)
    expect(input.state.sprint).toBeUndefined()
    input.jumpOnSpace = true
    expect(input.poll().sprint).toBe(false)
  })
})
