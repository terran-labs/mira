import { describe, expect, it, vi } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { Composer, STEPS_PER_BAR, STEPS_PER_CHORD, STEPS_PER_SECTION, type Mood } from '../../src/audio/score/Composer'
import { SOUNDSCAPE_CATALOG, type SoundscapeLayer, type SoundscapeProfile } from '../../src/audio/score/soundscapes'
import { restMix, worldThemeFor } from '../../src/audio/score/WorldThemes'
import { Score, type ScoreInput } from '../../src/audio/score/Score'

vi.mock('../../src/audio/score/ScoreSynth', () => ({
  ScoreSynth: class {
    play = vi.fn()
    setLevel = vi.fn()
    setLevels = vi.fn()
    constructor(_context: unknown, _output: unknown, readonly lite: boolean, readonly network: boolean) {}
  },
}))

const LAYERS: readonly SoundscapeLayer[] = ['pad', 'drone', 'choir', 'organ', 'sequencer', 'pluck', 'strings', 'bass', 'drums', 'theremin', 'brass', 'bells', 'shimmer', 'air', 'tags', 'weather']
const calm: Mood = { intensity: .06, lift: 0, darkness: .1, triumph: 0, travel: 0 }
const cruise: Mood = { ...calm, travel: 1 }

function still(profile: SoundscapeProfile | null, seed = 1234): Composer {
  const score = new Composer(seed)
  score.allow = role => role === 'still'
  score.setProfile(profile)
  score.cue('still')
  return score
}

function render(score: Composer, mood: Mood, steps = STEPS_PER_SECTION) {
  return Array.from({ length: steps }, () => score.step(mood))
}

describe('a world at rest', () => {
  // Bugs these catch: a world losing its held layers for good once under way, a step in the mix as
  // the vehicle sets off, and one world's resting mix reaching another.
  it('gives every layer back on the road and at a release, without a step', () => {
    for (const id of RECIPE_IDS) for (const profile of SOUNDSCAPE_CATALOG[id]) {
      const world = worldThemeFor(profile)
      for (const layer of LAYERS) {
        expect(restMix(world, layer, 1, 0)).toBe(1)
        expect(restMix(world, layer, 0, 1)).toBe(1)
        if (!world?.rest) expect(restMix(world, layer, 0, 0)).toBe(1)
        for (let travel = 0; travel < 1; travel += 0.01) {
          expect(Math.abs(restMix(world, layer, travel + 0.01, 0) - restMix(world, layer, travel, 0))).toBeLessThan(0.05)
        }
        for (const odd of [NaN, -1, 5, Infinity]) {
          const level = restMix(world, layer, odd, odd)
          expect(level > 0 && level < 2, `${id}/${layer}/${odd}: ${level}`).toBe(true)
        }
      }
    }
    expect(restMix(null, 'pad', 0, 0)).toBe(1)
  })

  it('leaves the tune louder than the held chord where the notes lead', () => {
    for (const id of RECIPE_IDS.filter(id => worldThemeFor(SOUNDSCAPE_CATALOG[id][0])?.rest)) {
      const world = worldThemeFor(SOUNDSCAPE_CATALOG[id][0])
      expect(restMix(world, 'pluck', 0, 0)).toBeGreaterThan(1)
      for (const held of ['pad', 'drone', 'choir', 'organ', 'strings'] as const) expect(restMix(world, held, 0, 0)).toBeLessThan(1)
    }
  })
})

describe('world composition', () => {
  it('repeats the audition opening after a release and identifies written travel breaks and the second pass', () => {
    const profile = SOUNDSCAPE_CATALOG.alpine[0]
    const composer = new Composer(1234, true)
    composer.setProfile(profile)
    composer.cue('still')
    const original = render(composer, calm, STEPS_PER_BAR).map(({ index: _index, ...step }) => step)
    composer.cue('release')
    composer.step(calm)
    composer.cue('still')
    expect(render(composer, calm, STEPS_PER_BAR).map(({ index: _index, ...step }) => step)).toEqual(original)
    expect(composer.worldPhrase).toMatchObject({ form: 'opening', bar: 1, pass: null })
    composer.cue('still')
    const length = worldThemeFor(profile)!.arrangement.length
    const phrases = Array.from({ length: length + 1 }, () => {
      render(composer, cruise, STEPS_PER_BAR)
      return composer.worldPhrase
    })
    expect(phrases[0]).toMatchObject({ form: 'travel', bar: 1, length, pass: 1 })
    expect(phrases.some(phrase => phrase?.break)).toBe(true)
    expect(phrases.at(-1)).toMatchObject({ form: 'travel', bar: 1, length, pass: 2 })
  })

  it('keeps the scheduled phrase hidden until its first step reaches the audio clock', () => {
    const clock = { currentTime: 5, state: 'running' }
    const score = new Score(clock as unknown as BaseAudioContext, {} as AudioNode, 1234, {})
    const input: ScoreInput = { playing: true, profile: SOUNDSCAPE_CATALOG.alpine[0],
      speed: 0, throttle: 0, airborne: false, clearance: 0, altitude: 0, submerged: 0, lava: 0 }
    score.setActive(true)
    score.update(input)
    const play = vi.mocked(score.synth.play)
    expect(score.worldPhrase).toBeNull()
    clock.currentTime = play.mock.calls[0][1]
    const opening = score.worldPhrase
    expect(opening).toMatchObject({ title: 'High Pass', form: 'opening', bar: 1 })
    play.mockClear()
    score.cue('still')
    clock.currentTime += .2
    score.update({ ...input, travelOverride: 1 })
    expect(score.worldPhrase).toBe(opening)
    clock.currentTime = play.mock.calls[0][1]
    expect(score.worldPhrase).toMatchObject({ form: 'travel', bar: 1 })
    score.setActive(false)
    expect(score.worldPhrase).toBeNull()
  })

  it('opens each world with a recognizable phrase at rest in all four profiles', () => {
    const openings = new Set<string>()
    for (const recipe of RECIPE_IDS) {
      const profiles = SOUNDSCAPE_CATALOG[recipe]
      const theme = worldThemeFor(profiles[0])
      expect(theme, recipe).not.toBeNull()
      for (const profile of profiles) {
        expect(worldThemeFor(profile)).toBe(theme)
        const opening = render(still(profile), calm, STEPS_PER_CHORD)
        const notes = opening.flatMap(step =>
          ([['pluck', step.pluck], ['arp', step.arp], ['lead', step.lead],
            ['bell', step.bell], ['brass', step.brass]] as const)
            .flatMap(([voice, note]) => note ? [{ time: step.index, voice, pitch: note.midi }] : []))
        expect(notes.length, profile.name).toBeGreaterThan(1)
        expect(notes[0].time, profile.name).toBeLessThan(STEPS_PER_BAR / 2)
        expect(opening.some(step => step.kick || step.bass || step.hat || step.openHat || step.snare)).toBe(false)
        if (profile.index === 0) {
          openings.add(JSON.stringify(notes.map(({ time, voice, pitch }) => [time, voice, pitch - notes[0].pitch])))
        }
      }
    }
    expect(openings.size).toBe(RECIPE_IDS.length)
  })

  it('adds a world rhythm from travel in the still role and lets it subside on return to rest', () => {
    for (const recipe of RECIPE_IDS) {
      const profile = SOUNDSCAPE_CATALOG[recipe][0]
      const score = still(profile)
      const opening = render(score, calm)
      const moving = render(score, cruise)
      const resting = render(score, calm)
      for (const take of [opening, resting]) {
        expect(take.some(step => step.kick || step.snare || step.hat || step.openHat || step.bass), recipe).toBe(false)
      }
      expect(moving.some(step => step.kick), recipe).toBe(true)
      expect(moving.some(step => step.bass), recipe).toBe(true)
      expect(moving.some(step => step.riser), recipe).toBe(false)
      expect(score.role).toBe('still')
    }
  })

  it('keeps the Moon free of snares and hats through the moving arc', () => {
    const score = new Composer(1234)
    score.setProfile(SOUNDSCAPE_CATALOG.moon[0])
    score.cue('still')
    const steps = render(score, cruise, STEPS_PER_SECTION * 5)
    expect(steps.some(step => step.kick)).toBe(true)
    expect(steps.some(step => step.snare || step.hat || step.openHat)).toBe(false)
    expect(steps.some(step => step.brass)).toBe(true)
  })

  it('gives High Pass a release pulse only while travelling', () => {
    const profile = SOUNDSCAPE_CATALOG.alpine[0]
    const release = (mood: Mood) => {
      const score = new Composer(1234)
      score.setProfile(profile)
      score.cue('release')
      return render(score, mood, STEPS_PER_BAR)
    }
    expect(release(cruise).some(step => step.kick)).toBe(true)
    expect(release(calm).some(step => step.kick)).toBe(false)
  })

  it('varies still sections without losing the opening or its deterministic seed', () => {
    const profile = SOUNDSCAPE_CATALOG.alpine[0]
    const steps = render(still(profile), calm, STEPS_PER_SECTION * 4)
    expect(render(still(profile), calm, steps.length)).toEqual(steps)
    const otherTonics = new Set([41, 114, 249, 714].map(seed => render(still(profile, seed), cruise, 1)[0].chord?.tonic))
    expect(otherTonics.size).toBeGreaterThan(1)
    const sectionAt = (n: number) => steps.slice(n * STEPS_PER_SECTION, (n + 1) * STEPS_PER_SECTION)
    const firstPickup = (section: typeof steps) => section.find(step => step.pluck)?.pluck
    expect(firstPickup(sectionAt(0))).toBeDefined()
    expect(firstPickup(sectionAt(0))).toEqual(firstPickup(sectionAt(1)))
    expect(sectionAt(0).flatMap(step => step.chord?.degree ?? [])).not.toEqual(
      sectionAt(1).flatMap(step => step.chord?.degree ?? []),
    )
  })

  it('develops distinct travelling parts, leaves a pulse break and returns with a different phrase', () => {
    const forms = new Set<string>()
    for (const recipe of RECIPE_IDS) {
      const profile = SOUNDSCAPE_CATALOG[recipe][0]
      const score = still(profile)
      const { arrangement } = worldThemeFor(profile)!
      const bars = Array.from({ length: arrangement.length }, () => render(score, cruise, STEPS_PER_BAR))
      const hasPulse = (bar: ReturnType<typeof render>) => bar.some(step => step.kick || step.bass)
      const breakAt = bars.findIndex((bar, index) => index > 0 && !hasPulse(bar) && bars.slice(index + 1).some(hasPulse))
      expect(breakAt, recipe).toBeGreaterThan(0)
      const texture = (bar: ReturnType<typeof render>) => bar.map(step => [
        Boolean(step.pluck), Boolean(step.arp), Boolean(step.lead), Boolean(step.strings),
        Boolean(step.bell), Boolean(step.brass), Boolean(step.kick),
      ])
      expect(bars.some(bar => bar.some(step => step.arp || step.lead || step.strings || step.bell || step.brass)), recipe).toBe(true)
      expect(texture(bars.slice(breakAt + 1).find(hasPulse)!)).not.toEqual(texture(bars.find(hasPulse)!))
      expect(bars.flat().some(step => step.hat || step.openHat || step.riser), recipe).toBe(false)
      expect(score.role).toBe('still')
      forms.add(JSON.stringify(bars.map(texture)))
      const reprise = bars.map(() => render(score, cruise, STEPS_PER_BAR))
      expect(reprise.map(texture), recipe).not.toEqual(bars.map(texture))
    }
    expect(forms.size).toBe(RECIPE_IDS.length)
  })

  it('gives the parked Moon changing held voicing and Glass Cavern a delayed spatial answer', () => {
    const moon = render(still(SOUNDSCAPE_CATALOG.moon[0]), calm, STEPS_PER_CHORD)
    const openingChord = moon.find(step => step.chord)?.chord?.pad
    expect(openingChord).toBeDefined()
    expect(moon.some(step => step.resolve && step.resolve.some((note, i) => note !== openingChord?.[i]))).toBe(true)
    expect(moon.some(step => step.lead)).toBe(true)
    const cavern = render(still(SOUNDSCAPE_CATALOG.obsidian[0]), calm, STEPS_PER_CHORD)
    expect(cavern.some(step => step.bell && (step.bell.pan ?? 0) < 0)).toBe(true)
    expect(cavern.some(step => step.pluck?.articulation === 'echo' &&
      (step.pluck.pan ?? 0) > 0 && (step.pluck.offset ?? 0) > 0)).toBe(true)
  })

  it('continues through the musical arc at rest without bringing in regular percussion', () => {
    const score = new Composer(1234)
    score.setProfile(SOUNDSCAPE_CATALOG.moon[0])
    score.cue('still')
    const sections = Array.from({ length: 5 }, () => {
      const first = score.step(calm)
      return { role: score.role, steps: [first, ...render(score, calm, STEPS_PER_SECTION - 1)] }
    })
    expect(sections.map(section => section.role)).toEqual(['still', 'build', 'climb', 'release', 'afterglow'])
    const [, build, climb, release] = sections
    expect(build.steps.some(step => step.strings)).toBe(true)
    expect(climb.steps.some(step => step.breath)).toBe(true)
    expect(release.steps.some(step => step.brass)).toBe(true)
    expect(sections.every(section => section.steps.every(step => !step.kick && !step.snare && !step.hat && !step.openHat))).toBe(true)
  })

  it('keeps existing lobby arrangements and the non-biome fallback independent of travel', () => {
    for (const profile of [null, ...SOUNDSCAPE_CATALOG.lobby]) {
      expect(worldThemeFor(profile)).toBeNull()
      expect(render(still(profile), cruise)).toEqual(render(still(profile), calm))
    }
  })
})
