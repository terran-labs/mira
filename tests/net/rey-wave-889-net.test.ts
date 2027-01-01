// Issue 889: what another player sees of Rey's wave when the waver pauses, drops off or changes vehicle.
// Each of these left her arm up on the other screen at 37f9452a1.
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, expect, it } from 'vitest'
import { decodeState } from '../../shared/protocol'
import { emptyInput } from '../../src/core/Input'
import { NetClient } from '../../src/net'
import { RemotePlayer } from '../../src/net/RemotePlayer'

beforeAll(async () => { await RAPIER.init() })

function pair() {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  const input = emptyInput()
  const vehicle = {
    kind: 'rey', waving: false, wingsOpen: false, zorbed: false,
    getState: () => ({ p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }),
  }
  const replica = {
    kind: 'rey', waving: false, wingsOpen: false, input: emptyInput(), zorb: { followsRemotePose: false },
    body: world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()),
  }
  const remote = new RemotePlayer({ id: 2, name: 'Waver', slot: 1, score: 0, kind: 'rey', colors: ['#ffffff', '#000000'] }, replica as never)
  const clock = { time: 0 }
  const net = Object.assign(Object.create(NetClient.prototype), {
    ctx: { player: vehicle, terrain: {} }, clock: { now: () => clock.time }, canonical: (p: number[]) => p,
    welcomed: true, botKinds: new Map(), stats: {}, send: () => {},
    conn: { state: 'open', send: (bytes: Uint8Array) => { remote.push(decodeState(bytes)!, clock.time, 20) } },
  })
  const see = () => remote.steer(clock.time, 1, { x: 0, y: 0, z: 0 }, 40, 1)
  const state = () => { clock.time++; net.sendState(); see() }
  const heartbeat = () => { clock.time++; net.sendHeartbeat(); see() }
  return { vehicle, replica, clock, state, heartbeat, see, free: () => world.free() }
}

it('shows the wave, and lowers her arm when the waver pauses with the wave still running', () => {
  const { vehicle, replica, state, heartbeat, free } = pair()
  try {
    vehicle.waving = true
    state()
    expect(replica.waving).toBe(true)
    // The pause stops the physics step, so the waver's own timer never runs out.
    heartbeat()
    expect(replica.waving).toBe(false)
    heartbeat()
    expect(replica.waving).toBe(false)
  } finally { free() }
})

it('lowers her arm when the waver drops off mid-wave', () => {
  const { vehicle, replica, clock, state, see, free } = pair()
  try {
    vehicle.waving = true
    state()
    expect(replica.waving).toBe(true)
    clock.time += 60_000
    see()
    expect(replica.waving).toBe(false)
  } finally { free() }
})

it('does not leave a rider waving when the waver changes to a hovercraft mid-wave', () => {
  const { vehicle, replica, state, free } = pair()
  try {
    vehicle.waving = true
    state()
    expect(replica.waving).toBe(true)
    // The waver is now a hovercraft on the surface; this screen has not yet heard of the change.
    vehicle.kind = 'hovercraft'
    state()
    expect(replica.waving).toBe(false)
  } finally { free() }
})
