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

  it('a Crab Walk search tap yields to manual steering and cannot survive a pause', () => {
    vi.stubGlobal('navigator', {})
    const input = new Input(new EventTarget() as unknown as Window)
    input.tapCrab(1)
    expect(input.poll().w).toBe(1)
    input.external.w = -1
    expect(input.poll().w).toBe(-1)
    input.external.w = 0
    expect(input.poll().w).toBe(0)
    input.tapCrab(-1)
    input.suspended = true
    input.suspended = false
    expect(input.poll().w).toBe(0)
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

  it('maps E and Q to vertical trim while the hovercraft is in sub mode', () => {
    const target = new EventTarget() as unknown as Window
    vi.stubGlobal('navigator', {})
    const input = new Input(target)

    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyE', repeat: false }))
    expect(input.poll().z).toBe(0)
    expect(input.state.w).toBe(1)
    input.hoverSubTrim = true
    expect(input.poll().z).toBe(1)
    expect(input.state.w).toBe(0)

    target.dispatchEvent(Object.assign(new Event('keyup'), { code: 'KeyE' }))
    target.dispatchEvent(Object.assign(new Event('keydown'), { code: 'KeyQ', repeat: false }))
    expect(input.poll().z).toBe(-1)
    expect(input.state.w).toBe(0)
    input.hoverSubTrim = false
    expect(input.poll().z).toBe(0)
    expect(input.state.w).toBe(-1)
  })
})
