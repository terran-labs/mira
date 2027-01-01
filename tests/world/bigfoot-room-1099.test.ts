import { expect, it } from 'vitest'
import { Room, type Peer } from '../../server/room'
import { ALPINE_SIERRA_SETTINGS } from '../../shared/alpineSierra'
import { decodeCreatureEvent, encodeCreatureEvent, type CreatureEvent } from '../../shared/creatureEvents'
import { encodeState, PROTOCOL_VERSION } from '../../shared/protocol'
import { at, planBigfoot } from '../../src/world/creatures/bigfootTrail'
import { bigfootWalker } from '../../src/world/creatures/bigfootWalker'
import { receiveCreatureEvent, resetCreatureEvents, setCreatureRoom } from '../../src/world/creatures/events'
import { settingsForRecipe } from '../../src/world/planetMap'
import { planetById } from '../../src/world/planetRecipes'
import { HeightSampler } from '../../src/world/terrain/sampler'
import { sharedTerrain } from './sharedTerrain'
import { onPlanetDay } from './planetDay'

// His round is planned by Alpine's own day, as the page binds it, and not by the 720 s a fresh page has on Fire.
onPlanetDay('alpine')

it('shows the same walk to a driver circling at walking speed and a friend after the room stops granting trips', () => {
  const alpine = planetById('alpine')!
  const settings = settingsForRecipe({ ...alpine, values: { ...alpine.values, ...ALPINE_SIERRA_SETTINGS } })
  const data = sharedTerrain(373048, { ...settings, spaceBases: 2 })
  const trail = planBigfoot({ data, sampler: new HeightSampler(data) })!
  const { group, world, member } = trail
  const leg = member.legs[0], path = leg.path, i = Math.floor(path.n/2)
  const line = { x:path.x[i], z:path.z[i], dx:path.hx[i], dz:path.hz[i] }
  const middle = leg.start + leg.pre + leg.move/2 - group.phase
  const from = middle + Math.ceil((1_800_000_000 - middle) / group.cycle) * group.cycle - 3
  let now = from
  const room = new Room('meadow', { now: () => now * 1000 })
  function join(name: string) {
    const records: CreatureEvent[] = []
    let id = 0
    const peer: Peer = { close() {}, send(text) {
      if (typeof text !== 'string') return
      const m = JSON.parse(text)
      if (m.type === 'welcome') id = m.id
      if (m.type === 'creature') records.push(decodeCreatureEvent(m.e)!)
    } }
    room.connect(peer)
    room.receive(peer, JSON.stringify({ type: 'hello', v: PROTOCOL_VERSION, modes: 2, name, largeWelcome: true }))
    return { id, peer, records }
  }
  const driver = join('Driver'), friend = join('Friend')
  let offers = 0
  // Run each screen with its own inbox. The friend sees only what the room sent back.
  function replay(client: ReturnType<typeof join>) {
    resetCreatureEvents()
    setCreatureRoom({ active: () => true, speaksFor: id => id === client.id, send(e) {
      offers++
      room.receive(client.peer, JSON.stringify({ type: 'creature', e: encodeCreatureEvent(e) }))
    } })
    const walker = bigfootWalker(trail, data.size), steps = []
    let next = 0
    for (let i = 0; i < 1500; i++) {
      now = from + i / 10
      while (next < client.records.length && client.records[next].start <= now + .25) receiveCreatureEvent(client.records[next++])
      const angle = 1.6 * (now - from) / 6 - .75
      const c = Math.cos(angle), s = Math.sin(angle)
      const { x, z } = at(line, 6 * c - 6, 6 * s)
      const vx = -1.6 * (line.dx * s + line.dz * c), vz = 1.6 * (line.dx * c - line.dz * s)
      const car = { id: driver.id, x, y: world.ground(x, z) + .6, z, vx, vz, hull: 2 }
      if (client === driver) room.receive(driver.peer, encodeState({
        id: driver.id, bot: false, t: now, p: [x, car.y, z], q: [0, 0, 0, 1], v: [vx, 0, vz], w: [0, 0, 0],
        input: { x: 0, y: 0, z: 0, w: 0, brakes: false, special: false, fire: false },
      }))
      walker.advance(now, [car], [car])
      steps.push({ x: walker.pose.x, z: walker.pose.z })
    }
    return steps
  }
  try {
    const a = replay(driver), b = replay(friend)
    const gaps = a.map((p, i) => Math.hypot(p.x - b[i].x, p.z - b[i].z))
    expect(driver.records.length).toBeGreaterThan(1)
    expect(Math.max(...gaps), 'largest separation in metres').toBeLessThan(.01)
    expect(offers).toBe(driver.records.length)
  } finally {
    setCreatureRoom(undefined)
    resetCreatureEvents()
  }
})
