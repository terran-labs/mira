/** The horn on touch (#847, #1039): a finger on your own vehicle holds it; a drag, a pinch or a touch elsewhere does not. */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { DRAG_THRESHOLD } from '../../src/ui/TouchControls'
import { HORN_PAIR_MS, HORN_REST_MS, HORN_SLIDE, HORN_TAP_MIN_RADIUS, HornTouch, onHornTarget } from '../../src/ui/hornTap'

describe('horn target', () => {
  // Bug caught: a distant vehicle a few pixels wide that no thumb can hit.
  it('is the vehicle as drawn, and a thumb wide however small that is', () => {
    expect(onHornTarget(200, 400, 205, 395, 60)).toBe(true)
    expect(onHornTarget(20, 40, 200, 400, 60)).toBe(false)
    expect(onHornTarget(200 + HORN_TAP_MIN_RADIUS - 2, 400, 200, 400, 3)).toBe(true)
    expect(onHornTarget(200, 400, 200, 400, Number.NaN)).toBe(true)
    expect(onHornTarget(Number.NaN, 400, 200, 400, 60)).toBe(false)
  })
})

describe('a finger on the vehicle', () => {
  const said: string[] = []
  let allowed = true, touch: HornTouch
  const wait = (ms: number) => { vi.advanceTimersByTime(ms) }
  /** The vehicle is drawn 60 px wide around (200, 400). */
  const land = (id: number, x = 200, y = 400, canvas = true) => touch.press(id, x, y, Date.now(), canvas)
  beforeEach(() => {
    vi.useFakeTimers(); said.length = 0; allowed = true
    touch = new HornTouch((x, y) => allowed && onHornTarget(x, y, 200, 400, 60), down => said.push(down ? 'on' : 'off'))
  })
  afterEach(() => { vi.useRealTimers() })

  // Bug caught: a fixed toot however long the finger stays (the owner, 24 December 2026).
  it('sounds the horn until it lifts', () => {
    land(1); wait(3000)
    expect(said).toEqual(['on'])
    touch.lift(1, 200, 400)
    expect(said).toEqual(['on', 'off'])
  })
  it('gives a quick tap one toot, as it lifts', () => {
    land(1); wait(HORN_REST_MS - 40)
    expect(said).toEqual([])
    touch.lift(1, 202, 401)
    expect(said).toEqual(['on', 'off'])
    wait(1000)
    expect(said).toHaveLength(2)
  })
  // Bug caught: steering, aiming or a camera swing that starts on the vehicle honking every time.
  it('is a drag, not a honk, if it moves off at once', () => {
    land(1); wait(40); touch.move(1, 200 + DRAG_THRESHOLD + 1, 400); wait(1000); touch.lift(1, 300, 400)
    land(2); touch.lift(2, 200 + DRAG_THRESHOLD + 1, 400)
    expect(said).toEqual([])
  })
  // Bug caught: a thumb that rests on the vehicle, then steers, honking at the whole room while it
  // does; and a horn cut off by the thumb's own tremble.
  it('goes on through a tremble and ends when the finger begins to steer', () => {
    land(1); wait(500)
    touch.move(1, 200 + HORN_SLIDE - 2, 400); touch.move(1, 203, 398)
    expect(said).toEqual(['on'])
    touch.move(1, 200 + HORN_SLIDE + 2, 400) // Still over the vehicle, 60 px wide.
    expect(said).toEqual(['on', 'off'])
    touch.move(1, 200, 400); touch.lift(1, 200, 400)
    expect(said).toHaveLength(2)
  })
  it('ends when the touch is taken away, by the system or by another window', () => {
    land(1); wait(500); touch.lift(1, 200, 400, true)
    land(2); wait(500); touch.reset()
    expect(said).toEqual(['on', 'off', 'on', 'off'])
    land(3); touch.lift(3, 200, 400, true); wait(500)
    expect(said).toHaveLength(4)
  })
  it('is nothing off the vehicle, or while no horn may sound', () => {
    land(1, 20, 40); wait(500); touch.lift(1, 20, 40)
    allowed = false; land(2); wait(500); touch.lift(2, 200, 400)
    expect(said).toEqual([])
  })
  // Bug caught: a phone player could not honk while steering, because the steering thumb counted as the first finger.
  it('honks while a thumb has been steering', () => {
    land(1, 80, 700); wait(2000)
    land(2); wait(500)
    expect(said).toEqual(['on'])
    touch.lift(1, 80, 700)
    expect(said).toEqual(['on'])
    touch.lift(2, 200, 400)
    expect(said).toEqual(['on', 'off'])
  })
  // Bug caught: a BRAKE press read as a second finger, or honking by mistake on the next touch.
  it('is not disturbed by a press on a button', () => {
    land(5, 300, 800, false); wait(100); touch.lift(5, 300, 800); wait(500)
    expect(said).toEqual([])
    land(6); touch.lift(6, 200, 400)
    touch.lift(9, 200, 400) // A lift whose press was missed is nothing.
    expect(said).toEqual(['on', 'off'])
  })
  // Bug caught: a pinch or a two finger tap on the vehicle honking on and on.
  it('is not a honk when two land together, whichever lifts first', () => {
    land(1, 180); wait(60); land(2, 230); wait(1000)
    touch.lift(1, 180, 400); touch.lift(2, 230, 400)
    expect(said).toEqual([])
    land(1, 180); wait(HORN_PAIR_MS - 50); land(2, 230)
    expect(said).toEqual(['on', 'off'])
  })
  // Bug caught: a lift the page never heard leaving the horn on, or dead until a reload.
  it('starts afresh when the same finger lands again', () => {
    land(1); wait(500); land(1); wait(500)
    expect(said).toEqual(['on', 'off', 'on'])
  })
})
