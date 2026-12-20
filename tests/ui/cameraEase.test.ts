import { describe, expect, it } from 'vitest'
import { c2Omega, c2Redirect, c2Rest, c2Settled, c2SpringStep, type C2State } from '../../src/ui/galaxy/cameraEase'

function simulate(start: C2State, target: number, omega: number, seconds: number, fps: number): C2State[] {
  const frames = Math.round(seconds * fps)
  const dt = 1 / fps
  const trace: C2State[] = [start]
  let cur = start
  for (let i = 0; i < frames; i++) {
    cur = c2SpringStep(cur, target, omega, dt)
    trace.push(cur)
  }
  return trace
}

describe('C2 3-pole critically damped camera spring (#779)', () => {
  it('starts with zero velocity and zero acceleration from rest and reaches exact target with zero overshoot', () => {
    const omega = c2Omega(1.55)
    for (const [from, to] of [[0.35, 0.16], [0.5, 0.74], [-0.2, 1.2], [Math.log(16), Math.log(12)]]) {
      const trace = simulate(c2Rest(from), to, omega, 3.0, 60)
      const dir = Math.sign(to - from)
      // Zero initial velocity and acceleration (C2 smooth takeoff)
      expect(trace[0].velocity).toBe(0)
      expect(trace[0].acceleration).toBe(0)
      // First tiny step moves very gently (small initial slope, no exponential jump)
      const firstFrac = Math.abs(trace[1].value - from) / Math.abs(to - from)
      expect(firstFrac).toBeLessThan(0.002)
      // Strictly monotonic toward target, zero overshoot
      for (let i = 1; i < trace.length; i++) {
        expect((trace[i].value - trace[i - 1].value) * dir).toBeGreaterThanOrEqual(-1e-12)
        expect((to - trace[i].value) * dir).toBeGreaterThanOrEqual(-1e-12)
      }
      // Settles cleanly within 1% by ~1.55s and converges tightly by 2.5s
      const atSettle = trace[Math.round(1.55 * 60)]
      expect(Math.abs(atSettle.value - to) / Math.abs(to - from)).toBeLessThan(0.011)
      expect(c2Settled(trace[trace.length - 1], to, 1e-4, 5e-4)).toBe(true)
    }
  })

  it('is framerate-independent from 7 fps through 240 fps and survives long stalls', () => {
    const omega = c2Omega(1.55)
    const start = c2Rest(0.35)
    const target = 0.16
    const ref = simulate(start, target, omega, 0.8, 240).at(-1)!
    for (const fps of [7, 15, 30, 60, 120]) {
      const steps = Math.round(0.8 * fps)
      const dt = 0.8 / steps
      let cur = start
      for (let i = 0; i < steps; i++) cur = c2SpringStep(cur, target, omega, dt)
      expect(cur.value).toBeCloseTo(ref.value, 10)
      expect(cur.velocity).toBeCloseTo(ref.velocity, 10)
      expect(cur.acceleration).toBeCloseTo(ref.acceleration, 10)
    }
    // Single 250ms stall stays finite and bounded
    const stalled = c2SpringStep(start, target, omega, 0.25)
    expect(Number.isFinite(stalled.value)).toBe(true)
    expect(stalled.value).toBeLessThan(start.value)
    expect(stalled.value).toBeGreaterThan(target)
  })

  it('redirects mid-flight without braking to zero or overshooting the new target', () => {
    const omega = c2Omega(1.55)
    // Mid-glide from 0 toward 1, then retargeted to 0.65 (still ahead) and to 0.1 (reversal)
    const mid = simulate(c2Rest(0), 1, omega, 0.35, 60).at(-1)!
    expect(mid.velocity).toBeGreaterThan(0.5)

    // Same-direction closer target: preserves forward velocity without overshooting 0.65
    const aheadTarget = Math.max(mid.value + 0.15, 0.65)
    const redirectedAhead = c2Redirect(mid, aheadTarget, omega)
    expect(redirectedAhead.velocity).toBeGreaterThan(0)
    const aheadTrace = simulate(redirectedAhead, aheadTarget, omega, 2.5, 60)
    for (const step of aheadTrace) expect(step.value).toBeLessThanOrEqual(aheadTarget + 1e-9)
    expect(c2Settled(aheadTrace.at(-1)!, aheadTarget, 1e-4, 5e-4)).toBe(true)

    // Reversal (closing a card mid-open): preserves live velocity smoothly through turnaround, no overshoot past 0
    const redirectedBack = c2Redirect(mid, 0, omega)
    expect(redirectedBack.velocity).toBe(mid.velocity)
    const backTrace = simulate(redirectedBack, 0, omega, 3.0, 60)
    for (const step of backTrace) expect(step.value).toBeGreaterThanOrEqual(-1e-9)
    expect(c2Settled(backTrace.at(-1)!, 0, 1e-4, 5e-4)).toBe(true)
  })
})
