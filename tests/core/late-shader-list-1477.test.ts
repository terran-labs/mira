/**
 * The line of shaders an entry does not wait for (#1477). Bugs these catch: ten or more shaders in the driver's line when
 * the picture comes, which made the first second stutter on a phone; a press that waits behind other vehicles; a vehicle
 * that comes into sight and stays away until the line gets to it; a shader left behind when the player goes on to another world.
 */
import { afterEach, beforeEach, expect, it, vi } from 'vitest'
import { gearAsked, gearWaits } from '../../src/core/lateGear'
import { LateShaderList, SHADER_LANES, type LateKind } from '../../src/core/lateShaderList'
import { vehiclePartsAsked, vehiclePartsWait } from '../../src/core/lateVehicleParts'

let now = 0
beforeEach(() => { now += 10_000; vi.spyOn(performance, 'now').mockImplementation(() => now) })
const clean: (() => Promise<void>)[] = []
afterEach(async () => { for (const f of clean.splice(0)) await f(); vi.restoreAllMocks() })
const settle = () => new Promise<void>(done => setTimeout(done))

const HEAD = 'rey-sculpt-head showroom 2', PANES = 'cyber-glass showroom 2', SPRINGS = 'instanced vehicle surface', SCORCH = 'gear scorch', SHIELD = 'zorb-shield', ROPE = 'gear bungee tether', SPARK = 'gear bungee spark'

function line() {
  const list = new LateShaderList(), asked: string[] = [], inPlay: string[] = [], open = new Map<string, () => void>(), dropped = new Set<string>()
  const add = (kind: LateKind, ...names: string[]) => names.map(name => {
    const ready = list.add(kind, { material: name, pipeline: {}, ask: requests => {
      if (dropped.has(name)) return false
      asked.push(name)
      requests.push(new Promise<void>(done => open.set(name, done)))
      return true
    } }, played => { if (played) inPlay.push(name) })
    if (kind === 'gear') gearAsked([{ material: name, ready }])
    if (kind === 'vehicles') vehiclePartsAsked([name], ready)
    return ready
  })
  const done = async (...names: string[]) => { for (const name of names) { open.get(name)!(); open.delete(name) } await settle() }
  clean.push(async () => { while (list.busy) { for (const name of [...open.keys()]) { open.get(name)!(); open.delete(name) } await settle() } })
  return { list, asked, inPlay, open, dropped, add, done, building: () => [...open.keys()] }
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
  needed = 0
  l.list.pump()
  expect(l.building()).toHaveLength(SHADER_LANES)
  await l.done(SCORCH)
  expect(l.building(), 'each place is taken again').toHaveLength(SHADER_LANES)
  expect(l.asked).toEqual([SCORCH, SHIELD, ROPE, SPARK])
  expect(l.inPlay).toEqual([])
})

it('builds one at a time in play, back to back: vehicles, gear, far things', async () => {
  const l = line()
  l.add('far', 'crabs', 'geckos'); l.add('gear', SHIELD); l.add('vehicles', HEAD, PANES)
  l.list.cover(() => SHADER_LANES)
  l.list.play()
  const order = [PANES, HEAD, SHIELD, 'crabs', 'geckos']
  for (const name of order) {
    expect(l.building()).toEqual([name])
    l.list.pump()
    expect(l.building(), 'nothing beside it, however often it is asked').toEqual([name])
    await l.done(name)
  }
  expect([l.asked, l.inPlay, l.list.busy]).toEqual([order, order, false])
})

it('waits in play until what the cover started is there', async () => {
  const l = line()
  l.add('far', 'a', 'b', 'c', 'd')
  l.list.cover(() => 0)
  l.list.play()
  expect(l.building()).toEqual(['a', 'b', 'c'])
  await l.done('a', 'b')
  expect(l.building()).toEqual(['c'])
  await l.done('c')
  expect(l.building()).toEqual(['d'])
})

it('brings a vehicle to the head whole when somebody wants to show it, and one the player switches to before that', async () => {
  const l = line()
  l.add('vehicles', PANES, HEAD, SPRINGS)
  l.add('gear', SHIELD)
  l.list.play()
  expect(l.building()).toEqual([PANES])
  const rider = vehiclePartsWait('rey')!, omega = vehiclePartsWait('omega')!
  let there = 0
  void rider.then(() => { there++ })
  await l.done(PANES)
  expect(l.building()).toEqual([HEAD])
  await l.done(HEAD)
  expect([there, vehiclePartsWait('rey')], 'a Rey needs no springs').toEqual([1, null])
  expect(vehiclePartsWait('omega'), 'an Omega does: never in parts').toBe(omega)
  expect(l.building()).toEqual([SPRINGS])
  await l.done(SPRINGS)
  expect([vehiclePartsWait('omega'), vehiclePartsWait('cyber')]).toEqual([null, null])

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
  expect(l.building()).toEqual([HEAD])
})

it('forgets a press that was let go of', async () => {
  const l = line()
  l.add('vehicles', PANES); l.add('gear', SHIELD)
  l.list.play()
  gearWaits('zorb', true)
  now += 300
  l.list.pump()
  expect(l.building()).toEqual([PANES])
})

it('goes on past a shader nobody wears any more, and tells who waited for it', async () => {
  const l = line()
  l.dropped.add('a')
  const [a] = l.add('far', 'a', 'b')
  l.list.play()
  await a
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
