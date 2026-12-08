import { defineParam } from './params'

export const jetSubMode = defineParam<number>({
  id: 'jet.subMode', label: 'Underwater hover navigation', group: 'Jet', scope: 'world',
  default: 0, betaDefault: 1, min: 0, max: 1, step: 1,
})

const subParam = (id: string, label: string, initial: number, min: number, max: number, step: number) =>
  defineParam({ id: `jet.sub.${id}`, label, group: 'Jet', scope: 'world', default: initial, min, max, step })

export const topSpeed = subParam('topSpeed', 'Sub forward speed (m/s)', 18, 4, 40, 1)
export const thrust = subParam('thrust', 'Sub forward acceleration (m/s²)', 6, 1, 20, .5)
export const grip = subParam('grip', 'Sub sideways damping (per s)', 1.6, .3, 6, .1)
export const ballast = subParam('ballast', 'Sub ballast acceleration (g)', .65, .15, 2, .05)
export const pitch = subParam('pitch', 'Sub dive plane angle (deg)', 20, 5, 45, 1)
export const yaw = subParam('yaw', 'Sub yaw rate (deg/s)', 48, 15, 120, 1)
export const bank = subParam('bank', 'Sub maximum bank (deg)', 22, 0, 50, 1)
