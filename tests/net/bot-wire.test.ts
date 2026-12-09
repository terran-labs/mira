// A host's bot states are encoded from one message object kept for the purpose (net/index.ts
// botWireOf), filled from the bot's body snapshot, rather than a new state with its arrays and
// spreads for every bot every send. Bugs it catches: any byte of the record differing from the
// one the vehicle's own getState made (position, rotation, velocities, input, flags, the wrap).
import RAPIER from '@dimforge/rapier3d-compat'
import { beforeAll, expect, it } from 'vitest'
import { Scene, Vector3 } from 'three/webgpu'
import { BOT_ID_BASE, encodeState } from '../../shared/protocol'
import { wrapCoord } from '../../shared/wrap'
import type { Game } from '../../src/core/Game'
import { emptyInput } from '../../src/core/Input'
import { createWorld, initPhysics } from '../../src/core/physics'
import { NetClient } from '../../src/net'
import { Hovercraft } from '../../src/vehicles/Hovercraft'
import { MiraBuggy } from '../../src/vehicles/MiraBuggy'
import { island } from '../bots/island'

beforeAll(async () => { await RAPIER.init(); await initPhysics() })

it('encodes each bot state byte for byte as the vehicle\'s own state did', () => {
  const world = createWorld(9.81)
  const terrain = island(world, 1, { kind: 0 })
  const game = { world, scene: new Scene(), tick: 0, input: { state: emptyInput() } } as unknown as Game
  const c = terrain.spawnPoint(0).position
  const vehicles = [new MiraBuggy(game, terrain, new Vector3(c.x, terrain.heightAt(c.x, c.z) + 2, c.z), 0.3), new Hovercraft(game, terrain, new Vector3(c.x + 9, terrain.heightAt(c.x + 9, c.z) + 2, c.z), 1.1)]
  for (const wrapSize of [0, terrain.size]) {
    const sent: Uint8Array[] = []
    const net = Object.assign(Object.create(NetClient.prototype), {
      ctx: { terrain: { wrapSize: wrapSize || undefined } }, clock: { now: () => 12.5 }, welcomed: true, botKinds: new Map(), stats: {}, send: () => {},
      conn: { state: 'open', send: (bytes: Uint8Array) => sent.push(bytes) },
    }) as NetClient & { sendBot(id: number, v: unknown): void }
    for (let step = 0; step < 40; step++) {
      for (const v of vehicles) { v.input.y = step % 7 === 0 ? 0 : 0.8; v.input.x = Math.sin(step) ; v.input.brakes = step % 5 === 0; v.fixedUpdate(1 / 50) }
      world.step()
      for (const v of vehicles) v.postPhysics(1 / 50)
      vehicles.forEach((v, i) => {
        sent.length = 0
        net.sendBot(BOT_ID_BASE + i, v)
        const s = v.getState()
        const p: [number, number, number] = wrapSize > 0 ? [wrapCoord(s.p[0], wrapSize), s.p[1], wrapCoord(s.p[2], wrapSize)] : s.p as [number, number, number]
        const want = encodeState({ id: BOT_ID_BASE + i, t: 12.5, ...s, hoverSub: v.kind === 'hovercraft' && v.wingsOpen && !v.zorbed, p, bot: true } as never)
        expect(Array.from(sent.at(-1)!)).toEqual(Array.from(want))
      })
    }
  }
  world.free()
})
