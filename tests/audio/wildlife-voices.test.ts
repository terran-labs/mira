/** Wildlife voices (#849): only from an animal that is there, in earshot, and never a barrage. */
import { describe, expect, it, vi } from 'vitest'
import { GameAudio, HOOVES_REACH, LOON_REACH } from '../../src/audio'
import * as THREE from 'three/webgpu'
import { faunaRange } from '../../shared/faunaParams'
import { params } from '../../shared/params'
import type { Game } from '../../src/core/Game'
import { createAlpineFauna } from '../../src/world/creatures/worldFauna'
import {
  CREATURE_SOUND_HOOVES, CREATURE_SOUND_LOON, LOON_SLOT_SECONDS, emitCreatureSound, loonCalls, loonHour, onCreatureSound,
} from '../../src/world/creatureSounds'
import { setDayClock } from '../../src/world/sky/dayCycle'
import { sunDayLength } from '../../src/world/sky/dayParams'
import { hourWhere } from '../../src/world/sky/hourWhere'
import { localSolarHour } from '../../src/world/sky/localHour'
import { sunTimeOfDay } from '../../src/world/sky/skyParams'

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
    expect(dusk).toBeGreaterThan(0)
    expect(dusk).toBeLessThan(200)
  })
  // Bug caught: driving up to the lake at dusk sets the loon off the moment it comes into view.
  it('never lets the loon call on arrival, only while you stay', () => {
    let now = 40_000
    setDayClock(() => now)
    params.set(faunaRange.def.id, 1)
    const camera = new THREE.PerspectiveCamera(), heard: number[] = []
    const fauna = createAlpineFauna({ scene: new THREE.Scene(), camera } as unknown as Game,
      // Shore by the camera, open deep water beyond it: the loon's kind of lake.
      (_x, z) => (z < -25 ? -6 : 0.6), () => 0)
    const stop = onCreatureSound(kind => { if (kind === CREATURE_SOUND_LOON) heard.push(kind) })
    let seconds = 0
    // A few frames from the start of `slot`, the camera at `x`.
    const at = (slot: number, x: number, frames = 3) => {
      camera.position.set(x, 2, 0); now = slot * LOON_SLOT_SECONDS + 1
      for (let i = 0; i < frames; i++) { seconds += 0.1; now += 0.1; fauna.update(seconds) }
    }
    try {
      expect(fauna.freshwater?.loonHome).toBeDefined()
      // Stay by the lake, slot after slot, until the loon is heard. When it calls is the game's own business (the
      // hour over its lake, #863), so the test keeps no copy of that rule: it listens.
      let slot = 1000
      at(slot, 0); heard.length = 0
      while (!heard.length && slot < 20_000) at(++slot, 0, 1)
      expect(heard, 'the loon calls in some slot while you stay').toHaveLength(1)
      // That slot again while you stay: one call, not a barrage.
      at(slot - 1, 0); heard.length = 0
      at(slot, 0)
      expect(heard).toHaveLength(1)
      at(slot - 1, 0); heard.length = 0
      at(slot - 1, 5000); at(slot, 5000); at(slot, 0)
      expect(heard).toHaveLength(0)
    } finally {
      stop(); fauna.dispose(); setDayClock(() => Date.now() / 1000)
      params.set(faunaRange.def.id, faunaRange.def.default)
    }
  })
  // Bug caught (#863): the hour was taken over the camera, so two players heard the loon at different times, and it
  // wailed at noon over its own lake for whoever stood where the sun was going down.
  it('calls by the sun over its own lake, whatever the hour is where you stand', () => {
    const was = { length: sunDayLength.value, hour: sunTimeOfDay.value, camera: localSolarHour.value }, SIZE = 2048
    let now = 40_000, seconds = 0, heard = 0
    setDayClock(() => now)
    params.set(faunaRange.def.id, 1)
    sunDayLength.value = 0
    const fauna = createAlpineFauna({ scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera() } as unknown as Game,
      (_x, z) => (z < -25 ? -6 : 0.6), () => 0, false, undefined, undefined, undefined, undefined, SIZE)
    const stop = onCreatureSound(kind => { if (kind === CREATURE_SOUND_LOON) heard++ })
    // Two hundred slots beside the lake, with one hour over the water and another over the camera.
    const listen = (lake: number, camera: number) => {
      sunTimeOfDay.value = 0
      sunTimeOfDay.value = (lake - hourWhere(fauna.freshwater!.loonHome!.x, SIZE, now) + 24) % 24
      localSolarHour.value = camera
      heard = 0
      for (let i = 0; i < 200; i++) { now += LOON_SLOT_SECONDS; fauna.update(seconds += 0.1) }
      return heard
    }
    try {
      expect(listen(12, 19)).toBe(0)
      expect(listen(19, 12)).toBeGreaterThan(0)
    } finally {
      stop(); fauna.dispose(); setDayClock(() => Date.now() / 1000)
      sunDayLength.value = was.length; sunTimeOfDay.value = was.hour; localSolarHour.value = was.camera
      params.set(faunaRange.def.id, faunaRange.def.default)
    }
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
