import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { releaseRoomId, RoomRegistry } from '../../server/registry'
import worker, { RoomDO } from '../../server/worker'
import { params } from '../../shared/params'
import { encodeState, MAX_ROOM_PLAYERS, PROTOCOL_VERSION } from '../../shared/protocol'
import type { RecipeId } from '../../shared/recipes'
import { ArchClocks } from '../../src/world/arch/archClocks'
import { archDestinationRoom } from '../../src/world/arch/archCrossing'
import { archDestinations } from '../../src/world/arch/params'
import { PLANETS } from '../../src/world/planets'
import { effectiveDayLength, hourAt } from '../../src/world/sky/dayCycle'
import { emptyInputLike } from '../net/helpers'

// Otherwise friends who follow each other through a ring see daylight in it and come out at night.

let before: ReturnType<typeof params.snapshot>
beforeEach(() => {
  before = params.snapshot()
  vi.useFakeTimers({ now: 1_767_312_345_000 })
  // The world the driver stands in has days of its own, and they are not the far world's.
  params.set('sun.dayFloor', 2700, 'preset')
})
afterEach(() => { params.applySnapshot(before, 'preset'); vi.useRealTimers() })

class Socket {
  sent: { type: string; params?: Record<string, number>; clocks?: unknown[] }[] = []
  constructor(private attachment: unknown) {}
  send(data: unknown): void { if (typeof data === 'string') this.sent.push(JSON.parse(data)) }
  close(): void {}
  serializeAttachment(value: unknown): void { this.attachment = value }
  deserializeAttachment(): unknown { return this.attachment }
}

/** The room server with each room an object of its own, asleep or awake, and the directory they report to. */
function server() {
  const stores = new Map<string, Map<string, unknown>>(), sockets = new Map<string, Socket[]>(), awake = new Map<string, Promise<RoomDO>>()
  const registry = new RoomRegistry(), asked: string[] = []
  let stuck = false, joined = 0
  const at = <T>(map: Map<string, T>, name: string, make: () => T): T => map.get(name) ?? (map.set(name, make()), map.get(name)!)
  const env = {
    ASSETS: { fetch: async () => new Response('a page') },
    ROOMS: {
      idFromName: (name: string) => name,
      get: (name: string) => ({ fetch: async (req: Request): Promise<Response> => {
        if (name === '#status') {
          const r = await req.json() as Parameters<typeof report>[0]
          report(r)
          return new Response(null, { status: 204 })
        }
        asked.push(name)
        if (stuck) return new Promise(() => {})
        return (await object(name)).fetch(req)
      } }),
    },
  }
  const report = (r: { room: string; players: number; recipeId: RecipeId; active?: number; held?: number; seed?: number; nameSeed?: number; clock?: unknown }) =>
    registry.report(r.room, r.players, Date.now(), r.recipeId, r.active, r.held, r.seed, r.nameSeed, r.clock as never)
  const object = (name: string): Promise<RoomDO> => at(awake, name, async () => {
    const store = at(stores, name, () => new Map())
    let ready: Promise<unknown> = Promise.resolve()
    const made = new RoomDO({
      storage: {
        get: async (key: string) => structuredClone(store.get(key)),
        put: async (key: string, value: unknown) => { store.set(key, structuredClone(value)) },
        delete: async (key: string) => store.delete(key), deleteAll: async () => store.clear(), setAlarm: async () => {},
      },
      waitUntil: () => {}, acceptWebSocket: () => {}, getWebSockets: () => at(sockets, name, () => []),
      blockConcurrencyWhile: (run: () => Promise<unknown>) => (ready = run()),
    } as never, env as never)
    await ready
    return made
  })
  const say = async (name: string, socket: Socket, message: object | Uint8Array) => {
    await (await object(name)).webSocketMessage(socket as never, message instanceof Uint8Array ? message.buffer as ArrayBuffer : JSON.stringify(message))
    await vi.advanceTimersByTimeAsync(0)
  }
  const join = async (name: string, recipe: string, more: object = {}) => {
    const socket = new Socket({ room: name.split('@')[0] })
    at(sockets, name, () => []).push(socket)
    // Woken afresh, the room takes up every open connection, as it does one that comes in over the network.
    awake.delete(name)
    await say(name, socket, { type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, sparseWorld: true, alpineRelief4: true, terrainRevision: 99, name: 'Driver', resume: `a-secret-of-socket-${++joined}`, params: {
      'terrain.look': PLANETS.find(p => p.id === recipe)!.values['terrain.look'], 'world.seed': 5, 'world.nameSeed': 6, 'world.arch': true,
      'sun.timeOfDay': 3, 'sun.dayEpoch': Date.now() / 1000, 'sun.dayLength': 720, ...more,
    } })
    return socket
  }
  /** The connection breaks: a place is kept for the player. */
  const drop = async (name: string, socket: Socket) => {
    const open = at(sockets, name, () => [])
    open.splice(open.indexOf(socket), 1)
    await (await object(name)).webSocketClose(socket as never, 1006, '', false)
  }
  return { env, stores, registry, asked, join, say, drop, stick: () => { stuck = true }, sleep: (name: string) => awake.delete(name) }
}

/** Friends in the private room "den" on `home`, whose ring shows `far`, and a driver among them. */
async function group(home: string, far: string, more: object = {}, release = '') {
  const s = server(), den = release ? releaseRoomId('den', release) : 'den'
  if (release) s.stores.set(den, new Map([['release', release]]))
  const driver = await s.join(den, home, more)
  const room = archDestinationRoom('den', home, far)!.room, destinations = archDestinations(home, null, home), to = destinations.find(d => d.recipe === far)!
  const ring = new ArchClocks(() => ({ room: 'den', recipe: home }), told => {
    const had = driver.sent.length
    void s.say(den, driver, { type: 'arch-clocks' })
    waiting = () => {
      const answer = driver.sent.slice(had).find(m => m.type === 'arch-clocks')
      if (answer) { waiting = () => {}; told(answer.clocks) }
    }
    return true
  }, () => Date.now())
  let waiting = () => {}
  /** Seconds the driver spends in front of the ring or away from it. */
  const wait = async (seconds: number, near = true) => {
    for (let t = 0; t < seconds; t++) {
      ring.approach(near, destinations)
      await vi.advanceTimersByTimeAsync(1000)
      waiting()
      // Silence would count as a lost connection.
      if (t % 5 === 0) await s.say(den, driver, { type: 'ping', t })
    }
  }
  const pictured = () => ring.hour(to, Date.now() / 1000)
  /** What a driver's own page makes of the welcome they get there now. */
  const found = async () => {
    const world = (await s.join(room, far)).sent.find(m => m.type === 'welcome')!.params!
    const of = (id: string) => Number(world[id] ?? params.get(id)!.def.default)
    return hourAt(of('sun.timeOfDay'), of('sun.dayEpoch'), effectiveDayLength(of('sun.dayLength'), far, of('sun.dayFloor')), Date.now() / 1000)
  }
  const answers = () => driver.sent.filter(m => m.type === 'arch-clocks')
  return { ...s, den, driver, room, ring, wait, pictured, found, answers }
}

it.each([
  ['a world a friend is in', 'desert', 'ares', { 'sun.timeOfDay': 11.25 }, 'in it'],
  ['an Alpine, whose day is its own', 'archipelago', 'alpine', { 'sun.timeOfDay': 20.5, 'sun.dayLength': -1 }, 'in it'],
  ['the world behind the ring', 'ares', 'desert', { 'sun.timeOfDay': 21.5, 'sun.dayLength': 0 }, 'in it'],
  ['a world whose room sleeps', 'desert', 'ares', { 'sun.timeOfDay': 11.25 }, 'asleep'],
  ['a world whose only player lost their connection', 'archipelago', 'alpine', { 'sun.timeOfDay': 20.5, 'sun.dayLength': -1 }, 'cut off'],
  ['such a world whose room sleeps too', 'archipelago', 'alpine', { 'sun.timeOfDay': 20.5, 'sun.dayLength': -1 }, 'cut off, asleep'],
] as const)('shows %s at the hour the driver then finds there', async (_name, home, far, hour, friend) => {
  const g = await group(home, far), host = await g.join(g.room, far, hour)
  await vi.advanceTimersByTimeAsync(20_000)
  if (friend.startsWith('cut off')) await g.drop(g.room, host)
  if (friend.endsWith('asleep')) g.sleep(g.room)
  // Longer than a place is kept: what it stored about them is old, but they are still connected.
  if (friend === 'asleep') await vi.advanceTimersByTimeAsync(40_000)
  await g.wait(5)
  const pictured = g.pictured()
  expect(pictured).not.toBeNull()
  expect(pictured!).toBeCloseTo(await g.found(), 1)
})

it('follows an hour a friend sets while the driver waits there, and not while the driver goes in', async () => {
  const g = await group('desert', 'ares'), host = await g.join(g.room, 'ares', { 'sun.timeOfDay': 11.25 })
  const set = async (hour: number) => {
    await g.say(g.room, host, { type: 'param', id: 'sun.timeOfDay', value: hour })
    await g.say(g.room, host, { type: 'param', id: 'sun.dayEpoch', value: Date.now() / 1000 })
  }
  await g.wait(30)
  await set(23)
  await g.wait(50)
  expect(g.pictured()!).toBeCloseTo((23 + 50 / 720 * 24) % 24, 1)
  g.ring.reserve(true)
  await set(6)
  await g.wait(60)
  expect(g.pictured()!).toBeCloseTo((23 + 110 / 720 * 24) % 24, 1)
  g.ring.reserve(false)
  await g.wait(3)
  expect(g.pictured()!).toBeCloseTo(6 + 63 / 720 * 24, 1)
})

it('tells a driver nothing but that it is not known where they would start a new world, and leaves no trace there', async () => {
  const unknown = [{ type: 'arch-clocks', clocks: [null, null] }]
  const empty = await group('desert', 'ares')
  await empty.wait(5)
  expect(empty.answers()).toEqual(unknown)
  expect(empty.asked.includes(empty.room)).toBe(true)
  expect(empty.stores.get(empty.room)!.size).toBe(0)

  const left = await group('desert', 'ares'), friend = await left.join(left.room, 'ares')
  await left.say(left.room, friend, { type: 'leave' })
  await left.wait(5)
  expect(left.answers()).toEqual(unknown)

  const expired = await group('desert', 'ares')
  await expired.drop(expired.room, await expired.join(expired.room, 'ares'))
  expired.sleep(expired.room)
  await vi.advanceTimersByTimeAsync(40_000)
  await expired.wait(5)
  expect(expired.answers()).toEqual(unknown)

  const late = await group('desert', 'ares')
  await late.join(late.room, 'ares')
  late.stick()
  await late.wait(5)
  expect(late.answers()).toEqual(unknown)

  // The group's friends on another release are in a world of their own.
  const apart = await group('desert', 'ares', {}, '26.12.2301')
  await apart.join(apart.room, 'ares')
  await apart.wait(5)
  expect(apart.answers()).toEqual(unknown)
})

it('tells nobody outside the group, and never the public list', async () => {
  const g = await group('desert', 'ares')
  await g.join(g.room, 'ares', { 'sun.timeOfDay': 11.25 })
  await g.wait(5)
  expect(g.pictured()).not.toBeNull()
  const list = JSON.stringify(g.registry.publicDirectory(new URLSearchParams(), Date.now(), MAX_ROOM_PLAYERS))
  expect(list.includes('den')).toBe(false)
  expect(g.registry.entry(g.room)?.clock).toBe(undefined)
  const asked = g.asked.length
  for (const host of ['mira.cc', 'arch', 'beta.mira.cc']) for (const path of [`/arch-clock?room=${g.room}`, `/arch-clock/${g.room}`, `/${g.room}/arch-clock`]) {
    const answer = await worker.fetch(new Request(`https://${host}${path}`, { method: 'POST', body: '{"recipe":"ares"}' }), g.env as never)
    expect((await answer.text()).includes('11.25'), host + path).toBe(false)
  }
  expect(g.asked.length).toBe(asked)
})

it('does nothing at all where no ring stands', async () => {
  const g = await group('desert', 'ares', { 'world.arch': false })
  await g.join(g.room, 'ares')
  await g.wait(5)
  expect(g.answers()).toEqual([])
  expect(g.asked).toEqual([])
})
