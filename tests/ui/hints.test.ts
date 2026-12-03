import { describe, expect, it } from 'vitest'
import { PlayHints, ZORB_CUE_SECONDS, liftOffHint, wingsHint, type HintState } from '../../src/ui/PlayHints'
import { helpParts, quickHelp, touchHelp, vehicleHelp } from '../../src/ui/VehicleHelp'

const parked: HintState = { kind: 'jet', touch: false, altitude: 0.8, speed: 0, steer: 0, pitch: 1, throttle: 0, hoverMode: true, canLiftOut: false, zorbed: false, zorbAvailable: true }
const run = (hints: PlayHints, seconds: number, state: HintState) => { const out = []; for (let t = 0; t < seconds; t += 0.1) { const h = hints.update(0.1, state); if (h) out.push(h.text) } return out }

describe('jet lift-off', () => {
  it('every jet controls text leads with how to lift off', () => {
    expect(quickHelp('jet')[0]).toMatch(/^Hold E to lift off/)
    expect(vehicleHelp('jet')[0]).toMatch(/^Hold E to lift off/)
    expect(quickHelp('jet', true)[0]).toBe('Hold THR + to lift off')
    expect(touchHelp('jet')).toMatch(/^Hold THR \+ to lift off/)
  })
  it('speaks up after two seconds of W on a parked jet, naming the right control', () => {
    expect(run(new PlayHints(), 1.8, parked)).toEqual([])
    expect(run(new PlayHints(), 2.5, parked)).toEqual(['Hold E to lift off'])
    expect(run(new PlayHints(), 2.5, { ...parked, touch: true })).toEqual(['Hold THR + to lift off'])
    expect(liftOffHint(true).touchAction).toBe('throttleUp')
  })
  it('waits between repeats and gives up after three', () => {
    expect(run(new PlayHints(), 13, parked)).toHaveLength(1)
    expect(run(new PlayHints(), 120, parked)).toHaveLength(3)
  })
  it('stays quiet for a jet that is idle, flying, throttling, or not a jet', () => {
    expect(run(new PlayHints(), 10, { ...parked, pitch: 0 })).toEqual([])
    expect(run(new PlayHints(), 10, { ...parked, altitude: 40 })).toEqual([])
    expect(run(new PlayHints(), 10, { ...parked, hoverMode: false, speed: 60 })).toEqual([])
    expect(run(new PlayHints(), 10, { ...parked, kind: 'buggy' })).toEqual([])
    // The eased throttle a hair above zero, or what the arrival leaves, is not a press.
    expect(run(new PlayHints(), 2.5, { ...parked, throttle: 3e-67 })).toEqual(['Hold E to lift off'])
    expect(run(new PlayHints(), 2.5, { ...parked, throttle: 0.26 })).toEqual(['Hold E to lift off'])
    const hints = new PlayHints()
    run(hints, 1, { ...parked, throttle: 1 })
    expect(run(hints, 3, parked), 'a new stalled takeoff gets help again').toEqual(['Hold E to lift off'])
  })
})

// Bug it catches: a sunk buggy told to open its wings (outdated), nagged over and over, or told
// to use the Zorb in a world that has it off.
describe('out of lava or water', () => {
  const sunk: HintState = { kind: 'buggy', touch: false, altitude: 0, speed: 1, steer: 0, pitch: 1, throttle: 0, hoverMode: true, canLiftOut: true, zorbed: false, zorbAvailable: true }
  it('points at the Zorb, once per sinking, after a splash has passed', () => {
    expect(run(new PlayHints(), 0.5, sunk)).toEqual([])
    const hints = new PlayHints()
    expect(run(hints, 60, sunk)).toEqual(['X: the Zorb floats you out'])
    expect(hints.update(0.1, sunk)?.cue ?? 'none').toBe('none')
    expect(run(new PlayHints(), 2, { ...sunk, touch: true })).toEqual(['The Zorb floats you out'])
    expect(run(new PlayHints(), 30, { ...sunk, canLiftOut: false })).toEqual([])
  })
  it('pulses the Zorb until it is on, the buggy is out, or time runs out', () => {
    const cueAfter = (seconds: number, then: Partial<HintState> = {}) => { const h = new PlayHints(); run(h, 1, sunk); run(h, seconds, { ...sunk, ...then }); return h.zorbCue }
    expect(cueAfter(1)).toBe(true)
    expect(cueAfter(0.1, { zorbed: true, canLiftOut: false })).toBe(false)
    expect(cueAfter(0.1, { canLiftOut: false })).toBe(false)
    expect(cueAfter(ZORB_CUE_SECONDS + 1)).toBe(false)
  })
  it('does not restart for bobbing at the surface, but does for a new sinking', () => {
    const hints = new PlayHints()
    expect(run(hints, 2, sunk)).toHaveLength(1)
    run(hints, 1, { ...sunk, canLiftOut: false })
    expect(run(hints, 2, sunk)).toEqual([])
    run(hints, 5, { ...sunk, canLiftOut: false })
    expect(run(hints, 2, sunk)).toHaveLength(1)
  })
  // Bug it catches: the Zorb prompt in the contextual help vanishing while the buggy is still sunk,
  // or staying once it is out or in the ball.
  it('says what floats it out for the whole sinking, and not after', () => {
    const hints = new PlayHints()
    run(hints, 0.5, sunk); expect(hints.sunk).toBe(null)
    run(hints, ZORB_CUE_SECONDS + 20, sunk); expect(hints.sunk).toBe('zorb')
    run(hints, 0.2, { ...sunk, canLiftOut: false, zorbed: true }); expect(hints.sunk).toBe(null)
    const off = new PlayHints(); run(off, 2, { ...sunk, zorbAvailable: false }); expect(off.sunk).toBe('wings')
  })
  it('names the wings only where the world has the Zorb off', () => {
    const hints = new PlayHints()
    expect(run(hints, 2, { ...sunk, zorbAvailable: false })).toEqual(['Space: wings to lift out'])
    expect(hints.zorbCue).toBe(false)
    expect(wingsHint(true).touchAction).toBe('special')
  })
  it('controls text mentions the zorb ball for every vehicle', () => {
    for (const kind of ['buggy', 'jet', 'hovercraft'] as const) { expect(vehicleHelp(kind).join(' ')).toContain('X: zorb ball'); expect(touchHelp(kind)).toContain('ZORB') }
  })
})


describe('help lines mark what to press', () => {
  it('keys become key glyphs; gear and mode names stay text', () => {
    expect(helpParts('L or click: Plasma Tag')).toEqual([{ keys: 'L or click', text: 'Plasma Tag' }])
    expect(helpParts('W / S: pitch · A / D: bank')).toEqual([{ keys: 'W / S', text: 'pitch' }, { keys: 'A / D', text: 'bank' }])
    expect(helpParts('Grapple: click to launch')).toEqual([{ text: 'Grapple: click to launch' }])
    expect(helpParts('Hold E to lift off · Q: come down')).toEqual([{ text: 'Hold E to lift off' }, { keys: 'Q', text: 'come down' }])
  })
})
