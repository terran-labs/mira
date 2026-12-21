/**
 * #505: Pre-entry lobby music keeps advancing while world physics and WebGPU rendering sleep
 * under `deferLobby`, and the lobby ambient score plays its enriched glass/halo voicing cleanly.
 */
import { readFileSync } from 'node:fs'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import { Composer, MODES, STEPS_PER_SECTION } from '../../src/audio/score/Composer'
import { lobbyGlass, lobbyHall, lobbyPad, lobbyShimmer, lobbyStyle } from '../../src/audio/score/Score'
import { getSoundscapeVariation } from '../../src/audio/score/soundscapes'
import { Game } from '../../src/core/Game'
import { lobbyWorldPreload } from '../../src/core/quality'

describe('#505 pre-entry lobby music tick and ambient score', () => {
  afterEach(() => {
    vi.restoreAllMocks()
    params.set(lobbyWorldPreload.def.id, lobbyWorldPreload.def.default)
  })

  it('runs lightweight lobbyUpdate (~15 Hz) during deferLobby with zero physics or world render calls', () => {
    params.set(lobbyWorldPreload.def.id, false)
    let nowMs = 1000
    vi.spyOn(performance, 'now').mockImplementation(() => nowMs)

    const fixedSpy = vi.fn()
    const updateSpy = vi.fn()
    const renderSpy = vi.fn()
    const lobbySpy = vi.fn()

    // Exercise Game's frame()/coveredTickSkipped()/stepLobbyTick() scheduling contract directly.
    const fake = Object.create(Game.prototype) as unknown as {
      canvas: { style: { visibility: string } }
      view: () => 'covered' | 'lobby' | 'playing'
      isPreEntry: () => boolean
      holdDraws: boolean
      startupFrames: number
      quality: { isLoading: boolean }
      startupWarm: boolean
      last: number
      paused: boolean
      lastLobbyTick: number
      lobbyUpdateSystems: { lobbyUpdate: (dt: number) => void }[]
      step: () => void
      frame: () => void
    }
    fake.canvas = { style: { visibility: '' } }
    fake.view = () => 'covered'
    fake.isPreEntry = () => true
    fake.holdDraws = false
    fake.startupFrames = 0
    const finishLobbyLoad = vi.fn(() => { fake.quality.isLoading = false })
    fake.quality = { isLoading: true, finishLobbyLoad } as unknown as { isLoading: boolean }
    fake.startupWarm = false
    fake.last = nowMs
    fake.paused = false
    fake.lastLobbyTick = 0
    fake.lobbyUpdateSystems = [{ lobbyUpdate: lobbySpy }]
    fake.step = () => { fixedSpy(); updateSpy(); renderSpy() }

    // First frame fires immediately; clears startup loading without stepping world simulation (#745).
    fake.frame()
    expect(finishLobbyLoad).toHaveBeenCalledTimes(1)
    expect(fake.quality.isLoading).toBe(false)
    expect(fake.canvas.style.visibility).toBe('hidden')
    expect(lobbySpy).toHaveBeenCalledTimes(1)
    nowMs += 16
    fake.frame()
    nowMs += 16
    fake.frame()
    expect(lobbySpy).toHaveBeenCalledTimes(1)

    // After >= 66 ms (~15 Hz), lobbyUpdate ticks again while physics/render stay strictly at 0.
    nowMs += 40
    fake.frame()
    expect(lobbySpy).toHaveBeenCalledTimes(2)
    expect(fixedSpy).toHaveBeenCalledTimes(0)
    expect(updateSpy).toHaveBeenCalledTimes(0)
    expect(renderSpy).toHaveBeenCalledTimes(0)

    // Paused suppresses lobbyUpdate.
    fake.paused = true
    nowMs += 100
    fake.frame()
    expect(lobbySpy).toHaveBeenCalledTimes(2)
  })

  it('GameAudio.lobbyUpdate advances Score with playing=false and zero physics/terrain reads', () => {
    const scoreUpdate = vi.fn()
    const syncMix = vi.fn()
    const updateSpy = vi.fn()
    const audio = Object.create(GameAudio.prototype) as unknown as {
      context: { currentTime: number }
      disposed: boolean
      paused: boolean
      hushed: boolean
      loadingHolds: number
      enabled: boolean
      mixedFor: boolean
      convoy: boolean
      relief: undefined
      score: { update: (heard: { playing: boolean; speed: number; wind: number }, now: number) => void }
      syncMix: () => void
      update: () => void
      lobbyUpdate: () => void
    }
    audio.context = { currentTime: 4.25 }
    audio.disposed = false
    audio.paused = false
    audio.hushed = false
    audio.loadingHolds = 0
    audio.enabled = false
    audio.mixedFor = true
    audio.convoy = false
    audio.relief = undefined
    audio.score = { update: scoreUpdate }
    audio.syncMix = syncMix
    audio.update = updateSpy

    audio.lobbyUpdate()
    expect(syncMix).toHaveBeenCalledTimes(1)
    expect(scoreUpdate).toHaveBeenCalledTimes(1)
    expect(scoreUpdate.mock.calls[0]![0]).toMatchObject({ playing: false, speed: 0, wind: 0 })
    expect(scoreUpdate.mock.calls[0]![1]).toBe(4.25)
    // Never touches the full play update (no Rapier/terrain/panner reads while in pre-entry lobby).
    expect(updateSpy).toHaveBeenCalledTimes(0)

    // Respects pause/hush holds.
    audio.paused = true
    audio.lobbyUpdate()
    expect(scoreUpdate).toHaveBeenCalledTimes(1)
  })

  it('defaults lobby music to the warm Solar Drift profile and keeps answering glass tones in-mode', () => {
    expect(lobbyStyle.def.default).toBe(0)
    expect(lobbyGlass.def.default).toBeGreaterThan(0.5)
    expect(lobbyShimmer.def.default).toBeGreaterThan(0.1)
    expect(lobbyHall.def.default).toBeGreaterThan(0.8)
    expect(lobbyPad.def.default).toBeGreaterThan(0.5)

    const solarDrift = getSoundscapeVariation('lobby', 0)
    expect(solarDrift.name).toBe('Solar Drift')
    expect(solarDrift.calmMode).toBe('lydian')
    expect(solarDrift.choirFloor).toBe(0)
    expect(solarDrift.haloFloor).toBe(0)

    const classicBeta = getSoundscapeVariation('lobby', 3)
    expect(classicBeta.choirFloor).toBeCloseTo(0.2, 5)
    expect(classicBeta.haloFloor).toBeCloseTo(0.055, 5)

    const composer = new Composer(77)
    composer.setProfile(solarDrift)
    composer.allow = role => role === 'still'
    const mood = { intensity: 0.06, lift: 0, darkness: 0.1, triumph: 0 }
    let scale = new Set<number>()
    let glassCount = 0
    for (let i = 0; i < STEPS_PER_SECTION * 2; i++) {
      const step = composer.step(mood)
      if (step.chord) scale = new Set(MODES[step.chord.mode].map(n => (n + step.chord!.tonic) % 12))
      if (step.glass) {
        glassCount++
        expect(scale.has(((step.glass.midi % 12) + 12) % 12)).toBe(true)
      }
    }
    expect(glassCount).toBeGreaterThanOrEqual(8)

    const synthSource = readFileSync(new URL('../../src/audio/score/ScoreSynth.ts', import.meta.url), 'utf8')
    expect(synthSource).toContain('haloFloor')
    expect(synthSource).toContain('hallDecayScale')
  })
})
