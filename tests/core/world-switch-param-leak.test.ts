/**
 * Regression tests for in-SPA world-switch parameter leakage, saved-world round-trip fidelity,
 * and ResumeSession world/entrySeed reset across planet transitions.
 */
import { afterEach, describe, expect, it, vi } from 'vitest'
import {
  botCount,
  localizedThermals,
  params,
  sunNightSkyFill,
  sunSpatialScale,
  thermalClimb,
  voiceVolume,
  worldGravity,
  worldLavaAltitude,
  worldNameSeed,
  worldSeed,
} from '../../shared/params'
import { applyPlanet, decodeWorld, planetById } from '../../src/world/planets'
import { parseResume, ResumeSession } from '../../src/core/resume'
import { SavedWorldStore, savedWorldPlan } from '../../src/ui/galaxy/savedWorlds'
import { createWorldEntry, freshVehicle, seatAfterRebuild } from '../../src/core/worldEntry'
import { Vector3 } from 'three'

const initialWorld = params.snapshot('world')
const initialVoice = voiceVolume.value

afterEach(() => {
  params.applySnapshot(initialWorld, 'preset')
  params.set(voiceVolume.def.id, initialVoice)
  vi.restoreAllMocks()
  vi.unstubAllGlobals()
})

describe('in-SPA world switch parameter isolation (resetWorld: true)', () => {
  it('clears every non-recipe world param when switching planets while preserving client preferences', () => {
    applyPlanet('alpine', 373048, { fresh: true, source: 'preset', resetWorld: true })
    // Tweak diverse non-recipe world params and a client preference.
    params.set(worldGravity.def.id, 3.5, 'local')
    params.set(worldLavaAltitude.def.id, 18, 'local')
    params.set(botCount.def.id, 0, 'local')
    params.set(sunNightSkyFill.def.id, 1.8, 'local')
    params.set(sunSpatialScale.def.id, 3, 'local')
    params.set(localizedThermals.def.id, 0, 'local')
    params.set(thermalClimb.def.id, 8, 'local')
    params.set('world.curve', 0.2, 'local')
    params.set('sun.dayLength', 60, 'local')
    params.set(voiceVolume.def.id, 0.42, 'local')

    // Switch in-SPA to Moon with resetWorld: true.
    applyPlanet('moon', 777, { nameSeed: 123, source: 'preset', resetWorld: true })
    const moon = planetById('moon')!
    for (const id of [
      worldGravity.def.id,
      worldLavaAltitude.def.id,
      botCount.def.id,
      sunNightSkyFill.def.id,
      sunSpatialScale.def.id,
      localizedThermals.def.id,
      thermalClimb.def.id,
      'world.curve',
      'sun.dayLength',
      'terrain.alpineRelief',
      'terrain.alpineRevision',
    ]) {
      const p = params.get(id)!
      const expected = moon.values[id] ?? p.def.default
      expect(p.value, `param ${id}`).toBe(expected)
    }
    expect(worldSeed.value).toBe(777)
    expect(worldNameSeed.value).toBe(123)
    // Client preference must remain untouched.
    expect(voiceVolume.value).toBe(0.42)

    // Switching from non-Alpine (Volcanic) with edited sun.dayLength to Desert also clears sun.dayLength.
    applyPlanet('volcanic', 55, { source: 'preset', resetWorld: true })
    params.set('sun.dayLength', 90, 'local')
    applyPlanet('desert', 81, { source: 'preset', resetWorld: true })
    expect(params.get('sun.dayLength')?.value).toBe(params.get('sun.dayLength')?.def.default)
  })

  it('round-trips a saved custom world without contaminating a public world or losing custom edits', () => {
    const storeMap = new Map<string, string>()
    const store = new SavedWorldStore(
      () => params.all().map(p => p.def),
      () => ({
        getItem: (k: string) => storeMap.get(k) ?? null,
        setItem: (k: string, v: string) => { storeMap.set(k, v) },
      }),
    )

    applyPlanet('desert', 4242, { nameSeed: 77, source: 'preset', resetWorld: true })
    params.set(worldGravity.def.id, 4.25, 'local')
    params.set(botCount.def.id, 2, 'local')
    params.set(thermalClimb.def.id, 7.5, 'local')
    params.set('world.curve', 0.3, 'local')

    const { entry } = store.save(params.snapshot('world'))

    // Switch to public Volcanic: custom Desert settings must not leak.
    applyPlanet('volcanic', 982014, { source: 'preset', resetWorld: true })
    expect(worldGravity.value).toBe(planetById('volcanic')!.values['world.gravity'] ?? worldGravity.def.default)
    expect(botCount.value).toBe(botCount.def.default)
    expect(thermalClimb.value).toBe(thermalClimb.def.default)
    expect(params.get('world.curve')?.value).toBe(params.get('world.curve')?.def.default)

    // Restore the saved custom Desert world: every saved override returns cleanly.
    const plan = savedWorldPlan(entry, params.all().map(p => p.def))
    params.applySnapshot(plan, 'local')
    expect(worldSeed.value).toBe(4242)
    expect(worldNameSeed.value).toBe(77)
    expect(worldGravity.value).toBe(4.25)
    expect(botCount.value).toBe(2)
    expect(thermalClimb.value).toBe(7.5)
    expect(params.get('world.curve')?.value).toBe(0.3)
  })

  // Every world saved while bases were paused stored them off (#542).
  it('keeps space bases off in a world saved without them, and gives the next world its base', () => {
    const bases = params.get('world.spaceBases')!
    const kept = new Map<string, string>()
    const store = new SavedWorldStore(
      () => params.all().map(p => p.def),
      () => ({ getItem: k => kept.get(k) ?? null, setItem: (k, v) => { kept.set(k, v) } }),
    )
    applyPlanet('desert', 4242, { source: 'preset' })
    params.set(bases.def.id, 0, 'local')
    const { entry } = store.save(params.snapshot('world'))

    applyPlanet('volcanic', 77, { source: 'preset' })
    expect(bases.value).toBe(bases.def.default)
    params.applySnapshot(savedWorldPlan(entry, params.all().map(p => p.def)), 'local')
    expect(bases.value).toBe(0)
    // The next world picked in the galaxy in the same visit.
    applyPlanet('moon', 78)
    expect(bases.value).toBe(bases.def.default)

    // An old link that names nothing opens with a base; one that turned them off keeps them off.
    expect(decodeWorld('desert.77~world.spaceBases=0')).toBe(true)
    expect(bases.value).toBe(0)
    expect(decodeWorld('desert.77')).toBe(true)
    expect(bases.value).toBe(bases.def.default)
  })
})

describe('ResumeSession.resetForWorldSwitch', () => {
  it('clears prior-world host edits and entrySeed so in-SPA planet switches never save stale world keys', () => {
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    const writes: string[] = []
    let room = 'public-alpine'
    const network = { connected: true, isHost: true, setProfile: vi.fn() }
    const player = {
      kind: 'buggy', colors: { body: '#112233', accent: '#ffffff' }, wingsOpen: false, zorbed: false,
      getState: () => ({ p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0] }),
    }
    applyPlanet('alpine', 373048, { fresh: true, source: 'preset', resetWorld: true })
    params.set(botCount.def.id, 0, 'local')
    params.set(worldGravity.def.id, 3.5, 'local')
    params.set('world.atmosphere', 0, 'local')

    const session = new ResumeSession({
      game: { input: { state: { special: false } } } as never,
      player: player as never,
      terrain: { size: 2048, heightAt: () => 10 } as never,
      get room() { return room },
      saved: null,
      network,
      entrySearch: '?planet=alpine&seed=373048',
      storage: { setItem: (_k: string, v: string) => { writes.push(v) } },
    })

    try {
      session.update(2)
      const first = parseResume(writes.at(-1) ?? null)!
      expect(first.room).toBe('public-alpine')
      expect(first.entrySeed).toBe(373048)
      expect(first.world['bots.count']).toBe(0)
      expect(first.world['world.gravity']).toBe(3.5)
      expect(first.world['world.atmosphere']).toBe(0)

      // Switch in-SPA to public-moon: socket disconnects, planet resets, ResumeSession resets.
      room = 'public-moon'
      network.connected = false
      network.isHost = false
      applyPlanet('moon', 999, { nameSeed: 12, source: 'preset', resetWorld: true })
      session.resetForWorldSwitch('?room=public-moon')

      // Must not write a half-baked snapshot while still disconnected.
      const beforeConnectCount = writes.length
      session.update(2)
      expect(writes.length).toBe(beforeConnectCount)

      // Once connected as host on public-moon, snapshot captures only Moon's clean world params.
      network.connected = true
      network.isHost = true
      session.update(2)
      const second = parseResume(writes.at(-1) ?? null)!
      expect(second.room).toBe('public-moon')
      expect(second.seed).toBe(999)
      expect(second.entrySeed).toBeNull()
      expect(second.world['bots.count']).toBeUndefined()
      expect(second.world['terrain.alpineRelief']).toBeUndefined()
      // A sparse save omits both settings once the Moon restores Earth defaults.
      expect(second.world['world.gravity']).toBeUndefined()
      expect(second.world['world.atmosphere']).toBeUndefined()
    } finally {
      session.dispose()
    }
  })
})

describe('worldEntry rebuild vs different-world invariants', () => {
  it('starts a different world at the spawn pad with fresh vehicle state, and leaves the vehicle alone on same-world rebuild', () => {
    applyPlanet('alpine', 100, { nameSeed: 10, source: 'preset', resetWorld: true })
    const entered = createWorldEntry()
    expect(entered()).toBe(false)

    // Same-world rebuild: the vehicle is clear of the ground (under water here), so nothing
    // moves it, not even up to the liquid's surface (#945).
    const teleport = vi.fn()
    const liftBy = vi.fn()
    const vehicle = {
      body: { translation: () => ({ x: 45, y: 12, z: -30 }), rotation: () => ({ x: 0, y: 0, z: 0, w: 1 }), wakeUp: vi.fn() },
      restHeight: () => 1.0,
      bottomOffset: 0.9,
      zorb: { active: false },
      teleport,
      liftBy,
      resetForWorld: vi.fn(),
    }
    const terrain = {
      heightAt: () => 5,
      liquidHeightAt: () => 14,
      spawnPoint: () => ({ position: new Vector3(0, 20, 0), heading: 0.5 }),
    }
    seatAfterRebuild(vehicle as never, terrain as never, false, 0)
    expect(teleport).not.toHaveBeenCalled()
    expect(liftBy).not.toHaveBeenCalled()

    // Entering a different planet flags entered=true, resets vehicle, and seats on spawn pad.
    applyPlanet('volcanic', 200, { nameSeed: 20, source: 'preset', resetWorld: true })
    expect(entered()).toBe(true)
    const releaseAll = vi.fn()
    freshVehicle(vehicle as never, { releaseAll })
    expect(releaseAll).toHaveBeenCalledWith(true)
    expect(vehicle.resetForWorld).toHaveBeenCalledTimes(1)
    seatAfterRebuild(vehicle as never, terrain as never, true, 0)
    expect(teleport).toHaveBeenCalledTimes(1)
    expect(teleport.mock.calls[0][0].toArray()).toEqual([0, 15, 0])
  })
})
