import { describe, expect, it } from 'vitest'
import { LobbyOrbitMotion, orbitalPaths, planetSolarHour } from '../../src/ui/galaxy/Galaxy'
import {
  getMotionStudy, LANDING_LATEST, landingGoal, LandingTurn, lobbySpinSetting, lobbyWhimsySpinPeriod, LOBBY_MOON_PERIOD, motionArc, MotionStudyAngles,
  resetMotionStudy, setMotionStudyAxis, subscribeMotionStudy,
  type MotionStudySetting,
} from '../../src/ui/galaxy/motionStudy'
import { spinForSolarHour } from '../../src/world/sky/ephemeris'
import { localHourAt } from '../../src/world/sky/arrival'
import { solarCoordinates, wrapHour } from '../../src/world/sky/skyMath'
import { lobbyOrbitPlanets } from '../../src/world/planetRecipes'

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

  // Bug: a resumed world's dive ended five hours from the hour the player landed in, because the turn was
  // measured from the pad on the painted map while the player arrives beside the world's base.
  it('shows over the landing, wherever that is, the hour a player standing there has', () => {
    const size = 2048, over = { longitude: 0, latitude: 0 }
    for (const x of [-1000, -449, 0, 43, 779]) for (const scale of [1, 2]) {
      solarCoordinates(x, 120, size, scale, 23, over)
      const shown = (goal: number) => wrapHour((goal + over.longitude) * 12 / Math.PI)
      for (const hour of [0.5, 6.4, 13, 22.5]) {
        const apart = Math.abs(shown(landingGoal({ planet: hour }, over.longitude)) - localHourAt(hour, x, size, scale))
        expect(Math.min(apart, 24 - apart)).toBeLessThan(1e-6)
        expect(shown(landingGoal({ local: hour }, over.longitude))).toBeCloseTo(hour, 6)
      }
    }
  })

  // Bugs: a dive ends over an hour the player does not land in, because a link's hour is only known once
  // its world is the one loaded; or every dive does on a first visit, because the spot it aims at is only
  // known once the game takes its first tick; or the globe jumps on screen when either happens.
  it('ends a dive over the landing hour with no step, whenever that hour and the spot it aims at become known', () => {
    const steps = 240, spin = 0.0007, baseline = 4
    const ease = (p: number) => { const x = Math.min(1, p / 0.75); return 1 - x * x * x * (x * (x * 6 - 15) + 10) }
    for (const goal of [0.1, 2, 3.9, 6]) for (const known of [0, 0.1, 0.2, 0.3, 0.37]) for (const moved of [0, 1, 3, 5]) for (const at of [1 / steps, 0.1, 0.3]) {
      expect(ease(known)).toBeGreaterThanOrEqual(LANDING_LATEST)
      let turn: LandingTurn | null = null, shown: number | undefined, travelled = 0
      const aim = (p: number) => p < at ? goal : goal - moved - 0.0001 * p
      for (let i = 0; i <= steps; i++) {
        const p = i / steps, weight = ease(p), free = 1.3 + spin * i
        const before = baseline + motionArc(baseline, free) * weight
        if (!turn && p >= known) turn = new LandingTurn(before)
        const angle = turn ? turn.angle(aim(p), free, weight) : before
        if (shown !== undefined) {
          const step = motionArc(shown, angle)
          // The ease's own steepest step over half a turn, quicker by the share of it already spent.
          expect(Math.abs(step)).toBeLessThan(Math.PI * 2.5 / steps / LANDING_LATEST + spin)
          travelled += step
        }
        shown = angle
      }
      expect(motionArc(shown!, aim(1))).toBeCloseTo(0, 9)
      if (known === 0 && at === 1 / steps) expect(Math.abs(travelled)).toBeLessThanOrEqual(Math.PI + spin * steps + 0.01)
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
