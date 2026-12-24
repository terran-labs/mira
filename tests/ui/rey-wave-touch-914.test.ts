/**
 * Rey's wave on touch and gamepad (#914). The bugs these would catch: a WAVE button that does
 * not ask the input for a wave, one that fires while the menus hold the input, a WAVE button
 * offered on a vehicle that cannot wave or inside the Zorb, and a gamepad button that does not
 * wave or that waves again on every frame it is held.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import { Input, PAD_WAVE_BUTTON } from '../../src/core/Input'
import { TouchControls, bindWaveButton } from '../../src/ui/TouchControls'
import { ACCESSORIES, accessoriesOf } from '../../src/vehicles/accessories'
import type { VehicleKind } from '../../src/vehicles'

afterEach(() => { vi.unstubAllGlobals() })

function makeInput(pads: (Gamepad | null)[] = []): Input {
  vi.stubGlobal('navigator', { getGamepads: () => pads })
  return new Input(new EventTarget() as unknown as Window)
}

function fakeButton() {
  const classes = new Set<string>()
  return Object.assign(new EventTarget(), {
    hidden: true,
    classList: { add: (name: string) => { classes.add(name) }, remove: (name: string) => { classes.delete(name) } },
    setPointerCapture() {}, releasePointerCapture() {}, hasPointerCapture: () => false,
  }) as unknown as HTMLElement
}

const pointer = (type: string, pointerId = 1) => Object.assign(new Event(type, { cancelable: true }), { pointerId })

describe('the touch WAVE button', () => {
  it('asks the input for a wave, once per press', () => {
    const input = makeInput()
    const button = fakeButton()
    bindWaveButton(button, input, () => true, new AbortController().signal)
    expect(input.takeWave()).toBe(false)
    button.dispatchEvent(pointer('pointerdown'))
    expect(input.takeWave()).toBe(true)
    expect(input.takeWave()).toBe(false)
    button.dispatchEvent(pointer('pointerup'))
    expect(input.takeWave()).toBe(false)
  })

  it('does nothing while the controls are off or the menus hold the input', () => {
    const input = makeInput()
    const button = fakeButton()
    let enabled = false
    bindWaveButton(button, input, () => enabled, new AbortController().signal)
    button.dispatchEvent(pointer('pointerdown'))
    expect(input.takeWave()).toBe(false)
    enabled = true
    input.suspended = true
    button.dispatchEvent(pointer('pointerdown', 2))
    expect(input.takeWave()).toBe(false)
  })

  it('is offered exactly on the vehicles whose accessories include the wave, and not inside the Zorb', () => {
    const input = makeInput()
    const attrs = new Set<string>()
    const props = new Map<string, string>()
    vi.stubGlobal('document', { documentElement: { dataset: {}, style: { setProperty: (k: string, v: string) => props.set(k, v) } } })
    const wave = fakeButton()
    const controls = Object.assign(Object.create(TouchControls.prototype), {
      input, available: true, active: true, kind: 'buggy', config: 0,
      throttleButtons: [], waveButton: wave,
      element: { dataset: {}, toggleAttribute: (name: string, force?: boolean) => { if (force) attrs.add(name); else attrs.delete(name) } },
      syncHandedness: vi.fn(), reset: vi.fn(),
    }) as TouchControls
    const wavers: string[] = []
    for (const kind of Object.keys(ACCESSORIES) as VehicleKind[]) {
      controls.setVehicleKind(kind)
      const canWave = accessoriesOf(kind).some(accessory => accessory.id === 'wave')
      expect(wave.hidden, kind).toBe(!canWave)
      if (canWave) wavers.push(kind)
    }
    expect(wavers).toContain('rey')

    controls.setVehicleKind('rey')
    expect(wave.hidden).toBe(false)
    // WAVE takes a column of its own, so the buttons already there keep their slots.
    expect(props.get('--thumb-columns')).toBe('3')
    expect(attrs.has('data-wave')).toBe(true)
    input.state.zorb = true
    ;(controls as unknown as { syncWaveButton(): void }).syncWaveButton()
    expect(wave.hidden).toBe(true)
    expect(props.get('--thumb-columns')).toBe('3')
    input.state.zorb = false
    ;(controls as unknown as { syncWaveButton(): void }).syncWaveButton()
    expect(wave.hidden).toBe(false)
  })
})

describe('the gamepad wave button', () => {
  it('asks for one wave per press, not one per frame held', () => {
    const buttons = Array.from({ length: 17 }, () => ({ pressed: false, touched: false, value: 0 }))
    const pad = { id: 'Standard Gamepad', index: 0, connected: true, mapping: 'standard', axes: [0, 0, 0, 0], buttons, timestamp: 100 } as unknown as Gamepad
    const input = makeInput([pad])
    input.poll()
    expect(input.takeWave()).toBe(false)
    buttons[PAD_WAVE_BUTTON].pressed = true
    const state = input.poll()
    expect(input.takeWave()).toBe(true)
    // The button means nothing else in play.
    expect(state.fire || state.brakes || state.special || state.zorb).toBe(false)
    input.poll()
    expect(input.takeWave()).toBe(false)
    buttons[PAD_WAVE_BUTTON].pressed = false
    input.poll()
    buttons[PAD_WAVE_BUTTON].pressed = true
    input.poll()
    expect(input.takeWave()).toBe(true)
  })
})
