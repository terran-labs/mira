/**
 * A Buggy drives onto the monument's road and up its steepest stretch, at walking pace and at a
 * normal speed, without stopping, flipping or leaving the ground (#1009, #1060).
 *
 * The bug this catches: a monument road a player cannot drive. The road is routed over the ground
 * under grade limits and its junction is graded against the road it leaves, and both are held by
 * figures read off the height field (monument-road-slot-1009.test.ts). A figure can pass on ground
 * that stops a vehicle: a step at the junction's lip, a crest a wheel line hangs over, a bank the
 * turn runs up. This puts the real Buggy's wheels and suspension on that ground.
 *
 * Each world is built as far as the monument pass, like the slot test, on two grounds: the Alpine
 * world players get today and the glaciated range (terrain.alpineGeomorph 2), twelve seeds each.
 * On each, two stretches at two paces:
 *  - the junction: 24 m of the road the monument's road leaves, then the turn and 40 m of it;
 *  - the steepest stretch: 24 m either side of the steepest 4 m of the monument's road, uphill
 *    or down as the road runs from its junction to the monument.
 * The whole drive from the arrival pad to the monument, on the finished world, is
 * tools/monument-road-drive.ts: minutes of simulated driving a world, a report for a handover
 * and not a blocking test.
 *
 * What is held:
 *  - it reaches the end of the stretch (a vehicle that stops is one that makes no two metres in
 *    eight seconds, or takes over three times the stretch's time at its pace);
 *  - it never stands on its side or its roof;
 *  - no wheel leaves the ground for longer than AIR_WALKING at walking pace: there is no ledge;
 *    and for no longer than AIR_NORMAL at a normal speed: the road throws nobody into the air.
 * The paces are shares of the Buggy's top speed off the registry (roadDrive.ts), so retuning the
 * Buggy moves them. The two air times are what "leaving the ground" means here, not tuning: a
 * suspension that chatters for a tenth of a second has not left the ground, and a vehicle that
 * flies for half a second has.
 */
import { beforeAll, describe, expect, it } from 'vitest'
import { params, worldGravity } from '../../shared/params'
import { initPhysics } from '../../src/core/physics'
import { applyPlanet } from '../../src/world/planets'
import { defaultPasses, generateTerrain } from '../../src/world/terrain/generate'
import { HeightSampler, sealSeam } from '../../src/world/terrain/sampler'
import { currentTerrainSettings } from '../../src/world/terrain/settings'
import { driveLine, type Drive, normalPace, type Point, steepest, turnOnto, walkingPace } from './roadDrive'

beforeAll(initPhysics)

const SEEDS = [349433, 894493, 4, 7, 42, 1337, 2024, 31415, 65537, 123456, 271828, 777777]
const GROUNDS: readonly [name: string, set: readonly [string, number][]][] = [
  ['alpine', []],
  ['alpine, glaciated range', [['terrain.alpineGeomorph', 2]]],
]
/** Seconds with no wheel on the ground that count as leaving it. */
const AIR_WALKING = 0.2
const AIR_NORMAL = 0.5

describe('a Buggy drives the monument road (#1009)', () => {
  for (const [ground, set] of GROUNDS) for (const seed of SEEDS) {
    it(`${ground} seed ${seed}: onto the road and up its steepest stretch, walking and at a normal speed`, () => {
      applyPlanet('alpine', seed, { nameSeed: 0, fresh: true })
      for (const [id, value] of set) params.set(id, value)
      const all = defaultPasses()
      const stop = all.findIndex(pass => pass.name === 'monument')
      const data = generateTerrain(seed, { ...currentTerrainSettings(), roadArrivals: 1 }, { passes: all.slice(0, stop + 1) })
      sealSeam(data)
      const note = data.monumentRoad
      expect(note, `${ground} seed ${seed}: roads that arrive apply`).toBeTruthy()
      // No road within the limits: the monument stands without one, and there is nothing to drive.
      if (note!.road < 0) return
      const road = data.roads[note!.road]
      const sampler = new HeightSampler(data)
      const gravity = worldGravity.value

      const k = steepest(road.points)
      const stretches: [string, Point[]][] = [
        ['the junction', turnOnto(data.roads, road, 24, 40)],
        [`the steepest stretch (${k * 4} m along)`, road.points.slice(Math.max(0, k - 6), k + 8)],
      ]
      const faults: string[] = []
      for (const [name, line] of stretches) {
        if (line.length < 4) continue
        for (const [pace, speed, air] of [['walking pace', walkingPace(), AIR_WALKING], ['a normal speed', normalPace(), AIR_NORMAL]] as const) {
          const d: Drive = driveLine(data, sampler, line, speed, gravity)
          const where = `${name} at ${pace} (${speed.toFixed(1)} m/s)`
          if (d.flipped) faults.push(`${where}: flipped ${d.along.toFixed(0)} m along at x ${d.x.toFixed(0)} z ${d.z.toFixed(0)}`)
          else if (!d.reached) faults.push(`${where}: stopped ${d.along.toFixed(0)} m of ${d.length.toFixed(0)} m along at x ${d.x.toFixed(0)} z ${d.z.toFixed(0)}, ${d.why}`)
          if (d.air > air) faults.push(`${where}: no wheel on the ground for ${d.air.toFixed(2)} s from ${d.airAlong.toFixed(0)} m along`)
        }
      }
      expect(faults, faults.join('\n')).toEqual([])
    }, 120_000)
  }
})
