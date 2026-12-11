/**
 * Winching right up to an anchor (issue 530): the shortest cord is 1 m on beta, and the last metres settle.
 * Bugs caught: a vehicle left dangling metres short of the anchor; a short cord that bounces the vehicle
 * against the rock it is hooked to, flings it past the anchor, spikes its pull, or goes non-finite.
 */
import { describe, expect, it } from 'vitest'
import { REEL_CREEP, SHORT_CORD, cordPull, reelSpeedAt, shortCordTuning, shortness, type CordTuning } from '../../src/weapons/bungee/rope'
import { bungeeDamping, bungeeMaxPull, bungeeMinLength, bungeeReelSpeed, bungeeStiffness } from '../../src/weapons/bungee/params'

const DT = 1 / 60
const G = 9.81

/**
 * A vehicle of `mass` on a cord to a ground anchor at 0, one dimension, reeling in throughout. The only friction is
 * a coasting vehicle's rolling resistance (0.35/s, the Omega's coast): a cord that only pulls never stops a vehicle
 * that coasts toward its anchor by itself.
 */
function winch(minLength: number, mass: number, start = 30, seconds = 30) {
  const base: CordTuning = { omega: bungeeStiffness.def.default, zeta: bungeeDamping.def.default, maxAccel: bungeeMaxPull.def.default * G }
  const t: CordTuning = { omega: 0, zeta: 0, maxAccel: 0 }
  let x = start, v = 0, rest = start
  let closest = Infinity, peakAccel = 0, arrivedAt = -1, impact = 0
  const after: number[] = []
  for (let i = 0; i < seconds / DT; i++) {
    shortCordTuning(rest, base, t)
    const length = Math.abs(x)
    // As Bungee.ts does: never wind the stretch past where the pull saturates, and slow over the last metres.
    const deepest = Math.max(minLength, length - (t.maxAccel / (t.omega * t.omega)) * 1.1)
    rest = Math.max(minLength, Math.max(deepest, rest - reelSpeedAt(rest, bungeeReelSpeed.def.default, minLength) * DT))
    const f = cordPull(length, rest, Math.sign(x) * v, mass, t) * -Math.sign(x)
    peakAccel = Math.max(peakAccel, Math.abs(f) / mass)
    v += f / mass * DT; v *= 1 - 0.35 * DT; x += v * DT
    // The rock the anchor is in: the vehicle's nose stops at it.
    if (x < 0) { impact = Math.max(impact, -v); x = 0; v = Math.max(0, v) }
    closest = Math.min(closest, x)
    if (arrivedAt < 0 && x < minLength + 0.6) arrivedAt = i
    if (arrivedAt >= 0) after.push(x)
  }
  return { x, v, closest, peakAccel, after, impact, maxAccel: base.maxAccel }
}

describe('a short grapple cord', () => {
  it('reels in to its shortest on beta, a metre from the anchor', () => {
    expect(bungeeMinLength.def.betaDefault).toBeLessThanOrEqual(1)
    expect(bungeeMinLength.def.min).toBeLessThanOrEqual(bungeeMinLength.def.betaDefault!)
  })

  it.each([30, 120, 600])('winches a vehicle of mass %i right up to the anchor and settles there without a bounce', mass => {
    const min = bungeeMinLength.def.betaDefault!
    const r = winch(min, mass)
    expect([r.x, r.v, r.peakAccel].every(Number.isFinite)).toBe(true)
    // Arrives, close to the shortest cord, and still.
    expect(r.x).toBeLessThan(min + 0.5)
    expect(Math.abs(r.v)).toBeLessThan(0.1)
    // Never slammed into the rock (at most a nudge), never a pull past the cord's cap.
    expect(r.impact).toBeLessThan(1)
    expect(r.peakAccel).toBeLessThanOrEqual(r.maxAccel * 1.5 + 1e-9)
    // Once arrived, no bounce back out: it never swings out by more than 30 cm again.
    expect(Math.max(...r.after)).toBeLessThan(min + 0.6 + 0.3)
  })

  it('damps harder and pulls more gently only when short, and is finite for any rest length', () => {
    const base: CordTuning = { omega: 1.4, zeta: 0.7, maxAccel: 40 }
    const out: CordTuning = { omega: 0, zeta: 0, maxAccel: 0 }
    expect(shortCordTuning(SHORT_CORD, base, out)).toEqual(base)
    expect(shortCordTuning(50, base, out)).toEqual(base)
    const short = { ...shortCordTuning(1, base, out) }
    expect(short.zeta).toBeGreaterThan(1)
    expect(short.maxAccel).toBeLessThan(base.maxAccel)
    expect(reelSpeedAt(1.2, 14, 1)).toBeLessThan(reelSpeedAt(10, 14, 1))
    expect(reelSpeedAt(300, 14, 1)).toBeCloseTo(14, 9)
    expect(reelSpeedAt(1, 14, 1)).toBeCloseTo(REEL_CREEP, 9)
    for (const bad of [NaN, -3, Infinity]) expect([shortness(bad), reelSpeedAt(bad, 14), ...Object.values(shortCordTuning(bad, base, out))].every(Number.isFinite)).toBe(true)
  })
})
