import { expect, it } from 'vitest'
import { TrailBook } from '../../server/driverTrails'
import { Room, type Peer } from '../../server/room'
import { readTrails, TRAIL_BUCKET_MS, TRAIL_DAY, TRAIL_LIMIT, TRAIL_POINTS } from '../../shared/driverTrails'
import { encodeState, MAX_JSON_BYTES, PROTOCOL_VERSION, type ServerMessage } from '../../shared/protocol'
import { emptyInputLike } from './helpers'

const now = 200 * TRAIL_BUCKET_MS
const route = { world: '1:0', bucket: 200, xz: [0, 0, 8, 0, 16, 2] }

it('only restores bounded grid coordinates and coarse age, even from a contaminated record', () => {
  const raw = { ...route, id: 7, callsign: 'Ada', ip: 'private', profile: {}, chat: 'hello' }
  const book = new TrailBook([[route.world, [raw]]], now)
  raw.xz = []
  expect(book.snapshot(now)).toEqual([[route.world, [{ bucket: 200, xz: route.xz }]]])
  expect(book.get('2:0', now)).toEqual([])
  expect(book.get(route.world, now + TRAIL_DAY * TRAIL_BUCKET_MS - 1)).toHaveLength(1)
  expect(book.snapshot(now + TRAIL_DAY * TRAIL_BUCKET_MS)).toEqual([])
  expect(readTrails(undefined, now)).toEqual([])
  expect(readTrails([null, {}, { ...route, xz: [0, 0, 3, 1, 6, NaN] }, { ...route, bucket: 201 }], now)).toEqual([])
})

it('evicts the oldest run and fits a full ring in a normal message', () => {
  const book = new TrailBook()
  book.add(route, now)
  const xz = Array(2 * TRAIL_POINTS).fill(-100000)
  for (let i = 0; i < TRAIL_LIMIT; ++i) book.add({ ...route, xz }, now)
  const trails = book.get(route.world, now)
  expect(trails).toHaveLength(TRAIL_LIMIT)
  expect(trails[0].xz).toEqual(xz)
  expect(JSON.stringify({ type: 'driver-trails', world: '999999:10', trails }).length).toBeLessThan(MAX_JSON_BYTES)
  expect(book.add({ ...route, xz: xz.concat(0, 0) }, now)).toBe(false)
})

it('sends only completed runs to the next visitor, splitting teleports and surviving an empty room', () => {
  let saved: ReturnType<TrailBook['snapshot']> = []
  const room = new Room('test', { now: () => now, saveTrails: book => { saved = book.snapshot(now) } })
  const join = (r: Room) => {
    const messages: ServerMessage[] = []
    const peer: Peer = { send(data) { if (typeof data === 'string') messages.push(JSON.parse(data)) }, close() {} }
    r.connect(peer)
    r.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name: 'Ada', kind: 'buggy' }))
    return { peer, trails: messages.find(m => m.type === 'driver-trails') }
  }
  const first = join(room)
  expect(first.trails).toBeUndefined()
  for (const x of [0, 8, 16, 24, 32, 40, 48]) room.receive(first.peer, encodeState({
    id: 0, t: now / 1000, p: [x + .25, 42, .3], v: [5, 0, 0], q: [0, 0, 0, 1], w: [0, 0, 0],
    input: emptyInputLike(), teleported: x === 24,
  }))
  room.disconnect(first.peer)
  const cold = new Room('test', { now: () => now, trailBook: () => new TrailBook(saved, now) })
  expect(join(cold).trails?.trails).toEqual([
    { bucket: 200, xz: [0, 0, 8, 0, 16, 0] },
    { bucket: 200, xz: [32, 0, 40, 0, 48, 0] },
  ])
})
