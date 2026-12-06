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
  { hostChannel: 'beta' as const, guestChannel: 'production' as const, enabled: 1 },
  { hostChannel: 'production' as const, guestChannel: 'beta' as const, enabled: 0 },
])('keeps a $hostChannel room consistent for a $guestChannel guest', ({ hostChannel, guestChannel, enabled }) => {
  const room = new Room('same-name', { channel: guestChannel })
  const host = join(room, hostChannel)
  const guest = join(room, guestChannel)
  const duration = params.get('zorb.morphTime')!.def
  expect(duration.betaDefault).toBeGreaterThan(Number(duration.default))
  expect(guest.welcome.params[duration.id]).toBe(enabled ? duration.betaDefault : duration.default)
  for (const id of ['buggy.steerLimit', 'buggy.cornerDownforce', 'buggy.slide', 'buggy.followMax', 'buggy.followSmoothing']) {
    const def = params.get(id)!.def
    expect(guest.welcome.params[id]).toBe(enabled ? def.betaDefault : def.default)
  }
  const turn = params.get('jet.hoverBrakeTurn')!.def
  expect(turn.scope).toBe('world')
  expect(guest.welcome.params[turn.id]).toBe(enabled ? turn.betaDefault : turn.default)
  expect(room.channel).toBe(hostChannel)
  expect(host.welcome.params['sky.lobbyCelestial']).toBe(enabled)
  expect(guest.welcome.params['sky.lobbyCelestial']).toBe(enabled)
  expect(host.welcome.params['sky.planetaryAtmo']).toBe(enabled)
  expect(guest.welcome.params['sky.planetaryAtmo']).toBe(enabled)
  expect(host.welcome.params['world.scenerySpringPhysics']).toBe(enabled)
  expect(guest.welcome.params['world.scenerySpringPhysics']).toBe(enabled)
  expect(host.welcome.params['terrain.macroShapes']).toBe(enabled)
  expect(guest.welcome.params['terrain.macroShapes']).toBe(enabled)
  expect(host.welcome.params[preview.def.id]).toBe(enabled)
  expect(guest.welcome.params[preview.def.id]).toBe(enabled)
  expect(join(room, guestChannel, { sparse: false }).welcome.params[preview.def.id]).toBe(enabled)

  const independent = new Room('other-room', { channel: guestChannel })
  expect(independent.snapshot().params[preview.def.id]).toBe(1 - enabled)
  expect(params.get(preview.def.id)?.value).toBe(0)
})

it('supplies a preview value to a frozen sparse beta page with the previous baseline', () => {
  const room = new Room('beta', { channel: 'beta' })
  join(room, 'beta')
  const oldDefaults = { [preview.def.id]: 0 }
  const guest = join(room, 'beta')
  const applied = { ...oldDefaults, ...guest.welcome.params }
  expect(applied[preview.def.id]).toBe(1)
})

it('preserves explicit sparse seeding and restores its numeric fallback by room channel', () => {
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
  expect(guest.welcome.params[preview.def.id]).toBe(1)
  // Invalid numeric input falls back to the world's beta baseline, even from an alias.
  guest.send({ type: 'param', id: preview.def.id, value: 4 })
  expect(awake.snapshot().params[preview.def.id]).toBe(4)
  awake.receive(guest.peer, JSON.stringify({ type: 'param', id: preview.def.id, value: 'invalid' }))
  expect(awake.snapshot().params[preview.def.id]).toBe(1)
  awake.receive(host.peer, JSON.stringify({ type: 'reset' } satisfies ClientMessage))
  const reset = guest.messages.find(m => m.type === 'reset')
  expect(reset?.params[preview.def.id]).toBe(1)
})

it('takes the new host’s channel when a room has gone vacant', () => {
  let now = 1_000
  const room = new Room('vacant', { channel: 'beta', now: () => now })
  const first = join(room, 'beta')
  room.disconnect(first.peer)
  now += IDLE_RESET_MS + 1
  room.tick()
  expect(room.snapshot().vacant).toBe(true)
  const next = join(room, 'production')
  expect(room.channel).toBe('production')
  expect(room.snapshot().params[preview.def.id]).toBe(0)
  expect(join(room, 'beta').welcome.params[preview.def.id]).toBe(0)
  expect(next.welcome.params[preview.def.id]).toBe(0)
})

it('gives a new beta room the same defaults as a beta client for every registered world setting', () => {
  const room = new Room('beta', { channel: 'beta' })
  applyChannelDefaults('beta')
  try {
    expect(room.snapshot().params).toEqual(params.snapshot('world'))
  } finally {
    applyChannelDefaults('production')
  }
})
