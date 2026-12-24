import { afterEach, describe, expect, it, vi } from 'vitest'
import { params } from '../../shared/params'
import { GameAudio } from '../../src/audio'
import * as cues from '../../src/audio/Cues'
import { motionMix, rollingDetail, type MotionAudio } from '../../src/audio/Engine'
import { dirtVolume, effectsVolume } from '../../src/audio/params'
import type { AudioTerrain } from '../../src/audio/WorldAudio'
import type { Vehicle } from '../../src/vehicles/Vehicle'
import type { SurfaceKind } from '../../src/world/terrain/surface'

function mix() {
  const cueStops = new Set<() => void>()
  const resetTravel = vi.fn(), resetDescent = vi.fn()
  const effects = { gain: { value: 1 } }
  const createPanner = vi.fn()
  const audio: GameAudio = Object.assign(Object.create(GameAudio.prototype), {
    cueStops, effects, uiCueBus: {}, engine: {}, events: new Map(),
    score: { resetTravel, resetDescent, accent: vi.fn() },
    context: { state: 'running', createPanner, createGain: () => ({ gain: { value: 1 }, connect: vi.fn(), disconnect: vi.fn() }) },
    sweepScrapes: vi.fn(), crashes: { reset: vi.fn() },
    loadingHolds: 0, loadingListeners: new Set(),
  })
  const synth = vi.spyOn(cues, 'synthCue').mockImplementation((_ctx, _output, _cue, _noise, close) => () => close?.())
  return { audio, cueStops, synth, effects, createPanner, resetTravel, resetDescent }
}

function rollingFixture() {
  const { audio } = mix()
  const p = { x: 3, y: 0, z: 5 }
  const wheel = { grounded: true, point: p, slip: 0 }
  const velocity = { x: 0, y: 0, z: 14 }
  const liquidState = { hullWet: 0 }
  const v = {
    kind: 'buggy', wheelsGrounded: 1, zorbed: false, liquidState,
    input: { y: .4, brakes: false },
    object: { position: { x: 0, y: 1, z: 0 } },
    body: { linvel: () => velocity }, getWheelEffects: () => [wheel],
  }
  const surfaceAt = vi.fn<() => SurfaceKind>(() => 'sand')
  const isInsideCavernAt = vi.fn(() => false)
  const liquidKindAt = vi.fn<() => 'water' | null>(() => null)
  const unwatch = vi.fn()
  let regenerate!: () => void
  const terrain = {
    heightAt: () => 0, surfaceAt, isInsideCavernAt,
    liquidKindAt, liquidHeightAt: () => 1,
    onRegenerate: (listener: () => void) => { regenerate = listener; return unwatch },
  }
  audio.enabled = true
  audio.setPlayer(v as unknown as Vehicle, terrain as unknown as AudioTerrain)
  const read = (refresh = false, local = true) => {
    const out: MotionAudio = { speed: 0, throttle: 0, airborne: false }
    // The fifth argument is the same due/not-due flag as GameAudio.update's spatial pass.
    Reflect.get(audio, 'readVehicle').call(audio, v, out, local, !local, refresh)
    return out
  }
  return { audio, terrain, v, wheel, velocity, surfaceAt, isInsideCavernAt, liquidKindAt, unwatch, read, regenerate }
}

afterEach(() => vi.restoreAllMocks())

describe('procedural soundscape feedback', () => {
  it('keeps interface feedback and countdown and victory cues available under action saturation', () => {
    const { audio, cueStops, synth } = mix()
    for (let i = 0; i < 36; i++) audio.play('laserShot')
    expect(cueStops.size).toBeLessThan(32)
    const actionCount = cueStops.size
    synth.mockClear()
    for (let i = 0; i < 8; i++) audio.cue('click')
    audio.cue('tick')
    audio.cue('win')
    expect(synth.mock.calls.map(call => call[2])).toEqual(['click', 'click', 'tick', 'win'])
    expect(cueStops.size).toBe(actionCount + 4)
    expect(cueStops.size).toBe(32)
    audio.cue('win')
    expect(synth).toHaveBeenCalledTimes(4)
    for (const stop of cueStops) stop()
    expect(cueStops.size).toBe(0)
  })

  it('does not allocate a panner for a positional shot on a silent effects bus', () => {
    const { audio, synth, effects, createPanner } = mix()
    const savedVolume = effectsVolume.value
    try {
      params.set(effectsVolume.def.id, 0)
      effects.gain.value = 0
      audio.play('laserShot', { x: 5, y: 1, z: 0 })
      expect(createPanner).not.toHaveBeenCalled()
      expect(synth).not.toHaveBeenCalled()
      audio.cue('tick')
      expect(synth).toHaveBeenCalledOnce()
    } finally { params.set(effectsVolume.def.id, savedVolume) }
  })

  it('resets travel on the first loading hold and on pause without resetting on nested releases', () => {
    const { audio, resetTravel, resetDescent } = mix()
    Object.assign(audio, { context: undefined })
    const first = audio.holdLoadingAudio(), second = audio.holdLoadingAudio()
    expect(resetTravel).toHaveBeenCalledOnce()
    first()
    expect(resetDescent).not.toHaveBeenCalled()
    second()
    expect(resetDescent).toHaveBeenCalledOnce()
    expect(resetTravel).toHaveBeenCalledOnce()
    audio.pause()
    audio.pause()
    expect(resetTravel).toHaveBeenCalledTimes(2)
  })

  it('adds rolling texture only for genuine moving contact and leaves room for slide feedback', () => {
    const rolling: MotionAudio = { speed: 14, throttle: .4, airborne: false, grounded: true, rollingContact: 1 }
    const amount = rollingDetail(rolling)
    expect(amount).toBeGreaterThan(0)
    expect(rollingDetail({ ...rolling, rollingContact: .5 })).toBeLessThan(amount)
    expect(rollingDetail({ ...rolling, slip: 7 })).toBeLessThan(amount)
    expect(rollingDetail({ ...rolling, slide: 12 })).toBe(0)
    for (const variation of [{ airborne: true }, { rollingContact: 0 }, { submerged: 1 }, { zorbed: true }, { speed: 0 }]) {
      expect(rollingDetail({ ...rolling, ...variation })).toBe(0)
    }
  })

  it('classifies one dry local contact only when the spatial sample is due', () => {
    const { read, surfaceAt, wheel } = rollingFixture()
    expect(read().rollingSurface).toBeUndefined()
    expect(read(true)).toMatchObject({ rollingSurface: 'sand', surface: undefined })
    expect(surfaceAt).toHaveBeenCalledExactlyOnceWith(3, 5)
    wheel.point.x++
    expect(read().rollingSurface).toBe('sand')
    expect(read(true, false).rollingSurface).toBeUndefined()
    expect(surfaceAt).toHaveBeenCalledTimes(1)
    surfaceAt.mockReturnValue('road')
    expect(read(true).rollingSurface).toBe('road')
    expect(read(true).rollingSurface).toBe('road')
    expect(surfaceAt).toHaveBeenCalledTimes(2)
  })

  it('drops the rolling surface when contact, terrain or dry ground is lost', () => {
    const { audio, terrain, v, wheel, velocity, read, surfaceAt, regenerate, isInsideCavernAt, liquidKindAt, unwatch } = rollingFixture()
    expect(read(true).rollingSurface).toBe('sand')
    for (const interrupt of [
      () => { v.wheelsGrounded = 0; return () => { v.wheelsGrounded = 1 } },
      () => { v.zorbed = true; return () => { v.zorbed = false } },
      () => { v.liquidState.hullWet = .5; return () => { v.liquidState.hullWet = 0 } },
      () => { velocity.z = 0; return () => { velocity.z = 14 } },
    ]) {
      const restore = interrupt()
      const previousCalls = surfaceAt.mock.calls.length
      expect(read(true).rollingSurface).toBeUndefined()
      expect(surfaceAt).toHaveBeenCalledTimes(previousCalls)
      restore()
      expect(read().rollingSurface).toBeUndefined()
      expect(read(true).rollingSurface).toBe('sand')
    }
    regenerate()
    expect(read().rollingSurface).toBeUndefined()
    expect(read(true).rollingSurface).toBe('sand')
    const calls = surfaceAt.mock.calls.length
    wheel.point.y = 2
    expect(read(true).rollingSurface).toBeUndefined()
    wheel.point.y = 0
    isInsideCavernAt.mockReturnValue(true)
    expect(read(true).rollingSurface).toBeUndefined()
    isInsideCavernAt.mockReturnValue(false)
    liquidKindAt.mockReturnValue('water')
    expect(read(true).rollingSurface).toBeUndefined()
    expect(surfaceAt).toHaveBeenCalledTimes(calls)
    liquidKindAt.mockReturnValue(null)
    expect(read(true).rollingSurface).toBe('sand')

    const replacement = { ...terrain, surfaceAt: vi.fn<() => SurfaceKind>(() => 'rock') }
    audio.setPlayer(v as unknown as Vehicle, replacement as unknown as AudioTerrain)
    expect(unwatch).toHaveBeenCalledOnce()
    expect(read().rollingSurface).toBeUndefined()
    expect(read(true).rollingSurface).toBe('rock')
    const setValueAtTime = vi.fn()
    const suspend = vi.fn().mockResolvedValue(undefined)
    Object.assign(audio, {
      context: { currentTime: 1, state: 'running', suspend },
      master: { gain: { cancelAndHoldAtTime: vi.fn(), setValueAtTime } },
    })
    audio.pause(0)
    expect(setValueAtTime).toHaveBeenCalledWith(0, 1)
    expect(suspend).toHaveBeenCalledOnce()
    expect(read(true).rollingSurface).toBeUndefined()
    expect(replacement.surfaceAt).toHaveBeenCalledOnce()
  })

  it('attenuates local road rumble in thin air, retains hull vibration, and silences it in flight', () => {
    const motion: MotionAudio = { kind: 'buggy', speed: 40, throttle: .7, airborne: false, grounded: true }
    const saved = dirtVolume.value
    try {
      params.set(dirtVolume.def.id, dirtVolume.def.default)
      const normal = motionMix(motion, undefined, 1)
      const thin = motionMix(motion, undefined, .5)
      const vacuum = motionMix(motion, undefined, 0)
      expect(motionMix(motion)).toEqual(normal)
      expect(normal.dirt).toBeGreaterThan(thin.dirt)
      expect(thin.dirt).toBeGreaterThan(vacuum.dirt)
      expect(vacuum.dirt).toBeGreaterThan(0)
      expect(vacuum.engine).toBe(normal.engine)
      expect(vacuum.pitch).toBe(normal.pitch)
      expect(motionMix({ ...motion, airborne: true }, undefined, 0).dirt).toBe(0)
      expect(motionMix({ ...motion, airborne: true }, undefined, 1).dirt).toBe(0)
      params.set(dirtVolume.def.id, 0)
      expect(motionMix(motion, undefined, 0).dirt).toBe(0)
      expect(motionMix(motion, undefined, 1).dirt).toBe(0)
    } finally { params.set(dirtVolume.def.id, saved) }
  })
})
