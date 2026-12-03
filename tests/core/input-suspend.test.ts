import { afterEach, describe, expect, it, vi } from 'vitest'
import { Input } from '../../src/core/Input'

describe('Input suspend and key retention', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('clears held fire keys and mouse fire when suspended so resuming needs a fresh press', () => {
    const target = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    const input = new Input(target)

    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyL', repeat: false }))
    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'Enter', repeat: false }))
    input.mouseFire = true
    expect(input.poll().fire).toBe(true)

    input.suspended = true
    expect(input.poll().fire).toBe(false)

    // Still physically held before keyup: resuming must not fire again without a fresh keydown.
    input.suspended = false
    expect(input.poll().fire).toBe(false)

    target.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyL' }))
    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyL', repeat: false }))
    expect(input.poll().fire).toBe(true)
  })

  it('keeps held drive keys active across suspend and resume', () => {
    const target = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    const input = new Input(target)

    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyW', repeat: false }))
    expect(input.poll().y).toBe(1)

    input.suspended = true
    expect(input.poll().y).toBe(0)

    input.suspended = false
    expect(input.poll().y).toBe(1)
  })
})
