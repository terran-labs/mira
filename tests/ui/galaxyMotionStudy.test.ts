import { describe, expect, it } from 'vitest'
import { LobbyOrbitMotion, orbitalPaths, planetSolarHour } from '../../src/ui/galaxy/Galaxy'
import {
  diveGoal, getMotionStudy, lobbySpinSetting, lobbyWhimsySpinPeriod, LOBBY_MOON_PERIOD, motionArc, MotionStudyAngles,
  resetMotionStudy, setMotionStudyAxis, subscribeMotionStudy,
  type MotionStudySetting,
} from '../../src/ui/galaxy/motionStudy'
import { spinForSolarHour } from '../../src/world/sky/ephemeris'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'
import { planetHourFor } from '../../src/world/linkStart'
import { sunSpatialScale } from '../../src/world/sky/skyParams'

const whimsy: MotionStudySetting = { mode: 'whimsy', rate: 2 }
const clock: MotionStudySetting = { mode: 'world-clock', rate: 1 }

describe('development lobby motion comparison', () => {
  it('gives every lobby primary a distinct default spin and leaves the Moon on its clock', () => {
    const primaries = lobbyOrbitPlanets().filter(planet => !planet.body?.parent)
    const periods = primaries.map(planet => lobbyWhimsySpinPeriod(planet.id))
    expect(periods.every(period => period !== undefined && Number.isFinite(period) && period > 0)).toBe(true)
    expect(new Set(periods).size).toBe(primaries.length)
    for (const planet of primaries) expect(lobbySpinSetting(planet.id, null)).toEqual({ mode: 'whimsy', rate: 1 })
    expect(lobbySpinSetting('moon', null)).toBeNull()
    expect(lobbyWhimsySpinPeriod('moon')).toBeUndefined()
  })

  it('keeps phase on reset and restores the primary’s own default pace', () => {
    const id = 'archipelago', display = new MotionStudyAngles()
    const pace = 2 * Math.PI / lobbyWhimsySpinPeriod(id)!
    const baseline = 0.2, physical = 0.4, step = 1 / 60
    expect(lobbySpinSetting(id, clock)).toBe(clock)
    let angle = display.sample(id, lobbySpinSetting(id, clock), baseline, physical, pace, 0)
    for (let i = 0; i < 300; i++) angle = display.sample(id, clock, baseline, physical, pace, step)
    expect(motionArc(angle, physical)).toBeCloseTo(0, 3)

    const reset = lobbySpinSetting(id, null)
    expect(display.sample(id, reset, baseline, physical, pace, 0)).toBe(angle)
    let previous = angle
    for (let i = 0; i < 120; i++) {
      angle = display.sample(id, reset, baseline, physical, pace, step)
      expect(Math.abs(motionArc(previous, angle))).toBeLessThanOrEqual(pace * step + 1e-12)
      previous = angle
    }
    const next = display.sample(id, reset, baseline, physical, pace, step)
    expect(motionArc(angle, next) / step).toBeCloseTo(pace, 3)
    expect(display.sample(id, reset, baseline, physical, pace, 0, 0)).toBe(baseline)
  })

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

  // #1004: a dive that ends over another hour than the player lands in, snaps to it, or spins the long way round.
  it.each([['a turning world', whimsy], ['the Moon, which has no turn of its own', null]] as const)('ends a dive at the landing hour, eased and the short way round: %s', (_, setting) => {
    const frames = 144, pace = 0.02, from = 0.3
    for (let goal = -3; goal <= 9; goal += 0.5) {
      const display = new MotionStudyAngles()
      const start = display.sample('world', setting, from, from, pace, 0, 1, goal)
      expect(start).toBeCloseTo(from)
      let last = start, turned = 0, steepest = 0
      for (let i = 1; i <= frames; i++) {
        const t = i / frames, weight = 1 - t * t * t * (t * (t * 6 - 15) + 10)
        const angle = display.sample('world', setting, from, from, pace, 1 / 60, weight, goal)
        const step = motionArc(last, angle)
        turned += step; steepest = Math.max(steepest, Math.abs(step)); last = angle
      }
      const whole = Math.abs(motionArc(from, goal)), own = pace * frames / 60 * 2
      expect(Math.abs(motionArc(last, goal))).toBeLessThan(1e-6)
      expect(Math.abs(turned)).toBeLessThanOrEqual(whole + own)
      // The ease's own steepest step is 1.875 of an even one.
      expect(steepest).toBeLessThan((whole + own) * 2 / frames + own / frames)
    }
  })

  it('reads an hour at the landing and the planet’s own hour as the same moment', () => {
    const size = 2048
    for (const x of [-900, 0, 512]) for (const local of [1, 9.5, 20]) {
      const longitude = Math.round(sunSpatialScale.value) * 2 * Math.PI * x / size
      const there = diveGoal({ local }, longitude), planet = diveGoal({ planet: planetHourFor(x, size, local) }, longitude)
      expect(Math.abs(motionArc(there, planet))).toBeLessThan(1e-6)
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

  it('gives the displayed Moon a visible lap and freezes it with the lobby clock', () => {
    const bodies = lobbyOrbitPlanets().map(planet => ({ ...planet.body!, id: planet.id }))
    const moon = bodies.findIndex(body => body.parent !== undefined)
    const time = 270
    const motion = new LobbyOrbitMotion()
    const before = motion.sample(bodies, time, 0, false, true)
    const after = motion.sample(bodies, time + LOBBY_MOON_PERIOD / 4, 4500, false, true)
    const frozen = motion.sample(bodies, time + LOBBY_MOON_PERIOD / 4, 5000, false, true)
    const offset = (places: typeof before) => places[moon].position.map((value, i) => value - places[places[moon].parent!].position[i])
    const a = offset(before), b = offset(after)
    expect(Math.hypot(...b)).toBeCloseTo(Math.hypot(...a), 12)
    expect(Math.hypot(...b.map((value, i) => value - a[i]))).toBeGreaterThan(Math.hypot(...a))
    expect(frozen[moon].position).toEqual(after[moon].position)

    const physical = orbitalPaths(bodies)[moon]
    const tracked = motion.sample(bodies, time, 5001, true, true, (id, phase) =>
      id === bodies[moon].id ? physical.phaseAt!(time) : phase)
    expect(tracked[moon].parent).toBe(before[moon].parent)
    expect(tracked[moon].position).not.toEqual(before[moon].position)
  })
})
