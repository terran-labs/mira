import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { PresenceReporter } from '../../server/presenceReporter'
import { PRESENCE_REFRESH_MS, REFRESH_MS, RoomRegistry, STALE_MS } from '../../server/registry'
import { Room, type Peer } from '../../server/room'
import { params } from '../../shared/params'
import { encodeState, MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import type { PublicRoomSummary } from '../../shared/publicRooms'
import type { RecipeId } from '../../shared/recipes'
import { PublicPreviews } from '../../src/core/publicWorlds'
import { applyRoomWorld } from '../../src/net/params'
import { BroughtHour } from '../../src/world/arch/archClock'
import { ArchPreviews } from '../../src/world/arch/archPreviews'
import { ArchSeats } from '../../src/world/arch/archSeats'
import type { ArchDestination } from '../../src/world/arch/contract'
import { applyPlanet, PLANETS } from '../../src/world/planets'
import { bindDayClock, currentHour, effectiveDayLength, hourAt, setDayClock } from '../../src/world/sky/dayCycle'
import { emptyInputLike } from '../net/helpers'

// Otherwise the opening shows daylight and the driver comes out at night.

let before: ReturnType<typeof params.snapshot>
beforeEach(() => {
  before = params.snapshot()
  // The world the driver stands in has days of its own, and they are not the far world's.
  params.set('sun.dayFloor', 2700, 'preset')
})
afterEach(() => { params.applySnapshot(before, 'preset'); vi.useRealTimers() })

/** A public world in the real room, reported to the real directory, and a ring elsewhere that shows it. `behind`: how late the driver's own clock is, ms. */
function farWorld(recipe: RecipeId, behind = 0) {
  vi.useFakeTimers({ now: 1_767_312_345_000 })
  const room = new Room('public-' + recipe, { now: Date.now }), registry = new RoomRegistry()
  const reporter = new PresenceReporter(async r => {
    registry.report(r.room, r.players, Date.now(), r.recipeId, r.active, r.held, r.seed, r.nameSeed, r.clock)
  })
  const say = (peer: Peer, message: object | Uint8Array) => {
    room.receive(peer, message instanceof Uint8Array ? message : JSON.stringify(message))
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
  /** That player stays for as long, out driving or with their page in the background. */
  const stay = async (peer: Peer, seconds: number, drives = true) => {
    for (let t = 0; t < seconds; t++) {
      await vi.advanceTimersByTimeAsync(1000)
      if (!hidden) ring.approach(close)
      say(peer, drives ? encodeState({ id: 0, t, p: [t, 0, 0], q: [0, 0, 0, 1], v: [1, 0, 0], w: [0, 0, 0], input: emptyInputLike(), paused: false }) : { type: 'ping', t })
    }
  }
  const seats = new ArchSeats(new PublicPreviews(), () => null)
  let shown: ArchDestination | undefined, close = false, hidden = false, asked = 0
  const ring = new ArchPreviews(seats, planet => { shown = planet },
    async () => {
      asked++
      const summary = JSON.parse(JSON.stringify(registry.publicDirectory(new URLSearchParams(), Date.now(), MAX_ROOM_PLAYERS))) as PublicRoomSummary
      return { ...summary, generatedAt: summary.generatedAt + behind }
    })
  const look = async () => { ring.select(recipe); await vi.advanceTimersByTimeAsync(0) }
  const near = (on: boolean) => { close = on; ring.approach(on) }
  /** The driver's page is paused or in the background: it draws no frame. */
  const hide = (on: boolean) => { hidden = on }
  const goingIn = (on: boolean) => ring.reserve(on)
  const pictured = () => seats.hour(shown!, Date.now() / 1000)
  /** What a driver's own page makes of the welcome they get there now. */
  const found = (world: Record<string, number>) => {
    const of = (id: string) => Number(world[id] ?? params.get(id)!.def.default)
    return hourAt(of('sun.timeOfDay'), of('sun.dayEpoch'), effectiveDayLength(of('sun.dayLength'), recipe, of('sun.dayFloor')), Date.now() / 1000)
  }
  return { join, stay, say, look, near, hide, goingIn, pictured, found, asked: () => asked }
}

it.each([
  ['a world entered from the lobby', 'ares', 11.25, {}, true],
  ['a running Alpine, whose day is its own', 'alpine', 9.2, { 'sun.dayLength': -1 }, true],
  ['a world where somebody made the shortest day longer', 'alpine', 9.2, { 'sun.dayLength': -1, 'sun.dayFloor': 2000 }, true],
  ['a world whose day somebody stopped', 'desert', 21.5, { 'sun.dayLength': 0 }, true],
  // Its clock then counts from no moment at all.
  ['a world that started over, its only player away from the page,', 'ares', 11.25, {}, false],
] as const)('shows %s at the hour the driver then finds there', async (_name, recipe, hour, more, drives) => {
  const far = farWorld(recipe), host = far.join(hour, more)
  await far.stay(host.peer, 320, drives)
  await far.look()
  // The ring does not ask again while the driver waits in front of it.
  await far.stay(host.peer, 200, drives)
  const pictured = far.pictured()
  expect(pictured).not.toBeNull()
  // The driver offers an hour of their own, as into an empty room. The room keeps its own.
  expect(pictured!).toBeCloseTo(far.found(far.join(3).world), 1)
})

it.each([
  ['', 0],
  [', on a page whose clock is ten minutes late', 600_000],
  // More milliseconds than a timer can wait.
  [', on a page whose clock is a month late', 30 * 86_400_000],
])('follows an hour somebody in the far world sets, with nobody coming or going%s', async (_name, behind) => {
  const far = farWorld('ares', behind), host = far.join(11.25)
  await far.look()
  far.near(true)
  await far.stay(host.peer, 60)
  far.say(host.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
  far.say(host.peer, { type: 'param', id: 'sun.dayEpoch', value: Date.now() / 1000 })
  // The driver only waits there, and looks at nothing else meanwhile.
  await far.stay(host.peer, 100)
  far.near(false)
  expect(far.pictured()!).toBeCloseTo(far.found(far.join(3).world), 1)
  expect(far.pictured()!).toBeCloseTo((23 + 100 / 720 * 24) % 24, 1)
})

it('tells a driver who comes back soon of an hour set meanwhile as soon as the last answer is old', async () => {
  const far = farWorld('ares'), host = far.join(11.25)
  await far.look()
  await far.stay(host.peer, 20)
  far.say(host.peer, { type: 'param', id: 'sun.timeOfDay', value: 23 })
  far.say(host.peer, { type: 'param', id: 'sun.dayEpoch', value: Date.now() / 1000 })
  await far.stay(host.peer, 20)
  far.near(true)
  await far.stay(host.peer, 10)
  far.near(false)
  expect(far.pictured()!).toBeCloseTo((23 + 30 / 720 * 24) % 24, 1)
})

it('asks nothing while the driver has the page paused or out of sight, and looks again when they are back', async () => {
  const far = farWorld('ares'), host = far.join(11.25)
  far.near(true)
  await far.look()
  far.hide(true)
  const asked = far.asked()
  await far.stay(host.peer, 200)
  expect(far.asked()).toBe(asked)
  far.hide(false)
  await far.stay(host.peer, 2)
  expect(far.asked()).toBe(asked + 1)
})

it('keeps its hour while the driver goes in, also when the far world starts over just then', async () => {
  const far = farWorld('ares'), host = far.join(11.25), start = Date.now()
  await far.look()
  far.near(true)
  await far.stay(host.peer, 280, false)
  far.goingIn(true)
  await far.stay(host.peer, 100, false)
  expect(far.pictured()).not.toBeNull()
  expect(far.pictured()!).toBeCloseTo((11.25 + (Date.now() - start) / 1000 / 720 * 24) % 24, 1)
  // The driver turned away, and the ring follows again.
  far.goingIn(false)
  await far.stay(host.peer, 5, false)
  far.near(false)
  expect(far.pictured()!).toBeCloseTo(far.found(far.join(3).world), 1)
})

it('leaves the hour to the ring when the far world is empty or its room does not tell a sensible one', () => {
  const planet = { seed: 21, nameSeed: 22 }, previews = new PublicPreviews(() => planet)
  const seats = new ArchSeats(previews, () => null), to = { recipe: 'ares', seed: 21 }
  previews.get('public-ares')
  expect(seats.hour(to, 100)).toBeNull()
  for (const clock of [undefined, null, [12, 50], ['12', 50, 720], [NaN, 50, 720], { hour: 12 }]) {
    previews.show('public-ares', { ...planet, clock: clock as never })
    expect(seats.hour(to, 100), JSON.stringify(clock)).toBeNull()
  }
  previews.show('public-ares', { ...planet, clock: [12, 50, 720] })
  expect(seats.hour(to, 410)).toBeCloseTo(0)
  // Another planet stands there by now.
  expect(seats.hour({ ...to, seed: 9 }, 410)).toBeNull()
  // Nobody is there any more, or the world just left has been given up.
  previews.quiet('public-ares#1')
  expect(seats.hour(to, 410)).toBeNull()
  previews.show('public-ares', { ...planet, clock: [12, 50, 720] }, Date.now() - 1)
  expect(seats.hour(to, 410)).toBeNull()
})

it('has the driver come out at the hour they saw when the last player has left and the server makes the world anew', async () => {
  vi.useFakeTimers({ now: 1_767_312_345_000 })
  setDayClock(() => Date.now() / 1000)
  const stop = bindDayClock()
  try {
    for (const others of [0, 1]) for (const recipe of ['alpine', 'volcanic']) {
      const room = new Room('public-' + recipe, { now: Date.now })
      const enter = (hour: number | null) => {
        applyPlanet(recipe, 5, { nameSeed: 6, source: 'preset', resetWorld: true, fresh: recipe === 'alpine', timeOfDay: hour ?? 14 })
        const brought = new BroughtHour(() => others === 0)
        brought.offer(hour)
        const peer = { send(data: unknown) {
          const message = typeof data === 'string' ? JSON.parse(data) : {}
          if (message.type === 'welcome') applyRoomWorld(message.params)
        }, close() {} } as Peer
        room.connect(peer)
        room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, terrainRevision: 99, name: 'Driver', params: params.snapshot('world', true) }))
        brought.welcomed()
      }
      if (others) enter(null)
      const running = currentHour()
      await vi.advanceTimersByTimeAsync(1000)
      enter(19)
      await vi.advanceTimersByTimeAsync(0)
      // With somebody there the room's own day goes on.
      const wanted = others ? hourAt(running, 0, effectiveDayLength(), 1) : 19
      expect(Math.abs((currentHour() - wanted + 36) % 24 - 12), `${recipe}, ${others} there`).toBeLessThan(0.1)
    }
  } finally {
    stop()
    setDayClock(() => Date.now() / 1000)
  }
})

it('does not write to storage at every step of an hour somebody drags, and does not lose the last one', () => {
  const registry = new RoomRegistry()
  const report = (now: number, hour: number) => registry.report('public-ares', 1, now, 'ares', 1, 0, 5, 6, [hour, 1000, 720])
  let now = 1_767_312_345_000, writes = 0, stored = -Infinity
  const start = now
  for (; now < start + 2 * STALE_MS; now += 10_000) {
    if (report(now, now / 1000 % 24) === 'save') { writes++; stored = now }
    // An entry older than this is thrown away when the registry wakes up again.
    expect(now - stored).toBeLessThan(STALE_MS)
  }
  expect(writes).toBeLessThanOrEqual(2 * STALE_MS / REFRESH_MS + 1)
  report(now, 7)
  expect(report(now + PRESENCE_REFRESH_MS, 7)).toBe('save')
  expect(new RoomRegistry(registry.save()).entry('public-ares')?.clock).toEqual([7, 1000, 720])
})
