/** Wildlife voices (#849): only from an animal that is there, in earshot, and never a barrage. */
import { describe, expect, it, vi } from 'vitest'
import { GameAudio, HOOVES_REACH, LOON_REACH } from '../../src/audio'
import {
  CREATURE_SOUND_HOOVES, CREATURE_SOUND_LOON, emitCreatureSound, loonCalls, loonHour, onCreatureSound,
} from '../../src/world/creatureSounds'

function fixture() {
  const context = { state: 'running', currentTime: 100 }
  const audio = Object.assign(Object.create(GameAudio.prototype), {
    context, enabled: true, paused: false, submergeDepth: 0, position: { x: 0, y: 0, z: 0 },
    worldSize: () => 4000, cue: vi.fn(), hoovesAt: -Infinity, loonAt: -Infinity,
    creatureAt: { x: 0, y: 0, z: 0 }, creatureOptions: { level: 1 },
  }) as any
  return { audio, context, hear: (k: number, x: number, y = 0, z = 0) => audio.creatureSound(k, x, y, z) }
}

describe('wildlife voices', () => {
  it('reaches every listener and stops when unsubscribed', () => {
    const heard = vi.fn(), stop = onCreatureSound(heard)
    emitCreatureSound(CREATURE_SOUND_LOON, 1, 2, 3)
    expect(heard).toHaveBeenCalledWith(CREATURE_SOUND_LOON, 1, 2, 3)
    stop(); emitCreatureSound(CREATURE_SOUND_LOON, 1, 2, 3)
    expect(heard).toHaveBeenCalledTimes(1)
  })
  // Bug caught: a loon that wails at noon, or every slot, until the owner mutes it.
  it('lets the loon call only around dusk and dawn, and in a minority of slots', () => {
    for (const hour of [0, 3, 9, 12, 15, 23, NaN]) expect(loonHour(hour)).toBe(false)
    for (const hour of [5, 18.5, 21]) expect(loonHour(hour)).toBe(true)
    let dusk = 0
    for (let slot = 0; slot < 400; slot++) {
      expect(loonCalls(slot, 7, 12)).toBe(false)
      if (loonCalls(slot, 7, 19)) dusk++
      expect(loonCalls(slot, 7, 19)).toBe(loonCalls(slot, 7, 19.5))
    }
    expect(dusk).toBeGreaterThan(80)
    expect(dusk).toBeLessThan(200)
  })
  // Bug caught: hooves from a herd across the valley, or one cue per deer per frame.
  it('plays a sound only within earshot, from the animal, and spaced out', () => {
    const { audio, context, hear } = fixture()
    hear(CREATURE_SOUND_HOOVES, HOOVES_REACH + 5)
    hear(CREATURE_SOUND_LOON, LOON_REACH + 5)
    expect(audio.cue).not.toHaveBeenCalled()
    hear(CREATURE_SOUND_HOOVES, 20)
    expect(audio.cue.mock.calls[0][0]).toBe('hooves')
    // The position object is reused between sounds, so it is read before the next one arrives.
    expect(audio.cue.mock.calls[0][1].x).toBe(20)
    hear(CREATURE_SOUND_HOOVES, 21)
    expect(audio.cue).toHaveBeenCalledTimes(1)
    context.currentTime += 4; hear(CREATURE_SOUND_HOOVES, 21)
    expect(audio.cue).toHaveBeenCalledTimes(2)
    // Across the world's seam the loon is 100 m away, not 3900.
    hear(CREATURE_SOUND_LOON, 3900)
    expect(audio.cue.mock.calls[2][0]).toBe('loon')
    expect(audio.cue.mock.calls[2][1].x).toBe(-100)
  })
  it('stays silent in the lobby, while paused and under water', () => {
    for (const off of [{ enabled: false }, { paused: true }, { submergeDepth: 2 }]) {
      const { audio, hear } = fixture()
      Object.assign(audio, off)
      hear(CREATURE_SOUND_HOOVES, 10); hear(CREATURE_SOUND_LOON, 10)
      expect(audio.cue).not.toHaveBeenCalled()
    }
  })
})
