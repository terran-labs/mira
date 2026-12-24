// Issue #972. Bug caught: a laptop with a touchscreen got the phone's thumb buttons, and no cursor capture,
// while it was being played with a mouse and keyboard.
import { describe, expect, it } from 'vitest'
import { watchTouchInUse, type TouchDevice } from '../../src/ui/touchInUse'

function player(device: Partial<TouchDevice>, typing = false) {
  const target = new EventTarget(), abort = new AbortController()
  const state = { inUse: false }
  state.inUse = watchTouchInUse(target, { available: true, coarse: false, fine: false, ...device }, () => typing, inUse => { state.inUse = inUse }, abort.signal)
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
