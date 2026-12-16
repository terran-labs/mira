import { describe, expect, it } from 'vitest'
import { LobbyOrbitMotion, orbitalPaths, planetSolarHour } from '../../src/ui/galaxy/Galaxy'
import {
  getMotionStudy, motionArc, MotionStudyAngles, resetMotionStudy, setMotionStudyAxis, subscribeMotionStudy,
  type MotionStudySetting,
} from '../../src/ui/galaxy/motionStudy'
import { spinForSolarHour } from '../../src/world/sky/ephemeris'

const whimsy: MotionStudySetting = { mode: 'whimsy', rate: 2 }
const clock: MotionStudySetting = { mode: 'world-clock', rate: 1 }

describe('development lobby motion comparison', () => {
  it('applies and restores an axis across the chosen bodies independently', () => {
    resetMotionStudy()
    let changes = 0
    const stop = subscribeMotionStudy(() => { changes++ })
    try {
      setMotionStudyAxis('alpine', 'spin', { mode: 'world-clock' })
      setMotionStudyAxis(['alpine', 'moon'], 'orbit', { rate: 2 })
      expect(getMotionStudy('alpine', 'spin')).toEqual(clock)
      expect(getMotionStudy('moon', 'spin')).toBeNull()
      expect(getMotionStudy('alpine', 'orbit')).toEqual(whimsy)
      expect(getMotionStudy('moon', 'orbit')).toEqual(whimsy)
      resetMotionStudy(undefined, 'orbit')
      expect(getMotionStudy('moon', 'orbit')).toBeNull()
      expect(getMotionStudy('alpine', 'orbit')).toBeNull()
      expect(getMotionStudy('alpine', 'spin')).toEqual(clock)
      expect(changes).toBe(3)
    } finally {
      stop()
      resetMotionStudy()
    }
  })

  it('keeps a held phase still and rejoins the original motion across the meridian', () => {
    const display = new MotionStudyAngles(), id = 'alpine'
    const old = Math.PI * 2 - 0.06
    const step = 1 / 30
    const started = display.sample(id, whimsy, old, 0, 0.07, step)
    expect(started).toBe(old)
    const moved = display.sample(id, whimsy, old, 0, 0.07, step)
    expect(motionArc(started, moved)).toBeGreaterThan(0)
    expect(display.sample(id, clock, old, 0.5, 0.07, 0)).toBe(moved)

    let previous = moved
    for (let i = 0; i < 240; i++) {
      const angle = display.sample(id, clock, old, 0.5, 0.07, step)
      expect(motionArc(previous, angle)).toBeGreaterThanOrEqual(-0.0001)
      expect(Math.abs(motionArc(previous, angle))).toBeLessThan(0.05)
      previous = angle
    }
    expect(motionArc(previous, 0.5)).toBeCloseTo(0, 4)

    for (let i = 0; i < 240; i++) previous = display.sample(id, null, old, 0.5, 0.07, step)
    expect(motionArc(previous, old)).toBeCloseTo(0, 4)
    expect(display.active).toBe(false)
  })

  it('fades the study phase out during approach and keeps the world solar hour legible on either orbit', () => {
    const display = new MotionStudyAngles()
    display.sample('fire', whimsy, 0.3, 0.7, 0.2, 0)
    let compared = 0.3
    for (let i = 0; i < 60; i++) compared = display.sample('fire', whimsy, 0.3, 0.7, 0.2, 1 / 60)
    const halfway = display.sample('fire', whimsy, 0.3, 0.7, 0.2, 0, 0.5)
    expect(motionArc(0.3, halfway)).toBeCloseTo(motionArc(0.3, compared) / 2)
    expect(display.sample('fire', whimsy, 0.3, 0.7, 0.2, 0, 0)).toBe(0.3)
    for (const position of [[2, 0.2, 1], [-4, 0.4, 2]] as const) {
      expect(planetSolarHour(position, spinForSolarHour(position, 16))).toBeCloseTo(16)
    }
  })

  it('uses the Moon’s own clock phase and keeps its orbit attached to Alpine', () => {
    const bodies = [
      { id: 'alpine', size: 1, heat: 0.45 },
      { id: 'moon', parent: 'alpine', size: 0.42, heat: 0.32 },
    ]
    const time = 270, sky = orbitalPaths(bodies)
    const ordinary = new LobbyOrbitMotion().sample(bodies, time, 0)
    let moonPhase: number | undefined
    const study = new LobbyOrbitMotion().sample(bodies, time, 0, false, false, (id, phase) => {
      if (id !== 'moon') return phase
      moonPhase = phase
      return phase + 0.8
    })
    expect(moonPhase).toBeCloseTo(sky[1].phaseAt!(time))
    expect(study[0].position).toEqual(ordinary[0].position)
    expect(study[1].position).not.toEqual(ordinary[1].position)
    const reach = (positions: typeof study) => Math.hypot(...positions[1].position.map((value, i) => value - positions[0].position[i]))
    expect(reach(study)).toBeCloseTo(reach(ordinary))
    expect(study[1].parent).toBe(0)
    expect(study[0].path).toEqual(ordinary[0].path)
  })
})
