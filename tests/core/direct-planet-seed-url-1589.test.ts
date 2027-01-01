import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { params, worldNameSeed, worldSeed } from '../../shared/params'
import { EntryWorld } from '../../src/core/entryWorld'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, roomFromQuery } from '../../src/core/roomAddress'
import { applyStartWorld, isDirectSeededPlanetLink } from '../../src/core/startWorld'
import { isParallelRoom } from '../../src/net/parallel'
import { LobbyAddress } from '../../src/ui/LobbyAddress'
import { currentPlanet, encodeWorld } from '../../src/world/planets'

const none = { getItem: () => null }
let before: ReturnType<typeof params.snapshot>

beforeEach(() => { before = params.snapshot() })
afterEach(() => { params.applySnapshot(before, 'preset') })

describe('direct ?planet=<id>&seed=<n> URL routing without &room= (#1589)', () => {
  it('recognizes valid direct planet+seed links without room, world, or forge', () => {
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=alpine&seed=373048'))).toBe(true)
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=ice&seed=526290'))).toBe(true)
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=ALPINE&seed=373048'))).toBe(true)
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=kalraith&seed=42'))).toBe(true)
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=alpine&seed=373048&gfx=2&time=16'))).toBe(true)
    expect(isDirectSeededPlanetLink(new URLSearchParams('planet=ice&seed=7&meet=yeti'))).toBe(true)
  })

  it('does not trigger straight-in for plain /, planet-only, room=, world=, forge=, or invalid links', () => {
    for (const raw of [
      '',
      'planet=alpine',
      'seed=373048',
      'planet=alpine&seed=373048&room=friends',
      'planet=alpine&seed=373048&room=lobby',
      'planet=alpine&seed=373048&room=public-alpine',
      'world=alpine.373048',
      'planet=alpine&seed=373048&world=alpine.373048',
      'forge=atmosphere&planet=alpine&seed=373048',
      'planet=ice&meet=yeti',
      'planet=alpine&seed=',
      'planet=alpine&seed=NaN',
      'planet=bogus&seed=373048',
    ]) {
      expect(isDirectSeededPlanetLink(new URLSearchParams(raw)), raw || '/').toBe(false)
    }
  })

  it('routes ?planet=alpine&seed=373048 into a parallel Alpine Sierra world with exact seed and resumable address', () => {
    const query = new URLSearchParams('planet=alpine&seed=373048')
    expect(isDirectSeededPlanetLink(query)).toBe(true)

    const { saved, source, freshAlpineSelection } = applyStartWorld(query, none, () => 4242)
    expect(saved).toBeNull()
    expect(source).toBe('link')
    expect(freshAlpineSelection).toBe(true)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)
    for (const [id, value] of Object.entries(ALPINE_SIERRA_SETTINGS)) {
      expect(params.get(id)?.value, id).toBe(value)
    }

    const previews = new PublicPreviews(() => ({ seed: 99999, nameSeed: 88888 }))
    const shell = { room: DEFAULT_ROOM, enteringSavedWorld: false }
    const entry = new EntryWorld({ query, saved: false, freshAlpineSelection, shell, previews })
    const { asked, newParallelAlpine } = entry.room(false)
    expect(isParallelRoom(asked)).toBe(true)
    expect(newParallelAlpine).toBe(true)

    const { target, appliedPreset } = entry.settle(asked)
    expect(target.room).toBe(asked)
    expect(target.recipe).toBeNull()
    expect(appliedPreset).toBe(false)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)

    const loc = { href: 'https://beta.mira.cc/?planet=alpine&seed=373048' }
    const address = new LobbyAddress(loc, { state: null, replaceState(_s, _t, u) { loc.href = String(u) } })
    address.showPlay(asked, encodeWorld())
    const shown = new URL(loc.href)
    expect(shown.searchParams.get('room')).toBe(asked)
    expect(shown.searchParams.get('world')).toContain('alpine.373048')
  })

  it('routes non-Alpine ?planet=ICE&seed=526290 into its own parallel room preserving exact planet and seed', () => {
    const query = new URLSearchParams('planet=ICE&seed=526290')
    expect(isDirectSeededPlanetLink(query)).toBe(true)

    const { saved, source, freshAlpineSelection } = applyStartWorld(query, none, () => 4242)
    expect(saved).toBeNull()
    expect(source).toBe('link')
    expect(freshAlpineSelection).toBe(false)
    expect(currentPlanet().id).toBe('ice')
    expect(worldSeed.value).toBe(526290)

    const previews = new PublicPreviews(() => ({ seed: 11111, nameSeed: 22222 }))
    const entry = new EntryWorld({
      query,
      saved: false,
      freshAlpineSelection,
      shell: { room: DEFAULT_ROOM, enteringSavedWorld: false },
      previews,
    })
    const { asked } = entry.room(false)
    expect(isParallelRoom(asked)).toBe(true)

    const { target } = entry.settle(asked)
    expect(target.room).toBe(asked)
    expect(target.recipe).toBeNull()
    expect(currentPlanet().id).toBe('ice')
    expect(worldSeed.value).toBe(526290)
  })

  it('keeps &room= links and plain / lobby unchanged', () => {
    const withRoom = new URLSearchParams('planet=alpine&seed=373048&room=squad')
    expect(isDirectSeededPlanetLink(withRoom)).toBe(false)
    expect(roomFromQuery(withRoom)).toBe('squad')
    applyStartWorld(withRoom, none, () => 4242)
    expect(currentPlanet().id).toBe('alpine')
    expect(worldSeed.value).toBe(373048)

    const plain = new URLSearchParams('')
    expect(isDirectSeededPlanetLink(plain)).toBe(false)
    const { source } = applyStartWorld(plain, none, () => 4242)
    expect(source).toBe('fresh')
    expect(worldNameSeed.value).toBe(4242)
  })
})
