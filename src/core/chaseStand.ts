/**
 * Where the chase camera rests behind the buggy a visit starts in (#863).
 *
 * The camera (ChaseCamera.ts), the buggy (MiraBuggy.ts, Vehicle.ts) and the animals that are to be seen from the start
 * (world/creatures/arrival.ts) read these same numbers, so a change to the camera moves the view that homes are chosen for. It
 * moves those homes with it, in worlds people already know too.
 *
 * These are the defaults and nothing else. A player's own camera settings and the vehicle they drive must never come in here, or
 * two friends in one room would find the animals in two places.
 *
 * The parts are here and not in the camera's own file so that planning a world does not load the camera, the vehicles and the
 * physics. tests/world/creatures-arrival-863.test.ts holds the sum against the camera itself, and one home for every player.
 */

/** Defaults of the camera's settings: how far off it orbits, how far it keeps from the vehicle, metres, and its rise against both. */
export const CHASE_DISTANCE = 6.25, CHASE_OFFSET = 3, CHASE_RISE = .15
/** The roof line above the driver's eye, and the sight above the roof, metres (`vehicleRoofTop`, `unifiedAimClearance`). */
export const ROOF_OVER_EYE = .28, ROOF_MARGIN = .38
/** The buggy's origin over the ground at rest, and the driver's eye over the origin, metres. */
export const BUGGY_REST = .69, BUGGY_EYE = .94

const behind = CHASE_DISTANCE + CHASE_OFFSET
/** Metres behind the vehicle's middle, and over the ground it stands on, on level ground. */
export const CHASE_STAND = { behind, up: BUGGY_REST + Math.max(behind * CHASE_RISE, BUGGY_EYE + ROOF_OVER_EYE + ROOF_MARGIN) } as const
