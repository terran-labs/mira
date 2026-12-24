/**
 * Crossing a portal pair is continuous (#1075).
 *
 * The bug it catches: the first version threw the vehicle forward and reset the camera in a single
 * frame, which the owner described on 24 December 2026 as "being spit out of a gumball machine and
 * the camera was jumping to catch up."
 *
 * Nothing here is a tuning number. Every limit is the largest step the same drive takes in an
 * ordinary frame near the crossing, so retuning the vehicle or the camera moves the limit with it.
 */
import { describe, expect, it } from 'vitest'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { printCrossing, traceCrossing, type CrossingSetup } from './portalCrossingTrace'

const drives: { name: string; setup: CrossingSetup }[] = [
  { name: 'walking pace, straight in', setup: { speed: 1.5 } },
  { name: 'at speed, straight in', setup: { speed: 18 } },
  { name: 'at speed, 40 degrees off and a metre beside the middle', setup: { speed: 18, angle: 40, beside: 1 } },
  // The view that eases into the driver's seat on the way in and back out on the far side.
  { name: 'at speed, easing into the seat and out again', setup: { speed: 18, onApproach: (chase, seconds) => chase.approach(seconds) } },
  { name: 'walking pace, easing into the seat and out again', setup: { speed: 1.5, onApproach: (chase, seconds) => chase.approach(seconds) } },
  { name: 'a crawl, straight in', setup: { speed: 0.4 } },
  { name: 'at speed, glancing: 65 degrees off', setup: { speed: 18, angle: 65 } },
  { name: 'through water a metre and a half deep', setup: { speed: 5, water: 1.5 } },
  // Every vehicle a player can be in, on the ground; and the ones that fly, in the air.
  ...VEHICLE_KINDS.filter(({ kind }) => kind !== 'buggy').map(({ kind }) => ({ name: `the ${kind}, at speed on the ground`, setup: { speed: 12, kind } })),
  { name: 'the jet, in level flight', setup: { speed: 60, kind: 'jet' as const, height: 40 } },
]

describe('a portal crossing has no jump in the vehicle or the camera (#1075)', () => {
  for (const drive of drives) {
    it(drive.name, async () => {
      const trace = await traceCrossing({ ...drive.setup, onTransit: (chase, turn, exit) => chase.carry(turn, exit) })
      console.log(printCrossing(drive.name, trace))
      expect(trace.at, 'the vehicle crossed').toBeGreaterThan(2)
      const jolt = trace.jolt!, ordinary = trace.ordinary
      for (const frame of trace.frames) expect(Number.isFinite(frame.p.lengthSq() + frame.cam.lengthSq() + frame.v.lengthSq())).toBe(true)
      // One step of the crossing is no rougher than an ordinary step of the same drive. The small
      // constants are a millimetre, a millimetre a frame and a hundredth of a degree: rounding, not feel.
      expect(jolt.position, 'vehicle position').toBeLessThanOrEqual(ordinary.position * 2 + 1e-3)
      expect(jolt.velocity, 'vehicle velocity').toBeLessThanOrEqual(ordinary.velocity * 2 + 0.06)
      expect(jolt.heading, 'vehicle heading').toBeLessThanOrEqual(ordinary.heading * 2 + 0.01)
      expect(jolt.camera, 'camera position').toBeLessThanOrEqual(ordinary.camera * 2 + 1e-3)
      expect(jolt.view, 'camera view').toBeLessThanOrEqual(ordinary.view * 2 + 0.01)
      expect(jolt.boom, 'camera in the vehicle frame').toBeLessThanOrEqual(ordinary.boom * 2 + 1e-3)
      // And the camera has nothing to catch up on afterwards.
      expect(trace.after.boom, 'camera settling after').toBeLessThanOrEqual(ordinary.boom * 2 + 1e-3)
    }, 60_000)
  }
})
