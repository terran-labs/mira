/**
 * The room takes a portal only from where its owner's own tool could have put it (#1038).
 *
 * Bugs this guards against: a placement out of its owner's reach; an honest one refused because its
 * owner is fast, or stands beside the world's edge; and a refused portal left open on its owner's
 * screen alone, carrying them where nobody else sees a way.
 */
import { createHash, randomBytes } from 'node:crypto'
import { afterEach, beforeAll, beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room, type Peer } from '../../server/room'
import { PROTOCOL_VERSION, encodeState, tileSize, type PortalWire, type ServerMessage } from '../../shared/protocol'
import { RAPIER, initPhysics } from '../../src/core/physics'
import type { Game } from '../../src/core/Game'
import { PortalGun, type PortalVehicle } from '../../src/gear/portal/PortalGun'
import { PORTAL_GROUND_LIFT } from '../../src/gear/portal/portalMath'
import { portalRange, portalReach } from '../../src/gear/portal/params'
import { NetClient } from '../../src/net/index'
import type { Terrain } from '../../src/world/Terrain'
import { emptyInputLike } from './helpers'

type Vec = [number, number, number]
type Refusal = Extract<ServerMessage, { type: 'portal-refused' }>

class FakePeer implements Peer {
  got: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.got.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] {
    return this.got.filter(m => m.type === type) as never
  }
}

const REACH = portalReach(portalRange.def.default as number)
/** The world's edge: a world's default size, half of it either side of the middle. */
const EDGE = tileSize(undefined) / 2
/** Faster than any vehicle here drives or flies (server/room.ts, TRUSTED_SPEED). */
const TOP_SPEED = 100
/** Milliseconds between states at the slowest rate a client sends them. */
const SLOWEST_SEND_MS = 200

/** A key made here for this run, and the hash a room is set up with: these players may place portals. */
const KEY = randomBytes(24).toString('base64url')
const HASH = createHash('sha256').update(KEY).digest('hex')

let clock = 0
let room: Room

function join(name: string, offered = true): { peer: FakePeer; id: number } {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name, params: {}, ...(offered ? { creator: KEY } : {}) }))
  return { peer, id: peer.all('welcome')[0].id }
}
const at = (peer: Peer, p: Vec, v: Vec = [0, 0, 0]) =>
  room.receive(peer, encodeState({ id: 0, t: clock / 1000, p, q: [0, 0, 0, 1], v, w: [0, 0, 0], input: emptyInputLike() }))
const place = (peer: Peer, slot: 0 | 1, p: Vec) =>
  room.receive(peer, JSON.stringify({ type: 'portal', portal: { slot, p, n: [0, 0, 1], up: [0, 1, 0] } }))

beforeEach(() => {
  clock = 200_000
  room = new Room('portal-reach', { now: () => clock, creatorKeySha256: HASH })
})

describe('where the room lets a portal be placed', () => {
  it('takes none from a player the portal gun is not open to yet, and tells them, so no portal stands on their screen alone (#1075)', () => {
    const a = join('Alice', false), b = join('Bob')
    at(a.peer, [0, 5, 0])
    place(a.peer, 0, [0, 5 + PORTAL_GROUND_LIFT, -20])
    expect(b.peer.all('portal')).toEqual([])
    expect(a.peer.all('portal-refused')).toHaveLength(1)
    expect(join('Cara').peer.all('welcome')[0].portals ?? []).toEqual([])
    // The same placement from a player it is open to is taken.
    at(b.peer, [0, 5, 0])
    place(b.peer, 0, [0, 5 + PORTAL_GROUND_LIFT, -20])
    expect(a.peer.all('portal')).toHaveLength(1)
  })

  it('takes one at full reach from a player at top speed whose last state is as old as it gets', () => {
    const a = join('Alice'), b = join('Bob')
    at(a.peer, [0, 5, 0], [0, 0, -TOP_SPEED])
    clock += SLOWEST_SEND_MS
    const travelled = TOP_SPEED * SLOWEST_SEND_MS / 1000
    // The furthest an honest client can ask for: from where it is now, not where the room last saw it.
    place(a.peer, 0, [0, 5 + PORTAL_GROUND_LIFT, -(travelled + REACH)])
    expect(b.peer.all('portal')).toHaveLength(1)
    expect(a.peer.all('portal-refused')).toEqual([])
  })

  it('measures across the seam of the world, both ways', () => {
    const a = join('Alice'), b = join('Bob')
    at(a.peer, [EDGE - 5, 5, EDGE - 5])
    place(a.peer, 0, [-EDGE + 60, 5, -EDGE + 60])
    expect(b.peer.all('portal')).toHaveLength(1)
    at(a.peer, [-EDGE + 5, 5, 0])
    clock += 200
    place(a.peer, 1, [EDGE - 100, 5, 0])
    expect(b.peer.all('portal')).toHaveLength(2)
    expect(a.peer.all('portal-refused')).toEqual([])
  })

  it('refuses one far away, tells only its owner what it still holds, and shows a newcomer the same', () => {
    const a = join('Alice'), b = join('Bob')
    at(a.peer, [0, 5, 0])
    place(a.peer, 0, [20, 5, 0])
    clock += 200
    place(a.peer, 0, [EDGE - 50, 5, 0])
    clock += 200
    place(a.peer, 1, [0, 5, EDGE - 50])
    clock += 200
    // Straight up is as far as along the ground.
    place(a.peer, 1, [0, 5 + REACH * 3, 0])

    expect(b.peer.all('portal').map(m => m.portal)).toEqual([{ slot: 0, p: [20, 5, 0], n: [0, 0, 1], up: [0, 1, 0] }])
    expect(b.peer.all('portal-refused')).toEqual([])
    const held = { p: [20, 5, 0], n: [0, 0, 1], up: [0, 1, 0] }
    expect(a.peer.all('portal-refused')).toEqual([
      { type: 'portal-refused', slot: 0, p: [EDGE - 50, 5, 0], held },
      { type: 'portal-refused', slot: 1, p: [0, 5, EDGE - 50], held: null },
      { type: 'portal-refused', slot: 1, p: [0, 5 + REACH * 3, 0], held: null },
    ])
    expect(join('Cara').peer.all('welcome')[0].portals).toEqual([{ from: a.id, slot: 0, ...held }])
  })

  it('allows only so much for speed, and nothing for a player it has not seen anywhere yet', () => {
    const a = join('Alice'), b = join('Bob'), unseen = join('Cara')
    at(a.peer, [0, 5, 0], [9000, 0, 0])
    clock += SLOWEST_SEND_MS
    place(a.peer, 0, [EDGE - 50, 5, 0])
    place(unseen.peer, 0, [0, 5, 0])
    expect(b.peer.all('portal')).toEqual([])
    expect(a.peer.all('portal-refused')).toHaveLength(1)
    expect(unseen.peer.all('portal-refused')).toHaveLength(1)
  })

  it('follows the room\'s own reach setting', () => {
    const a = join('Alice'), b = join('Bob')
    at(a.peer, [0, 5, 0])
    room.receive(a.peer, JSON.stringify({ type: 'param', id: portalRange.def.id, value: portalRange.def.min }))
    place(a.peer, 0, [REACH, 5, 0])
    expect(b.peer.all('portal')).toEqual([])
    room.receive(a.peer, JSON.stringify({ type: 'param', id: portalRange.def.id, value: portalRange.def.max }))
    clock += 200
    place(a.peer, 0, [portalRange.def.max as number, 5, 0])
    expect(b.peer.all('portal')).toHaveLength(1)
  })
})

/** The owner's side, end to end: the real tool, the real room, and the real client's handling of its answer. */
describe('what its owner sees when the room refuses a portal', () => {
  let world: RAPIER.World
  let gun: PortalGun
  let owner: { peer: FakePeer; id: number }
  let other: { peer: FakePeer; id: number }
  let simTime: number
  let body: RAPIER.RigidBody
  let carried: number
  let answered: number

  const pose = (x: number, z = 0) => ({ p: [x, 5, z] as Vec, n: [0, 0, 1] as Vec, up: [0, 1, 0] as Vec })
  const put = (slot: 0 | 1, x: number, z = 0) => { simTime += 1; clock += 200; return gun.placeLocalPose(slot, pose(x, z)) }
  /** Hand the owner's client everything the room has said since the last time. */
  const deliver = () => {
    const client = Object.assign(Object.create(NetClient.prototype), { id: owner.id, players: new Map(), portals: gun })
    for (; answered < owner.peer.got.length; answered++) {
      if (owner.peer.got[answered].type.startsWith('portal')) client.onMessage(owner.peer.got[answered])
    }
  }
  /** Drive through whatever stands at (x, 0), front to back. */
  const driveThrough = (x: number) => {
    for (const z of [2, -0.2]) {
      simTime += 1 / 60
      body.setTranslation({ x, y: 5, z }, true)
      body.setLinvel({ x: 0, y: 0, z: -18 }, true)
      gun.postPhysics(1 / 60)
    }
  }

  beforeAll(async () => { await initPhysics() })
  beforeEach(() => {
    owner = join('Alice'); other = join('Bob')
    at(owner.peer, [0, 5, 0])
    simTime = 10; carried = 0; answered = 0
    world = new RAPIER.World({ x: 0, y: 0, z: 0 })
    body = world.createRigidBody(RAPIER.RigidBodyDesc.dynamic().setTranslation(0, 5, 0))
    const vehicle = { body, bottomOffset: 0.9, carryPose: () => { carried++ } } as unknown as PortalVehicle
    const game = {
      scene: new THREE.Scene(), camera: new THREE.PerspectiveCamera(), world,
      input: { state: { fire: false }, external: { fire: false }, suspended: false },
      get time() { return simTime },
    } as unknown as Game
    gun = new PortalGun(game, {
      self: () => owner.id,
      localVehicle: () => vehicle,
      terrain: () => ({ heightAt: () => 0 }) as unknown as Terrain,
      wrapSize: () => EDGE * 2,
      inHand: () => false,
      send: (portal: PortalWire) => room.receive(owner.peer, JSON.stringify({ type: 'portal', portal })),
    })
  })
  afterEach(() => { gun.dispose(); world.free() })

  it('closes the one refused, keeps the other, and carries nobody', () => {
    expect(put(0, 20)).toBe(true)
    expect(put(1, EDGE - 50)).toBe(true)
    expect(gun.state).toBe('linked')
    deliver()
    expect(gun.state).toBe('one')
    expect(gun.activeCount).toBe(1)
    expect(gun.getPair().a?.p).toEqual([20, 5, 0])
    expect(gun.nextSlot).toBe(1)
    driveThrough(20)
    expect(carried).toBe(0)
    // And the tool still works: a good one in its place links the pair, here and for the others.
    expect(put(1, 60)).toBe(true)
    deliver()
    expect(gun.state).toBe('linked')
    expect(other.peer.all('portal').map(m => m.portal.slot)).toEqual([0, 1])
    driveThrough(20)
    expect(carried).toBe(1)
  })

  it('leaves nothing behind when the only one is refused', () => {
    put(0, EDGE - 50)
    deliver()
    expect(gun.state).toBe('idle')
    expect(gun.activeCount).toBe(0)
    expect(gun.nextSlot).toBe(0)
  })

  it('puts back the one the room and everyone else still have', () => {
    put(0, 20); put(1, 60)
    put(1, EDGE - 50)
    deliver()
    expect(gun.state).toBe('linked')
    expect(gun.getPair().b?.p).toEqual([60, 5, 0])
  })

  it('ignores an answer about one already replaced or closed', () => {
    put(0, EDGE - 50)
    put(0, 20)
    deliver()
    expect(gun.getPair().a?.p).toEqual([20, 5, 0])
    put(1, EDGE - 50)
    gun.clearOwn()
    deliver()
    expect(gun.state).toBe('idle')
  })

  // Two honest placements can reach the room closer together than they left.
  it('corrects one refused for coming too soon after the last', () => {
    put(0, 20)
    simTime += 1
    expect(gun.placeLocalPose(1, pose(60))).toBe(true)
    expect((owner.peer.all('portal-refused') as Refusal[]).map(m => m.slot)).toEqual([1])
    deliver()
    expect(gun.state).toBe('one')
  })
})
