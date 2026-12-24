import { previewFixture } from '../core/previewFixture'
import { expect, it } from 'vitest'
import type { Channel } from '../../shared/channel'
import { applyChannelDefaults, defineParam, params } from '../../shared/params'
import { PROTOCOL_VERSION, type ClientMessage, type ServerMessage } from '../../shared/protocol'
import { IDLE_RESET_MS, type Peer, Room } from '../../server/room'

const preview = defineParam<number>(previewFixture)

function join(room: Room, channel: Channel, { sparse = true, world = {} }: {
  sparse?: boolean; world?: Record<string, number | boolean>
} = {}) {
  const messages: ServerMessage[] = []
  const peer: Peer = {
    send(msg) { if (typeof msg === 'string') messages.push(JSON.parse(msg)) },
    close() {},
  }
  room.connect(peer, channel)
  const send = (message: ClientMessage) => room.receive(peer, JSON.stringify(message))
  send({ type: 'hello', v: PROTOCOL_VERSION, name: channel, largeWelcome: true, ...(sparse ? { sparseWorld: true } : {}), params: world })
  const welcome = messages.find(m => m.type === 'welcome')!
  expect(welcome).toBeDefined()
  return { peer, send, welcome, messages }
}

it.each([
  { hostChannel: 'beta' as const, guestChannel: 'production' as const },
  { hostChannel: 'production' as const, guestChannel: 'beta' as const },
])('keeps a $hostChannel room consistent for a $guestChannel guest with unified defaults (#680)', ({ hostChannel, guestChannel }) => {
  const room = new Room('same-name', { channel: guestChannel })
  const host = join(room, hostChannel)
  const guest = join(room, guestChannel)
  // A sparse welcome omits shared defaults. Every world control resolves to the same
  // unified default on both beta and production.
  const promoted = ['zorb.morphTime', 'buggy.steerLimit', 'buggy.cornerDownforce', 'buggy.slide',
    'buggy.followMax', 'buggy.followSmoothing', 'jet.hoverBrakeTurn', 'sky.lobbyCelestial',
    'sky.planetaryAtmo', 'world.scenerySpringPhysics', 'terrain.macroShapes',
    'jet.subMode', 'world.mushroomSpringUpgrade']
  const world = room.snapshot().params
  for (const id of promoted) {
    const def = params.get(id)!.def
    expect(def.scope, id).toBe('world')
    expect(world[id], id).toBe(def.default)
    expect(guest.welcome.params[id] ?? def.default, id).toBe(world[id])
  }
  expect(room.channel).toBe(hostChannel)
  expect(host.welcome.params[preview.def.id] ?? preview.def.default).toBe(1)
  expect(guest.welcome.params[preview.def.id] ?? preview.def.default).toBe(1)
  for (const knob of ['topSpeed', 'thrust', 'grip', 'ballast', 'pitch', 'yaw', 'bank']) {
    const id = 'jet.sub.' + knob
    expect(world[id], id).toBe(params.get(id)!.def.default)
  }
  expect(join(room, guestChannel, { sparse: false }).welcome.params[preview.def.id]).toBe(1)

  const independent = new Room('other-room', { channel: guestChannel })
  expect(independent.snapshot().params[preview.def.id]).toBe(1)
  expect(params.get(preview.def.id)?.value).toBe(1)
})

it('preserves explicit sparse seeding and restores its numeric fallback to unified defaults', () => {
  const room = new Room('restored', { channel: 'beta' })
  const host = join(room, 'beta', { world: { [preview.def.id]: 0, 'world.gravity': 4 } })
  expect(host.welcome.params[preview.def.id]).toBe(0)
  const saved = room.snapshot()
  // A stored world may predate a newly registered flag or amount.
  delete saved.params[preview.def.id]
  const awake = new Room('restored', { channel: 'production' })
  awake.restore(saved)
  awake.adopt(host.peer, host.welcome.players[0], undefined, undefined, undefined, false, undefined, 'beta')
  expect(awake.channel).toBe('beta')
  expect(awake.snapshot().params[preview.def.id]).toBe(1)
  expect(awake.snapshot().params['world.gravity']).toBe(4)
  const guest = join(awake, 'production')
  expect(guest.welcome.params[preview.def.id] ?? preview.def.default).toBe(1)
  // Invalid numeric input falls back to the unified default.
  guest.send({ type: 'param', id: preview.def.id, value: 4 })
  expect(awake.snapshot().params[preview.def.id]).toBe(4)
  awake.receive(guest.peer, JSON.stringify({ type: 'param', id: preview.def.id, value: 'invalid' }))
  expect(awake.snapshot().params[preview.def.id]).toBe(1)
  awake.receive(host.peer, JSON.stringify({ type: 'reset' } satisfies ClientMessage))
  const reset = guest.messages.find(m => m.type === 'reset')
  expect(reset?.params[preview.def.id] ?? preview.def.default).toBe(1)
})

it('takes the new host’s channel when a room has gone vacant while preserving unified defaults', () => {
  let now = 1_000
  const room = new Room('vacant', { channel: 'beta', now: () => now })
  const first = join(room, 'beta')
  room.disconnect(first.peer)
  now += IDLE_RESET_MS + 1
  room.tick()
  expect(room.snapshot().vacant).toBe(true)
  const next = join(room, 'production')
  expect(room.channel).toBe('production')
  expect(room.snapshot().params[preview.def.id]).toBe(1)
  expect(join(room, 'beta').welcome.params[preview.def.id] ?? preview.def.default).toBe(1)
  expect(next.welcome.params[preview.def.id] ?? preview.def.default).toBe(1)
})

it('gives new beta and production rooms identical defaults matching the client registry', () => {
  const betaRoom = new Room('beta', { channel: 'beta' })
  const prodRoom = new Room('prod', { channel: 'production' })
  expect(betaRoom.snapshot().params).toEqual(prodRoom.snapshot().params)
  applyChannelDefaults('beta')
  try {
    expect(betaRoom.snapshot().params).toEqual(params.snapshot('world'))
  } finally {
    applyChannelDefaults('production')
  }
})
