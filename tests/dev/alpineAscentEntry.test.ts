import { afterEach, describe, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import { alpineAscent } from '../../shared/previewParams'
import { joinRoom } from '../../src/core/publicWorlds'
import { parseResume, type ResumeSnapshot } from '../../src/core/resume'
import { roomFromQuery } from '../../src/core/roomAddress'
import { applyStartWorld } from '../../src/core/startWorld'
import { alpineAscentPlaytestURL } from '../../src/dev/theLab/alpine/entry'
import { isParallelRoom } from '../../src/net/parallel'
import { currentPlanet } from '../../src/world/planets'
import {
  currentTerrainSettings, defaultTerrainSettings, KIND_ALPINE, TERRAIN_PARAM_IDS, terrainHillRoads,
} from '../../src/world/terrain/settings'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

const lab = new URL('https://example.test/lab.html?section=alpine&portal=1&room=public-alpine&webgl=1')

describe('Alpine Ascent entry', () => {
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
    expect([...overrides.keys()].sort()).toEqual(['terrain.alpineAscent', 'terrain.treeCover', 'weather.fogAllDay'])
    expect(Number(overrides.get('weather.fogAllDay'))).toBeGreaterThan(0)
    const cover = Number(overrides.get('terrain.treeCover'))
    expect(cover).toBeGreaterThan(0)
    expect(query.get('vehicle')).toBe('buggy')
    expect(query.get('autoplay')).toBe('1')
    expect(isParallelRoom(room)).toBe(true)
    expect(roomFromQuery(alpineAscentPlaytestURL(lab).searchParams)).not.toBe(room)

    expect(applyStartWorld(query, null)).toEqual({ saved: null, source: 'link' })
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)
    expect(joinRoom(room, currentPlanet().id)).toEqual({ room, recipe: null })
    expect(currentTerrainSettings()).toMatchObject({
      kind: KIND_ALPINE,
      alpineAscent: 1,
      treeCover: cover,
      alpineValleyPilot: 1,
      alpineIceLine: 1,
      snowLine: currentPlanet().values['terrain.snowLine'],
      hillRoads: terrainHillRoads.def.default,
    })
  })

  it('keeps the original Alpine drive treeless and off when its link omits the opt-in', () => {
    expect(alpineAscent.def.scope).toBe('world')
    expect(TERRAIN_PARAM_IDS.has(alpineAscent.def.id)).toBe(true)
    expect(defaultTerrainSettings().alpineAscent).toBe(0)

    applyStartWorld(alpineAscentPlaytestURL(lab).searchParams, null)
    applyStartWorld(new URLSearchParams({ world: 'alpine.373048' }), null)
    expect(currentTerrainSettings()).toMatchObject({ alpineAscent: 0, alpineValleyPilot: 1, treeCover: 0 })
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
    expect(applyStartWorld(query, { getItem: () => raw })).toEqual({ saved: null, source: 'link' })
    expect(currentTerrainSettings().alpineAscent).toBe(1)
    expect(currentTerrainSettings().treeCover).toBeGreaterThan(0)
  })
})
