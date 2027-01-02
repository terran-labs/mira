import { afterEach, describe, expect, it } from 'vitest'
import { BOT_ID_BASE } from '../../shared/protocol'
import type { Game } from '../../src/core/Game'
import { nearChime } from '../../src/world/chime/arrival'
import { walkingLine } from '../../src/world/creatures/dewCarriers/walk'
import { Residents } from '../../src/world/creatures/glacialFauna/residents'
import { harpStayAt } from '../../src/world/creatures/glacialFauna/yetiHarpWalk'
import { point, type Beach } from '../../src/world/creatures/monkSeals/beach'
import { sealAt } from '../../src/world/creatures/monkSeals/round'
import { greeter } from '../../src/world/creatures/monkSeals/visit'
import {
  localPerson,
  setWorldPeople,
  setWorldVehicles,
  sortByIdInPlace,
  worldPeople,
  worldVehicles,
  type WorldPerson,
} from '../../src/world/people'
import { harpWorld } from './harpWorld'

afterEach(() => {
  setWorldPeople(() => [])
  setWorldVehicles(() => [])
})

describe('canonical room-id ordering for worldPeople and worldVehicles (#2056)', () => {
  it('produces identical player and bot order on clients with swapped local identities without allocating per call', () => {
    const aliceA: WorldPerson = { id: 7, local: true, honked: true, headlights: true, x: 12, y: 1, z: -4, radius: 2 }
    const bobA: WorldPerson = { id: 2, x: -3, y: 1, z: 5, radius: 2 }
    const bot0: WorldPerson = { id: BOT_ID_BASE, x: 20, y: 1, z: 0, radius: 2 }
    const bot1: WorldPerson = { id: BOT_ID_BASE + 1, x: 30, y: 1, z: 0, radius: 2 }

    const bobB: WorldPerson = { id: 2, local: true, honked: false, headlights: false, x: -3, y: 1, z: 5, radius: 2 }
    const aliceB: WorldPerson = { id: 7, x: 12, y: 1, z: -4, radius: 2 }

    // Client A (local id=7) puts itself first and bots in reverse order.
    const rawPeopleA = Object.freeze([aliceA, bobA])
    const rawVehiclesA = Object.freeze([aliceA, bot1, bobA, bot0])
    setWorldPeople(() => rawPeopleA)
    setWorldVehicles(() => rawVehiclesA)

    const peopleA1 = worldPeople()
    const peopleA2 = worldPeople()
    const vehiclesA1 = worldVehicles()
    const vehiclesA2 = worldVehicles()
    const localA = localPerson(peopleA1)

    // Repeated calls reuse the scratch array and never mutate frozen inputs.
    expect(peopleA1).toBe(peopleA2)
    expect(vehiclesA1).toBe(vehiclesA2)
    expect(rawPeopleA.map(p => p.id)).toEqual([7, 2])
    expect(rawVehiclesA.map(v => v.id)).toEqual([7, BOT_ID_BASE + 1, 2, BOT_ID_BASE])

    // Snapshot ids before Client B overwrites the shared module globals.
    const peopleIdsA = peopleA1.map(p => p.id)
    const vehicleIdsA = vehiclesA1.map(v => v.id)
    expect(localA?.id).toBe(7)
    expect(localA?.honked).toBe(true)

    // Client B (local id=2) puts itself first and receives bots in another order.
    const rawPeopleB = [bobB, aliceB]
    const rawVehiclesB = [bobB, aliceB, bot0, bot1]
    setWorldPeople(() => rawPeopleB)
    setWorldVehicles(() => rawVehiclesB)

    const peopleB = worldPeople()
    const vehiclesB = worldVehicles()
    const localB = localPerson(peopleB)

    // Already-sorted inputs return directly without copying.
    expect(peopleB).toBe(rawPeopleB)
    expect(vehiclesB).toBe(rawVehiclesB)

    expect(peopleB.map(p => p.id)).toEqual(peopleIdsA)
    expect(vehiclesB.map(v => v.id)).toEqual(vehicleIdsA)
    expect(vehicleIdsA).toEqual([2, 7, BOT_ID_BASE, BOT_ID_BASE + 1])
    expect(localB?.id).toBe(2)
    expect(localB?.honked).toBe(false)

    // Single-player test stubs omitting `local` still resolve via fallback to index 0.
    setWorldPeople(() => [{ id: 9, x: 1, y: 2, z: 3 }])
    expect(localPerson(worldPeople())?.id).toBe(9)

    // sortByIdInPlace keeps stable order on ties and sorts ascending by id.
    const tieA = { id: 4, tag: 'a' }
    const tieB = { id: 4, tag: 'b' }
    const low = { id: 1, tag: 'low' }
    expect(sortByIdInPlace([tieA, tieB, low])).toEqual([low, tieA, tieB])
  })

  it('resolves the local player instead of index 0 in arrival checks like nearChime', () => {
    const game = { camera: { position: { x: 500, y: 10, z: 500 } } } as unknown as Game
    const court = { x: 0, z: 0 }

    // Remote id=2 is far, local id=7 is at the court: must return true despite id=7 sorting second.
    setWorldPeople(() => [
      { id: 7, local: true, x: 10, y: 1, z: 10 },
      { id: 2, x: 400, y: 1, z: 400 },
    ])
    expect(worldPeople().map(p => p.id)).toEqual([2, 7])
    expect(nearChime(game, court, 1024, 100)).toBe(true)

    // Remote id=2 is at the court, local id=7 is far: must return false (not fooled by index 0).
    setWorldPeople(() => [
      { id: 7, local: true, x: 400, y: 1, z: 400 },
      { id: 2, x: 10, y: 1, z: 10 },
    ])
    expect(nearChime(game, court, 1024, 100)).toBe(false)
  })
})

describe('two-client wildlife yield determinism (#2056)', () => {
  it('places Desert dew carriers identically for two parked cars regardless of which player is local', () => {
    const site = { x: 10, z: 0, dx: 1, dz: 0 }
    const ground = (x: number) => 3 - 0.16 * (x - 10)
    const sun = (since: number) => ({ since, rate: 1, hour: since / 30 })

    // Car A near the crest (down < 2.4 -> shifts along dx); Car B down the dune (down >= 2.4 -> shifts across dz).
    const carA: WorldPerson = { id: 2, x: site.x + 1.0, y: ground(site.x + 1.0), z: 0.3, radius: 2 }
    const carB: WorldPerson = { id: 7, x: site.x + 4.5, y: ground(site.x + 4.5), z: 0.4, radius: 2 }

    // First prove the raw unsorted lists diverge so this test guards the actual #2056 bug.
    const raw1 = walkingLine(site, 263, 1024, ground)
    const raw2 = walkingLine(site, 263, 1024, ground)
    raw1.update(100, sun(0), -1, [carA, carB])
    raw2.update(100, sun(0), -1, [carB, carA])
    const rawMaxDiff = Math.max(
      ...raw1.line.map((m, i) => Math.hypot(m.x - raw2.line[i].x, m.z - raw2.line[i].z)),
    )
    expect(rawMaxDiff).toBeGreaterThan(0.1)

    // Now run two clients with swapped local/remote identities through worldVehicles().
    const clientA = walkingLine(site, 263, 1024, ground)
    const clientB = walkingLine(site, 263, 1024, ground)
    const snapshot = (walk: typeof clientA) => walk.line.map(({ x, y, z, angle }) => [x, y, z, angle])

    for (const [k, since] of ([-14, 0, 18, 45] as const).entries()) {
      const dt = k === 0 ? -1 : 0.05
      setWorldVehicles(() => [{ ...carB, local: true }, carA])
      clientA.update(100 + k, sun(since), dt, worldVehicles())

      setWorldVehicles(() => [{ ...carA, local: true }, carB])
      clientB.update(100 + k, sun(since), dt, worldVehicles())

      expect(snapshot(clientA)).toEqual(snapshot(clientB))
    }
  })

  it('places Tropic monk seals identically for two parked cars regardless of which player is local', () => {
    const beach: Beach = {
      x: 100,
      z: 200,
      ux: 1,
      uz: 0,
      sea: 0,
      size: 1024,
      offshore: 18,
      clear: () => true,
    }
    const ground = (_x: number, z: number) => 0.4 + 0.08 * (z - beach.z)

    // Park two cars straddling the elder's bed (elder = { u: -4, v: 1 }) so raw iteration order flips side.
    const ptA = point(beach, -5.5, 1.0)
    const ptB = point(beach, -2.2, 1.0)
    const carA: WorldPerson = { id: 2, x: ptA.x, y: ground(ptA.x, ptA.z) + 0.65, z: ptA.z, hull: 2.25 }
    const carB: WorldPerson = { id: 7, x: ptB.x, y: ground(ptB.x, ptB.z) + 0.65, z: ptB.z, hull: 2.25 }
    const now = 1_800_000_012

    // Prove raw unsorted order genuinely diverges for the elder seal.
    const raw1 = sealAt(beach, 2, now, ground, [carA, carB])
    const raw2 = sealAt(beach, 2, now, ground, [carB, carA])
    expect(Math.hypot(raw1.x - raw2.x, raw1.z - raw2.z)).toBeGreaterThan(1)

    // Now feed both clients through worldVehicles() with swapped local players.
    const guestA = greeter(beach, ground)
    const guestB = greeter(beach, ground)
    for (const dt of [0, 12, 24, 36]) {
      const t = now + dt
      setWorldVehicles(() => [{ ...carB, local: true }, carA])
      const carsA = worldVehicles()
      const tripA = guestA(t, carsA)
      const posesA = [0, 1, 2, 3].map(m => {
        const p = sealAt(beach, m, t, ground, carsA, tripA)
        return [p.x, p.y, p.z, p.yaw, p.roll]
      })

      setWorldVehicles(() => [{ ...carA, local: true }, carB])
      const carsB = worldVehicles()
      const tripB = guestB(t, carsB)
      const posesB = [0, 1, 2, 3].map(m => {
        const p = sealAt(beach, m, t, ground, carsB, tripB)
        return [p.x, p.y, p.z, p.yaw, p.roll]
      })

      expect(tripA).toEqual(tripB)
      expect(posesA).toEqual(posesB)
    }
  })

  it('places the Yeti harp player and a beside-placed Yeti identically for two parked cars across clients', () => {
    const { data, plans, sampler } = harpWorld(526290)
    const harp = plans.harp
    expect(harp).toBeDefined()
    const group = plans.yetiPlan.groups[0]
    const player = harp!.player
    const leg = group.members[player.index].legs.find(l => l.path === player.out.path)!
    const arrives = leg.start + leg.pre + leg.move + leg.post - group.phase + group.cycle
    expect(harpStayAt(group, harp!, arrives + 1)).toBeDefined()

    // Two overlapping parked cars bracketing the harp player's mark.
    const carA: WorldPerson = { id: 2, x: player.x - 1.3, y: harp!.y + 1, z: player.z + 0.5, radius: 2.4 }
    const carB: WorldPerson = { id: 7, x: player.x + 1.3, y: harp!.y + 1, z: player.z + 0.7, radius: 2.4 }

    // Prove raw unsorted car order diverges on the harp player at arrival.
    const raw1 = new Residents(plans, sampler, data.size)
    const raw2 = new Residents(plans, sampler, data.size)
    try {
      raw1.watch([carA, carB], arrives, 0)
      raw2.watch([carB, carA], arrives, 0)
      for (const one of raw1.yeti) raw1.advance(one, arrives, arrives, [carA, carB], [carA, carB])
      for (const one of raw2.yeti) raw2.advance(one, arrives, arrives, [carB, carA], [carB, carA])
      const p1 = raw1.yeti[player.index].pose
      const p2 = raw2.yeti[player.index].pose
      expect(Math.hypot(p1.x - p2.x, p1.z - p2.z)).toBeGreaterThan(1)
    } finally {
      raw1.dispose()
      raw2.dispose()
    }

    // Now run two clients with swapped local identities through worldPeople() / worldVehicles(),
    // exercising both the harp player's approach and a beside-placed Yeti bracketed by two cars.
    const clientA = new Residents(plans, sampler, data.size)
    const clientB = new Residents(plans, sampler, data.size)
    const besideIdx = player.index === 0 ? 1 : 0
    try {
      const dt = 0.05
      let carC: WorldPerson | undefined
      let carD: WorldPerson | undefined
      for (let step = 0; step <= 40; step++) {
        const t = arrives + step * dt
        if (step === 1) {
          const bp = clientA.yeti[besideIdx].pose
          carC = { id: 3, x: bp.x - 1.2, y: bp.y + 1, z: bp.z + 0.5, radius: 2.4 }
          carD = { id: 9, x: bp.x + 1.2, y: bp.y + 1, z: bp.z + 0.6, radius: 2.4 }
          clientA.yeti[besideIdx].beside = true
          clientB.yeti[besideIdx].beside = true
        }
        const carsClientA = carC && carD
          ? [{ ...carB, local: true }, carD, carA, carC]
          : [{ ...carB, local: true }, carA]
        const carsClientB = carC && carD
          ? [{ ...carA, local: true }, carC, carB, carD]
          : [{ ...carA, local: true }, carB]

        setWorldPeople(() => carsClientA)
        setWorldVehicles(() => carsClientA)
        const peopleA = worldPeople(), vehiclesA = worldVehicles()
        clientA.watch(vehiclesA, t, step === 0 ? 0 : dt)
        for (const one of clientA.yeti) clientA.advance(one, t, t, peopleA, vehiclesA)

        setWorldPeople(() => carsClientB)
        setWorldVehicles(() => carsClientB)
        const peopleB = worldPeople(), vehiclesB = worldVehicles()
        clientB.watch(vehiclesB, t, step === 0 ? 0 : dt)
        for (const one of clientB.yeti) clientB.advance(one, t, t, peopleB, vehiclesB)

        const posesA = clientA.yeti.map(y => [y.pose.x, y.pose.y, y.pose.z])
        const posesB = clientB.yeti.map(y => [y.pose.x, y.pose.y, y.pose.z])
        expect(posesA).toEqual(posesB)
        expect(clientA.harp!.playing).toBe(clientB.harp!.playing)
      }
    } finally {
      clientA.dispose()
      clientB.dispose()
    }
  }, 60_000)
})
