import { describe, expect, it } from 'vitest'
import { RECIPE_IDS } from '../../shared/recipes'
import { biomeAmbienceMix } from '../../src/audio/BiomeAmbience'
import { Composer, MODES, STEPS_PER_SECTION } from '../../src/audio/score/Composer'
import {
  SOUNDSCAPE_CATALOG,
  SOUNDSCAPE_TARGETS,
  getSoundscapeVariation,
} from '../../src/audio/score/soundscapes'

function inScale(midi: number, scale: Set<number>): boolean {
  return scale.has(((Math.round(midi) % 12) + 12) % 12)
}

describe('soundscapes catalog & procedural audio invariants', () => {
  it('defines four unique creative variations for the lobby and all ten biomes', () => {
    expect([...SOUNDSCAPE_TARGETS]).toEqual(['lobby', ...RECIPE_IDS])
    const allIds = new Set<string>()
    const forbiddenDashes = /[\u2013\u2014]|--/

    for (const target of SOUNDSCAPE_TARGETS) {
      const variations = SOUNDSCAPE_CATALOG[target]
      expect(variations, target).toHaveLength(4)
      const names = new Set<string>()

      variations.forEach((profile, index) => {
        expect(profile.index).toBe(index)
        expect(allIds.has(profile.id), `duplicate profile id ${profile.id}`).toBe(false)
        allIds.add(profile.id)
        expect(names.has(profile.name), `duplicate profile name ${profile.name} in ${target}`).toBe(false)
        names.add(profile.name)

        expect(MODES).toHaveProperty(profile.calmMode)
        expect(MODES).toHaveProperty(profile.altitudeMode)
        expect(MODES).toHaveProperty(profile.combatMode)

        const [minTempo, maxTempo] = profile.tempoRange
        expect(Number.isFinite(minTempo) && minTempo > 20).toBe(true)
        expect(Number.isFinite(maxTempo) && maxTempo > minTempo).toBe(true)
        expect(Number.isFinite(profile.padCutoffScale) && profile.padCutoffScale > 0).toBe(true)
        expect(Number.isFinite(profile.padQ) && profile.padQ > 0).toBe(true)
        expect(Number.isFinite(profile.hallDecayScale) && profile.hallDecayScale > 0).toBe(true)
        expect(profile.choirFloor).toBeGreaterThanOrEqual(0)
        expect(profile.haloFloor).toBeGreaterThanOrEqual(0)

        expect(forbiddenDashes.test(profile.name)).toBe(false)
        expect(forbiddenDashes.test(profile.tagline)).toBe(false)
        expect(forbiddenDashes.test(profile.description)).toBe(false)
      })
    }

    const solarDrift = getSoundscapeVariation('lobby', 0)
    expect(solarDrift.name).toBe('Solar Drift')
    expect(solarDrift.calmMode).toBe('lydian')
    expect(solarDrift.useSuspensions).toBe(false)
    expect(solarDrift.choirFloor).toBe(0)
    expect(solarDrift.haloFloor).toBe(0)
    expect(getSoundscapeVariation('lobby', 1).lobbyPulse).toBe(true)
  })

  it('keeps all Composer notes in-scale across every profile and mood, and re-harmonizes immediately on switch', () => {
    const moods = [
      { intensity: 0.08, lift: 0, darkness: 0.08, triumph: 0 },
      { intensity: 0.45, lift: 1, darkness: 0.15, triumph: 0.25 },
      { intensity: 0.95, lift: 0.1, darkness: 0.95, triumph: 0 },
    ]

    for (const target of SOUNDSCAPE_TARGETS) {
      for (const profile of SOUNDSCAPE_CATALOG[target]) {
        const composer = new Composer(101)
        composer.allow = () => true
        composer.setProfile(profile)

        for (const mood of moods) {
          let scale = new Set<number>()
          for (let i = 0; i < STEPS_PER_SECTION; i++) {
            const step = composer.step(mood)
            if (step.chord) {
              scale = new Set(MODES[step.chord.mode].map(n => (n + step.chord!.tonic) % 12))
              for (const n of step.chord.pad) expect(inScale(n, scale)).toBe(true)
              expect(inScale(step.chord.root, scale)).toBe(true)
            }
            expect(scale.size).toBeGreaterThan(0)
            if (step.resolve) {
              for (const n of step.resolve) expect(inScale(n, scale)).toBe(true)
            }
            if (step.bass !== undefined) expect(inScale(step.bass.midi, scale)).toBe(true)
            if (step.arp !== undefined) expect(inScale(step.arp.midi, scale)).toBe(true)
            if (step.pluck !== undefined) expect(inScale(step.pluck.midi, scale)).toBe(true)
            if (step.glass !== undefined) expect(inScale(step.glass.midi, scale)).toBe(true)
            if (step.bell !== undefined) expect(inScale(step.bell.midi, scale)).toBe(true)
            if (step.lead !== undefined) expect(inScale(step.lead.midi, scale)).toBe(true)
            if (step.brass !== undefined) expect(inScale(step.brass.midi, scale)).toBe(true)
            if (step.beep !== undefined) expect(inScale(step.beep, scale)).toBe(true)
          }
        }
      }
    }

    const composer = new Composer(202)
    composer.allow = () => true
    composer.setProfile(getSoundscapeVariation('lobby', 0))
    composer.step(moods[0])
    composer.step(moods[0])
    composer.setProfile(getSoundscapeVariation('volcanic', 2))
    const switchedStep = composer.step(moods[0])
    expect(switchedStep.chord).toBeDefined()
  })

  it('computes finite, physically bounded BiomeAmbience mix across lobby, vacuum moon, thin Mars, and underwater', () => {
    for (const target of SOUNDSCAPE_TARGETS) {
      const normal = biomeAmbienceMix(target, 40, 0, 0.4, true, 1)
      const garbage = biomeAmbienceMix(target, Number.NaN, Number.POSITIVE_INFINITY, Number.NEGATIVE_INFINITY, true, 1)
      for (const mix of [normal, garbage]) {
        expect(Number.isFinite(mix.bedGain) && mix.bedGain >= 0).toBe(true)
        expect(Number.isFinite(mix.bodyHz) && mix.bodyHz > 0).toBe(true)
        expect(Number.isFinite(mix.bodyQ) && mix.bodyQ > 0).toBe(true)
        expect(Number.isFinite(mix.shimmerHz) && mix.shimmerHz > 0).toBe(true)
        expect(Number.isFinite(mix.shimmerQ) && mix.shimmerQ > 0).toBe(true)
        expect(Number.isFinite(mix.shimmerGain) && mix.shimmerGain >= 0).toBe(true)
        expect(Number.isFinite(mix.pulseRate) && mix.pulseRate > 0).toBe(true)
        expect(Number.isFinite(mix.pulseDepth) && mix.pulseDepth >= 0).toBe(true)
        expect(Number.isFinite(mix.airTransmission) && mix.airTransmission >= 0 && mix.airTransmission <= 1).toBe(true)
      }
    }

    const lobby = biomeAmbienceMix('lobby', 50, 0, 0.8, true, 1)
    expect(lobby.bedGain).toBe(0)
    expect(lobby.shimmerGain).toBe(0)
    expect(lobby.airTransmission).toBe(0)

    const moon = biomeAmbienceMix('moon', 50, 0, 0.8, true, 1)
    expect(moon.airTransmission).toBeLessThanOrEqual(0.02)

    const mars = biomeAmbienceMix('ares', 50, 0, 0.8, true, 1)
    expect(mars.airTransmission).toBeLessThan(0.5)
    expect(mars.airTransmission).toBeGreaterThan(0.1)

    const dryAlpine = biomeAmbienceMix('alpine', 100, 0, 0.5, true, 1)
    const wetAlpine = biomeAmbienceMix('alpine', 100, 1, 0.5, true, 1)
    expect(dryAlpine.bedGain).toBeGreaterThan(0)
    expect(wetAlpine.bedGain).toBeLessThan(dryAlpine.bedGain * 0.25)
  })
})
