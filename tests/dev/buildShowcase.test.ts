import { afterEach, expect, it } from 'vitest'
import { params, worldSeed } from '../../shared/params'
import '../../shared/previewParams'
import { applyStartWorld } from '../../src/core/startWorld'
import { joinRoom } from '../../src/core/publicWorlds'
import { roomFromQuery } from '../../src/core/roomAddress'
import { buildShowcase, playtestURL } from '../../src/dev/theLab/buildShowcase'
import { exhibits } from '../../src/dev/theLab/catalog'
import { sections } from '../../src/dev/theLab/routes'
import { archetypes } from '../../src/dev/theLab/volcanoArchetypes'
import { exhibits as vehicleExhibits } from '../../src/dev/vehicleLab/registry'
import { SUB_SCHEMES } from '../../src/dev/vehicleLab/hoverSub/rig'
import { isParallelRoom } from '../../src/net/parallel'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { currentPlanet, planetById } from '../../src/world/planets'

const original = params.snapshot('world')
afterEach(() => params.applySnapshot(original, 'preset'))

it('gives each highlight its own card and opens an existing workbench specimen', () => {
  expect(new Set(buildShowcase.map(feature => feature.id)).size).toBe(buildShowcase.length)
  for (const { target } of buildShowcase) {
    if (target.kind !== 'lab') continue
    const { section, query } = target
    expect(sections).toContain(section)
    if (section === 'Planets') {
      expect(planetById(query.planet)).toBeDefined()
      expect(archetypes).toHaveProperty(query.volcano)
    } else if (section === 'Vehicles') {
      expect(vehicleExhibits.some(exhibit => exhibit.id === query.vehicle)).toBe(true)
      if (query.scheme) expect(SUB_SCHEMES.some(scheme => scheme.id === query.scheme)).toBe(true)
    } else {
      const exhibit = exhibits.find(exhibit => exhibit.id === query.item)
      expect(exhibit?.category).toBe(section === 'Effects' ? 'FX' : section)
    }
  }
})

for (const { title, target } of buildShowcase) {
  if (target.kind !== 'world') continue
  it(`launches ${title} in a fresh room with its advertised settings`, () => {
    const originalEntry = new URL('https://example.test/v/26.12.646/assets/creation-build/lab.html?room=public-volcanic&planet=volcanic&seed=1&item=grotto&webgl=1&gfx=2')
    const url = playtestURL(target, originalEntry)
    expect(url.origin).toBe(originalEntry.origin)
    expect(url.pathname).toBe('/')
    const query = url.searchParams
    expect(query.get('autoplay')).toBe('1')
    expect(query.get('v')).toBe('26.12.646')
    for (const key of ['webgl', 'gfx']) expect(query.get(key)).toBe(originalEntry.searchParams.get(key))
    expect(query.has('item') || query.has('planet') || query.has('seed')).toBe(false)
    expect(query.get('vehicle')).toBe(target.vehicle)
    expect(VEHICLE_KINDS.some(({ kind }) => kind === target.vehicle)).toBe(true)
    const room = roomFromQuery(query)
    expect(isParallelRoom(room)).toBe(true)
    expect(playtestURL(target, originalEntry).searchParams.get('room')).not.toBe(room)
    expect(applyStartWorld(query, null).source).toBe('link')
    expect(currentPlanet().id).toBe(target.planet)
    expect(worldSeed.value).toBe(target.seed)
    expect(joinRoom(room, currentPlanet().id)).toEqual({ room, recipe: null })
    for (const [id, value] of Object.entries(target.settings)) {
      expect(params.get(id)?.def.scope).toBe('world')
      expect(params.get(id)?.value).toBe(value)
    }
  })
}
