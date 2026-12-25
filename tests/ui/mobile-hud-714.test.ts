/** Mobile portrait and landscape HUD & modal layout invariants (#714). */
import { describe, expect, it } from 'vitest'
import { Input } from '../../src/core/Input'
import { bindThrottleButton } from '../../src/ui/TouchControls'

describe('mobile HUD and modal invariants (#714)', () => {
  it('bindThrottleButton survives a throwing setPointerCapture without losing input', () => {
    const input = new Input(new EventTarget() as Window)
    const button = Object.assign(new EventTarget(), {
      setPointerCapture() {
        throw new DOMException('No active pointer with the given id is found.', 'InvalidStateError')
      },
    }) as unknown as HTMLButtonElement
    let held = false
    const controller = new AbortController()
    bindThrottleButton(button, input, 1, () => true, down => { held = down }, controller.signal, () => true)

    const downEvent = Object.assign(new Event('pointerdown', { cancelable: true }), { pointerId: 42 })
    expect(() => button.dispatchEvent(downEvent)).not.toThrow()
    expect(held).toBe(true)

    const upEvent = Object.assign(new Event('pointerup', { cancelable: true }), { pointerId: 42 })
    expect(() => button.dispatchEvent(upEvent)).not.toThrow()
    expect(held).toBe(false)
    controller.abort()
  })
})
