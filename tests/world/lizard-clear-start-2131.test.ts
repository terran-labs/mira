/**
 * The Desert lizards' surf ride with the real room between two players (#2131). The bug this catches: a friend left the
 * game open in a background tab, and no lizard surfed for anybody, because every game waited for that one to ask.
 */
import { afterEach, expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { BOT_ID_BASE, PROTOCOL_VERSION, encodeState } from '../../shared/protocol'
import { period } from '../../src/world/creatures/drylandFauna/lizards/games'
import { rideTraffic } from '../../src/world/creatures/drylandFauna/lizards/rideTraffic'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'

afterEach(() => { resetCreatureEvents(); setCreatureRoom(undefined) })

/** How long a message is on its way, seconds. */
const LINE = .1
const site = { x: 0, y: 0, z: 0, dx: 1, dz: 0, shore: false, seed: 1 }
/** One ride, by its times. Nobody in these tests comes near the lane. */
const run = { id: 2, lay: 42, launch: 46, stop: 60, repeat: 0, home: 64, release: 100,
  foot: { u: 0, v: 0 }, lip: { u: 20, v: 0 }, sweep: [] } as unknown as Parameters<typeof rideTraffic>[1]

/** Both players far from the court, up to the launch. `hidden`: the first one's tab. Says what each game was told and decided. */
function outing(hidden: boolean) {
  const round = Math.ceil(1_800_000_000 / period), base = round * period
  let clock = base + run.lay - 2, turn = 0
  const room = new Room('lizards', { now: () => clock * 1000 })
  const post: { at: number; read(): void }[] = [], later = (read: () => void) => { post.push({ at: clock + LINE, read }) }
  const players = ['Ann', 'Ben'].map((name, i) => {
    const agreed: CreatureEvent[] = [], asked: CreatureEvent[] = []
    let id = 0, refused = 0
    const peer: Peer = { close() {}, send(text) {
      if (typeof text !== 'string') return
      const message = JSON.parse(text)
      if (message.type === 'welcome') id = message.id
      if (message.type === 'creature-refused') refused++
      if (message.type !== 'creature') return
      const e = decodeCreatureEvent(message.e)!
      agreed.push(e)
      later(() => receiveCreatureEvent(e))
    } }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, largeWelcome: true }))
    const car = { id, x: 300 + 20 * i, y: 0, z: 300 }
    return { id, car, agreed, asked, traffic: rideTraffic(site, run, 2048, () => 0), decision: NaN, refusals: () => refused,
      ask(e: CreatureEvent) { asked.push(e); later(() => room.receive(peer, JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) }))) },
      report(paused: boolean) {
        room.receive(peer, encodeState({ id, bot: false, t: clock, p: [car.x, car.y, car.z], q: [0, 0, 0, 1], v: [0, 0, 0], w: [0, 0, 0], paused,
          input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false } }))
      } }
  })
  expect(players[0].id).toBeLessThan(players[1].id)
  // The host speaks for a bot as well. A bot never starts a ride.
  const host = players[hidden ? 1 : 0].id, cars = [{ id: BOT_ID_BASE, x: 340, y: 0, z: 300 }, ...players.map(p => p.car)]
  setCreatureRoom({ active: () => true, speaksFor: id => id === players[turn].id || (id === BOT_ID_BASE && host === players[turn].id), send: e => players[turn].ask(e) })
  for (; clock < base + run.launch; clock += 1 / 20) {
    for (const letter of post.filter(p => p.at <= clock)) { post.splice(post.indexOf(letter), 1); letter.read() }
    for (const [i, player] of players.entries()) {
      const asleep = hidden && !i
      player.report(asleep)
      turn = i
      if (!asleep) player.decision = player.traffic.signal(clock - base, round, cars)
    }
  }
  return players
}

it('starts the ride for everybody while the first player has the game in a background tab', () => {
  const [ann, ben] = outing(true)
  expect(ann.asked).toEqual([])
  expect(ben.agreed.map(e => e.who)).toEqual([ben.id])
  expect(ann.agreed).toEqual(ben.agreed)
  // Infinity: nothing stops the leaf, it goes down the slope.
  expect(ben.decision).toBe(Infinity)
})

it('settles on one start when both are playing and both ask', () => {
  const [ann, ben] = outing(false)
  expect([ann, ben].map(p => p.asked.map(e => e.who))).toEqual([[ann.id], [ben.id]])
  expect(ann.agreed).toHaveLength(1)
  expect(ben.agreed).toEqual(ann.agreed)
  expect(ann.refusals() + ben.refusals()).toBe(1)
  expect([ann.decision, ben.decision]).toEqual([Infinity, Infinity])
})
