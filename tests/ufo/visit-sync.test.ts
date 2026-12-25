/**
 * UFO visits the whole room sees (#1006, shared/ufoVisits.ts). What a player would see as a bug:
 * two friends side by side watching different craft, or the same craft in different places or
 * at different moments; somebody who joins half way through seeing it start over; a craft that
 * arrives on one screen's schedule and not another's; two craft in one world; a craft on the
 * Moon.
 */
import { beforeEach, describe, expect, it } from 'vitest'
import * as THREE from 'three/webgpu'
import { type Peer, Room } from '../../server/room'
import { PROTOCOL_VERSION, MAX_JSON_BYTES, type ServerMessage, encodeState } from '../../shared/protocol'
import { worldSeed } from '../../shared/params'
import {
  UFO_VISIT_CALL_COOLDOWN, UFO_VISIT_CLAIM, UFO_VISIT_FINISHES, UFO_VISIT_SHAPES, decodeUfoVisit, encodeUfoVisit,
  scheduledVisit, ufoVisitGapMax, ufoVisitGapMin, visitClaimDelay, visitEnd, visitFollows, visitGaps, visitShape, visitStart,
  type UfoVisit,
} from '../../shared/ufoVisits'
import { OPAL_FINISHES, OPAL_SHAPES } from '../../src/world/ufo/motion/opalVisitSwitch'
import { createOpalVisit, type VisitDraft } from '../../src/world/ufo/motion/opalVisit'
import { planVisitFlight, sampleVisitFlight, visitFarLight, visitFlightOf, visitPlanOf } from '../../src/world/ufo/motion/visitFlight'
import { createPhoneHome, type VisitSync } from '../../src/world/ufo/phoneHome'
import { liveUfoVisit, proposeUfoVisit, receiveUfoVisit, resetUfoVisits, setUfoRoom, wiredUfoVisit } from '../../src/world/ufo/visitRoom'
import type { Craft } from '../../src/world/ufo/craft'

const BASE = 1_800_000_000
const flat = { heightAt: () => 0 }

/** A record as a planner would send it: a real flight round a player at (px, pz). */
function record(over: Partial<UfoVisit> = {}, px = 40, pz = -25, t0 = BASE): UfoVisit {
  const plan = planVisitFlight(flat, { x: px, y: 30, z: pz - 104, yaw: 0 }, 21, 1, { x: 2, z: -1 })
  return wiredUfoVisit({ who: 3, k: 0, shape: 1, finish: 1, rev: 0, t0, anchor: { x: px, y: 1, z: pz }, lead: { x: 2, z: -1 }, flight: visitFlightOf(plan), ...over })!
}

describe('the schedule', () => {
  it('gives two clients with the same seed and room time the same visit, craft and start', () => {
    const gaps = visitGaps()
    for (const seed of [1, 373048, 999999]) {
      for (let t = BASE; t < BASE + 6 * gaps.longest; t += 37) {
        const mine = scheduledVisit(seed, t, gaps), theirs = scheduledVisit(seed, t + 0, gaps)
        expect(theirs).toEqual(mine)
        expect(mine!.start).toBeLessThanOrEqual(t)
        expect(UFO_VISIT_SHAPES[mine!.shape]).toBeDefined()
      }
    }
    expect(scheduledVisit(1, BASE, gaps)).not.toEqual(scheduledVisit(2, BASE, gaps))
  })

  it('keeps every gap between the two settings, whatever they are set to, and never repeats a craft', () => {
    for (const [lo, hi] of [[ufoVisitGapMin.def.default, ufoVisitGapMax.def.default], [1, 1], [30, 2], [3, 240]]) {
      const gaps = visitGaps(lo, hi)
      const first = scheduledVisit(7, BASE, gaps)!.k
      for (let k = first; k < first + 400; k++) {
        const gap = visitStart(7, k + 1, gaps) - visitStart(7, k, gaps)
        expect(gap).toBeGreaterThanOrEqual(gaps.shortest - 1e-6)
        expect(gap).toBeLessThanOrEqual(gaps.longest + 1e-6)
        expect(visitShape(7, k + 1)).not.toBe(visitShape(7, k))
      }
    }
  })

  it('names the craft the client builds, in the same order', () => {
    expect(OPAL_SHAPES.map(s => s.id)).toEqual([...UFO_VISIT_SHAPES])
    expect([...OPAL_FINISHES]).toEqual([...UFO_VISIT_FINISHES])
    // An unasked visit wears the finish at its shape's index: the pairing the owner approved.
    OPAL_SHAPES.forEach((shape, i) => expect(OPAL_FINISHES[i]).toBe(shape.finish))
  })

  it('draws a different player first for different visits', () => {
    const first = new Set<number>()
    for (let k = 1; k < 60; k++) {
      let best = 0, least = Infinity
      for (const who of [1, 2, 3, 4]) { const d = visitClaimDelay(11, k, who); if (d < least) { least = d; best = who } }
      first.add(best)
    }
    expect(first.size).toBe(4)
  })
})

describe('one record, every screen', () => {
  it('survives the wire and fits one message', () => {
    const v = record()
    const text = JSON.stringify({ type: 'ufo', v: encodeUfoVisit(v) })
    expect(text.length).toBeLessThanOrEqual(MAX_JSON_BYTES)
    expect(decodeUfoVisit(JSON.parse(text).v)).toEqual(v)
    const wire = encodeUfoVisit(v) as unknown[]
    for (const [i, value] of [[0, -1], [2, UFO_VISIT_SHAPES.length], [3, 9], [4, 99], [5, Number.NaN], [6, [1, 2]], [9, [14, 7, 0]], [11, []], [10, 2]] as const) {
      const copy = [...wire]; copy[i] = value
      expect(decodeUfoVisit(copy), `field ${i}`).toBeNull()
    }
    expect(decodeUfoVisit(wire.slice(0, 13))).toBeNull()
    // A visit to a player goes out as it always has; a visit to a place carries one more field.
    expect(wire).toHaveLength(14)
    const place = { ...v, kind: 1 }
    expect(decodeUfoVisit(JSON.parse(JSON.stringify(encodeUfoVisit(place))))).toEqual(place)
    expect(decodeUfoVisit([...wire, 2])).toBeNull()
    expect(decodeUfoVisit([...wire, 1, 0])).toBeNull()
  })

  it('puts the distant light out before the far side of a wrapped world, where the nearest craft changes sides', () => {
    const size = 2048
    // Beyond the hull's reach the light is lit; at the seam, on either axis, it is out on both sides of it.
    expect(visitFarLight(1, 0, 600, 0, size)).toBeGreaterThan(0.9)
    for (const d of [size / 2 - 1, size / 2, size / 2 + 1]) {
      expect(visitFarLight(1, 0, d, 10, size)).toBe(0)
      expect(visitFarLight(1, 0, 10, -d, size)).toBe(0)
    }
    // A world that does not wrap has no seam.
    expect(visitFarLight(1, 0, 5000, 0, 0)).toBe(1)
    expect(visitFarLight(1, 1, 100, 0, size)).toBe(0)
  })

  it('flies a visit to a place as drawn, wherever the player who proposed it drives', () => {
    const live = record({ kind: 1 })
    let roomTime = live.t0
    const follower = () => {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      camera.position.set(0, 5, 10); camera.lookAt(0, 0, -100); camera.updateMatrixWorld()
      const player = new THREE.Object3D(); player.position.set(live.anchor.x, live.anchor.y, live.anchor.z); scene.add(player)
      const object = new THREE.Group()
      const craft = { object, setPresence() {}, update() {}, dispose() {} } as unknown as Craft
      const visit = createOpalVisit({
        game: { scene, camera } as never, terrain: flat, player: () => player, ready: () => true,
        choice: { shape: OPAL_SHAPES[1], finish: OPAL_FINISHES[1] }, signal: new AbortController().signal,
        build: () => craft, now: () => roomTime, record: () => live, onEnd() {},
      })
      return { visit, object, player }
    }
    const parked = follower(), driving = follower()
    let compared = 0
    while (roomTime < visitEnd(live) - 0.5) {
      roomTime += 1 / 30
      driving.player.position.x += 1.5
      driving.player.updateMatrixWorld()
      parked.visit.update!(1 / 30, 0); driving.visit.update!(1 / 30, 0)
      if (roomTime < live.t0 + 1) continue
      expect(driving.object.position.distanceTo(parked.object.position)).toBeLessThan(0.05)
      compared++
    }
    expect(compared).toBeGreaterThan(100)
  })

  it('puts the craft in the same place at the same phase for the caller, an onlooker and a late joiner', () => {
    const sent = record()
    // Each client rebuilds the plan from the relayed record alone.
    const relayed = () => visitPlanOf(decodeUfoVisit(JSON.parse(JSON.stringify(encodeUfoVisit(sent))))!.flight)
    const caller = relayed(), onlooker = relayed()
    const still = { x: 0, z: 0, speed: 0 }
    const total = visitEnd(sent) - sent.t0
    for (let roomTime = sent.t0; roomTime <= sent.t0 + total; roomTime += 0.25) {
      const a = sampleVisitFlight(caller, roomTime - sent.t0, still), b = sampleVisitFlight(onlooker, roomTime - sent.t0, still)
      expect(b, `room time +${roomTime - sent.t0}`).toEqual(a)
    }
    // Somebody who joins during the pause samples the pause, not the approach.
    const joiner = relayed()
    const joinAt = sent.t0 + sent.flight.approach + sent.flight.pause / 2
    const seen = sampleVisitFlight(joiner, joinAt - sent.t0, still)
    expect(seen).toEqual(sampleVisitFlight(caller, joinAt - sent.t0, still))
    expect(seen.presence).toBe(1)
    expect(Math.hypot(seen.x - sent.flight.hover.x - sent.lead.x * sent.flight.approach, seen.z - sent.flight.hover.z - sent.lead.z * sent.flight.approach)).toBeLessThan(30)
  })

  it('draws the same craft pose on two clients whose frames tick differently, and for one that arrives half way', () => {
    const choice = { shape: OPAL_SHAPES[1], finish: OPAL_FINISHES[1] }
    let roomTime = BASE - 8
    let live: UfoVisit | undefined
    const client = (propose?: (d: VisitDraft) => boolean) => {
      const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
      camera.position.set(0, 5, 10); camera.lookAt(0, 0, -100); camera.updateMatrixWorld()
      const player = new THREE.Object3D(); scene.add(player)
      const object = new THREE.Group()
      const craft = { object, setPresence() {}, update() {}, dispose() {} } as unknown as Craft
      let ended = false
      const visit = createOpalVisit({
        game: { scene, camera } as never, terrain: flat, player: () => player, ready: () => true, choice,
        signal: new AbortController().signal, build: () => craft, now: () => roomTime, record: () => live, propose,
        onEnd: () => { ended = true },
      })
      return { visit, object, get ended() { return ended } }
    }
    const caller = client(draft => { live = wiredUfoVisit({ who: 3, k: 0, shape: 1, finish: 1, rev: 0, ...draft })!; return true })
    // The caller runs at 60 frames a second until its record is out.
    while (!live) { roomTime += 1 / 60; caller.visit.update!(1 / 60, 0) }
    const onlooker = client()
    let joiner: ReturnType<typeof client> | undefined
    const end = visitEnd(live)
    let compared = 0, tick = 0
    while (roomTime < end - 0.1) {
      roomTime += 1 / 60; tick++
      caller.visit.update!(1 / 60, 0)
      // The onlooker draws every third of those frames, the late joiner every other one.
      if (tick % 3 === 0) onlooker.visit.update!(3 / 60, 0)
      if (!joiner && roomTime > live.t0 + live.flight.approach + 1) joiner = client()
      if (joiner && tick % 2 === 0) joiner.visit.update!(2 / 60, 0)
      if (tick % 6 !== 0 || roomTime < live.t0 + 0.5) continue
      for (const other of joiner && roomTime > live.t0 + live.flight.approach + 2 ? [onlooker, joiner] : [onlooker]) {
        expect(other.object.position.distanceTo(caller.object.position), `room time +${(roomTime - live.t0).toFixed(2)}`).toBeLessThan(0.05)
        compared++
      }
    }
    expect(compared).toBeGreaterThan(100)
    for (let i = 0; i < 30; i++) { roomTime += 1 / 60; for (const c of [caller, onlooker, joiner!]) c.visit.update!(1 / 60, 0) }
    expect([caller.ended, onlooker.ended, joiner!.ended]).toEqual([true, true, true])
  })
})

describe('with no room', () => {
  beforeEach(() => { setUfoRoom(undefined); resetUfoVisits() })

  it('takes one visit at a time by the room\'s own rule', () => {
    expect(proposeUfoVisit(record(), BASE)).toBe(true)
    expect(liveUfoVisit(BASE + 5)?.rev).toBe(0)
    expect(proposeUfoVisit(record({ who: 9 }, 40, -25, BASE + 5), BASE + 5)).toBe(false)
    expect(proposeUfoVisit(record({ rev: 1 }, 40, -25, BASE + 6), BASE + 6)).toBe(true)
    expect(liveUfoVisit(BASE + 7)?.rev).toBe(1)
    expect(liveUfoVisit(BASE + 100)).toBeUndefined()
  })

  it('refuses a record that starts far from now or skips a revision', () => {
    expect(visitFollows(null, record({}, 0, 0, BASE + 30), BASE)).toBe(false)
    expect(visitFollows(record(), record({ rev: 2 }, 0, 0, BASE + 1), BASE + 1)).toBe(false)
    expect(visitFollows(null, record({ rev: 1 }), BASE)).toBe(false)
  })
})

describe('Phone home in a room', () => {
  beforeEach(() => { setUfoRoom(undefined); resetUfoVisits() })
  function player(self: number, clock: () => number, over: Partial<VisitSync> = {}) {
    const phone = createPhoneHome(() => 0)
    const loads: Array<{ who?: number; planner: boolean; shape: string }> = []
    const sync: VisitSync = {
      now: clock, self: () => self, live: liveUfoVisit, propose: (v, now) => proposeUfoVisit(v, now),
      welcome: () => true, schedule: () => ({ seed: 5, gaps: visitGaps() }), underSky: () => true, ...over,
    }
    const session = phone.mount({
      playable: () => true, hold() {}, sync,
      async load(request) { loads.push({ who: request.who, planner: Boolean(request.propose), shape: request.choice.shape.id }); return { update() {}, dispose() {} } },
    })
    return { phone, session, loads }
  }

  it('shows another player\'s visit to everyone and makes their buttons busy', () => {
    let t = BASE
    const a = player(3, () => t), b = player(4, () => t)
    a.session.update(0.016, 0); b.session.update(0.016, 0)
    receiveUfoVisit(record({ who: 3, shape: 2, finish: 2 }))
    expect(b.phone.busy).toBe(true)
    expect(b.phone.call()).toBe(false)
    b.session.update(0.016, 0)
    expect(b.loads).toEqual([{ who: 3, planner: false, shape: OPAL_SHAPES[2].id }])
    t = BASE + 200
    expect(b.phone.busy).toBe(true)
    a.session.dispose(); b.session.dispose()
  })

  it('offers a scheduled visit once, from a player under the sky, and never on the Moon', () => {
    const gaps = visitGaps()
    const due = scheduledVisit(5, BASE + gaps.longest, gaps)!
    let t = due.start + 0.1
    const moon = player(1, () => t, { welcome: () => false })
    const cave = player(2, () => t, { underSky: () => false })
    const open = player(3, () => t)
    for (; t < due.start + UFO_VISIT_CLAIM; t += 0.25) for (const p of [moon, cave, open]) p.session.update(0.25, 0)
    expect(moon.loads).toEqual([])
    expect(moon.phone.available).toBe(false)
    expect(cave.loads).toEqual([])
    expect(open.loads).toEqual([{ who: undefined, planner: true, shape: OPAL_SHAPES[due.shape].id }])
    for (const p of [moon, cave, open]) p.session.dispose()
  })
})

class FakePeer implements Peer {
  json: ServerMessage[] = []
  send(data: string | Uint8Array): void { if (typeof data === 'string') this.json.push(JSON.parse(data)) }
  close(): void {}
  all<T extends ServerMessage['type']>(type: T): Extract<ServerMessage, { type: T }>[] { return this.json.filter(m => m.type === type) as never }
}

describe('the room', () => {
  let clock = 0, room: Room
  const now = () => clock / 1000
  const join = (name: string) => {
    const peer = new FakePeer()
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, largeWelcome: true }))
    return { peer, id: peer.all('welcome')[0]!.id }
  }
  const place = (peer: Peer, p: [number, number, number]) =>
    room.receive(peer, encodeState({ id: 0, bot: false, t: now(), p, q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } }))
  const offer = (peer: Peer, v: UfoVisit) => { place(peer, [v.anchor.x, v.anchor.y, v.anchor.z]); room.receive(peer, JSON.stringify({ type: 'ufo', v: encodeUfoVisit(v) })) }

  beforeEach(() => { clock = BASE * 1000; room = new Room('ufo-test', { now: () => clock }) })

  it('relays a call to everyone, keeps one visit, and hands it to a late joiner in progress', () => {
    const a = join('a'), b = join('b')
    expect(a.peer.all('welcome')[0].ufo).toBeNull()
    const call = record({ who: a.id }, 40, -25, now() + 0.5)
    offer(a.peer, call)
    expect(a.peer.all('ufo').map(m => decodeUfoVisit(m.v))).toEqual([call])
    expect(b.peer.all('ufo').map(m => decodeUfoVisit(m.v))).toEqual([call])
    // Two players call at once: the first to reach the room is the one everybody sees.
    offer(b.peer, record({ who: b.id }, 40, -25, now() + 0.5))
    // Nobody speaks for somebody else, and no craft the room does not know.
    offer(b.peer, record({ who: a.id, rev: 1 }, 40, -25, now() + 0.5))
    expect(a.peer.all('ufo')).toHaveLength(1)
    clock += 20_000
    const late = join('late')
    expect(decodeUfoVisit(late.peer.all('welcome')[0].ufo)).toEqual(call)
    // The caller's replan reaches everyone, the newcomer too.
    const replan = record({ who: a.id, rev: 1 }, 40, -25, now() + 0.5)
    offer(a.peer, replan)
    expect(late.peer.all('ufo').map(m => decodeUfoVisit(m.v))).toEqual([replan])
    clock = (visitEnd(replan) + 1) * 1000
    expect(join('after').peer.all('welcome')[0].ufo).toBeNull()
    // The caller waits out a cool-down; another player may call at once.
    offer(a.peer, record({ who: a.id }, 40, -25, now() + 0.5))
    expect(b.peer.all('ufo')).toHaveLength(2)
    clock += (UFO_VISIT_CALL_COOLDOWN + 1) * 1000
    offer(a.peer, record({ who: a.id }, 40, -25, now() + 0.5))
    expect(b.peer.all('ufo')).toHaveLength(3)
  })

  it('takes a scheduled visit only for the index its own schedule holds, and only once', () => {
    const a = join('a'), b = join('b')
    const setting = (id: string, fallback: number) => Number(a.peer.all('welcome')[0].params[id] ?? fallback)
    const seed = setting('world.seed', worldSeed.def.default)
    const gaps = visitGaps(setting(ufoVisitGapMin.def.id, ufoVisitGapMin.def.default), setting(ufoVisitGapMax.def.id, ufoVisitGapMax.def.default))
    const k = scheduledVisit(seed, now(), gaps)!.k + 1
    const start = visitStart(seed, k, gaps)
    // Both players keep driving until the next visit is due: a silent connection is dropped.
    while (now() < start + 2) { clock += 1000; place(a.peer, [40, 1, -25]); place(b.peer, [40, 1, -25]) }
    const due = scheduledVisit(seed, now(), gaps)!
    expect(due.k).toBe(k)
    const mine = (who: number, over: Partial<UfoVisit> = {}) => record({ who, k: due.k, shape: due.shape, finish: due.shape, ...over }, 40, -25, now() + 0.5)
    offer(a.peer, mine(a.id, { k: due.k + 1 }))
    offer(a.peer, mine(a.id, { shape: (due.shape + 1) % UFO_VISIT_SHAPES.length }))
    expect(b.peer.all('ufo')).toHaveLength(0)
    const taken = mine(a.id)
    offer(a.peer, taken)
    expect(b.peer.all('ufo').map(m => decodeUfoVisit(m.v))).toEqual([taken])
    // The other player's offer for the same visit, a moment later, changes nothing.
    offer(b.peer, mine(b.id))
    while (now() < visitEnd(taken) + 1) { clock += 1000; place(a.peer, [40, 1, -25]); place(b.peer, [40, 1, -25]) }
    offer(b.peer, mine(b.id))
    expect(a.peer.all('ufo')).toHaveLength(1)
  })

  it('brings no craft to the Moon', () => {
    const a = join('a'), b = join('b')
    room.receive(a.peer, JSON.stringify({ type: 'param', id: 'terrain.look', value: 7 }))
    offer(a.peer, record({ who: a.id }, 40, -25, now() + 0.5))
    expect(b.peer.all('ufo')).toHaveLength(0)
  })

  it('takes no visit to a place until there is a rule for one', () => {
    const a = join('a'), b = join('b')
    offer(a.peer, record({ who: a.id, kind: 1 }, 40, -25, now() + 0.5))
    expect(b.peer.all('ufo')).toHaveLength(0)
  })

  it('refuses a flight planned far from where its player is', () => {
    const a = join('a'), b = join('b')
    const far = record({ who: a.id }, 900, 900, now() + 0.5)
    place(a.peer, [0, 0, 0])
    room.receive(a.peer, JSON.stringify({ type: 'ufo', v: encodeUfoVisit(far) }))
    expect(b.peer.all('ufo')).toHaveLength(0)
  })
})
