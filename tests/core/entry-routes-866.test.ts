import { afterEach, beforeEach, describe, expect, it } from 'vitest'
import { params, worldGravity, worldNameSeed, worldSeed } from '../../shared/params'
import { worldSpaceBases } from '../../shared/previewParams'
import { exactPublicRoom } from '../../shared/publicRooms'
import { EntryWorld } from '../../src/core/entryWorld'
import { FirstVisit } from '../../src/core/firstVisit'
import { PublicPreviews, isNamedWorldRoom, joinRoom } from '../../src/core/publicWorlds'
import { DEFAULT_ROOM, isDefaultRoom, roomFromQuery } from '../../src/core/roomAddress'
import { applyStartWorld } from '../../src/core/startWorld'
import { isParallelRoom } from '../../src/net/parallel'
import { applyPlanet, currentPlanet } from '../../src/world/planets'
import { nameSeedKeptAcross } from '../../src/world/worldName'

/**
 * Every way a first visit can end up in a world (#866). The first world is made ready before anyone
 * enters, so what stands ready is a guess, and no guess may show in the world that is entered: each
 * route is walked once with nothing made ready and once with it, and must end in the same world,
 * setting for setting, in the same kind of room. A tap that waits for the first world settles the
 * entry twice; the second time may change nothing, or the player waits for a rebuild.
 */
const DRAW = 4242, NAME = 4343
const pub = (id: string) => ['volcanic', 'ice', 'alpine'].indexOf(id) + 7100
const previews = () => {
  const result = new PublicPreviews()
  for (const id of ['volcanic', 'ice', 'alpine']) result.show('public-' + id, { seed: pub(id), nameSeed: 8100 })
  result.show('public-ice#2', { seed: pub('ice'), nameSeed: 8100 })
  return result
}
const CREATED = 'public-alpine#1025~123e4567-e89b-42d3-a456-426614174000'

class Lobby {
  room = DEFAULT_ROOM
  enteringSavedWorld = false
  readonly entry: EntryWorld
  readonly previews = previews()
  constructor(link: string, ready: boolean) {
    const query = new URLSearchParams(link), draws = [DRAW, NAME]
    const { source, freshAlpineSelection } = applyStartWorld(query, null, () => draws.shift() ?? DRAW)
    this.room = isDefaultRoom(roomFromQuery(query)) ? DEFAULT_ROOM : roomFromQuery(query)
    const firstVisit = ready && source === 'fresh' && isDefaultRoom(roomFromQuery(query)) ? new FirstVisit(this.previews) : undefined
    this.entry = new EntryWorld({ query, saved: false, freshAlpineSelection, shell: this, firstVisit, previews: this.previews })
  }
  name(room: string): void { this.room = room; this.entry.firstVisit?.nameRoom(room) }
  /** The World tab's seed field. */
  type(seed: number): void {
    params.set(worldNameSeed.def.id, nameSeedKeptAcross(worldNameSeed.value, worldSeed.value))
    params.set(worldSeed.def.id, seed)
  }
}
/** A planet's card, or its globe, as Shell.applyGalaxyWorld enters it. */
const card = (id: string, seed = pub(id), nameSeed = 8100) => (lobby: Lobby) => {
  applyPlanet(id, seed, { nameSeed, fresh: id === 'alpine' && (isDefaultRoom(lobby.room) || isNamedWorldRoom(lobby.room)) })
}
const saved = (lobby: Lobby) => {
  lobby.enteringSavedWorld = true
  const plan = Object.fromEntries(params.all().filter(p => p.def.scope === 'world').map(p => [p.def.id, p.def.default]))
  params.applySnapshot({ ...plan, 'terrain.look': 1, 'world.seed': 777, 'world.gravity': 5 })
}

interface Route {
  link?: string
  /** What is done in the lobby before the entry is asked for. */
  lobby?: (lobby: Lobby) => void
  /** What the tap itself applies. */
  tap?: (lobby: Lobby) => void
  world: [planet: string, seed: number, bases: number, room: 'public' | 'own' | 'named']
}
const routes: Record<string, Route> = {
  'the public world on offer': { world: ['volcanic', pub('volcanic'), 2, 'public'] },
  'the public room replaced the first preview before the tap': {
    lobby: l => l.previews.show('public-volcanic', { seed: 982014, nameSeed: 982014 }),
    world: ['volcanic', 982014, 2, 'public'],
  },
  'a planet card': { tap: card('ice'), world: ['ice', pub('ice'), 2, 'public'] },
  'the Alpine card': { tap: card('alpine'), world: ['alpine', pub('alpine'), 2, 'public'] },
  'an Alpine that is not the public one': { tap: card('alpine', 9001, 9002), world: ['alpine', 9001, 2, 'own'] },
  'a public world somebody made': { lobby: l => { l.room = CREATED }, tap: card('alpine', 9001, 9002), world: ['alpine', 9001, 2, 'public'] },
  'a second room of a public planet': { lobby: l => { l.room = 'public-ice#2' }, tap: card('ice'), world: ['ice', pub('ice'), 2, 'public'] },
  'a seed typed': { lobby: l => l.type(555), world: ['volcanic', pub('volcanic'), 2, 'public'] },
  'a named room': { lobby: l => l.name('ridge-friends'), world: ['volcanic', DRAW, 2, 'named'] },
  'a named room, cleared again': { lobby: l => { l.name('ridge-friends'); l.name('') }, world: ['volcanic', pub('volcanic'), 2, 'public'] },
  'a seed, then a room': { lobby: l => { l.type(555); l.name('ridge-friends') }, world: ['volcanic', 555, 2, 'named'] },
  'a room, then a seed': { lobby: l => { l.name('ridge-friends'); l.type(555) }, world: ['volcanic', 555, 2, 'named'] },
  'a room, then a planet card': { lobby: l => l.name('ridge-friends'), tap: card('ice'), world: ['ice', pub('ice'), 2, 'named'] },
  'a room, then the Alpine card': { lobby: l => l.name('ridge-friends'), tap: card('alpine'), world: ['alpine', pub('alpine'), 2, 'named'] },
  'a saved world': { tap: saved, world: ['desert', 777, 2, 'own'] },
  'a link with a world': { link: 'world=ice.777', world: ['ice', 777, 2, 'own'] },
  'a link with a planet and a seed': { link: 'planet=desert&seed=5512', world: ['desert', 5512, 2, 'own'] },
  'a link with a planet': { link: 'planet=ice', world: ['ice', pub('ice'), 2, 'public'] },
  'a link with Alpine': { link: 'planet=alpine', world: ['alpine', pub('alpine'), 2, 'public'] },
  'a link with a seed': { link: 'seed=5512', world: ['volcanic', 5512, 2, 'own'] },
  'a link to a room': { link: 'room=ridge-friends', world: ['volcanic', DRAW, 2, 'named'] },
  'a link to a public planet': { link: 'room=public-ice%231', world: ['ice', pub('ice'), 2, 'public'] },
  'an old link to a public planet, by its plain name': { link: 'room=public-ice', world: ['volcanic', pub('volcanic'), 2, 'public'] },
}
/** Settings turned in the lobby before any of it. */
const turned: Record<string, () => void> = {
  'nothing turned': () => {},
  'settings turned first': () => { params.set(worldGravity.def.id, 5); params.set('bots.count', 2); params.set('sun.nightSkyFill', 1) },
  'space bases turned first': () => { params.set(worldSpaceBases.def.id, 1) },
}

const reset = () => { for (const p of params.all()) params.set(p.def.id, p.def.default) }
const world = () => { const { 'sun.dayEpoch': _, ...all } = params.snapshot('world'); return all }
beforeEach(reset)
afterEach(reset)

/** Walk a route to its entry. `waited`: the tap came before the first world was ready. */
function walk(route: Route, turn: () => void, ready: boolean, waited = false) {
  reset()
  const lobby = new Lobby(route.link ?? '', ready)
  turn()
  route.lobby?.(lobby)
  const settle = () => { route.tap?.(lobby); return lobby.entry.settle(lobby.entry.room().asked) }
  const changed: string[] = []
  if (waited) settle()
  const stop = params.onChange(id => { if (waited) changed.push(id) })
  const { target } = settle()
  stop()
  const room = isParallelRoom(target.room) ? 'own' : isDefaultRoom(target.room) || exactPublicRoom(target.room) ? 'public' : 'named'
  return { world: world(), room, changed }
}

describe('a first visit enters', () => {
  for (const [name, route] of Object.entries(routes)) {
    for (const [first, turn] of Object.entries(turned)) {
      it(`${name}, ${first}`, () => {
        const plain = walk(route, turn, false), made = walk(route, turn, true), waited = walk(route, turn, true, true)
        expect(made).toEqual(plain)
        expect({ ...waited, changed: [] }).toEqual(plain)
        expect(waited.changed).toEqual([])
        if (first === 'nothing turned') {
          expect([currentPlanet().id, worldSeed.value, worldSpaceBases.value, made.room]).toEqual(route.world)
        }
      })
    }
  }

  // The dive connects to a room before the entry asks for one. Any other room than the one then
  // joined costs the player a second connection, and an own room by another name is another room.
  for (const [name, route] of Object.entries(routes)) {
    it(`${name}: the tap connects to the room the entry joins`, () => {
      reset()
      const lobby = new Lobby(route.link ?? '', true)
      route.lobby?.(lobby)
      // A tap knows the planet and seed its landing will set; Play lands on the world in hand.
      const planet = route.tap ? route.world[0] : currentPlanet().id, seed = route.tap ? route.world[1] : worldSeed.value
      if (route.tap === saved) lobby.enteringSavedWorld = true
      const early = () => joinRoom(lobby.entry.room(false, planet, seed).asked, planet).room
      const first = early()
      // Backed out of and tapped again.
      expect(early()).toBe(first)
      route.tap?.(lobby)
      expect(lobby.entry.settle(lobby.entry.room().asked).target.room).toBe(first)
    })
  }

  it('another planet than its link names, and connects to that planet\'s public room', () => {
    const lobby = new Lobby('planet=desert&seed=5512', true)
    const early = joinRoom(lobby.entry.room(false, 'ice', pub('ice')).asked, 'ice').room
    card('ice')(lobby)
    expect(lobby.entry.settle(lobby.entry.room().asked).target.room).toBe(early)
    expect(early).toBe('public-ice')
  })

  it('a room of the player\'s own keeps a world setting that was there before the first world was chosen', () => {
    const start = (ready: boolean) => {
      reset()
      const query = new URLSearchParams(), draws = [DRAW, NAME]
      applyStartWorld(query, null, () => draws.shift() ?? DRAW)
      params.set('bots.count', 2, 'preset')
      const shell = { room: DEFAULT_ROOM, enteringSavedWorld: false }
      const drawsForLobby = previews()
      const entry = new EntryWorld({ query, saved: false, freshAlpineSelection: false, shell, previews: drawsForLobby, firstVisit: ready ? new FirstVisit(drawsForLobby) : undefined })
      shell.room = 'ridge-friends'
      entry.firstVisit?.nameRoom(shell.room)
      entry.settle(entry.room().asked)
      return world()
    }
    const plain = start(false)
    expect(plain['bots.count']).toBe(2)
    expect(start(true)).toEqual(plain)
  })
})
