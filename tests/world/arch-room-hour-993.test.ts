import { afterEach, expect, it, vi } from 'vitest'
import { PresenceReporter } from '../../server/presenceReporter'
import { RoomRegistry } from '../../server/registry'
import { Room, type Peer } from '../../server/room'
import { params } from '../../shared/params'
import { MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import type { PublicRoomSummary } from '../../shared/publicRooms'
import type { RecipeId } from '../../shared/recipes'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { ArchPreviews } from '../../src/world/arch/archPreviews'
import { ArchSeats } from '../../src/world/arch/archSeats'
import type { ArchDestination } from '../../src/world/arch/contract'
import { PLANETS } from '../../src/world/planets'
import { effectiveDayLength, hourAt } from '../../src/world/sky/dayCycle'

// Otherwise the opening shows daylight and the driver comes out at night.

afterEach(() => vi.useRealTimers())

/** A public world in the real room, reported to the real directory, and a ring elsewhere that shows it. */
function farWorld(recipe: RecipeId) {
  vi.useFakeTimers({ now: 1_767_312_345_000 })
  const room = new Room('public-' + recipe, { now: Date.now }), registry = new RoomRegistry()
  const reporter = new PresenceReporter(async r => {
    registry.report(r.room, r.players, Date.now(), r.recipeId, r.active, r.held, r.seed, r.nameSeed, r.clock)
  })
  const say = (peer: Peer, message: object) => {
    room.receive(peer, JSON.stringify(message))
    void reporter.report({ room: room.name, ...room.presence(true), nameSeed: room.worldNameSeed }, null)
  }
  const join = (hour: number, more: object = {}) => {
    let world: Record<string, number> = {}
    const peer = { send(data: unknown) {
      const message = typeof data === 'string' ? JSON.parse(data) : {}
      if (message.type === 'welcome') world = message.params
    }, close() {} } as Peer
    room.connect(peer)
    say(peer, { type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, terrainRevision: 99, name: 'Driver', params: {
      'terrain.look': PLANETS.find(p => p.id === recipe)!.values['terrain.look'], 'world.seed': 5, 'world.nameSeed': 6,
      'sun.timeOfDay': hour, 'sun.dayEpoch': Date.now() / 1000, 'sun.dayLength': 720, ...more,
    } })
    return { peer, world }
  }
  /** That player stays for as long, and says so each second as a page does. */
  const stay = async (peer: Peer, seconds: number) => {
    for (let t = 0; t < seconds; t++) { await vi.advanceTimersByTimeAsync(1000); say(peer, { type: 'ping', t }) }
  }
  const seats = new ArchSeats(new PublicPreviews(), () => null)
  let shown: ArchDestination | undefined
  const ring = new ArchPreviews(seats, planet => { shown = planet },
    async () => JSON.parse(JSON.stringify(registry.publicDirectory(new URLSearchParams(), Date.now(), MAX_ROOM_PLAYERS))) as PublicRoomSummary)
  const look = async () => { ring.select(recipe); await vi.advanceTimersByTimeAsync(0) }
  const pictured = () => seats.hour(shown!, Date.now() / 1000)
  /** What a driver's own page makes of the welcome they get there now. */
  const found = (world: Record<string, number>) => {
    const of = (id: string) => Number(world[id] ?? params.get(id)!.def.default)
    return hourAt(of('sun.timeOfDay'), of('sun.dayEpoch'), effectiveDayLength(of('sun.dayLength'), recipe), Date.now() / 1000)
  }
  return { join, stay, say, look, pictured, found }
}

it.each([
  ['a world entered from the lobby', 'ares', 11.25, {}],
  ['a running Alpine, whose day is its own', 'alpine', 9.2, { 'sun.dayLength': -1 }],
  ['a world whose day somebody stopped', 'desert', 21.5, { 'sun.dayLength': 0 }],
] as const)('shows %s at the hour the driver then finds there', async (_name, recipe, hour, more) => {
  const far = farWorld(recipe), host = far.join(hour, more)
  await far.stay(host.peer, 300)
  await far.look()
  // The ring does not ask again while the driver waits in front of it.
  await far.stay(host.peer, 200)
  const pictured = far.pictured()
  expect(pictured).not.toBeNull()
  // The driver offers an hour of their own, as into an empty room. The room keeps its own.
  expect(pictured!).toBeCloseTo(far.found(far.join(3).world), 1)
})

it('follows an hour somebody in the far world sets, with nobody coming or going', async () => {
  const far = farWorld('ares'), host = far.join(11.25)
  await far.stay(host.peer, 60)
  far.say(host.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
  far.say(host.peer, { type: 'param', id: 'sun.dayEpoch', value: Date.now() / 1000 })
  await far.stay(host.peer, 20)
  await far.look()
  expect(far.pictured()!).toBeCloseTo(far.found(far.join(3).world), 1)
  expect(far.pictured()!).toBeCloseTo(23 + 20 / 720 * 24, 1)
})

it('leaves the hour to the ring when the far world is empty or its room does not tell a sensible one', () => {
  const planet = { seed: 21, nameSeed: 22 }, previews = new PublicPreviews(() => planet)
  const seats = new ArchSeats(previews, () => null), to = { recipe: 'ares', seed: 21 }
  previews.get('public-ares')
  expect(seats.hour(to, 100)).toBeNull()
  for (const clock of [undefined, null, [12, 50], ['12', 50, 720], [12, 0, 720], [99, 50, 720], { hour: 12 }]) {
    previews.show('public-ares', { ...planet, clock: clock as never })
    expect(seats.hour(to, 100), JSON.stringify(clock)).toBeNull()
  }
  previews.show('public-ares', { ...planet, clock: [12, 50, 720] })
  expect(seats.hour(to, 410)).toBeCloseTo(0)
  // Another planet stands there by now.
  expect(seats.hour({ ...to, seed: 9 }, 410)).toBeNull()
})
