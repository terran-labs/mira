/**
 * Every wheeled vehicle drives in through every kind of cave mouth, at both ends of a through-cave,
 * at Moon, Mars and Earth gravity, and keeps moving (#705, #720).
 *
 * The bug this catches: a mouth a vehicle cannot drive into, such as one perched metres above a
 * steep approach (#720: 40 of 146 mouths on 14 worlds once blocked some vehicle). And the reverse
 * (#1178): a mouth a vehicle drives into and cannot leave, because the hill outside stands over the
 * level cut steeper than a car climbs from rest (29 mouths on 100 worlds in the live game).
 *
 * This holds one cave of each kind with every vehicle, from alpine, archipelago and volcanic
 * ground, and then one cave of each kind on every other terrain (Moon, Mars, ice, desert, swamp,
 * badlands) with the widest vehicle and the Buggy at that world's own gravity: a mouth is a
 * product of the ground it is cut into, and #720's faults were spread across those worlds.
 *
 * Every mouth on all 14 swept worlds with all five vehicles is the report
 * `npx tsx tools/cave-drive-report.ts`. It took most of this file's 210 seconds, a seventh of the
 * whole suite (#933), so it runs in the production tier on the frozen beta, reported and not
 * blocking (tools/release-tiers.mjs), and by hand after a change to cave placement, aprons or
 * approaches.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { Vector3 } from 'three/webgpu'
import { FIXED_DT, initPhysics } from '../../src/core/physics'
import { Hovercraft, hoverPadRange } from '../../src/vehicles/Hovercraft'
import { applyRealHoleOpenings } from '../../src/world/terrain/caves/realHoles'
import { FLOOR_LIFT, centreline, floorAt, toLocal, toWorld } from '../../src/world/terrain/caves/cavernShape'
import { BOUNDING_VEHICLES, GRAVITIES, OTHER_TERRAINS, VEHICLES, dryMouth, faultsFor, kindOf, mouths, rig, seaOnly, terrainMouths, trappedFor, worldMouths } from './caveDriveScenarios'
import { LONG_SWEEPS, sweepName } from '../longSweeps'

beforeAll(initPhysics)

it('hovers through a real opening, steers and backs up under the hill, then exits (#1474)', () => {
  const { mouths, gravity } = worldMouths('archipelago', 8526)
  const m = mouths.find(m => m.cave.through && !m.exit)!
  // The ordinary wheeled fixtures leave the grid carved down to the floor.
  applyRealHoleOpenings(m.data)
  const c = m.cave
  expect(c.realHole).toBe(true)
  const start = -c.apron + 2
  const { v, h, input, game, fwd, w } = rig(m, 'hovercraft', 0, gravity, start, floorAt(c, start) + 1.4, true, true)
  const midpoint = (c.portal + (c.exitPortal ?? c.length)) / 2
  const local = { s: start, t: 0 }
  let low = Infinity, high = -Infinity
  const step = (drive: number, turn: number, brake = false) => {
    input.state.y = drive
    input.state.x = turn
    input.state.brakes = brake
    h.step(v)
    game.time += FIXED_DT
    const p = v.body.translation()
    toLocal(c, p.x, p.z, local)
    // The floor ends where the hillside drops away outside either portal.
    // Measure against the cut even if the craft has flown up onto the hill.
    const altitude = p.y - Math.min(m.ground.heightAt(p.x, p.z), floorAt(c, local.s) + FLOOR_LIFT)
    low = Math.min(low, altitude)
    high = Math.max(high, altitude)
  }
  const driveTo = (goal: number) => {
    for (let i = 0; i < (c.length / 5 + 15) / FIXED_DT && local.s < goal; i++) {
      const ahead = local.s + 8
      toWorld(c, ahead, centreline(c, ahead), w)
      const p = v.body.translation(), f = fwd(), velocity = v.body.linvel()
      const err = Math.atan2(w.x - p.x, w.z - p.z) - Math.atan2(f.x, f.z)
      const steer = -Math.atan2(Math.sin(err), Math.cos(err)) * 2
      step(Math.hypot(velocity.x, velocity.z) < 12 ? 1 : 0, Math.max(-1, Math.min(1, steer)))
    }
    expect(local.s).toBeGreaterThanOrEqual(goal)
  }
  try {
    driveTo(midpoint)
    // A pad beyond reach of the floor must go idle, even under metres of rock.
    const p = v.body.translation()
    const probe = new Vector3(p.x, floorAt(c, local.s) + hoverPadRange.value + 1, p.z)
    expect(m.ground.heightAt(p.x, p.z)).toBeGreaterThan(probe.y)
    expect((v as Hovercraft).gapAlong(probe, new Vector3(0, -1, 0))).toBeGreaterThan(hoverPadRange.value)
    for (let i = 0; i < 3 / FIXED_DT; i++) step(0, 0, true)
    const heading = fwd(), stopped = local.s
    for (let i = 0; i < 1.5 / FIXED_DT; i++) step(-1, i < .3 / FIXED_DT ? .4 : 0)
    expect(local.s).toBeLessThan(stopped)
    expect(fwd().x * heading.z - fwd().z * heading.x).toBeLessThan(0)
    driveTo(c.length + 3)
    expect(low).toBeGreaterThan(0)
    expect(high).toBeLessThan(hoverPadRange.value)
    expect(v.groundGuardHits).toBe(0)
  } finally {
    v.dispose()
    h.world.free()
  }
})

describe('every wheeled vehicle drives in through every kind of cave mouth (#705, #720)', () => {
  const all = mouths()
  it('the worlds hold the mouth kinds', () => {
    for (const k of ['cavern', 'through-tunnel', 'volcano-chamber', 'lava-tube', 'spring-outlet', 'submarine cave', 'coastal grotto']) {
      expect(all.some(m => kindOf(m.cave) === k), k).toBe(true)
    }
  })
  for (const g of GRAVITIES) {
    // Earth gravity blocks a beta; Moon and Mars gravity run with the long sweeps (#1103).
    it.runIf(LONG_SWEEPS || g === 9.81)(sweepName(g !== 9.81, `at ${g} m/s²`), () => {
      // Sea caves and grottos exist only on ocean worlds, at Earth gravity, and full of water;
      // driven dry they are held at the gravity they are found in.
      const faults = faultsFor(all.filter(m => g === 9.81 || !seaOnly(m.cave)), g)
      expect(faults, faults.join('\n')).toEqual([])
    }, 300_000)
  }
  // A cave a car can enter and not leave is a trap (#1178): the cut is level and the hill outside
  // the mouth stood 1.4 to 3.8 m up within 2 m of ground. Earth gravity, where a climb is hardest.
  it('and drives back out of every dry kind (#1178)', () => {
    const dry = all.filter(dryMouth)
    expect(dry.length).toBeGreaterThan(5)
    const faults = trappedFor(dry, 9.81)
    expect(faults, faults.join('\n')).toEqual([])
  }, 300_000)
})

describe('the widest vehicle and the Buggy drive into a cave on every other terrain (#720)', () => {
  for (const [planet, seed] of OTHER_TERRAINS) {
    it(`${planet} ${seed}, at its own gravity`, () => {
      const { mouths: list, gravity } = terrainMouths(planet, seed)
      if (planet === 'moon') {
        expect(list).toEqual([])
        return
      }
      // A world with no cave is not a pass by accident: the sweep's worlds all hold at least one.
      expect(list.length, `${planet} ${seed} has no cave to drive into`).toBeGreaterThan(0)
      const faults = faultsFor(list, gravity, BOUNDING_VEHICLES)
      expect(faults, faults.join('\n')).toEqual([])
      // And back out (#1178), with the Omega too: it was held in by every steep bank in the live game.
      const trapped = trappedFor(list, gravity, [...BOUNDING_VEHICLES, VEHICLES[3]])
      expect(trapped, trapped.join('\n')).toEqual([])
    }, 300_000)
  }
})
