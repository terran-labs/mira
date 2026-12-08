import { defineParam } from './params'
import './jetSubParams'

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
