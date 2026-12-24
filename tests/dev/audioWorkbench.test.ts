import { afterEach, describe, expect, it, vi } from 'vitest'
import { auditionPresetGrowth, continuousDriveInput, CONTINUOUS_DRIVE_SECONDS, createAuditionMix } from '../../src/dev/theLab/audioWorkbench'
import { masterVolume, musicMuted, musicVolume, muted } from '../../src/audio/params'
import {
  AUDIO_VARIATION_STORAGE_KEY,
  GAMEPLAY_STATES,
  cleanSoundscapeTarget,
  cleanVariationIndex,
  gameplayStateById,
  getSavedVariationIndex,
  getSoundscapeVariation,
  resetSavedVariations,
  setSavedVariationIndex,
} from '../../src/audio/score/soundscapes'

function stubStorage() {
  const store = new Map<string, string>()
  return {
    getItem: (k: string) => store.get(k) ?? null,
    setItem: (k: string, v: string) => { store.set(k, v) },
    removeItem: (k: string) => { store.delete(k) },
    clear: () => { store.clear() },
    get length() { return store.size },
    key: (i: number) => [...store.keys()][i] ?? null,
  } as Storage
}

describe('Solar Audio Lab state presets & variation persistence', () => {
  afterEach(() => {
    vi.unstubAllGlobals()
  })

  it('gives a muted game profile audible Lab levels without changing its preferences', () => {
    const saved = { muted: muted.value, musicMuted: musicMuted.value, master: masterVolume.value, music: musicVolume.value }
    try {
      muted.value = musicMuted.value = true
      masterVolume.value = musicVolume.value = 0
      const mix = createAuditionMix()
      expect(mix.master).toBeGreaterThan(0)
      expect(mix.music).toBeGreaterThan(0)
      expect(mix.scoreSettings).toMatchObject({
        [muted.def.id]: false,
        [musicMuted.def.id]: false,
        [masterVolume.def.id]: mix.master,
        [musicVolume.def.id]: mix.music,
      })
      expect(muted.value).toBe(true)
      expect(musicMuted.value).toBe(true)
      expect(masterVolume.value).toBe(0)
      expect(musicVolume.value).toBe(0)
      masterVolume.value = 0.3
      musicVolume.value = 0.4
      expect(createAuditionMix()).toMatchObject({ master: 0.3, music: 0.4 })
    } finally {
      muted.value = saved.muted
      musicMuted.value = saved.musicMuted
      masterVolume.value = saved.master
      musicVolume.value = saved.music
    }
  })

  it('parks, accelerates, cruises, coasts and stops during Continuous Drive', () => {
    const parked = continuousDriveInput(2)
    const accelerating = continuousDriveInput(5)
    const cruising = continuousDriveInput(7)
    const coasting = continuousDriveInput(61)
    const stopped = continuousDriveInput(62)
    expect(parked).toEqual({ speed: 0, throttle: 0 })
    expect(accelerating.speed).toBeGreaterThan(parked.speed)
    expect(accelerating.throttle).toBeGreaterThan(parked.throttle)
    expect(cruising.speed).toBeGreaterThan(accelerating.speed)
    expect(continuousDriveInput(59)).toEqual(cruising)
    expect(coasting.speed).toBeGreaterThan(stopped.speed)
    expect(coasting.speed).toBeLessThan(cruising.speed)
    expect(coasting.throttle).toBeLessThan(cruising.throttle)
    expect(stopped).toEqual(parked)
    expect(continuousDriveInput(CONTINUOUS_DRIVE_SECONDS)).toEqual(stopped)
  })

  it('opens Parked and Underway at the start of their score and keeps the other preset arcs', () => {
    for (const preset of GAMEPLAY_STATES) {
      if (preset.id === 'calm' || preset.id === 'cruise') {
        expect(auditionPresetGrowth(preset)).toBe(0)
      } else {
        expect(auditionPresetGrowth(preset)).toBe(preset.growth)
      }
    }
  })

  it('covers all gameplay state radio presets with valid physical inputs and clean copy', () => {
    const ids = GAMEPLAY_STATES.map(s => s.id)
    expect(ids).toEqual([
      'calm',
      'cruise',
      'fast',
      'altitude',
      'battle',
      'submerged',
      'lava',
      'hill',
      'contested',
      'night',
      'landmark',
    ])

    const forbiddenDashes = /[\u2013\u2014]|--/
    for (const state of GAMEPLAY_STATES) {
      expect(forbiddenDashes.test(state.label)).toBe(false)
      expect(forbiddenDashes.test(state.description)).toBe(false)
      expect(Number.isFinite(state.speed)).toBe(true)
      expect(Number.isFinite(state.throttle)).toBe(true)
      expect(Number.isFinite(state.clearance)).toBe(true)
      expect(Number.isFinite(state.altitude)).toBe(true)
      expect(Number.isFinite(state.submerged)).toBe(true)
      expect(Number.isFinite(state.lava)).toBe(true)
      expect(Number.isFinite(state.heat)).toBe(true)
      expect(Number.isFinite(state.progress)).toBe(true)
      expect(Number.isFinite(state.wind)).toBe(true)
      expect(Number.isFinite(state.hour)).toBe(true)
      expect(Number.isFinite(state.landmarkDist)).toBe(true)
      expect(Number.isFinite(state.growth)).toBe(true)
    }

    expect(gameplayStateById('altitude').airborne).toBe(true)
    expect(gameplayStateById('altitude').altitude).toBeGreaterThanOrEqual(400)
    expect(gameplayStateById('battle').autoBattle).toBe(true)
    expect(gameplayStateById('submerged').submerged).toBeGreaterThanOrEqual(1)
    expect(gameplayStateById('lava').lava).toBeGreaterThanOrEqual(1)
    expect(gameplayStateById('hill').holding).toBe(true)
    expect(gameplayStateById('contested').contested).toBe(true)
    expect(gameplayStateById('landmark').landmarkDist).toBeLessThan(50)
    expect(gameplayStateById('does-not-exist').id).toBe('calm')
  })

  it('sanitizes targets and persists per-target variation picks safely with or without localStorage', () => {
    expect(cleanSoundscapeTarget('mire')).toBe('swamp')
    expect(cleanSoundscapeTarget('ares')).toBe('ares')
    expect(cleanSoundscapeTarget('unknown-world')).toBe('lobby')

    expect(cleanVariationIndex(-4)).toBe(0)
    expect(cleanVariationIndex(Number.NaN)).toBe(0)
    expect(cleanVariationIndex(2.4)).toBe(2)
    expect(cleanVariationIndex(9)).toBe(3)

    // Without localStorage defined (e.g., Node/SSR): must not throw.
    expect(getSavedVariationIndex('lobby')).toBe(0)
    expect(setSavedVariationIndex('volcanic', 2)).toBe(2)

    const storage = stubStorage()
    vi.stubGlobal('localStorage', storage)

    expect(setSavedVariationIndex('lobby', 1)).toBe(1)
    expect(setSavedVariationIndex('desert', 99)).toBe(3)
    expect(getSavedVariationIndex('lobby')).toBe(1)
    expect(getSavedVariationIndex('desert')).toBe(3)
    expect(getSoundscapeVariation('desert').index).toBe(3)
    expect(storage.getItem(AUDIO_VARIATION_STORAGE_KEY)).toBeTruthy()

    resetSavedVariations()
    expect(getSavedVariationIndex('lobby')).toBe(0)
    expect(getSavedVariationIndex('desert')).toBe(0)
  })
})
