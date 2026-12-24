/** The horn on touch (#847): a tap on your own vehicle honks; a drag, a hold or a tap elsewhere does not. */
import { describe, expect, it } from 'vitest'
import { DRAG_THRESHOLD } from '../../src/ui/TouchControls'
import { HORN_TAP_MIN_RADIUS, HORN_TAP_MS, isHornTap } from '../../src/ui/hornTap'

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
