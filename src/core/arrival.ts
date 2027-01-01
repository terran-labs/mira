/**
 * The camera's path into a world: from high over the player's vehicle down to the chase
 * camera's own place behind it. Pure, so the end of the path can be tested against the chase
 * camera's rest pose and the lobby's descent (src/ui/Shell.ts) cannot drift from it.
 *
 * The path is always built from where the vehicle is now. A world can be rebuilt while the
 * lobby still covers the game (the tapped planet, or the room's own world arriving), which
 * moves the spawn point by up to a kilometre; a path kept from before that would show the new
 * world from over the old spawn point and then jump.
 */
import { Vector3 } from 'three/webgpu'

/** Height above the ground at the top of the path, metres. */
export const ARRIVAL_START_HEIGHT = 520
/** How far behind the vehicle the top of the path stands, metres. */
export const ARRIVAL_START_BACK = 40
/** Field of view at the top, close to the galaxy's own. */
export const ARRIVAL_START_FOV = 64

export interface ArrivalInput {
  /** The vehicle's position on the ground plane and its heading in radians (0 faces -Z). */
  x: number; z: number; heading: number
  /** Ground height under the vehicle, and the vehicle's height above it. */
  floor: number; altitude: number
  /** The chase camera's arm (vehicle clearance plus orbit distance), its height ratio and field of view. */
  arm: number; heightRatio: number; fov: number
  /** A link's held lens (ChaseCamera `linkLens`), where the path is to end in place of behind the vehicle. Only a visit with `?meet=` has one. */
  lens?: { x: number; y: number; z: number; yaw: number; pitch: number; /** Under water: the view opens there, since a fall from the air would show the shore and then break the surface. */ under?: boolean }
}
export interface ArrivalPath {
  /** Where the camera stands at t = 0 and t = 1. */
  readonly top: Vector3
  readonly end: Vector3
  /** Write the camera position and look target for t in 0..1 and return the field of view. */
  pose(t: number, position: Vector3, look: Vector3): number
}

const LOG_ARRIVAL_START_HEIGHT = Math.log(ARRIVAL_START_HEIGHT)

export function arrivalPath(input: ArrivalInput): ArrivalPath {
  const { floor, arm, lens } = input
  const atX = input.x, atZ = input.z
  const aheadX = -Math.sin(input.heading), aheadZ = -Math.cos(input.heading)
  const body = floor + Math.max(0.5, input.altitude)
  const end = new Vector3(atX - aheadX * arm, body + arm * input.heightRatio, atZ - aheadZ * arm)
  const endLookX = lens ? lens.x - Math.sin(lens.yaw) * Math.cos(lens.pitch) * 60 : end.x + aheadX * 60
  const endLookY = lens ? lens.y + Math.sin(lens.pitch) * 60 : end.y
  const endLookZ = lens ? lens.z - Math.cos(lens.yaw) * Math.cos(lens.pitch) * 60 : end.z + aheadZ * 60
  const lookDx = endLookX - atX, lookDy = endLookY - floor, lookDz = endLookZ - atZ
  const endHeight = Math.max(1.5, end.y - floor)
  const logDelta = Math.log(endHeight) - LOG_ARRIVAL_START_HEIGHT
  const backDelta = arm - ARRIVAL_START_BACK
  const fovDelta = input.fov - ARRIVAL_START_FOV
  // The whole fall leans over to the lens as it comes down, and is at it when it ends.
  const lean = lens && new Vector3(lens.x - end.x, lens.y - (floor + endHeight), lens.z - end.z)
  if (lens) end.set(lens.x, lens.y, lens.z)
  if (lens?.under) return { top: end.clone(), end, pose(_t, position, look) { position.copy(end); look.set(endLookX, endLookY, endLookZ); return input.fov } }
  const top = new Vector3(atX - aheadX * ARRIVAL_START_BACK, floor + ARRIVAL_START_HEIGHT, atZ - aheadZ * ARRIVAL_START_BACK)
  return {
    top, end,
    pose(t, position, look) {
      const u = !Number.isFinite(t) || t <= 0 ? 0 : t >= 1 ? 1 : t
      // It falls fast at first, carrying on the dive's speed, and slows into place; the view
      // turns from straight down to level along the vehicle's heading late in the fall.
      const fall = 1 - (1 - u) ** 2.4, turnTo = u * u * u * (u * (u * 6 - 15) + 10)
      const height = Math.exp(LOG_ARRIVAL_START_HEIGHT + logDelta * fall)
      const back = ARRIVAL_START_BACK + backDelta * fall
      position.set(atX - aheadX * back, floor + height, atZ - aheadZ * back)
      if (lean) position.addScaledVector(lean, fall)
      look.set(atX + lookDx * turnTo, floor + lookDy * turnTo, atZ + lookDz * turnTo)
      return ARRIVAL_START_FOV + fovDelta * fall
    },
  }
}
