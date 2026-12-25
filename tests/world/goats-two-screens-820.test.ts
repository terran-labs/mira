/**
 * Two friends by one band of goats (#820), each with their own copy of the whole game, and the real room between them.
 * One drives and the other stands and watches. The bugs this catches: the driver's goats went on standing for the car when the
 * room had stopped agreeing to it, and on the friend's screen, metres away, they walked home; a goat straight ahead of the
 * car stepped left of it for one of them and right of it for the other; and with the driver's line stalled for a second or two, the
 * goats leapt metres in one frame, for both, when word came of a stand that had begun meanwhile.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room, type Peer } from '../../server/room'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { PROTOCOL_VERSION, decodeState, encodeState } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import type { WorldPerson } from '../../src/world/people'

const SEED = 894493, GOATS = ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy']
/** How long a message is on its way, and how far behind a friend's vehicle is drawn, seconds. */
const TRAVELS = .05, BEHIND = .1, FRAME = 1 / 30
let clock = 1_800_000_000, seconds = 10

/** A player's game, as far as the goats go: its own modules, world, clock and list of vehicles. */
async function screen() {
  vi.resetModules()
  const { createMountainGoats } = await import('../../src/world/creatures/worldFauna/goats'), events = await import('../../src/world/creatures/events')
  const people = await import('../../src/world/people'), { setDayClock } = await import('../../src/world/sky/dayCycle'), { applyPlanet } = await import('../../src/world/planets')
  const { currentTerrainSettings } = await import('../../src/world/terrain/settings'), { generateTerrain } = await import('../../src/world/terrain/generate')
  const { HeightSampler } = await import('../../src/world/terrain/sampler'), { forestOccupancy } = await import('../../src/world/terrain/forest')
  const { creatureStanding } = await import('../../src/world/creatures/pose')
  applyPlanet('alpine', SEED, { nameSeed: 1, fresh: true })
  const data = generateTerrain(SEED, currentTerrainSettings()), sampler = new HeightSampler(data), trees = forestOccupancy(data)
  setDayClock(() => clock)
  const scene = new THREE.Scene(), camera = new THREE.PerspectiveCamera()
  const fauna = createMountainGoats({
    data, game: { scene, camera, isPaused: false } as unknown as Game, sampler, liquidHeightAt: () => -80, clear: (x, z, r) => !trees.overlaps(x, z, r),
  })
  return {
    fauna, camera, events, people, ground: (x: number, z: number) => sampler.heightAt(x, z), goats: GOATS.map(name => scene.getObjectByName(name)!.position),
    /** Where a goat of the first band stands `at` a time by its round, and for how long. */
    stands(member: number, at: number) { const seat = { x: 0, z: 0, hx: 1, hz: 0 }; return { ...seat, left: creatureStanding(fauna.bands().plan, 0, member, at, seat), x: seat.x, z: seat.z } },
  }
}
type Screen = Awaited<ReturnType<typeof screen>>

let ann: Screen, ben: Screen
beforeAll(async () => { ann = await screen(); ben = await screen() }, 120_000)
afterAll(() => { ann.fauna.dispose(); ben.fauna.dispose() })

/**
 * Both of them in a room by the billy for so many seconds. `drive` says which way the car goes in this frame, metres a second. `stalled`
 * says until when the driver's line lets nothing through. Returns the stands asked for, agreed, and heard of over half a second after they
 * began; for each goat the longest it was more than a metre away on the other screen without a break, seconds; and the longest way any went in one frame.
 */
function together(lasts: number, drive: (car: WorldPerson, billy: { x: number; z: number }) => [vx: number, vz: number], stalled = () => 0) {
  const room = new Room('goats', { now: () => clock * 1000 }), post: { at: number; read(): void }[] = [], later = (read: () => void, not = 0) => post.push({ at: Math.max(clock + TRAVELS, not), read })
  // Nothing that was going on before is still going on, and nobody's clock is behind.
  clock += 60; seconds += 60
  // They start by the billy at a time the whole band stands.
  while (GOATS.some((_, m) => ann.stands(m, clock).left < 8)) clock++
  const billy = ann.stands(3, clock), offered: CreatureEvent[] = [], agreed: CreatureEvent[] = []
  let late = 0, leap = 0
  const join = (name: string, at: Screen, x: number, z: number) => {
    const inbox: { type: string; id?: number; e?: unknown }[] = []
    const peer: Peer = { close() {}, send(text) {
      if (typeof text !== 'string') { const state = decodeState(text as Uint8Array)!; later(() => at.people.tellVehicleState(state)); return }
      const message = JSON.parse(text); inbox.push(message)
      if (message.type === 'creature') { const e = decodeCreatureEvent(message.e)!; if (at === ann) agreed.push(e); later(() => { at.events.receiveCreatureEvent(e); if (at === ann && clock > e.start + .5) late++ }) }
    } }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, largeWelcome: true }))
    const id = inbox.find(message => message.type === 'welcome')!.id!, car: WorldPerson = { id, x, y: 0, z, vx: 0, vy: 0, vz: 0, radius: 1.5, beam: 1.345, long: 2.1 }
    at.events.setCreatureRoom({ active: () => true, speaksFor: who => who === id, send: e => { offered.push(e); later(() => room.receive(peer, JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) })), at === ann ? stalled() : 0) } })
    at.events.resetCreatureEvents()
    at.camera.position.set(x, at.ground(x, z) + 4, z + 8)
    return { car, report: () => {
      const bytes = encodeState({ id, bot: false, t: clock, p: [car.x, car.y, car.z], q: [0, 0, 0, 1], v: [car.vx!, 0, car.vz!], w: [0, 0, 0],
        input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } })
      at.people.tellVehicleState(decodeState(bytes)!)
      if (at === ann && clock < stalled()) later(() => room.receive(peer, bytes), stalled()); else room.receive(peer, bytes)
    } }
  }
  const driver = join('Ann', ann, billy.x - 12, billy.z + 2.5), friend = join('Ben', ben, billy.x + 4, billy.z + 16), track: WorldPerson[] = []
  ann.people.setWorldVehicles(() => [driver.car, friend.car])
  ben.people.setWorldVehicles(() => [friend.car, track[Math.max(0, track.length - 1 - Math.round(BEHIND / FRAME))]])
  friend.car.y = ben.ground(friend.car.x, friend.car.z) + .6
  const from = clock, apart = GOATS.map(() => 0), long = GOATS.map(() => 0), were: ({ x: number; z: number } | undefined)[] = []
  const { car } = driver
  for (let k = 0; clock < from + lasts; k++) {
    clock += FRAME; seconds += FRAME
    for (let n = 0; n < post.length;) if (post[n].at <= clock) post.splice(n, 1)[0].read(); else n++
    [car.vx, car.vz] = drive(car, billy)
    car.x += car.vx * FRAME; car.z += car.vz * FRAME; car.y = ann.ground(car.x, car.z) + .6
    track.push({ ...car })
    if (k % 2) { driver.report(); friend.report() }
    ann.fauna.update(seconds); ben.fauna.update(seconds)
    for (const [m, goat] of ann.goats.entries()) {
      const off = Math.hypot(goat.x - ben.goats[m].x, goat.z - ben.goats[m].z)
      long[m] = off > 1 ? long[m] + FRAME : 0
      apart[m] = Math.max(apart[m], long[m])
      for (const [n, at] of [goat, ben.goats[m]].entries()) {
        const was = were[2 * m + n]
        if (was) leap = Math.max(leap, Math.hypot(at.x - was.x, at.z - was.z))
        were[2 * m + n] = { x: at.x, z: at.z }
      }
    }
  }
  return { offered, agreed, late, apart, leap }
}

it('stand in the same places for the driver who creeps among them and for the friend who watches', () => {
  // At walking pace past the billy and back, never far from any of them, for longer than the room keeps a goat for anybody.
  let way = 1
  const { offered, agreed, apart } = together(150, (car, billy) => { if ((car.x - billy.x) * way > 12) way = -way; return [1.6 * way, 0] })
  expect(agreed.length, 'stands the room agreed to').toBeGreaterThan(4)
  // What a driver asks for and does not get is planned for nothing, over and over.
  expect(offered.length, 'asked for, and refused').toBe(agreed.length)
  for (const [m, name] of GOATS.entries()) expect(apart[m], `${name}: the longest that it was more than a metre away on the other screen, seconds`).toBeLessThan(3)
}, 120_000)

it('step to the same side of a car that is steered straight at them, for the driver and for the friend', () => {
  // After one goat and then the next, slowly and faster, wherever on the driver's screen it has got to; past it, and round again.
  let target = 0, on = 0, after = 0, heading = 0
  const { apart } = together(150, car => {
    const speed = [1.6, 3, 6][target % 3], goat = ann.goats[target % 4], ahead = Math.atan2(goat.z - car.z, goat.x - car.x), off = Math.atan2(Math.sin(ahead - heading), Math.cos(ahead - heading))
    // It steps out of the way, so she is past it as soon as it is beside her. It never lets her catch it: after ten seconds she gives up, and goes on to the next.
    after = on > 0 ? 0 : after + FRAME
    if (on > 0) { if ((on -= speed * FRAME) <= 0) target++ } else if (after > 10 || (Math.hypot(goat.x - car.x, goat.z - car.z) < 4 && Math.abs(off) > 1)) on = 14
    else heading += Math.max(-1.1 * FRAME, Math.min(1.1 * FRAME, off))
    return [speed * Math.cos(heading), speed * Math.sin(heading)]
  })
  expect(target, 'goats driven at').toBeGreaterThan(8)
  for (const [m, name] of GOATS.entries()) expect(apart[m], `${name}: the longest that it was more than a metre away on the other screen, seconds`).toBeLessThan(1)
}, 120_000)

it('go nowhere at a leap when word of a stand comes after it has begun', () => {
  // Past them and back as they set off, quicker than they can finish, on a line that stalls for two seconds in every five.
  let way = 1
  const from = clock, { late, leap } = together(150, (car, billy) => { if ((car.x - billy.x) * way > 14) way = -way; return [5 * way, 0] }, () => { const t = (clock - from) % 5; return t < 2 ? clock + 2 - t : 0 })
  expect(late, 'stands heard of after they began').toBeGreaterThan(0)
  // Its bubble carries one that is in the way nine metres in a second at the most, and its own walk or bound comes on top.
  expect(leap, 'the longest way a goat went in one frame, metres').toBeLessThan(15 * FRAME)
}, 120_000)
