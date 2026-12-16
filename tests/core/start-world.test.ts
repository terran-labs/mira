import { afterEach, describe, expect, it } from 'vitest'
import { applyStartWorld } from '../../src/core/startWorld'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import type { ResumeSnapshot } from '../../src/core/resume'
import { currentPlanet } from '../../src/world/planets'

// Bugs caught: a reload rolling a new planet under a player; a shared link opening the
// wrong world; every new room starting on the same planet.
const session = (seed: number, extra: Partial<ResumeSnapshot> = {}): Pick<Storage, 'getItem'> => ({
  getItem: () => JSON.stringify({
    version: 1, savedAt: Date.now(), room: 'lobby', seed, wasHost: true, world: { 'world.seed': seed }, kind: 'buggy',
    colors: { body: '#123456', accent: '#abcdef' }, p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
    wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10, ...extra,
  }),
})
const none: Pick<Storage, 'getItem'> = { getItem: () => null }
afterEach(() => { params.set(worldSeed.def.id, 1); params.set(worldNameSeed.def.id, 0) })

describe('the world a tab starts on', () => {
  it('draws a fresh seed when nothing names one', () => {
    expect(applyStartWorld(new URLSearchParams(), none, () => 4242).source).toBe('fresh')
    expect(worldSeed.value).toBe(4242)
  })
  it('keeps the world across a reload of the clean public address', () => {
    const { source, saved } = applyStartWorld(new URLSearchParams(), session(777), () => 4242)
    expect(source).toBe('resume')
    expect(saved?.seed).toBe(777)
    expect(worldSeed.value).toBe(777)
  })
  it('keeps the world across a reload of the link it was entered by', () => {
    applyStartWorld(new URLSearchParams('world=alpine.55'), session(56, { entrySeed: 55 }), () => 4242)
    expect(worldSeed.value).toBe(56)
  })
  it('honors a retired public room link over a prior session on a different planet', () => {
    const { saved, source } = applyStartWorld(new URLSearchParams('room=public-badlands'), session(777, { room: 'public-ares' }))
    expect(source).toBe('link')
    expect(saved).toBeNull()
    expect(currentPlanet().id).toBe('badlands')
  })
  const created = 'public-alpine#1025~d3a7594c-474f-42ef-a68a-136e4c73317d'
  const accepted = { seed: 390, nameSeed: 621 }
  it('applies the exact room lookup to a bare or edited public world link', () => {
    for (const world of ['', 'desert.12~world.nameSeed=17']) {
      const query = new URLSearchParams({ room: created })
      if (world) query.set('world', world)
      const { source } = applyStartWorld(query, none, () => 4242, accepted)
      expect(source).toBe('link')
      expect(currentPlanet().id).toBe('alpine')
      expect(worldSeed.value).toBe(390)
      expect(worldNameSeed.value).toBe(621)
    }
  })
  it('keeps an accepted world on first entry and matching exact-room reload', () => {
    const query = new URLSearchParams({ room: created, world: 'alpine.390~world.nameSeed=621' })
    expect(applyStartWorld(query, none).source).toBe('link')
    expect(worldSeed.value).toBe(390)
    expect(worldNameSeed.value).toBe(621)
    const storage = session(390, { room: created })
    expect(applyStartWorld(query, storage, () => 4242, accepted).saved?.room).toBe(created)
    expect(worldSeed.value).toBe(390)
    expect(worldNameSeed.value).toBe(621)
  })
  it("opens a link's seed, even over a session in this tab on another world", () => {
    applyStartWorld(new URLSearchParams('world=desert.31337'), session(777), () => 4242)
    expect(worldSeed.value).toBe(31337)
    applyStartWorld(new URLSearchParams('seed=9001'), session(777), () => 4242)
    expect(worldSeed.value).toBe(9001)
    applyStartWorld(new URLSearchParams('planet=ice&seed=12'), none, () => 4242)
    expect(worldSeed.value).toBe(12)
  })
})
// An occupied room is never replaced by a newcomer's seed: tests/net/room.test.ts
// 'adopts the first player world into an empty room only'.
