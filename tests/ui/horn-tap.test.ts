/** The horn on touch (#847): a tap on your own vehicle honks; a drag, a hold or a tap elsewhere does not. */
import { describe, expect, it } from 'vitest'
import { DRAG_THRESHOLD } from '../../src/ui/TouchControls'
import { HORN_TAP_MIN_RADIUS, HORN_TAP_MS, HornTapFingers, isHornTap } from '../../src/ui/hornTap'

describe('horn tap', () => {
  it('honks for a quick still touch on the vehicle', () => {
    expect(isHornTap(200, 400, 202, 401, 120, 205, 395, 60)).toBe(true)
  })
  // Bug caught: steering, aiming or a camera swing that starts on the vehicle honking every time.
  it('ignores a drag and a hold', () => {
    expect(isHornTap(200, 400, 200 + DRAG_THRESHOLD + 1, 400, 120, 200, 400, 60)).toBe(false)
    expect(isHornTap(200, 400, 200, 400, HORN_TAP_MS + 1, 200, 400, 60)).toBe(false)
  })
  it('ignores a tap off the vehicle, and non-finite input', () => {
    expect(isHornTap(20, 40, 20, 40, 100, 200, 400, 60)).toBe(false)
    expect(isHornTap(Number.NaN, 400, 200, 400, 100, 200, 400, 60)).toBe(false)
    expect(isHornTap(200, 400, 200, 400, Number.NaN, 200, 400, 60)).toBe(false)
  })
  // Bug caught: a distant vehicle a few pixels wide that no thumb can hit.
  it('keeps the target a thumb wide however small the vehicle is drawn', () => {
    expect(isHornTap(200 + HORN_TAP_MIN_RADIUS - 2, 400, 200 + HORN_TAP_MIN_RADIUS - 2, 400, 100, 200, 400, 3)).toBe(true)
    expect(isHornTap(200, 400, 200, 400, 100, 200, 400, Number.NaN)).toBe(true)
  })
})

describe('horn tap fingers', () => {
  // Bug caught: a phone player could not honk while steering, because the steering thumb counted as the first finger.
  it('lets a second finger tap while a thumb has been steering', () => {
    const fingers = new HornTapFingers()
    fingers.press(1, 80, 700, 0, true)
    fingers.press(2, 200, 400, 2000, true)
    expect(fingers.lift(2)).toMatchObject({ x: 200, y: 400, at: 2000 })
    fingers.press(3, 200, 400, 2600, true)
    expect(fingers.lift(3)).not.toBeNull()
    expect(fingers.lift(1)).not.toBeNull()
    expect(fingers.count).toBe(0)
  })
  // Bug caught: a BRAKE press left the count wrong, so the next tap was read as a second finger or honked by mistake.
  it('never honks for a press on a button, and a button press does not disturb the next tap', () => {
    const fingers = new HornTapFingers()
    fingers.press(5, 300, 800, 0, false)
    expect(fingers.lift(5)).toBeNull()
    fingers.press(6, 200, 400, 1000, true)
    expect(fingers.lift(6)).not.toBeNull()
    // A lift with no press before it (the press was missed) is nothing.
    expect(fingers.lift(9)).toBeNull()
    expect(fingers.count).toBe(0)
  })
  // Bug caught: a pinch or a two finger tap on the vehicle honking.
  it('ignores two fingers that land together, whichever lifts first', () => {
    const fingers = new HornTapFingers()
    fingers.press(1, 180, 400, 0, true)
    fingers.press(2, 230, 400, HORN_TAP_MS - 50, true)
    expect(fingers.lift(1)).toBeNull()
    expect(fingers.lift(2)).toBeNull()
  })
  it('ignores a cancelled touch', () => {
    const fingers = new HornTapFingers()
    fingers.press(1, 200, 400, 0, true)
    expect(fingers.lift(1, true)).toBeNull()
  })
})
