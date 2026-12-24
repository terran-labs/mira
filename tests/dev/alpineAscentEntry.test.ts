import { afterEach, describe, expect, it, vi } from 'vitest'
import type { Quaternion, Vector3 } from 'three/webgpu'
import { params, worldSeed } from '../../shared/params'
import { alpineAscent, alpineRelief } from '../../shared/previewParams'
import { joinRoom } from '../../src/core/publicWorlds'
import { parseResume, ResumeSession, type ResumeSnapshot } from '../../src/core/resume'
import { roomFromQuery } from '../../src/core/roomAddress'
import { applyStartWorld } from '../../src/core/startWorld'
import { ALPINE_PLAYABLE_ENTRIES, alpineAscentPlaytestURL, alpinePlayableURL, sierraPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { isParallelRoom } from '../../src/net/parallel'
import { visiblePlayURL } from '../../src/ui/LobbyAddress'
import { currentPlanet } from '../../src/world/planets'
import { ALPINE_VALLEY_START } from '../../src/world/terrain/alpineValley'
import {
  currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, TERRAIN_PARAM_IDS, terrainHillRoads,
} from '../../src/world/terrain/settings'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

const lab = new URL('https://example.test/lab.html?section=alpine&portal=1&room=public-alpine&webgl=1')

describe('Alpine Ascent entry', () => {
  it('offers both Sierra launches and only seed 1 of Alpine Ascent', () => {
    const links = ALPINE_PLAYABLE_ENTRIES.map(launch => alpinePlayableURL(lab, launch).searchParams.get('world'))
    expect(links).toEqual([
      sierraPlaytestURL(lab, 373048).searchParams.get('world'),
      sierraPlaytestURL(lab, 1).searchParams.get('world'),
      alpineAscentPlaytestURL(lab, 1).searchParams.get('world'),
    ])
  })

  it('opens the stock Buggy in a fresh private room with just the ascent world overrides', () => {
    const url = alpineAscentPlaytestURL(lab)
    const query = url.searchParams
    const room = roomFromQuery(query)
    expect(url.origin).toBe(lab.origin)
    expect(url.pathname).toBe('/')
    expect(query.get('webgl')).toBe('1')
    expect(query.has('section') || query.has('portal')).toBe(false)
    const [world, flags] = query.get('world')!.split('~')
    expect(world).toBe('alpine.373048')
    const overrides = new URLSearchParams(flags.replaceAll(',', '&'))
    expect([...overrides.keys()].sort()).toEqual(['terrain.alpineAscent', 'terrain.alpineRelief', 'terrain.treeCover', 'weather.fogAllDay'])
    expect(Number(overrides.get('weather.fogAllDay'))).toBeGreaterThan(0)
    const cover = Number(overrides.get('terrain.treeCover'))
    expect(cover).toBeGreaterThan(0)
    expect(query.get('vehicle')).toBe('buggy')
    expect(query.get('autoplay')).toBe('1')
    expect(isParallelRoom(room)).toBe(true)
    expect(roomFromQuery(alpineAscentPlaytestURL(lab).searchParams)).not.toBe(room)

    expect(applyStartWorld(query, null)).toEqual({ saved: null, source: 'link', freshAlpineSelection: false })
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)
    expect(joinRoom(room, currentPlanet().id)).toEqual({ room, recipe: null })
    expect(currentTerrainSettings()).toMatchObject({
      kind: KIND_ALPINE,
      alpineAscent: 1,
      alpineRelief: 2,
      treeCover: cover,
      alpineValleyPilot: 1,
      alpineIceLine: 1,
      snowLine: currentPlanet().values['terrain.snowLine'],
      hillRoads: terrainHillRoads.def.default,
    })
  })

  it.each([1, 373048] as const)('keeps the old seed %i ground when returning from a fresh landscape', seed => {
    const fresh = alpineAscentPlaytestURL(lab, seed)
    applyStartWorld(fresh.searchParams, null)
    expect(worldSeed.value).toBe(seed)
    expect(currentTerrainSettings()).toMatchObject({ kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 2 })

    const firstValley = new URLSearchParams({ world: `alpine.${seed}~terrain.alpineAscent=1,terrain.alpineRelief=1,terrain.treeCover=0.7` })
    applyStartWorld(firstValley, null)
    expect(worldSeed.value).toBe(seed)
    expect(currentTerrainSettings()).toMatchObject({ kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: 1 })

    const old = new URLSearchParams({ world: `alpine.${seed}~terrain.alpineAscent=1,terrain.treeCover=0.7` })
    applyStartWorld(old, null)
    expect(worldSeed.value).toBe(seed)
    expect(currentTerrainSettings()).toMatchObject({ alpineAscent: 1, alpineRelief: 0 })
  })

  it('keeps the original Alpine drive treeless and off when its link omits the opt-in', () => {
    expect(alpineAscent.def.scope).toBe('world')
    expect(TERRAIN_PARAM_IDS.has(alpineAscent.def.id)).toBe(true)
    expect(defaultTerrainSettings().alpineAscent).toBe(0)
    expect(alpineRelief.def.scope).toBe('world')
    expect(TERRAIN_PARAM_IDS.has(alpineRelief.def.id)).toBe(true)
    expect(defaultTerrainSettings().alpineRelief).toBe(0)

    applyStartWorld(alpineAscentPlaytestURL(lab).searchParams, null)
    applyStartWorld(new URLSearchParams({ world: 'alpine.373048' }), null)
    expect(currentTerrainSettings()).toMatchObject({ alpineAscent: 0, alpineRelief: 0, alpineValleyPilot: 1, treeCover: 0 })
  })

  it('starts at the playtest arrival even with a saved pose on the same seed in another room', () => {
    const previous: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room: 'public-alpine', seed: 373048, wasHost: true,
      world: { 'terrain.treeCover': 0 }, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' },
      p: [10, 12, 20], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }
    const raw = JSON.stringify(previous)
    expect(parseResume(raw)).toEqual(previous)
    const query = alpineAscentPlaytestURL(lab).searchParams
    expect(applyStartWorld(query, { getItem: () => raw })).toEqual({ saved: null, source: 'link', freshAlpineSelection: false })
    expect(currentTerrainSettings().alpineAscent).toBe(1)
    expect(currentTerrainSettings().treeCover).toBeGreaterThan(0)
  })

  it.each([0, 1, 2])('restores a submerged pose in its private room with relief version %i', relief => {
    const entry = alpineAscentPlaytestURL(lab)
    if (relief === 0) entry.searchParams.set('world', 'alpine.373048~terrain.alpineAscent=1,terrain.treeCover=0.7')
    if (relief === 1) entry.searchParams.set('world', 'alpine.373048~terrain.alpineAscent=1,terrain.alpineRelief=1,terrain.treeCover=0.7')
    const query = visiblePlayURL(entry).searchParams
    const room = roomFromQuery(query)
    expect(isParallelRoom(room)).toBe(true)
    expect(query.get('world')).toBe(entry.searchParams.get('world'))
    const previous: ResumeSnapshot = {
      version: 1, savedAt: Date.now(), room, seed: 373048, entrySeed: 373048, wasHost: true,
      world: relief ? { 'terrain.alpineAscent': 1, 'terrain.alpineRelief': relief } : { 'terrain.alpineAscent': 1 }, kind: 'buggy',
      colors: { body: '#123456', accent: '#abcdef' },
      p: [250, 12, 30], q: [0, Math.SQRT1_2, 0, Math.SQRT1_2], v: [1, 0, 0], w: [0, 0, 0],
      wingsOpen: false, special: false, cameraMode: 0, timeOfDay: 10,
    }
    const { saved, source } = applyStartWorld(query, { getItem: () => JSON.stringify(previous) })
    expect(source).toBe('resume')
    expect(saved).toEqual(previous)
    expect(currentTerrainSettings()).toMatchObject({ kind: KIND_ALPINE, alpineAscent: 1, alpineRelief: relief })

    const teleport = vi.fn<(position: Vector3) => void>()
    const setRotation = vi.fn<(rotation: Quaternion, wake: boolean) => void>()
    const network = { connected: false, isHost: true }
    const terrain = {
      size: 2048, ready: true, heightAt: () => 10, liquidHeightAt: () => 20,
      materializationPoint: vi.fn(() => ({ position: { ...ALPINE_VALLEY_START, y: 30 }, heading: 0 })),
    }
    vi.stubGlobal('window', new EventTarget())
    vi.stubGlobal('document', new EventTarget())
    let session: ResumeSession | undefined
    try {
      session = new ResumeSession({
        game: { input: { state: { special: false } } },
        terrain, room, saved, network, entrySearch: entry.search, toast: vi.fn(), canSave: () => false,
        player: {
          kind: 'buggy', teleport, input: { special: false }, wingsOpen: false,
          body: { setRotation, setLinvel: vi.fn(), setAngvel: vi.fn() },
          postPhysics: vi.fn(), setColors: vi.fn(),
        },
      } as unknown as ConstructorParameters<typeof ResumeSession>[0])
      expect(session.restoreOnEntry()).toBe(false)
      expect(teleport).not.toHaveBeenCalled()
      network.connected = true
      expect(session.restoreOnEntry()).toBe(true)
      expect(session.restoreOnEntry()).toBe(true)
      expect(terrain.materializationPoint).not.toHaveBeenCalled()
      expect(teleport).toHaveBeenCalledOnce()
      expect(teleport.mock.calls[0][0].toArray()).toEqual(previous.p)
      expect(setRotation).toHaveBeenCalledOnce()
      setRotation.mock.calls[0][0].toArray().forEach((component, i) => {
        expect(component).toBeCloseTo(previous.q[i])
      })
    } finally {
      session?.dispose()
      vi.unstubAllGlobals()
    }
  })
})
