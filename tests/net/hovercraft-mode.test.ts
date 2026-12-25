import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, expect, it } from 'vitest'
import { BOT_ID_BASE, decodeState, STATE_BYTES } from '../../shared/protocol'
import { emptyInput } from '../../src/core/Input'
import { NetClient } from '../../src/net'
import { RemotePlayer } from '../../src/net/RemotePlayer'

beforeAll(async () => { await RAPIER.init() })

it.each([false, true])('replicates actual hovercraft mode independently of the press latch (bot: %s)', (bot) => {
  const world = new RAPIER.World({ x: 0, y: 0, z: 0 })
  try {
    const input = emptyInput()
    const vehicle = {
      kind: 'hovercraft', wingsOpen: false, zorbed: false,
      getState: () => ({ p: [0, 0, 0], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input }),
    }
    const id = bot ? BOT_ID_BASE : 2
    const replica = {
      kind: 'hovercraft', wingsOpen: false, input: emptyInput(), zorb: { followsRemotePose: false },
      body: world.createRigidBody(RAPIER.RigidBodyDesc.dynamic()),
    }
    const remote = new RemotePlayer({ id, name: 'Hovercraft', slot: 1, score: 0, kind: 'hovercraft', colors: ['#ffffff', '#000000'] }, replica as never)
    let time = 0
    const net = Object.assign(Object.create(NetClient.prototype), {
      ctx: { player: vehicle, terrain: {} }, clock: { now: () => time }, canonical: (p: number[]) => p,
      welcomed: true, botKinds: new Map(), stats: {}, send: () => {},
      conn: { state: 'open', send: (bytes: Uint8Array) => {
        expect(bytes).toHaveLength(STATE_BYTES)
        const state = decodeState(bytes)!
        expect(state.bot).toBe(bot)
        remote.push(state, time, 20)
      } },
    })
    const tick = (special: boolean, sub: boolean, heartbeat = false) => {
      time++
      input.special = special
      vehicle.wingsOpen = sub
      if (bot) net.sendBot(id, vehicle)
      else if (heartbeat) net.sendHeartbeat()
      else net.sendState()
      remote.steer(time, 1, { x: 0, y: 0, z: 0 }, bot ? 0 : 40, 1)
      expect(replica.wingsOpen).toBe(sub)
      expect(replica.input.special).toBe(special)
    }
    tick(false, false)
    tick(true, false) // Rejected dive or normal hop.
    tick(false, true) // Accepted dive.
    tick(false, true, true) // Parked player or continued bot state.
    tick(false, false) // Auto-return without a press edge.
  } finally {
    world.free()
  }
})
