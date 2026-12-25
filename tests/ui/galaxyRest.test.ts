import { describe, expect, it } from 'vitest'
import { LOBBY_FOLLOW_RATE, pitchHome, planeShown, REST, REST_LOW, restStep, SWING, swingStep } from '../../src/ui/galaxy/Galaxy'
import { pitchReturn, seatGlideStep, seatOtherTurn, seatTurn, selectSeatAngle, selectSeatEase, selectSeatSpeed } from '../../src/ui/galaxy/cameraRest'

/** Leave a tilt alone for `seconds` at `fps`, counting idle time from `idle`. */
function leave(pitch: number, seconds: number, fps: number, idle = 0): number {
  for (let t = 0; t < seconds - 1e-9; t += 1 / fps) { idle += 1 / fps; pitch = restStep(pitch, idle, 1 / fps) }
  return pitch
}

describe('galaxy resting view', () => {
  it('rests about twenty degrees above the orbital plane', () => {
    expect(REST.pitch * 180 / Math.PI).toBeCloseTo(20, 6)
  })
  it('does nothing until the view has been left alone for a few seconds', () => {
    expect(restStep(1.1, 0, 1 / 30)).toBe(1.1)
    expect(restStep(1.1, REST.after - 0.01, 1 / 30)).toBe(1.1)
    expect(restStep(1.1, REST.after, 1 / 30)).toBeLessThan(1.1)
    expect(leave(1.1, REST.after - 0.1, 30)).toBe(1.1)
  })
  it('then settles slowly, from above or below, without passing the resting tilt', () => {
    for (const start of [1.25, -0.2]) {
      let pitch = start, last = start
      for (let i = 0; i < 30 * 60; i++) {
        pitch = restStep(pitch, REST.after + i / 30, 1 / 30)
        expect((pitch - REST.pitch) * (start - REST.pitch)).toBeGreaterThanOrEqual(0)
        expect(Math.abs(pitch - REST.pitch)).toBeLessThanOrEqual(Math.abs(last - REST.pitch))
        last = pitch
      }
      expect(pitch).toBe(REST.pitch)
    }
    // Slow: a second in, most of the way is still to go; it reads as drifting.
    const second = leave(1.25, 1, 30, REST.after)
    expect((second - REST.pitch) / (1.25 - REST.pitch)).toBeGreaterThan(0.75)
    // A third of a minute in it is within a degree.
    expect(Math.abs(leave(1.25, 20, 30, REST.after) - REST.pitch)).toBeLessThan(Math.PI / 180)
  })
  it('finishes the low-quality tilt within four seconds of settling, even at six frames per second', () => {
    for (const fps of [6, 30, 60]) for (const start of [-0.2, 0.85, 1.25]) {
      let pitch = start
      for (let i = 0; i < fps * 4; i++) pitch = restStep(pitch, REST_LOW.after + i / fps, 1 / fps, REST_LOW)
      expect(pitch).toBe(REST_LOW.pitch)
      expect(restStep(pitch, 100, 1 / fps, REST_LOW)).toBe(pitch)
    }
  })
  it('lands exactly on the resting tilt and stays, so the lobby can go idle', () => {
    const landed = leave(0.9, 90, 30, REST.after)
    expect(landed).toBe(REST.pitch)
    expect(restStep(landed, 1000, 1 / 30)).toBe(REST.pitch)
  })
  it('is the same at 30, 60 and 120 frames a second, and survives a long frame', () => {
    const ends = [30, 60, 120].map(fps => leave(1.0, 3, fps, REST.after))
    for (const end of ends) expect(end).toBeCloseTo(ends[0], 9)
    const long = restStep(1.0, REST.after + 1, 0.25)
    expect(long).toBeGreaterThan(REST.pitch); expect(long).toBeLessThan(1.0)
    expect(restStep(1.0, REST.after + 1, 0)).toBe(1.0)
  })
  it('is cancelled at once by any input: the idle clock starts again and the tilt is left where it is', () => {
    const part = leave(1.1, 3, 30, REST.after)
    expect(part).toBeLessThan(1.1); expect(part).toBeGreaterThan(REST.pitch)
    // Input resets the idle time to nothing: no further movement, and no jump back.
    expect(restStep(part, 0, 1 / 30)).toBe(part)
    expect(leave(part, REST.after - 0.1, 30)).toBe(part)
  })
})

describe('the slow return to the default view', () => {
  it('settles tilt and zoom together in about the return time, from rest, with no overshoot', async () => {
    const { springStep } = await import('../../src/ui/galaxy/Galaxy')
    const { returnOmega } = await import('../../src/ui/galaxy/cameraRest')
    const omega = returnOmega(25), fps = 30
    let pitch = 1.1, pv = 0, zoom = Math.log(30), zv = 0, settledAt = -1
    const target = 20 * Math.PI / 180, home = Math.log(18)
    for (let t = 0; t < 40; t += 1 / fps) {
      ;[pitch, pv] = springStep(pitch, pv, target, omega, 1 / fps)
      ;[zoom, zv] = springStep(zoom, zv, home, omega, 1 / fps)
      expect(pitch).toBeGreaterThanOrEqual(target - 1e-9)
      expect(zoom).toBeGreaterThanOrEqual(home - 1e-9)
      const left = Math.max((pitch - target) / (1.1 - target), (zoom - home) / (Math.log(30) - home))
      if (settledAt < 0 && left < 0.01) settledAt = t
    }
    expect(settledAt).toBeGreaterThan(20); expect(settledAt).toBeLessThan(30)
  })
})

// Bugs caught: after letting go the tilt taking many seconds to come back, or never landing so the
// lobby keeps drawing (the owner, 25 November 2026: "smooth, but much faster than it currently
// does"); the name drawn below the orbits' plane instead of fading. Times come from the registry.
describe('the tilt after letting go', () => {
  it('returns to the resting tilt with the spin-down, and stops within a bound set by its time constant', () => {
    const tau = pitchReturn.value * SWING.coast, dt = 1 / 60
    for (const from of [REST.pitch - 0.6, REST.pitch + 0.4]) {
      let pitch = { aim: from, aimSpeed: 0.9, view: from, viewSpeed: 0 }, yaw = { aim: 0, aimSpeed: 2, view: 0, viewSpeed: 0 }, t = 0
      const done = () => pitch.aim === REST.pitch && pitch.view === REST.pitch && pitch.aimSpeed === 0 && pitch.viewSpeed === 0
      for (; !done() && t < 20 * tau; t += dt) { pitch = swingStep(pitchHome(pitch, dt, REST.pitch, tau), dt, false); yaw = swingStep(yaw, dt, false) }
      expect(done()).toBe(true)
      // It finishes on the order of the spin-down, not the slow idle settle's tens of seconds.
      expect(t).toBeLessThan(20 * tau)
    }
  })
  it('returns from past a tilt limit too, where a drag below the plane leaves it', () => {
    const tau = pitchReturn.value * SWING.coast, dt = 1 / 60, low = -0.2, high = 1.25
    let pitch = { aim: -0.34, aimSpeed: 0, view: -0.34, viewSpeed: 0 }, t = 0
    const done = () => pitch.aim === REST.pitch && pitch.view === REST.pitch && pitch.aimSpeed === 0 && pitch.viewSpeed === 0
    for (; !done() && t < 20 * tau; t += dt) pitch = swingStep(pitchHome(pitch, dt, REST.pitch, tau), dt, false, low, high)
    expect(done()).toBe(true)
  })
  it('fades the name out below the plane and back in above, over its band', () => {
    expect(planeShown(-20, 14)).toBe(1)
    expect(planeShown(20, 14)).toBe(0)
    let last = 1
    for (let d = -20; d <= 20; d += 0.5) { const v = planeShown(d, 14); expect(v).toBeLessThanOrEqual(last); last = v }
  })
})

// The owner, 24 December 2026 (#1030): an open world keeps turning slowly to where it is near the
// camera without standing in front of the Sun, and every transition is extremely slow and smooth.
describe("the slow turn to an open world's seat (#1030)", () => {
  const wrap = (angle: number) => Math.atan2(Math.sin(angle), Math.cos(angle))

  it('goes the shorter way round to one of the two seats, from any bearing', () => {
    for (const seat of [selectSeatAngle.def.min ?? 0.3, selectSeatAngle.value, selectSeatAngle.def.max ?? 1.3]) {
      for (let degrees = -180; degrees <= 180; degrees++) {
        const bearing = degrees * Math.PI / 180, turn = seatTurn(bearing, seat)
        // After the turn the world stands that far round from straight in front of the Sun, on one side or the other.
        expect(Math.abs(Math.abs(wrap(bearing - turn)) - seat)).toBeLessThan(1e-9)
        // No way to either seat is shorter.
        expect(Math.abs(turn)).toBeLessThanOrEqual(Math.min(Math.abs(wrap(bearing - seat)), Math.abs(wrap(bearing + seat))) + 1e-12)
        // The other turn ends at the other seat, on the far side of the Sun line from the first, and is never the shorter one.
        const other = seatOtherTurn(bearing, seat)
        expect(Math.abs(Math.abs(wrap(bearing - other)) - seat)).toBeLessThan(1e-9)
        expect(Math.abs(wrap(wrap(bearing - other) + wrap(bearing - turn)))).toBeLessThan(1e-9)
        expect(Math.abs(other)).toBeGreaterThanOrEqual(Math.abs(turn) - 1e-12)
      }
    }
  })

  it('eases in and out, never turns faster than the worlds, and stops exactly at the seat without passing it', () => {
    const rate = LOBBY_FOLLOW_RATE * selectSeatSpeed.value, ease = selectSeatEase.value, accel = rate / ease
    for (const fps of [120, 60, 20, 6]) for (const start of [-3, -0.4, -0.002, 0.03, 0.75, 2.4]) {
      const dt = 1 / fps
      let remaining = start, speed = 0, t = 0
      while (t < 600 && (remaining !== 0 || speed !== 0)) {
        const step = seatGlideStep(remaining, speed, rate, ease, dt)
        expect(Math.abs(step.speed)).toBeLessThanOrEqual(rate + 1e-12)
        expect(Math.abs(step.speed - speed)).toBeLessThanOrEqual(accel * dt + 1e-12)
        remaining -= step.turn; speed = step.speed; t += dt
        expect(remaining * start).toBeGreaterThanOrEqual(0)
      }
      expect(remaining).toBe(0)
      expect(speed).toBe(0)
      // The time the way takes at the worlds' pace, and the ease at each end.
      expect(t).toBeLessThan(Math.abs(start) / rate + 2 * ease + 2)
    }
  })

  it('turns back smoothly when the seat moves behind it, and does nothing with the turn off', () => {
    const rate = LOBBY_FOLLOW_RATE * selectSeatSpeed.value, ease = selectSeatEase.value, accel = rate / ease, dt = 1 / 60
    // Under way one way at full pace, then asked for a seat the other way (another world opened).
    let remaining = -1, speed = rate, t = 0
    while (t < 600 && (remaining !== 0 || speed !== 0)) {
      const step = seatGlideStep(remaining, speed, rate, ease, dt)
      expect(Math.abs(step.speed)).toBeLessThanOrEqual(rate + 1e-12)
      expect(Math.abs(step.speed - speed)).toBeLessThanOrEqual(accel * dt + 1e-12)
      remaining -= step.turn; speed = step.speed; t += dt
    }
    expect(remaining).toBe(0)
    expect(speed).toBe(0)
    expect(seatGlideStep(1, 0, 0, ease, dt)).toEqual({ turn: 0, speed: 0 })
  })
})
