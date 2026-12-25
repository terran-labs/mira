/**
 * An ice floe's lean across a room (#1019): the record, the room's relay and the clients' hand over.
 *
 * Bugs these catch: two players seeing a slab at different leans; two clients both driving one floe;
 * a client speaking for a floe it does not hold; a lean no floe could have, or a number that is not
 * finite, reaching another player; a record from another hour, which holds back all that follow; a flood of records; a newcomer seeing a tipped slab level; a slab
 * that jumps when the player simulating it leaves mid-tilt; a slab frozen for half a minute because
 * its simulator's connection dropped; a client in a room that does not relay floes waiting for
 * records that never come; a player back from a pause on a slab that lies for them as they left it.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import { type Peer, Room } from '../../server/room'
import {
  BIN_FLOE_STATE, FLOE_BYTES, FLOE_CLAIM_MS, FLOE_CLOCK_OFF_MS, FLOE_MAX_HEAVE, FLOE_MAX_SLOPE, FLOE_STATES_PER_SECOND, MAX_WIRE_FLOES, PROTOCOL_VERSION, STATE_BYTES,
  type ServerMessage, type WireFloe, decodeFloe, decodeState, encodeFloe,
} from '../../shared/protocol'
import { FLOE_FOLLOW_FOR, FloeSync, floeAuthority } from '../../src/net/floeSync'
import { MAX_FLOES, type FloePlan } from '../../src/world/terrain/floes/plan'
import { FLOE_STATE, MAX_HEAVE, MAX_SLOPE, addFloeLoad, floeAtRest, floeSprings, floeTopAt, newFloeLoad, clearFloeLoad, stepFloe } from '../../src/world/terrain/floes/tilt'

class FakePeer implements Peer {
  json: ServerMessage[] = []
  floes: Uint8Array[] = []
  onFloe: (bytes: Uint8Array) => void = () => {}
  send(data: string | Uint8Array): void {
    if (typeof data === 'string') this.json.push(JSON.parse(data))
    else if (data[0] === BIN_FLOE_STATE) { this.floes.push(data.slice()); this.onFloe(data) }
  }
  close(): void {}
  welcome() { return this.json.find(m => m.type === 'welcome') as Extract<ServerMessage, { type: 'welcome' }> }
}

let clock = 0
let room: Room
function join(name: string) {
  const peer = new FakePeer()
  room.connect(peer)
  room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, largeWelcome: true, name }))
  return { peer, id: peer.welcome().id }
}
const floe = (i: number, s: WireFloe['s'], t = clock / 1000): Uint8Array => encodeFloe({ id: 0, floe: i, t, s })
const TIPPED: WireFloe['s'] = [-0.03, -0.1, 0.04, 0, 0.01, 0]

beforeEach(() => { clock = 100_000; room = new Room('floes', { now: () => clock }) })

describe('the record', () => {
  it('comes back as it went, at its own size, and is not a vehicle state', () => {
    const bytes = floe(7, TIPPED, 1234.5)
    expect(bytes.byteLength).toBe(FLOE_BYTES)
    expect(FLOE_BYTES).not.toBe(STATE_BYTES)
    const back = decodeFloe(bytes)!
    expect(back.floe).toBe(7)
    expect(back.t).toBe(1234.5)
    for (let k = 0; k < 6; k++) expect(back.s[k]).toBeCloseTo(TIPPED[k], 6)
    expect(decodeState(bytes)).toBeNull()
  })

  it('holds as many floes, and the same limits, as the world does', () => {
    expect(MAX_WIRE_FLOES).toBe(MAX_FLOES)
    expect(FLOE_MAX_HEAVE).toBe(MAX_HEAVE)
    expect(FLOE_MAX_SLOPE).toBe(MAX_SLOPE)
  })

  it('never carries a lean a floe could not have, or a number that is not finite', () => {
    const wild = decodeFloe(floe(1, [9, -9, 9, 1e6, -1e6, 1e6]))!
    expect(Math.abs(wild.s[0])).toBeLessThanOrEqual(FLOE_MAX_HEAVE)
    expect(Math.abs(wild.s[1])).toBeLessThanOrEqual(FLOE_MAX_SLOPE)
    expect(wild.s.every(Number.isFinite)).toBe(true)
    // Not finite on the wire, a floe no world holds, a wrong size: refused whole.
    const bad = floe(1, TIPPED)
    new DataView(bad.buffer).setFloat32(13, NaN, true)
    expect(decodeFloe(bad)).toBeNull()
    const far = floe(1, TIPPED)
    new DataView(far.buffer).setUint16(3, MAX_WIRE_FLOES, true)
    expect(decodeFloe(far)).toBeNull()
    expect(decodeFloe(new Uint8Array(FLOE_BYTES - 1))).toBeNull()
    expect(decodeFloe(new Uint8Array(FLOE_BYTES))).toBeNull()
  })
})

describe('the room', () => {
  it('says it relays floes, and relays a record to everyone but its sender, under the sender\'s id', () => {
    const a = join('A'), b = join('B'), c = join('C')
    expect(a.peer.welcome().floes).toBe(true)
    room.receive(a.peer, floe(3, TIPPED))
    expect(a.peer.floes).toHaveLength(0)
    for (const other of [b, c]) {
      expect(other.peer.floes).toHaveLength(1)
      const got = decodeFloe(other.peer.floes[0])!
      expect(got.id).toBe(a.id)
      expect(got.floe).toBe(3)
    }
  })

  it('takes a floe\'s records from one player only, and from another once the first has let go', () => {
    const a = join('A'), b = join('B'), c = join('C')
    room.receive(a.peer, floe(3, TIPPED))
    // B speaks for the same floe while A holds it: dropped. For another floe: relayed.
    room.receive(b.peer, floe(3, [0, 0.2, 0, 0, 0, 0]))
    expect(c.peer.floes).toHaveLength(1)
    room.receive(b.peer, floe(4, TIPPED))
    expect(c.peer.floes).toHaveLength(2)
    // A falls silent: after the claim lapses, B's record is the floe's.
    clock += FLOE_CLAIM_MS + 1
    room.receive(b.peer, floe(3, [0, 0.2, 0, 0, 0, 0]))
    expect(decodeFloe(c.peer.floes[2])!.id).toBe(b.id)
    // And now A is the one turned away.
    room.receive(a.peer, floe(3, TIPPED))
    expect(c.peer.floes).toHaveLength(3)
  })

  it('lets the next player in at once when the simulator leaves, and when its connection drops', () => {
    for (const how of ['leave', 'drop'] as const) {
      room = new Room(`floes-${how}`, { now: () => clock })
      const a = join('A'), b = join('B'), c = join('C')
      room.receive(a.peer, floe(3, TIPPED))
      if (how === 'leave') room.receive(a.peer, JSON.stringify({ type: 'leave' }))
      else room.disconnect(a.peer)
      room.receive(b.peer, floe(3, TIPPED))
      expect(c.peer.floes.map(x => decodeFloe(x)!.id)).toEqual([a.id, b.id])
    }
  })

  it('clamps what it relays, and counts a record it cannot read as malformed without relaying it', () => {
    const a = join('A'), b = join('B')
    room.receive(a.peer, floe(2, [50, 50, -50, 0, 0, 0]))
    const got = decodeFloe(b.peer.floes[0])!
    expect(got.s[0]).toBeCloseTo(FLOE_MAX_HEAVE, 6)
    expect(got.s[1]).toBeCloseTo(FLOE_MAX_SLOPE, 6)
    expect(got.s[2]).toBeCloseTo(-FLOE_MAX_SLOPE, 6)
    const bad = floe(2, TIPPED)
    new DataView(bad.buffer).setFloat32(17, Infinity, true)
    room.receive(a.peer, bad)
    room.receive(a.peer, new Uint8Array([BIN_FLOE_STATE, 1, 2, 3]))
    expect(b.peer.floes).toHaveLength(1)
  })

  it('refuses a record from another hour, and gives no claim on the floe for it', () => {
    const a = join('A'), b = join('B'), c = join('C'), off = FLOE_CLOCK_OFF_MS / 1000 + 1
    for (const t of [clock / 1000 + off, clock / 1000 - off, 1e300, 0]) room.receive(a.peer, floe(3, TIPPED, t))
    expect(c.peer.floes).toHaveLength(0)
    // The floe is still anybody's; and a slow link's word, two seconds old, is taken.
    room.receive(b.peer, floe(3, TIPPED, clock / 1000 - 2))
    expect(c.peer.floes.map(x => decodeFloe(x)!.id)).toEqual([b.id])
  })

  it('relays no more than its limit for one floe in a second, and leaves vehicle states alone', () => {
    const a = join('A'), b = join('B')
    for (let n = 0; n < 200; n++) room.receive(a.peer, floe(5, TIPPED))
    expect(b.peer.floes).toHaveLength(FLOE_STATES_PER_SECOND)
    clock += 1001
    room.receive(a.peer, floe(5, TIPPED))
    expect(b.peer.floes).toHaveLength(FLOE_STATES_PER_SECOND + 1)
  })

  it('shows a newcomer every floe somebody is on, and none that was let go', () => {
    const a = join('A')
    room.receive(a.peer, floe(3, TIPPED))
    room.receive(a.peer, floe(9, TIPPED))
    // Floe 9 comes level and still: let go.
    room.receive(a.peer, floe(9, [0, 0, 0, 0, 0, 0]))
    const late = join('Late')
    expect(late.peer.floes.map(x => decodeFloe(x)!.floe)).toEqual([3])
    // A long silence lets the rest go too.
    clock += FLOE_CLAIM_MS + 1
    expect(join('Later').peer.floes).toHaveLength(0)
  })
})

describe('the clients', () => {
  /** One floe, 30 m across the middle, that does not wander. */
  const plan: FloePlan = (() => {
    const f = (v: number) => Float32Array.of(v)
    return { count: 1, size: 4096, sea: 0, homeX: Float64Array.of(0), homeZ: Float64Array.of(0), radius: f(30), shape: Uint8Array.of(0),
      amp: f(0), rate: f(0), phaseA: f(0), phaseB: f(0), yaw: f(0), swing: f(0), swingRate: f(0), swingPhase: f(0) }
  })()
  const springs = floeSprings(plan, { tipGiant: 8, tipSmall: 13, refMass: 60, period: 3.5, damping: 0.5, giantRadius: 40, gravity: 9.81 })
  const pose = { x: 0, z: 0, yaw: 0 }
  const DT = 1 / 60

  /** A client: its own copy of the floe, its sync, and where its own vehicle stands (null: not on the floe). */
  function client(name: string, relayed = true) {
    const { peer, id } = join(name)
    const state = new Float64Array(FLOE_STATE), load = newFloeLoad()
    const sync = new FloeSync({ now: () => clock / 1000, me: () => id, relayed: () => relayed && live, send: bytes => { if (live) room.receive(peer, bytes.slice()) }, delayOf: () => 0.1, ageOf: () => 0 })
    peer.onFloe = bytes => sync.receive(bytes)
    let live = true, moving = false
    const me = {
      id, peer, state, sync, at: null as { x: number; z: number } | null,
      leave(): void { live = false; room.receive(peer, JSON.stringify({ type: 'leave' })) },
      /** One physics step, as Floes.fixedUpdate does it, given where every client's vehicle is. */
      step(everyone: { at: { x: number; z: number } | null }[]): void {
        if (!sync.mine(0)) { sync.follow(0, state, 0); moving = true; return }
        clearFloeLoad(load)
        for (const c of everyone) if (c.at) addFloeLoad(load, plan, state, 0, pose, c.at.x, floeTopAt(plan, state, 0, pose, c.at.x, c.at.z), c.at.z, 60 * 9.81, 0.4)
        const loaded = load.force > 0
        if (!loaded && floeAtRest(state, 0)) { if (moving) { moving = false; state.fill(0); sync.stepped(0, false, true, state, 0) } return }
        stepFloe(state, springs, 0, DT, loaded ? load : null)
        moving = true
        sync.stepped(0, me.at !== null, false, state, 0)
      },
    }
    return me
  }
  const run = (clients: ReturnType<typeof client>[], seconds: number, each?: () => void): void => {
    for (let n = 0; n < seconds / DT; n++) { for (const c of clients) c.step(clients); clock += DT * 1000; each?.() }
  }
  const slope = (c: { state: Float64Array }): number => Math.hypot(c.state[1], c.state[2])

  it('a second player sees the lean the first player\'s floe has', () => {
    const a = client('A'), b = client('B')
    a.at = { x: 20, z: 0 }
    run([a, b], 6)
    expect(slope(a)).toBeGreaterThan(0.05)
    expect(a.sync.following(0)).toBe(false)
    expect(b.sync.following(0)).toBe(true)
    // Settled under a steady load, the two are the same to a hair.
    expect(Math.abs(slope(a) - slope(b))).toBeLessThan(0.002)
    expect(b.state[1]).toBeLessThan(0)
  })

  it('with both on one floe, one simulates it and the other follows: never two', () => {
    const a = client('A'), b = client('B'), c = client('C')
    a.at = { x: 15, z: 0 }; b.at = { x: -5, z: 12 }
    run([a, b, c], 5)
    expect([a, b].filter(x => x.sync.following(0))).toHaveLength(1)
    expect(c.sync.following(0)).toBe(true)
    for (const pair of [[a, b], [a, c]] as const) for (let k = 0; k < 3; k++) expect(Math.abs(pair[0].state[k] - pair[1].state[k])).toBeLessThan(0.004)
  })

  it('the simulator leaving mid-tilt hands the floe over without a jump', () => {
    const a = client('A'), b = client('B'), c = client('C')
    a.at = { x: 22, z: 0 }; b.at = { x: 5, z: -10 }
    // A has just landed: the floe is still swinging down when A leaves the room.
    run([a, b, c], 0.8)
    expect(b.sync.following(0)).toBe(true)
    expect(slope(b)).toBeGreaterThan(0.01)
    a.at = null
    a.leave()
    let worst = 0
    const before = [b.state.slice(), c.state.slice()]
    run([b, c], 4, () => {
      for (const [n, who] of [b, c].entries()) {
        for (let k = 0; k < 3; k++) worst = Math.max(worst, Math.abs(who.state[k] - before[n][k]) / (k === 0 ? MAX_HEAVE : MAX_SLOPE))
        before[n].set(who.state)
      }
    })
    // No step moved the floe by more than a fiftieth of its range (under half a degree): its own rocking, never a snap.
    expect(worst).toBeLessThan(0.02)
    // B, still on it, is now its simulator, and C follows B to the same lean.
    expect(b.sync.following(0)).toBe(false)
    expect(c.sync.following(0)).toBe(true)
    expect(Math.abs(slope(b) - slope(c))).toBeLessThan(0.003)
  })

  it('an emptied floe comes level for everyone, and a newcomer is shown nothing of it', () => {
    const a = client('A'), b = client('B')
    a.at = { x: 20, z: 0 }
    run([a, b], 3)
    a.at = null
    run([a, b], 40)
    expect(floeAtRest(a.state, 0)).toBe(true)
    expect(floeAtRest(b.state, 0)).toBe(true)
    expect(join('Late').peer.floes).toHaveLength(0)
  })

  it('a follower whose simulator goes quiet carries on by itself within a third of a second', () => {
    const a = client('A'), b = client('B')
    a.at = { x: 20, z: 0 }
    run([a, b], 2)
    expect(b.sync.following(0)).toBe(true)
    // A's records stop reaching the room (a stall), though A is still in it.
    run([b], FLOE_FOLLOW_FOR + 0.1)
    expect(b.sync.following(0)).toBe(false)
    expect(b.state.every(Number.isFinite)).toBe(true)
  })

  it('a player back from a pause has a slab somebody tipped meanwhile as the others have it, at once', () => {
    const a = client('A'), b = client('B')
    a.at = { x: 20, z: 0 }
    run([a, b], 6)
    expect(slope(a)).toBeGreaterThan(0.05)
    // What the slabs of B's game ask, through what main.ts gives them, with the slab still level as B left it.
    const back = { state: new Float64Array(FLOE_STATE) }
    expect(floeAuthority(() => b.sync).follow!(0, back.state, 0, true)).toBe(true)
    expect(Math.abs(slope(back) - slope(a))).toBeLessThan(0.002)
  })

  it('in a room that relays no floes, a client simulates them alone and sends nothing', () => {
    const a = client('A', false), b = client('B')
    a.at = { x: 20, z: 0 }
    run([a, b], 2)
    expect(slope(a)).toBeGreaterThan(0.03)
    expect(a.sync.mine(0)).toBe(true)
    expect(b.peer.floes).toHaveLength(0)
  })
})
