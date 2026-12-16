import { describe, expect, it } from 'vitest'
import { emptyInput, type InputState } from '../../src/core/Input'
import { helpEntries, type HelpState } from '../../src/ui/ContextHelp'
import { PilotingHints } from '../../src/ui/PilotingHints'

const jet: HelpState = { kind: 'jet', touch: false, locked: true, zorbed: false, flight: false,
  canFlip: false, sunk: null, liftOff: false, jetIntro: false }
const rows = (ride: PilotingHints, state: Partial<HelpState> = {}) =>
  helpEntries({ ...jet, ...state, performed: ride.performed })
const learned = (ride: PilotingHints, state?: Partial<HelpState>) =>
  rows(ride, state).filter(row => row.learned).map(row => row.id)

describe('piloting hints for one ride', () => {
  it.each([0, 1] as const)('requires a successful throttle latch (%s) in flight', latch => {
    const ride = new PilotingHints(), flight = { ...emptyInput(), special: true, z: 1 }
    ride.observe('jet', flight, null, false)
    expect(learned(ride, { flight: true })).toEqual([])
    ride.observe('jet', flight, latch, false)
    expect(learned(ride, { flight: true })).toEqual(['jet.throttle'])
    expect(learned(ride, { flight: true, touch: true, jetIntro: true })).toEqual(['jet.touch.0'])
    expect(learned(ride)).toEqual([])
  })
  it.each<[Partial<InputState>, boolean, string]>([
    [{ z: -1 }, false, 'jet.0'], [{ y: 1 }, false, 'jet.1'], [{ x: 1 }, false, 'jet.2'],
    [{ brakes: true }, false, 'jet.3'], [{ y: -1 }, true, 'jet.1'], [{ x: -1 }, true, 'jet.2'],
  ])('hides just the demonstrated keyboard control', (input, flight, row) => {
    const ride = new PilotingHints()
    ride.observe('jet', { ...emptyInput(), ...input, special: flight }, null, false)
    expect(learned(ride, { flight, locked: false })).toEqual([row])
  })
  it('keeps independent hints and Escape in place and restores the rows on the next ride', () => {
    const ride = new PilotingHints(), input = emptyInput()
    ride.observe('jet', input, null, false)
    ride.observe('jet', { ...input, special: true, y: 1 }, null, false)
    expect(learned(ride, { flight: true })).toEqual(['jet.mode'])
    ride.observe('jet', { ...input, special: true, y: -1 }, null, false)
    expect(learned(ride, { flight: true })).toEqual(['jet.pitch', 'jet.mode'])
    expect(learned(ride, { toFly: true })).toEqual(['fly'])
    expect(rows(ride, { flight: true }).map(r => r.id)).toEqual(['jet.throttle','jet.pitch','jet.mode','unlock'])
    ride.reset()
    ride.observe('buggy', input, null, false)
    ride.reset()
    ride.observe('jet', input, null, false)
    expect(learned(ride)).toEqual([])
    expect(learned(ride, { flight: true })).toEqual([])
  })
  it('learns accepted sub controls while keeping the return hint visible', () => {
    const ride = new PilotingHints(), input = emptyInput(), sub = { kind: 'hovercraft', subMode: 'sub' } as const
    ride.observe('hovercraft', input, null, false)
    ride.observe('hovercraft', { ...input, special: true, z: 1 }, null, false)
    expect(learned(ride, sub)).toEqual([])
    ride.observe('hovercraft', input, null, true)
    expect(learned(ride, { ...sub, subMode: 'dive' })).toEqual(['hovercraft.mode'])
    ride.observe('hovercraft', { ...input, z: -1 }, null, true)
    expect(ride.performed.has('trim')).toBe(true)
    // Touch hides the redundant key hint once demonstrated (touch shows on-screen arrow buttons);
    // desktop keeps Surface / dive, and both devices keep the return instruction.
    expect(learned(ride, { ...sub, touch: true })).toEqual(['hovercraft.trim'])
    expect(learned(ride, sub)).toEqual([])
    expect(rows(ride, sub)).toMatchObject([
      { caps: ['E', 'Q'], text: 'Surface / dive' },
      { caps: ['SP'], text: 'Switch to hover', action: 'flight' },
      { caps: ['Esc'], text: 'Unlock controls' },
    ])
    expect(rows(ride, { ...sub, touch: true, locked: false })[1]).toMatchObject({
      caps: ['MODE'], text: 'Switch to hover', action: 'flight',
    })
    expect(rows(ride, { ...sub, subMode: null, flight: true }).map(r => r.id)).toEqual(['unlock'])
    expect(rows(ride, { ...sub, subMode: 'dive' })).toMatchObject([
      { caps: ['SP'], text: 'Switch to sub' },
      { caps: ['Esc'], text: 'Unlock controls' },
    ])
  })
})
