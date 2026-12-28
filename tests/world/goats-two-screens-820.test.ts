/**
 * Two friends by one band of goats (#820), each with their own copy of the whole game, and the real room between them.
 * One drives and the other stands and watches. The bugs this catches: the driver's goats went on standing for the car when the
 * room had stopped agreeing to it, and on the friend's screen, metres away, they walked home; a goat the car drove at was in one
 * place for one of them and metres off for the other; and with the driver's line stalled for a second or two, the goats leapt
 * metres in one frame, for both, when word came of a stand that had begun meanwhile.
 */
import { afterAll, beforeAll, expect, it, vi } from 'vitest'
import * as THREE from 'three/webgpu'
import { Room, type Peer } from '../../server/room'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { PROTOCOL_VERSION, encodeState } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import type { WorldPerson } from '../../src/world/people'

const SEED = 373048, GOATS = ['Mountain goat nanny', 'Mountain goat kid', 'Mountain goat yearling', 'Mountain goat billy']
const FRAME = 1 / 30
/** How long a message is on its way, seconds: over a good line and over an ordinary phone's. A friend's vehicle is drawn that and a tenth behind. */
const LINES = [.05, .25]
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
    stands(member: number, at: number) {
      const seat = { x: 0, z: 0, hx: 1, hz: 0 }, left = creatureStanding(fauna.bands().plan, 0, member, at, seat)
      return { ...seat, left }
    },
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
function together(travels: number, lasts: number, drive: (car: WorldPerson, billy: { x: number; z: number }) => [vx: number, vz: number], stalled = () => 0) {
  const room = new Room('goats', { now: () => clock * 1000 }), post: { at: number; read(): void }[] = [], later = (read: () => void, not = 0) => post.push({ at: Math.max(clock + travels, not), read })
  // Nothing that was going on before is still going on, and nobody's clock is behind.
  clock += 60; seconds += 60
  // They start by the billy at a time the whole band stands.
  while (GOATS.some((_, m) => ann.stands(m, clock).left < 8)) clock++
  const billy = ann.stands(3, clock), offered: CreatureEvent[] = [], agreed: CreatureEvent[] = []
  let late = 0, leap = 0, lifted = 0
  const join = (name: string, at: Screen, x: number, z: number) => {
    const inbox: { type: string; id?: number; e?: unknown }[] = []
    const peer: Peer = { close() {}, send(text) {
      if (typeof text !== 'string') return
      const message = JSON.parse(text); inbox.push(message)
      if (message.type === 'creature') { const e = decodeCreatureEvent(message.e)!; if (at === ann) agreed.push(e); later(() => { at.events.receiveCreatureEvent(e); if (at === ann && clock > e.start + .5) late++ }) }
    } }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, largeWelcome: true }))
    const id = inbox.find(message => message.type === 'welcome')!.id!, car: WorldPerson = { id, x, y: 0, z, vx: 0, vy: 0, vz: 0, radius: 1.5, beam: 1.345, long: 2.1, under: .69, top: 1.1 }
    at.events.setCreatureRoom({ active: () => true, speaksFor: who => who === id, send: e => { offered.push(e); later(() => room.receive(peer, JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) })), at === ann ? stalled() : 0) } })
    at.events.resetCreatureEvents()
    at.camera.position.set(x, at.ground(x, z) + 4, z + 8)
    return { car, report: () => {
      const bytes = encodeState({ id, bot: false, t: clock, p: [car.x, car.y, car.z], q: [0, 0, 0, 1], v: [car.vx!, 0, car.vz!], w: [0, 0, 0],
        input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } })
      if (at === ann && clock < stalled()) later(() => room.receive(peer, bytes), stalled()); else room.receive(peer, bytes)
    } }
  }
  const driver = join('Ann', ann, billy.x - 12, billy.z + 2.5), friend = join('Ben', ben, billy.x + 4, billy.z + 16), track: WorldPerson[] = []
  ann.people.setWorldVehicles(() => [driver.car, friend.car])
  const delayed = () => track[Math.max(0, track.length - 1 - Math.round((travels + .1) / FRAME))]
  ben.people.setWorldVehicles(() => [friend.car, delayed()])
  friend.car.y = ben.ground(friend.car.x, friend.car.z) + .6
  const from = clock, apart = GOATS.map(() => 0), long = GOATS.map(() => 0), were: ({ x: number; z: number } | undefined)[] = []
  const { car } = driver
  // After the drive, let both screens see the same stop for several seconds.
  for (let k = 0; clock < from + lasts + 6; k++) {
    clock += FRAME; seconds += FRAME
    for (let n = 0; n < post.length;) if (post[n].at <= clock) post.splice(n, 1)[0].read(); else n++
    [car.vx, car.vz] = clock < from + lasts ? drive(car, billy) : [0, 0]
    car.x += car.vx * FRAME; car.z += car.vz * FRAME; car.y = ann.ground(car.x, car.z) + .6
    track.push({ ...car })
    if (k % 2) { driver.report(); friend.report() }
    ann.fauna.update(seconds); ben.fauna.update(seconds)
    // In motion each field clears the car as drawn here. Once the delayed car
    // has reached the stop too, the two players must also agree on height.
    const sameCar = car.x === delayed().x && car.z === delayed().z
    for (const [m, goat] of ann.goats.entries()) {
      if (goat.y - ann.ground(goat.x, goat.z) > 1.5) lifted++
      const other = ben.goats[m]
      const off = sameCar ? goat.distanceTo(other) : Math.hypot(goat.x - other.x, goat.z - other.z)
      long[m] = off > 1 ? long[m] + FRAME : 0
      apart[m] = Math.max(apart[m], long[m])
      for (const [n, at] of [goat, ben.goats[m]].entries()) {
        const was = were[2 * m + n]
        if (was) leap = Math.max(leap, Math.hypot(at.x - was.x, at.z - was.z))
        were[2 * m + n] = { x: at.x, z: at.z }
      }
    }
  }
  return { offered, agreed, late, apart, leap, lifted }
}

it('land beside a stopped Buggy at the same height for the driver and a friend who arrived after braking', () => {
  // The driver saw the field lift the billy. Ben first sees the Buggy parallel to him, 2 m away.
  const m = 3
  while (ann.stands(m, clock).left < 12) clock++
  const { x, z, hx, hz } = ann.stands(m, clock)
  const car: WorldPerson = { id: 7, x, z, y: 0, heading: Math.atan2(-hx, -hz), beam: 1.345, long: 2.1, under: .69, top: 1.1 }
  for (const screen of [ann, ben]) {
    screen.camera.position.set(x, screen.ground(x, z) + 4, z + 8)
    screen.events.setCreatureRoom({ active: () => true, speaksFor: () => false, send: () => {} })
    screen.fauna.update(seconds)
  }
  ann.people.setWorldVehicles(() => [car])
  const billy = ann.goats[m], other = ben.goats[m]
  let high = 0, worst = 0
  for (let k = 0; k <= 8 / FRAME; k++) {
    const t = k * FRAME, side = Math.min(t, 2)
    car.x = x - side * hz; car.z = z + side * hx; car.y = ann.ground(car.x, car.z) + .69
    car.vx = t < 2 ? -hz : 0; car.vz = t < 2 ? hx : 0
    if (t === 2) ben.people.setWorldVehicles(() => [car])
    clock += FRAME; seconds += FRAME
    const y = billy.y
    ann.fauna.update(seconds); ben.fauna.update(seconds)
    if (t < 2) high = Math.max(high, billy.y - other.y)
    else worst = Math.max(worst, y - billy.y)
  }
  expect(high, 'the driver saw the billy lifted').toBeGreaterThan(1)
  expect(worst, 'metres down in one frame').toBeLessThan(1.8 * FRAME)
  expect(Math.abs(billy.y - ann.ground(x, z)), 'metres above the rock').toBeLessThan(.3)
  expect(billy.distanceTo(other), 'distance on both screens, including height').toBeLessThan(.01)
})

it.each(LINES)('stand in the same places for the driver who creeps among them and for the friend who watches, %s s apart', travels => {
  // At walking pace past the billy and back, never far from any of them, for longer than the room keeps a goat for anybody.
  let way = 1
  const { offered, agreed, apart } = together(travels, 150, (car, billy) => { if ((car.x - billy.x) * way > 12) way = -way; return [1.6 * way, 0] })
  expect(agreed.length, 'stands the room agreed to').toBeGreaterThan(4)
  // What a driver asks for and does not get is planned for nothing, over and over.
  expect(offered.length, 'asked for, and refused').toBe(agreed.length)
  for (const [m, name] of GOATS.entries()) expect(apart[m], `${name}: the longest that it was more than a metre away on the other screen, seconds`).toBeLessThan(.5)
}, 120_000)

it.each(LINES)('are over the same spot for the driver who steers straight at them and for the friend, %s s apart', travels => {
  // After one goat and then the next, slowly and faster, wherever on the driver's screen it has got to; past it, and round again.
  let target = 0, on = 0, after = 0, heading = 0
  const { apart, lifted } = together(travels, 150, car => {
    const speed = [1.6, 3, 6][target % 3], goat = ann.goats[target % 4], ahead = Math.atan2(goat.z - car.z, goat.x - car.x), off = Math.atan2(Math.sin(ahead - heading), Math.cos(ahead - heading))
    // It goes up as she comes, and she drives on under it. Where she cannot turn that hard she gives up after ten seconds, and goes on to the next.
    after = on > 0 ? 0 : after + FRAME
    if (on > 0) { if ((on -= speed * FRAME) <= 0) target++ } else if (after > 10 || Math.hypot(goat.x - car.x, goat.z - car.z) < 1.5) on = 14
    else heading += Math.max(-1.1 * FRAME, Math.min(1.1 * FRAME, off))
    return [speed * Math.cos(heading), speed * Math.sin(heading)]
  })
  expect(target, 'goats driven at').toBeGreaterThan(8)
  expect(lifted, 'frames that one was up over the car').toBeGreaterThan(100)
  for (const [m, name] of GOATS.entries()) expect(apart[m], `${name}: the longest that it was more than a metre away on the other screen, seconds`).toBeLessThan(.5)
}, 120_000)

it('go nowhere at a leap when word of a stand comes after it has begun', () => {
  // Past them and back as they set off, quicker than they can finish, on a line that stalls for two seconds in every five.
  let way = 1
  const from = clock, { late, leap } = together(LINES[0], 150, (car, billy) => { if ((car.x - billy.x) * way > 14) way = -way; return [5 * way, 0] }, () => { const t = (clock - from) % 5; return t < 2 ? clock + 2 - t : 0 })
  expect(late, 'stands heard of after they began').toBeGreaterThan(0)
  // Its field takes it over at a brisk walk, and its own walk or bound comes on top.
  expect(leap, 'the longest way a goat went in one frame, metres').toBeLessThan(15 * FRAME)
}, 120_000)
