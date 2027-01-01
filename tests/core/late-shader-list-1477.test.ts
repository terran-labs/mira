/**
 * The line of shaders an entry does not wait for (#1477). Bugs these catch: ten or more shaders in the driver's line when
 * the picture comes, which made the first second stutter on a phone; a press that waits behind other vehicles; a vehicle
 * that comes into sight and stays away until the line gets to it; shaders built while the landing itself still settles; a shader left behind when the player goes on to another world.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { gearAsked, gearWaits } from '../../src/core/lateGear'
import { LateShaderList, SHADER_LANES, type LateKind } from '../../src/core/lateShaderList'
import { vehiclePartsAsked, vehiclePartsWait } from '../../src/core/lateVehicleParts'
import { ReyDriver } from '../../src/vehicles/drivers/ReyDriver'

let now = 0
beforeEach(() => { now += 10_000; vi.spyOn(performance, 'now').mockImplementation(() => now) })
const clean: (() => Promise<void>)[] = []
afterEach(async () => { for (const f of clean.splice(0)) await f(); vi.restoreAllMocks() })
const settle = () => new Promise<void>(done => setTimeout(done))

const HEAD = 'rey-sculpt-head showroom 2', PANES = 'cyber-glass showroom 2', SPRINGS = 'instanced vehicle surface', SCORCH = 'gear scorch', SHIELD = 'zorb-shield', ROPE = 'gear bungee tether', SPARK = 'gear bungee spark'

function line(elsewhere?: ConstructorParameters<typeof LateShaderList>[0]) {
  const list = new LateShaderList(elsewhere), asked: string[] = [], inPlay: string[] = [], open = new Map<string, () => void>(), dropped = new Set<string>(), away = new Set<string>()
  const reaches = new Map<string, number>()
  const add = (kind: LateKind, ...names: string[]) => names.map(name => {
    const ready = list.add(kind, { material: name, pipeline: {}, askable: () => !away.has(name), ask: requests => {
      if (dropped.has(name)) return false
      asked.push(name)
      requests.push(new Promise<void>(done => open.set(name, done)))
      return true
    } }, played => { if (played) inPlay.push(name) }, reaches.has(name) ? () => reaches.get(name)! : undefined)
    if (kind === 'gear') gearAsked([{ material: name, ready }])
    if (kind === 'vehicles') vehiclePartsAsked([name], ready)
    return ready
  })
  const done = async (...names: string[]) => {
    for (const name of names) { open.get(name)!(); open.delete(name) }
    await settle()
    list.presented(false)
    list.presented(false)
    list.pump()
  }
  clean.push(async () => { list.play(); while (list.busy) await done(...open.keys()) })
  /** Far things and the metres a driver still has to each. */
  const stand = (metres: Record<string, number>) => { for (const name in metres) reaches.set(name, metres[name]); return metres }
  const far = (metres: Record<string, number>) => { stand(metres); add('far', ...Object.keys(metres)) }
  return { list, asked, inPlay, open, dropped, away, add, far, stand, done, building: () => [...open.keys()] }
}

it('takes only the places the entry leaves free, gear first, and leaves nothing in the driver\'s line for the picture', async () => {
  const l = line()
  let needed = SHADER_LANES + 4
  l.add('far', 'crabs'); l.add('vehicles', HEAD); l.add('gear', SHIELD, SCORCH, ROPE, SPARK)
  l.list.cover(() => needed)
  expect(l.asked, 'the needed ones stand in line themselves').toEqual([])
  needed = SHADER_LANES - 1
  l.list.pump()
  expect(l.asked, 'what several pieces wear goes first').toEqual([SCORCH])
  needed = 1
  l.list.pump()
  expect(l.building()).toHaveLength(SHADER_LANES - 1)
  await l.done(SCORCH)
  expect(l.building(), 'each place is taken again').toHaveLength(SHADER_LANES - 1)
  expect(l.asked).toEqual([SCORCH, SHIELD, ROPE])
  needed = 0
  await l.done(SHIELD)
  expect(l.building(), 'the picture is next, and would find a new one still building').toEqual([ROPE])
  let over = false
  void l.list.finished().then(() => { over = true })
  await settle()
  expect([l.list.building, over]).toEqual([true, false])
  await l.done(ROPE)
  expect([l.list.building, over, l.asked]).toEqual([false, true, [SCORCH, SHIELD, ROPE]])
  expect(l.inPlay).toEqual([])
})

it('is worth waiting for at the end of an entry only while a short one could still come', async () => {
  const l = line()
  expect(l.list.worthWaiting(300), 'nothing is built').toBe(0)
  l.add('far', 'hollow', 'inside')
  let needed = 1
  l.list.cover(() => needed)
  expect(l.building()).toEqual(['hollow', 'inside'])
  now += 390
  expect(l.list.worthWaiting(300), 'two long ones').toBe(0)
  l.add('gear', ROPE)
  await l.done('inside')
  expect(l.building()).toEqual(['hollow', ROPE])
  now += 100
  expect(l.list.worthWaiting(300), 'the rope may be there soon').toBe(200)
  needed = 0
  await l.done(ROPE)
  expect(l.list.worthWaiting(300), 'the hollow alone is not').toBe(0)
})

it('leaves two draws between held builds, even when a pump runs more than once per frame (#1130)', async () => {
  const list = new LateShaderList(), asked: string[] = []
  for (const material of [SHIELD, ROPE]) list.add('gear', {
    material, pipeline: {}, ask(requests) {
      asked.push(material)
      requests.push(Promise.resolve())
      return true
    },
  })
  list.play()
  await list.finished()
  list.pump()
  list.presented(false)
  list.pump()
  expect(asked).toEqual([SHIELD])
  list.presented(false)
  list.pump()
  expect(asked).toEqual([SHIELD, ROPE])
})

it('starts a press during the gap even before the first draw (#1130)', async () => {
  const l = line()
  l.far({ tracks: 40, floes: 120 })
  l.add('gear', ROPE)
  l.list.play()
  l.open.get('tracks')!()
  l.open.delete('tracks')
  await l.list.finished()
  gearWaits('bungee', true)
  l.list.pump()
  expect(l.building()).toEqual([ROPE])
})

it('builds one at a time in play: gear, vehicles nobody drives, far things without a place', async () => {
  const l = line()
  l.add('far', 'crabs', 'geckos'); l.add('gear', SHIELD); l.add('vehicles', HEAD, PANES)
  l.list.cover(() => SHADER_LANES)
  l.list.play()
  const order = [SHIELD, PANES, HEAD, 'crabs', 'geckos']
  for (const name of order) {
    expect(l.building()).toEqual([name])
    l.list.pump()
    expect(l.building(), 'nothing beside it, however often it is asked').toEqual([name])
    await l.done(name)
  }
  expect([l.asked, l.inPlay, l.list.busy]).toEqual([order, order, false])
})

it('keeps parked Rey off spare covered lanes and completes a switch only after every part (#1130)', async () => {
  const l = line(), parts = [HEAD, 'rey-drape showroom 2', 'rey-hoverboard-deck', 'rey-hoverboard-wave', 'rey-personal-shield']
  l.add('vehicles', ...parts)
  l.list.cover(() => 1)
  expect(l.asked).toEqual([])
  l.list.play()
  const ready = vehiclePartsWait('rey', true)
  expect(ready).not.toBeNull()
  for (const name of parts) {
    expect(vehiclePartsWait('rey')).toBe(ready)
    expect(l.building()).toEqual([name])
    await l.done(name)
  }
  expect(vehiclePartsWait('rey')).toBeNull()
})

it('waits in play until what the cover started is there', async () => {
  const l = line()
  l.add('far', 'a', 'b', 'c', 'd')
  l.list.cover(() => 1)
  l.list.play()
  expect(l.building()).toEqual(['a', 'b'])
  await l.done('a')
  expect(l.building()).toEqual(['b'])
  await l.done('b')
  expect(l.building()).toEqual(['c'])
  await l.done('c')
  expect(l.building()).toEqual(['d'])
})

it('brings a vehicle to the head whole when somebody wants to show it, and one the player switches to before that', async () => {
  const l = line()
  l.add('vehicles', PANES, HEAD, SPRINGS)
  l.add('gear', SHIELD, ROPE); l.far({ floes: 3 })
  l.list.play()
  expect(l.building(), 'nobody waits for a vehicle yet').toEqual(['floes'])
  const rider = vehiclePartsWait('rey')!, omega = vehiclePartsWait('omega')!
  let there = 0
  void rider.then(() => { there++ })
  await l.done('floes')
  expect(l.building()).toEqual([HEAD])
  await l.done(HEAD)
  expect([there, vehiclePartsWait('rey')], 'a Rey needs no springs').toEqual([1, null])
  expect(vehiclePartsWait('omega'), 'an Omega does: never in parts').toBe(omega)
  expect(l.building()).toEqual([SPRINGS])
  await l.done(SPRINGS)
  expect(vehiclePartsWait('omega')).toBe(null)
  expect(l.building(), 'then gear again').toEqual([SHIELD])

  const m = line()
  m.add('far', 'crabs')
  m.list.play()
  m.add('vehicles', PANES, HEAD)
  vehiclePartsWait('cyber')
  vehiclePartsWait('rey', true)
  await m.done('crabs')
  expect(m.building(), 'the player is waiting').toEqual([HEAD])
})

it('starts a pressed piece at once beside the one being built, never a third, and only until it is whole', async () => {
  const l = line()
  l.add('vehicles', PANES, HEAD); l.add('gear', SCORCH, SHIELD, ROPE, SPARK)
  vehiclePartsWait('cyber')
  l.list.play()
  expect(l.building()).toEqual([PANES])
  expect(gearWaits('bungee', true)).toBe(true)
  now += 16
  expect(gearWaits('zorb', true), 'another press meanwhile').toBe(true)
  l.list.pump()
  expect(l.building()).toEqual([PANES, ROPE])
  l.list.pump()
  expect(l.building(), 'two at most').toEqual([PANES, ROPE])
  await l.done(ROPE)
  expect(l.building(), 'first the piece pressed first').toEqual([PANES, SPARK])
  await l.done(SPARK)
  expect([gearWaits('bungee', true), gearWaits('zorb', true)]).toEqual([false, true])
  expect(l.building(), 'then the next').toEqual([PANES, SHIELD])
  await l.done(SHIELD)
  expect(l.building(), 'nobody waits any more: one again').toEqual([PANES])
  await l.done(PANES)
  expect(l.building()).toEqual([SCORCH])
})

it('forgets a press that was let go of', async () => {
  const l = line()
  l.add('vehicles', PANES); l.add('gear', SHIELD)
  vehiclePartsWait('cyber')
  l.list.play()
  gearWaits('zorb', true)
  now += 300
  l.list.pump()
  expect(l.building()).toEqual([PANES])
})

it('builds what the driver can reach soonest first, wherever they turn, then gear, and parts of vehicles nobody drives last', async () => {
  const l = line()
  l.add('vehicles', PANES, HEAD); l.add('gear', SHIELD, ROPE); l.far({ tracks: 60, floes: 104, walrus: 300, spring: 900 })
  l.list.play()
  expect(l.building()).toEqual(['tracks'])
  l.stand({ floes: 200, walrus: -5 })
  await l.done('tracks')
  expect(l.building(), 'they drove straight at the walrus').toEqual(['walrus'])
  gearWaits('bungee', true)
  l.list.pump()
  expect(l.building(), 'a press still starts at once beside it').toEqual(['walrus', ROPE])
  vehiclePartsWait('rey')
  await l.done('walrus', ROPE)
  expect(l.building(), 'and a vehicle that comes into sight is next').toEqual([HEAD])
  for (const name of [HEAD, 'floes', 'spring', SHIELD, PANES]) {
    expect(l.building()).toEqual([name])
    await l.done(name)
  }
  expect(l.list.busy).toBe(false)
})

it('lets a thing asked for since the landing go before gear, never beside another, and never before what is nearer', async () => {
  let building = 0, due = false
  const l = line({ building: () => building, due: () => due, within: () => Infinity })
  l.add('vehicles', PANES); l.add('gear', SHIELD, ROPE); l.far({ tracks: 60 })
  l.list.play()
  due = true
  expect([l.building(), l.list.ahead]).toEqual([['tracks'], true])
  await l.done('tracks')
  expect([l.building(), l.list.ahead], 'its place is free, and the game may take it').toEqual([[], false])
  building = 1
  due = false
  l.list.pump()
  expect(l.building(), 'one at a time').toEqual([])
  gearWaits('bungee', true)
  l.list.pump()
  expect(l.building(), 'but for a press').toEqual([ROPE])
  building = 0
  await l.done(ROPE)
  expect(l.building()).toEqual([SHIELD])
})

describe('while the landing settles', () => {
  /** A quiet landing: everything is left, and the player stands still. */
  function landing() {
    const now = { within: 0 }, l = line({ building: () => 0, due: () => false, within: () => now.within })
    l.add('gear', SHIELD, ROPE); l.add('vehicles', PANES, HEAD); l.add('far', 'crabs'); l.far({ tracks: 60, floes: 104 })
    l.list.play()
    clean.unshift(async () => { now.within = Infinity })
    return Object.assign(l, { now })
  }
  it('starts nothing by itself, and then goes on one at a time to the end, also for a player who never moves', async () => {
    const l = landing()
    for (let frame = 0; frame < 60; frame++) l.list.pump()
    expect(l.asked).toEqual([])
    l.now.within = Infinity
    l.list.pump()
    for (const name of ['tracks', 'floes', SHIELD, ROPE, PANES, HEAD, 'crabs']) {
      expect(l.building(), 'no heap').toEqual([name])
      await l.done(name)
    }
    expect(l.list.busy).toBe(false)
  })
  it('starts a pressed piece at once, and nothing after it', async () => {
    const l = landing()
    gearWaits('bungee', true)
    l.list.pump()
    expect(l.building()).toEqual([ROPE])
    await l.done(ROPE)
    expect(l.asked).toEqual([ROPE])
  })
  it('starts a vehicle at once that somebody waits for, but not because the rider of a parked Omega looks at it', async () => {
    const l = landing(), rider = new ReyDriver([0, 0, 0])
    rider.update(0, 0, 1 / 60)
    l.list.pump()
    expect(l.asked).toEqual([])
    vehiclePartsWait('omega')
    l.list.pump()
    expect(l.building()).toEqual([HEAD])
    await l.done(HEAD)
    expect(l.asked).toEqual([HEAD])
  })
  it('starts a far thing the driver would be at before it is built', async () => {
    const l = landing()
    l.now.within = 59
    l.list.pump()
    expect(l.asked).toEqual([])
    l.now.within = 61
    l.list.pump()
    expect(l.building()).toEqual(['tracks'])
    await l.done('tracks')
    expect(l.asked, 'the floes are still too far').toEqual(['tracks'])
  })
})

it('goes on past a shader nobody wears any more, and tells who waited for it', async () => {
  const l = line()
  l.dropped.add('a')
  const [a] = l.add('far', 'a', 'b')
  l.list.play()
  await a
  expect(l.building()).toEqual(['b'])
})

it('lets the others pass one whose target a resize took away, and asks for it as soon as that is back', async () => {
  const l = line()
  l.away.add('a')
  l.add('far', 'a', 'b', 'c')
  l.list.play()
  expect(l.building()).toEqual(['b'])
  await l.done('b')
  l.away.clear()
  await l.done('c')
  expect(l.building()).toEqual(['a'])
})

it('does not wait for ever for a target that never comes back', () => {
  const l = line()
  l.away.add('a')
  l.add('far', 'a')
  l.list.play()
  const frames = (ms: number) => { for (let t = 0; t < ms; t += 100) { now += 100; l.list.pump() } }
  frames(1900)
  expect(l.asked).toEqual([])
  frames(200)
  expect(l.asked, 'its wearers start anew').toEqual(['a'])
})

it('counts one missing target anew after another shader was built, instead of throwing the whole line away', async () => {
  const l = line()
  l.add('far', 'a', 'b', 'c')
  for (const name of ['a', 'b', 'c']) l.away.add(name)
  l.list.play()
  l.away.clear(); l.list.pump()
  expect(l.building()).toEqual(['a'])
  // Two and a half seconds later the first is there, just as a graphics step takes the targets away again.
  now += 2500
  for (const name of ['b', 'c']) l.away.add(name)
  await l.done('a')
  expect(l.asked, 'their targets were there in between').toEqual(['a'])
  l.away.clear(); l.list.pump()
  expect(l.building()).toEqual(['b'])
})

it('hands all that is left to the next entry, which waits for it', async () => {
  const l = line(), ready = l.add('far', 'a', 'b', 'c')
  l.list.play()
  expect(l.building()).toEqual(['a'])
  const requests = l.list.flush()
  expect(requests).toHaveLength(2)
  expect(l.building()).toEqual(['a', 'b', 'c'])
  await l.done('a', 'b', 'c')
  await Promise.all([...ready, ...requests])
  expect(l.list.busy).toBe(false)
})

it('keeps nobody waiting when the game is taken down', async () => {
  const l = line(), ready = l.add('far', 'a', 'b')
  l.list.clear()
  await Promise.all(ready)
  expect(l.asked).toEqual([])
})
