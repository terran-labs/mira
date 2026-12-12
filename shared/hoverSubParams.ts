import { defineParam } from './params'
import './jetSubParams'
import './jetLiquidParams'

const subParam = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `hover.sub.${id}`, label, group: 'Hovercraft', scope: 'world', default: initial, min, max, step })

export const lookahead = subParam('lookahead', 'Sub entry prediction (s)', 1.25, .25, 2.5, .05)
export const topSpeed = subParam('topSpeed', 'Sub forward speed (m/s)', 30, 4, 60, 1)
export const thrust = subParam('thrust', 'Sub forward acceleration (m/s²)', 12, 2, 30, .5)
export const grip = subParam('grip', 'Sub sideways damping (per s)', 3, .5, 8, .1)
export const ballast = subParam('ballast', 'Sub ballast acceleration (g)', 1.15, .2, 2, .05)
export const pitch = subParam('pitch', 'Sub dive plane angle (deg)', 32, 10, 65, 1)
export const yaw = subParam('yaw', 'Sub yaw rate (deg/s)', 82, 20, 160, 1)
export const bank = subParam('bank', 'Sub maximum bank (deg)', 42, 10, 70, 1)
/**
 * The breach (issue 455). Out of the water the hull follows its own arc: nose up as it leaves, level over the
 * top, nose down into the sea again, like a dolphin. breachArc is how firmly (0 leaves it as it left the
 * water, tumbling or frozen nose-up); breachPitch the steepest it holds, either way.
 */
export const breachArc = subParam('breachArc', 'Sub breach: follow the arc (0 off)', 1, 0, 2, .05)
export const breachPitch = subParam('breachPitch', 'Sub breach: steepest pitch (deg)', 55, 15, 80, 1)

/**
 * On a light world, how much of the hovercraft's drive keeps its Earth strength (issue 523: on the Moon it was
 * comically slow, its duct scaled down with gravity to a sixth). 0 scales the duct's thrust and brakes, its air and
 * coast drag and its sideways grip with gravity, as the first craft did; 1 keeps them as on Earth. Declared here,
 * where the room can read it, for its beta default (src/vehicles/Hovercraft.ts hoverDriveScale uses it).
 */
export const hoverLowGravityDrive = defineParam<number>({
  id: 'hover.lowGravityDrive', label: 'Drive kept on light worlds', group: 'Hovercraft', scope: 'world',
  default: 0, betaDefault: 0.75, min: 0, max: 1, step: 0.05,
})
