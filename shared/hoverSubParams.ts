import { defineParam } from './params'
import './jetSubParams'
import './jetLiquidParams'

const subParam = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `hover.sub.${id}`, label, group: 'Hovercraft', scope: 'world', default: initial, min, max, step })

export const lookahead = subParam('lookahead', 'Sub entry prediction (s)', 1.25, .25, 2.5, .05)
// Issue 716: the owner asked for a little less speed and much gentler acceleration under water.
export const topSpeed = subParam('topSpeed', 'Sub forward speed (m/s)', 24, 4, 60, 1)
export const thrust = subParam('thrust', 'Sub forward acceleration (m/s²)', 6, 1, 30, .5)
/** Seconds for the drive to spool from idle to full (and back): acceleration builds, never snaps. */
export const spool = subParam('spool', 'Sub drive spool time (s)', 1.6, 0, 5, .1)
/** Water drag along the hull while the throttle is off, per second: a quick stop when you let go. */
export const releaseDrag = subParam('releaseDrag', 'Sub stop drag off throttle (per s)', .9, 0, 4, .05)
export const grip = subParam('grip', 'Sub sideways damping (per s)', 3, .5, 8, .1)
export const ballast = subParam('ballast', 'Sub ballast acceleration (g)', 1.15, .2, 2, .05)
/** Seconds for the ballast tanks to blow or flood: rise and sink start and stop smoothly. */
export const ballastTime = subParam('ballastTime', 'Sub ballast fill time (s)', 1.2, 0, 4, .05)
export const yaw = subParam('yaw', 'Sub yaw rate (deg/s)', 82, 20, 160, 1)
export const bank = subParam('bank', 'Sub bank ballast angle (deg)', 42, 10, 70, 1)
export const heaveDrag = subParam('heaveDrag', 'Sub vertical water damping (per s)', .6, 0, 4, .1)

// Hull and planes in water and air (issue 716, src/vehicles/hover/hullFluid.ts). The hull alone is
// unstable in pitch; a flight computer works the bow planes and swept wings toward zero angle of
// attack, so the nose follows the craft's path through water and air. These are the craft's
// physical numbers and its flight computer's settings.
/**
 * Righting from the keel and trim tanks, per s²: holds the hull level at rest. Rising or sinking
 * broadside, water dragging on the planes and duct behind the centre of mass tips the nose a few
 * degrees the way it moves; this is what holds it near level (#676, #716).
 */
export const keel = subParam('keel', 'Sub keel and trim righting (per s²)', 22, 0, 40, .5)
/** Water damping of pitch and roll, per s. Lower rocks longer after each push. */
export const keelDamping = subParam('keelDamping', 'Sub roll and pitch water damping (per s)', 2.5, 0, 10, .1)
/** What the craft weighs out of water with its free-flooding spaces drained, kg (a light composite hull). */
export const dryMass = subParam('dryMass', 'Sub dry mass in air (kg)', 300, 50, 3000, 10)
export const airDensity = subParam('airDensity', 'Air density (kg/m³)', 1.225, 0, 3, .025)
export const waterDensity = subParam('waterDensity', 'Water density (kg/m³)', 1000, 500, 1500, 10)
/**
 * Lift of the hull itself, as a share of thin flat-plate (slender-wing) theory. 0 treats the thick,
 * round-sided hull as a bluff body that only drags across the flow, with all lift from the planes,
 * wings and duct. At 1, plate lift ahead of the centre of mass makes the craft unstable in pitch:
 * under water at speed it diverges in a few hundredths of a second, faster than any plane can turn.
 */
export const hullLift = subParam('hullLift', 'Hull lift (x flat plate)', 0, 0, 1, .05)
/** Plane deflection per radian of angle of attack. 0 leaves the hull to its own (unstable) aerodynamics. */
export const planeGearing = subParam('planeGearing', 'Plane gearing (per rad of attack)', 3, 0, 8, .1)
/**
 * Climb or dive the flight computer flies for with E or Q under water, degrees of path. Moving,
 * the planes bend the path toward it and the nose follows; at rest there is no flow, so nothing
 * pitches. Out of the water it only lines the nose up with the path.
 */
export const climbAngle = subParam('climbAngle', 'Sub climb and dive angle with E/Q (deg)', 35, 0, 60, 1)
/** The most angle of attack the planes pull to bend the path toward that climb, degrees. */
export const planePull = subParam('planePull', 'Plane pull with E/Q (deg of attack)', 3, 0, 12, .25)
/** Lead on the angle of attack's rate, seconds: damps the nose's swing about the path. */
export const planeLead = subParam('planeLead', 'Plane lead (s)', .35, 0, 1.5, .05)
/**
 * Size of the bow planes and swept wings against what is drawn (1). Their lift, and so the flight
 * computer's authority, scales with their area; the drawn ones run out of authority in the air
 * on the bigger jumps.
 */
export const planeArea = subParam('planeArea', 'Plane size (x drawn)', 1, .25, 4, .05)
/** The furthest the planes can turn, degrees. Past it the craft is on its own. */
export const planeLimit = subParam('planeLimit', 'Plane deflection limit (deg)', 25, 0, 45, 1)
/** How fast the planes can turn, degrees per second. */
export const planeRate = subParam('planeRate', 'Plane turn rate (deg/s)', 120, 10, 400, 5)
/**
 * How hard the flight computer may drive the planes in one physics step, as a share of the most
 * its 60 Hz update can hold (#716). It schedules its gearing and lead on dynamic pressure, as a
 * fly-by-wire jet does: in fast water the planes' authority is so large that the full gearing
 * turned them past the right deflection every step, and the planes and the nose shook at 30 Hz
 * with the mean pitch wandering wherever the shake left it. Over 1 it shakes again. In air and
 * in slow water it never binds.
 */
export const planeLoop = subParam('planeLoop', 'Plane loop share of its step limit', .5, .1, 1.5, .05)
/** Slow swell and eddies that rock the hull at rest and under way, peak water speed m/s. 0 is still water. */
export const swell = subParam('swell', 'Water rocking strength (m/s)', 1, 0, 3, .05)
export const swellPeriod = subParam('swellPeriod', 'Water rocking period (s)', 7, 2, 20, .5)
export const swellLength = subParam('swellLength', 'Water rocking length (m)', 7, 3, 80, .5)

// Hover to sub on its own after a hard crash leaves the craft deep (issue 716). The hull's top
// must stay below `autoDepth` for `autoHold` seconds; rising above `autoReset` starts the count
// again, so waves, wakes and splashes at the surface never switch it.
export const autoDepth = subParam('autoDepth', 'Auto sub: depth (m)', 1.2, .3, 6, .05)
export const autoReset = subParam('autoReset', 'Auto sub: reset depth (m)', .5, 0, 5, .05)
export const autoHold = subParam('autoHold', 'Auto sub: time held under (s)', .4, 0, 3, .05)

// A manual switch to hover opens the reserve buoyancy until the pads take over.
export const returnBuoyancy = subParam('returnBuoyancy', 'Return to hover: reserve buoyancy (g)', 1.15, .2, 2, .05)
export const returnTilt = subParam('returnTilt', 'Return to hover: pitch and roll (deg)', 30, 0, 60, 1)

/**
 * On a light world, how much of the hovercraft's drive keeps its Earth strength (issue 523: on the Moon it was
 * comically slow, its duct scaled down with gravity to a sixth). 0 scales the duct's thrust and brakes, its air and
 * coast drag and its sideways grip with gravity, as the first craft did; 1 keeps them as on Earth. Declared here,
 * where the room can read it, for its beta default (src/vehicles/Hovercraft.ts hoverDriveScale uses it).
 */
export const hoverLowGravityDrive = defineParam<number>({
  id: 'hover.lowGravityDrive', label: 'Drive kept on light worlds', group: 'Hovercraft', scope: 'world',
  default: 0.75, min: 0, max: 1, step: 0.05,
})

export const hoverSkidFriction = defineParam({
  id: 'hover.skidFriction', label: 'Hull side and skid friction', group: 'Hovercraft', scope: 'world',
  default: .01, min: 0, max: .1, step: .005,
})
