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
import { shownOnTheWayIn } from '../../src/core/ChaseCamera'
import { VEHICLE_KINDS } from '../../src/vehicles'
import { printCrossing, traceCrossing, type CrossingSetup } from './portalCrossingTrace'

const drives: { name: string; setup: CrossingSetup }[] = [
  { name: 'walking pace, straight in', setup: { speed: 1.5 } },
  { name: 'at speed, straight in', setup: { speed: 18 } },
  { name: 'at speed, 40 degrees off and a metre beside the middle', setup: { speed: 18, angle: 40, beside: 1 } },
  // The view that eases into the driver's seat on the way in and back out on the far side.
  { name: 'at speed, easing into the seat and out again', setup: { speed: 18, onApproach: (chase, seconds) => chase.approach(seconds) } },
  { name: 'walking pace, easing into the seat and out again', setup: { speed: 1.5, onApproach: (chase, seconds) => chase.approach(seconds) } },
  // The view that stays on the near side until the lens itself has followed the vehicle through.
  { name: 'at speed, the view following through the opening', setup: { speed: 18, through: true, seconds: 2.5 } },
  { name: 'walking pace, the view following through the opening', setup: { speed: 1.5, through: true, seconds: 8 } },
  // The same, with the lens in the driver's seat as the vehicle goes through.
  { name: 'at speed, through the opening from the seat', setup: { speed: 18, through: true, seat: true, seconds: 2.5 } },
  { name: 'walking pace, through the opening from the seat', setup: { speed: 1.5, through: true, seat: true, seconds: 8 } },
  // The player has turned the view and looks down on the vehicle. A view straight behind and level
  // is also where a reset camera lands, so these are the drives that tell a carry from a reset: the
  // first build handed the camera a matrix the gun had since reused, and only a browser showed it.
  { name: 'at speed, the view turned 35 degrees round and looking down', setup: { speed: 18, orbit: { yaw: 35, pitch: -8 } } },
  { name: 'walking pace, the view turned 35 degrees round and looking down', setup: { speed: 1.5, orbit: { yaw: 35, pitch: -8 } } },
  { name: 'at speed, the turned view following through the opening', setup: { speed: 18, through: true, seconds: 2.5, orbit: { yaw: 35, pitch: -8 } } },
  // A pair shot onto rock faces. The hull is taken before its centre reaches the entry and set
  // down that far out of the exit, and the far side seen through the entry beforehand must be that
  // place: otherwise everything seen through the opening jumps a hull's length on the crossing.
  { name: 'at speed, rock behind both openings', setup: { speed: 18, wall: true } },
  { name: 'walking pace, rock behind both openings', setup: { speed: 1.5, wall: true } },
  { name: 'at speed, rock behind both openings and the view following through', setup: { speed: 18, wall: true, through: true, seconds: 2.5 } },
  { name: 'a crawl, straight in', setup: { speed: 0.4 } },
  { name: 'at speed, glancing: 65 degrees off', setup: { speed: 18, angle: 65 } },
  { name: 'through water a metre and a half deep', setup: { speed: 5, water: 1.5 } },
  // Every vehicle a player can be in, on the ground; and the ones that fly, in the air.
  ...VEHICLE_KINDS.filter(({ kind }) => kind !== 'buggy').map(({ kind }) => ({ name: `the ${kind}, at speed on the ground`, setup: { speed: 12, kind } })),
  { name: 'the jet, in level flight', setup: { speed: 60, kind: 'jet' as const, height: 40 } },
]

describe('the way into the driver\'s seat (#1075)', () => {
  // The bug this catches: the lens ploughed through the bodywork with the body still solid.
  it('clears the bodywork while the lens is in it, and shows the ride view its own share in the seat', () => {
    for (const reach of [1.2, 2.5, 9]) for (const ride of [0, 40, 100]) {
      expect(shownOnTheWayIn(reach * 3, reach, ride)).toBe(100)
      expect(shownOnTheWayIn(0, reach, ride)).toBe(ride)
      expect(shownOnTheWayIn(reach * 0.5, reach, ride)).toBe(0)
    }
  })
})

describe('a portal crossing has no jump in the vehicle or the camera (#1075)', () => {
  for (const drive of drives) {
    it(drive.name, async () => {
      const trace = await traceCrossing({ onTransit: (chase, turn, exit) => chase.carry(turn, exit), ...drive.setup })
      console.log(printCrossing(drive.name, trace))
      expect(trace.at, 'the vehicle crossed').toBeGreaterThan(2)
      const jolt = trace.jolt!, ordinary = trace.ordinary
      // The camera is carried by the very move the vehicle made, to within a step of its own motion.
      expect(trace.handed, 'the move handed to the camera').toBeLessThanOrEqual(ordinary.position * 2 + 0.02)
      // What was seen through the opening on the frame before is where the vehicle came out.
      expect(trace.picture, 'the far side as drawn before, against where it came out').toBeLessThanOrEqual(ordinary.position * 2 + 0.02)
      // And the drive with rock behind the openings is one with a lead to get wrong.
      if (drive.setup.wall) expect(trace.beyond, 'the lead out of the exit').toBeGreaterThan(0.5)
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
      if (drive.setup.through) {
        // Frames were drawn from before the crossing for a while, and the one the lens came out on
        // is no step in where the picture is drawn from.
        expect(trace.out, 'the lens followed the vehicle through').toBeGreaterThan(trace.at)
        // Easing out of the seat at a walk, the lens once went back in behind the opening it had come out of.
        expect(trace.backIn, 'the lens stays out').toBeLessThanOrEqual(0.01)
        const emerge = trace.emerge!, there = trace.ordinaryOut
        expect(emerge.camera, 'camera position as the lens comes out').toBeLessThanOrEqual(there.camera * 2 + 1e-3)
        expect(emerge.view, 'camera view as the lens comes out').toBeLessThanOrEqual(there.view * 2 + 0.01)
        expect(emerge.boom, 'camera in the vehicle frame as the lens comes out').toBeLessThanOrEqual(there.boom * 2 + 1e-3)
      }
    }, 60_000)
  }
})
