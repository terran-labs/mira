// Counter-steer follow comparison trial (#4). Bugs caught: the trial changing stock behaviour; the
// release response weakening the catch of a growing slide; it steering past straight as a slide
// closes; and any response that leaves a hands-off slide unrecovered on dry ground.
import { afterEach, describe, expect, it } from 'vitest'
import { buggySteerTrial, followTrial, type FollowTrialInput } from '../../src/vehicles/buggySteerTrial'
import { kick, resetParams } from '../vehicles/miraScenarios'

const base: FollowTrialInput = { target: 10, travel: 13, lastTravel: 12, dt: 1 / 50, tau: 0.18, held: 6, grip: 1, follow: 1, dead: 3, max: 22 }

describe('counter-steer follow trial (#4)', () => {
  afterEach(() => { buggySteerTrial.mode = 'stock'; resetParams() })

  it('stock passes the shipped target and smoothing through unchanged', () => {
    expect(followTrial('stock', { ...base, grip: 0.35, lastTravel: 20 })).toEqual({ target: 10, tau: 0.18 })
  })

  it('mild asks a tenth less', () => {
    expect(followTrial('mild', base).target).toBeCloseTo(9)
  })

  it('release keeps the full catch while the slide grows, and unwinds as it closes without passing straight', () => {
    expect(followTrial('release', base).target).toBeCloseTo(10)                  // growing: stock
    const closing = followTrial('release', { ...base, travel: 10, lastTravel: 10.2, target: 7 })
    expect(closing.target).toBeGreaterThan(0)
    expect(closing.target).toBeLessThan(7)                                       // aims ahead of the body
    const crossing = followTrial('release', { ...base, travel: 4, lastTravel: 6, target: 1 })
    expect(crossing.target).toBe(0)                                              // never past straight
    expect(followTrial('release', { ...base, travel: 10, lastTravel: 10.2, target: 7, held: 9 }).tau).toBeLessThan(base.tau)
  })

  it('release asks less on weak grip, no less than 0.6 of it', () => {
    expect(followTrial('release', { ...base, grip: 0.35 }).target).toBeCloseTo(6)
    expect(followTrial('release', { ...base, grip: 0.8 }).target).toBeCloseTo(8)
  })

  it.each(['stock', 'mild', 'release'] as const)('%s: a hands-off 40 degree slide at 45 m/s on dry ground recovers upright', async mode => {
    resetParams()
    buggySteerTrial.mode = mode
    const r = await kick(45, 40, false)
    expect(r.recovered).toBeLessThan(Infinity)
    expect(r.upright).toBeGreaterThan(0.5)
  })
})
