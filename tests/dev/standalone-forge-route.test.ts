import { expect, it } from 'vitest'
import { forgeRoute } from '../../src/dev/theLab/forgeRoute'
import { forgeGalaxyURL, forgeVehicleURL, isStandaloneForgeEntry, standaloneForgeURL } from '../../src/dev/theLab/standaloneRoute'

it.each(['/forge', '/forge/', '/?forge=1', '/index.html?forge=1', '/v/26.12.1601/forge', '/v/26.12.1601/?forge=1'])(
  'recognizes the standalone document at %s', path => {
    expect(isStandaloneForgeEntry(new URL(path, 'https://mira.cc'))).toBe(true)
  },
)

it('keeps the Sun iframe on its existing route', () => {
  const entry = new URL('https://mira.cc/v/26.12.1601/assets/creation-pinned/lab.html?section=vehicles&portal=1')
  expect(isStandaloneForgeEntry(entry)).toBe(false)
  expect(forgeVehicleURL(entry, entry.searchParams).pathname).toBe('/v/26.12.1601/assets/creation-pinned/vehicle-lab.html')
  expect(isStandaloneForgeEntry(new URL('https://mira.cc/?room=alpine'))).toBe(false)
})

it('translates old deep links and keeps private game settings out of the showroom and Galaxy', () => {
  const entry = new URL('https://mira.cc/v/26.12.1601/?forge=hover-sub&scheme=mantle&morph=50&webgl=1&gfx=4&room=private-room&world=encoded&invite=sample&portal=1#creator=sample')
  const forge = standaloneForgeURL(entry, forgeRoute(entry.searchParams))
  expect(forge.pathname).toBe('/forge')
  expect(forge.hash).toBe('')
  expect(Object.fromEntries(forge.searchParams)).toEqual({
    section: 'vehicles', vehicle: 'hover-sub-morph', scheme: 'mantle', morph: '50', v: '26.12.1601', webgl: '1', gfx: '4',
  })
  expect(forgeGalaxyURL(forge).href).toBe('https://mira.cc/?v=26.12.1601&webgl=1&gfx=4')
  expect(forgeVehicleURL(forge, forge.searchParams, '/assets/creation-pinned').pathname).toBe('/v/26.12.1601/assets/creation-pinned/vehicle-lab.html')
  expect(forgeVehicleURL(forge, forge.searchParams).pathname).toBe('/vehicle-lab.html')
})

it('preserves native exhibit settings and anchors after cleaning a standalone URL', () => {
  const entry = new URL('https://mira.cc/forge/?section=UFO+Studies&u.class=mist&p.ufo.size=2&room=private&token=sample&portal=1#study')
  const forge = standaloneForgeURL(entry)
  expect(forge.href).toBe('https://mira.cc/forge?section=UFO+Studies&u.class=mist&p.ufo.size=2#study')
  expect(forgeVehicleURL(forge, forge.searchParams, '/assets/creation-current').pathname).toBe('/assets/creation-current/vehicle-lab.html')
  expect(standaloneForgeURL(new URL('https://mira.cc/forge?section=audio&world=lobby')).searchParams.get('world')).toBe('lobby')
})

it('opens the local Forge when a dev link has a mistyped frozen version', () => {
  const entry = new URL('https://mira.cc/forge/?section=vehicles&v=26.12&gfx=3')
  expect(standaloneForgeURL(entry, undefined, true).href).toBe('https://mira.cc/forge?section=vehicles&gfx=3')
})
