import { describe, expect, it, vi } from 'vitest'
import { Travel } from '../../src/audio/score/arc'
import type { Step } from '../../src/audio/score/Composer'
import { Score, scoreLite, scoreTempo, type ScoreInput } from '../../src/audio/score/Score'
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

  it('starts the hook at rest and schedules drums and bass while the score is still in its opening section', () => {
    const { score, tick, notes } = setup()
    tick(stationary, 2)
    expect(notes().some(step => step.pluck)).toBe(true)
    expect(notes().some(step => step.kick)).toBe(false)
    vi.mocked(score.synth.play).mockClear()
    tick(driving, 10)
    expect(score.role).toBe('still')
    expect(notes().some(step => step.kick)).toBe(true)
    expect(notes().some(step => step.bass)).toBe(true)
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
