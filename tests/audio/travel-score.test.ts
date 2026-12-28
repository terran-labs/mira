import { describe, expect, it, vi } from 'vitest'
import { Travel } from '../../src/audio/score/arc'
import type { Step } from '../../src/audio/score/Composer'
import { musicMuted, muted } from '../../src/audio/params'
import { Score, scoreLite, scoreTempo, scoreWeather, type ScoreInput } from '../../src/audio/score/Score'
import { getSoundscapeVariation } from '../../src/audio/score/soundscapes'

vi.mock('../../src/audio/score/ScoreSynth', () => ({
  ScoreSynth: class {
    play = vi.fn()
    setLevel = vi.fn()
    setLevels = vi.fn()
    whistler = vi.fn()
    chorus = vi.fn()
    beginDescent = vi.fn()
    constructor(_context: unknown, _output: unknown, readonly lite: boolean, readonly network: boolean) {}
  },
}))

const stationary: ScoreInput = {
  playing: true,
  profile: getSoundscapeVariation('alpine', 0),
  speed: 0, throttle: 0, airborne: false, clearance: 0, altitude: 0, submerged: 0, lava: 0,
}
const driving: ScoreInput = { ...stationary, speed: 23, throttle: 1 }
const flying: ScoreInput = { ...driving, airborne: true, clearance: 80, altitude: 200, air: 1 }

function setup(settings: Record<string, number | boolean> = {}) {
  const stats = { underrunEvents: 0 }
  const context = { currentTime: 0, playbackStats: stats }
  const score = new Score(context as unknown as BaseAudioContext, {} as AudioNode, 1, settings)
  score.setActive(true)
  function tick(input: ScoreInput, duration = 0.1) {
    for (let elapsed = 0; elapsed < duration - 1e-6; elapsed += 0.1) {
      context.currentTime += 0.1
      score.update(input)
    }
  }
  function notes(): Step[] {
    return vi.mocked(score.synth.play).mock.calls.map(([step]) => step)
  }
  return { score, tick, stats, notes }
}

describe('world travel score', () => {
  // Bug caught: horns that keep time with the music (#1023) missing a sixteenth, or a bar line.
  it('calls out every sixteenth it schedules, in order, with its place in the bar', () => {
    const { score, tick, notes } = setup(), steps: { time: number; seconds: number; position: number }[] = []
    score.onStep = (time, seconds, position) => { steps.push({ time, seconds, position }) }
    tick(driving, 12)
    expect(steps.length).toBeGreaterThan(32); expect(steps).toHaveLength(notes().length)
    for (let i = 1; i < steps.length; i++) {
      expect(steps[i].time).toBeCloseTo(steps[i - 1].time + steps[i - 1].seconds, 6)
      expect(steps[i].position).toBe((steps[i - 1].position + 1) % 16)
    }
    expect(score.degreeHz(7)! / score.degreeHz(0)!).toBeCloseTo(2, 6)
    expect(score.degreeHz(0)!).toBeGreaterThan(261); expect(score.degreeHz(0)!).toBeLessThan(494)
  })

  it('waits for sustained progress, keeps a short rolling coast, and settles at rest', () => {
    const travel = new Travel()
    // Sustained throttle in place and a short start should both leave the quiet arrangement.
    expect(travel.update(8, 0, 1)).toBe(0)
    for (let i = 0; i < 45; i++) expect(travel.update(0.1, 23, 1)).toBe(0)
    let moving = 0
    for (let i = 0; i < 45; i++) moving = travel.update(0.1, 23, 1)
    expect(moving).toBeGreaterThan(0)
    expect(travel.update(0.5, 23, 0)).toBeGreaterThanOrEqual(moving)
    const stopping = travel.update(0.2, 0, 0)
    expect(stopping).toBeGreaterThan(0)
    expect(stopping).toBeLessThan(moving)
    expect(travel.update(20, 0, 0)).toBe(0)
  })

  it('starts the hook quietly and gives sustained Alpine travel melody, bass and drums before the long arc opens', () => {
    const { score, tick, notes } = setup()
    tick(stationary, 2)
    expect(notes().some(step => step.pluck)).toBe(true)
    expect(notes().some(step => step.kick || step.snare || step.hat || step.openHat)).toBe(false)
    vi.mocked(score.synth.play).mockClear()
    tick(driving, 24)
    expect(score.role).toBe('still')
    expect(notes().some(step => step.kick)).toBe(true)
    expect(notes().some(step => step.bass)).toBe(true)
    expect(new Set(notes().flatMap(step => step.lead ? [step.lead.midi] : [])).size).toBeGreaterThan(1)
  })

  it('earns travel again after pause, a world change, or a return from the lobby', () => {
    const { score, tick } = setup()
    tick(driving, 9)
    expect(score.mood.travel).toBeGreaterThan(0)
    score.resetTravel()
    tick(driving)
    expect(score.mood.travel).toBe(0)
    tick(driving, 9)
    expect(score.mood.travel).toBeGreaterThan(0)
    tick({ ...driving, profile: getSoundscapeVariation('moon', 0) })
    expect(score.mood.travel).toBe(0)
    tick(driving, 9)
    tick({ ...driving, playing: false, profile: undefined })
    tick(driving)
    expect(score.mood.travel).toBe(0)
  })

  it('clamps audition travel and ignores it outside playing worlds', () => {
    const { score, tick } = setup()
    tick({ ...stationary, travelOverride: 5 })
    expect(score.mood.travel).toBe(1)
    for (const travelOverride of [-1, NaN, Infinity]) {
      tick({ ...stationary, travelOverride })
      expect(score.mood.travel).toBe(0)
    }
    tick({ ...stationary, playing: false, travelOverride: 1 })
    expect(score.mood.travel).toBe(0)
    tick({ ...stationary, profile: null, travelOverride: 1 })
    expect(score.mood.travel).toBe(0)
    score.setActive(false)
    tick({ ...stationary, travelOverride: 1 })
    expect(score.mood.travel).toBe(0)
  })

  it('reads live Forge tempo and lite settings without changing the shared tier under strain', () => {
    const settings = { [scoreLite.def.id]: false, [scoreTempo.def.id]: 0.8 }
    const initialLite = scoreLite.value
    const { score, tick, stats } = setup(settings)
    expect(score.synth.lite).toBe(false)
    tick(stationary, 10)
    const slower = score.tempo
    settings[scoreTempo.def.id] = 1.2
    for (let i = 0; i < 5; i++) {
      stats.underrunEvents += 3
      tick(stationary, 2.1)
    }
    expect(score.tempo).toBeGreaterThan(slower)
    expect(scoreLite.value).toBe(initialLite)
    expect(score.synth.lite).toBe(false)
  })
})

describe('themed space weather', () => {
  it('stays quiet at rest, while driving and on low bumps', () => {
    const { score, tick } = setup()
    tick(stationary, 30)
    tick(driving, 30)
    tick({ ...flying, clearance: 2 }, 15)
    expect(score.synth.whistler).not.toHaveBeenCalled()
    expect(score.synth.chorus).not.toHaveBeenCalled()
  })

  it('plays once in a long flight, skips flights during cooldown and rearms after landing', () => {
    const { score, tick } = setup()
    tick(stationary)
    tick(flying, 12)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
    tick(stationary)
    tick(flying, 100)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
    tick({ ...flying, clearance: 2 })
    tick(flying, 12)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
    tick(stationary)
    tick(flying, 100)
    expect(score.synth.whistler).toHaveBeenCalledTimes(2)
    expect(score.synth.chorus).not.toHaveBeenCalled()
  })

  it.each([{ air: 0 }, { submerged: 1 }])('skips an invalid flight even after it becomes audible (%j)', input => {
    const { score, tick } = setup()
    tick(stationary)
    tick({ ...flying, ...input }, 12)
    tick(flying, 12)
    expect(score.synth.whistler).not.toHaveBeenCalled()
    tick(stationary)
    tick(flying, 12)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
  })

  it.each([scoreWeather.def.id, musicMuted.def.id, muted.def.id])('does not catch up after toggling %s in flight', id => {
    const enabled = id === scoreWeather.def.id
    const settings = { [id]: !enabled }
    const { score, tick } = setup(settings)
    tick(stationary)
    tick(flying, 12)
    settings[id] = enabled
    tick(flying, 12)
    expect(score.synth.whistler).not.toHaveBeenCalled()
    tick(stationary)
    tick(flying, 12)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
  })

  it('requires a fresh flight after a loading reset, an inactive interval or a profile change', () => {
    const { score, tick } = setup()
    tick(stationary)
    tick(flying)
    score.resetTravel()
    tick(flying, 12)
    tick(stationary)
    score.setActive(false)
    tick(flying, 12)
    score.setActive(true)
    tick(flying, 12)
    tick(stationary)
    tick(flying)
    const moon = { ...flying, profile: getSoundscapeVariation('moon', 0) }
    tick(moon, 12)
    expect(score.synth.whistler).not.toHaveBeenCalled()
    tick({ ...stationary, profile: moon.profile })
    tick(moon, 12)
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
  })

  it('retains the legacy timer when unthemed and keeps telemetry Doppler in themed play', () => {
    const { score, tick } = setup()
    tick({ ...stationary, convoy: [{ distance: 20, pan: 0, closing: 30 }] })
    expect(score.synth.doppler).toBeGreaterThan(1)
    expect(score.synth.whistler).not.toHaveBeenCalled()
    tick({ ...stationary, profile: null })
    expect(score.synth.whistler).toHaveBeenCalledTimes(1)
  })
})
